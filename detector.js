// Detecta o estado do Valorant (menus / seleção de agentes / partida) e o mapa,
// lendo a API LOCAL do Riot Client que roda na sua própria máquina (somente leitura).
// Não é uma API oficial/documentada: pode mudar com patches. Se falhar, o app
// continua funcionando em modo manual (F8 + seletor de mapa).

const https = require('https');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

// Nome-código usado pelo jogo -> id usado no lineups.json
const MAP_CODES = {
  ascent: 'ascent',
  duality: 'bind',
  triad: 'haven',
  bonsai: 'split',
  port: 'icebox',
  foxtrot: 'breeze',
  canyon: 'fracture',
  pitt: 'pearl',
  jam: 'lotus',
  juliett: 'sunset',
  infinity: 'abyss',
  rook: 'corrode'
};

function lockfilePath() {
  return (
    process.env.VL_LOCKFILE ||
    path.join(process.env.LOCALAPPDATA || '', 'Riot Games', 'Riot Client', 'Config', 'lockfile')
  );
}

function readLockfile() {
  try {
    const [, , port, password, protocol] = fs.readFileSync(lockfilePath(), 'utf8').trim().split(':');
    if (!port || !password) return null;
    return { port: Number(port), password, protocol: protocol || 'https' };
  } catch {
    return null;
  }
}

// O Riot Client local usa certificado autoassinado. A verificação é desligada
// SOMENTE pra esta conexão com 127.0.0.1 (nunca pra a internet).
function localGet(lock, urlPath) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: '127.0.0.1',
        port: lock.port,
        path: urlPath,
        method: 'GET',
        auth: `riot:${lock.password}`,
        rejectUnauthorized: false,
        timeout: 3000,
        headers: { Accept: 'application/json' }
      },
      (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            reject(new Error(`HTTP ${res.statusCode} em ${urlPath}`));
            return;
          }
          try { resolve(JSON.parse(body)); } catch (e) { reject(e); }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end();
  });
}

function parseMapId(matchMap) {
  if (!matchMap || typeof matchMap !== 'string') return null;
  const seg = matchMap.split('/').filter(Boolean).pop() || '';
  const key = seg.toLowerCase();
  return MAP_CODES[key] || null;
}

class Detector extends EventEmitter {
  constructor({ intervalMs = 2000, debug = false, logFile = null } = {}) {
    super();
    this.intervalMs = intervalMs;
    this.debug = debug;
    this.logFile = logFile;
    this.timer = null;
    this.stopped = false;
    this.lastKey = null;
    this.state = { connected: false, loopState: null, mapId: null, rawMap: null, error: null };
  }

  log(msg) {
    if (!this.debug || !this.logFile) return;
    try { fs.appendFileSync(this.logFile, `[${new Date().toISOString()}] ${msg}\n`); } catch { /* ignora */ }
  }

  start() {
    this.stopped = false;
    this._loop();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  async _loop() {
    if (this.stopped) return;
    let next = this.intervalMs;
    try {
      const s = await this._poll();
      this._update(s);
      if (!s.connected) next = 5000;
    } catch (e) {
      this._update({ connected: false, loopState: null, mapId: null, rawMap: null, error: e.message });
      next = 5000;
    }
    this.timer = setTimeout(() => this._loop(), next);
  }

  async _poll() {
    const lock = readLockfile();
    if (!lock) {
      return { connected: false, loopState: null, mapId: null, rawMap: null, error: 'riot-client-fechado' };
    }

    const session = await localGet(lock, '/chat/v1/session');
    const pres = await localGet(lock, '/chat/v4/presences');
    const mine = (pres.presences || []).find(
      (p) => p.puuid === session.puuid && (p.product === 'valorant' || !p.product)
    );

    if (!mine || !mine.private) {
      return { connected: true, loopState: null, mapId: null, rawMap: null, error: null };
    }

    let priv = {};
    try {
      priv = JSON.parse(Buffer.from(mine.private, 'base64').toString('utf8'));
    } catch {
      return { connected: true, loopState: null, mapId: null, rawMap: null, error: 'presenca-ilegivel' };
    }

    // Formato novo aninha em matchPresenceData; o antigo é plano.
    const m = priv.matchPresenceData || priv;
    const loopState = m.sessionLoopState || null;
    const rawMap = m.matchMap || null;
    return {
      connected: true,
      loopState,
      mapId: parseMapId(rawMap),
      rawMap,
      error: null
    };
  }

  _update(s) {
    const key = JSON.stringify([s.connected, s.loopState, s.mapId, s.rawMap, s.error]);
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.state = s;
    this.log(
      `connected=${s.connected} loop=${s.loopState} matchMap=${s.rawMap} mapId=${s.mapId}` +
        (s.error ? ` erro=${s.error}` : '')
    );
    this.emit('change', s);
  }

  // Simula um ciclo: menus -> seleção de agentes (Lotus) -> partida -> menus.
  startDemo() {
    const steps = [
      [500, { connected: true, loopState: 'MENUS', mapId: null, rawMap: null }],
      [3000, { connected: true, loopState: 'PREGAME', mapId: 'lotus', rawMap: '/Game/Maps/Jam/Jam' }],
      [12000, { connected: true, loopState: 'INGAME', mapId: 'lotus', rawMap: '/Game/Maps/Jam/Jam' }],
      [16000, { connected: true, loopState: 'MENUS', mapId: null, rawMap: null }]
    ];
    for (const [t, s] of steps) setTimeout(() => this._update({ error: null, ...s }), t);
  }
}

module.exports = { Detector, parseMapId, MAP_CODES };
