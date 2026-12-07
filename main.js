const { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, Notification, screen, session, shell, Tray } = require('electron');
const path = require('path');
const fs = require('fs');
const { Detector } = require('./detector');
const { createStore } = require('./store');
const postgame = require('./postgame');

const ROOT = __dirname;
// %APPDATA%Postplant: o app instalado não pode gravar na pasta do programa. VL_DATA_DIR: só pra testes.
const DATA_DIR = process.env.VL_DATA_DIR || app.getPath('userData');
migrateData();
const store = createStore(DATA_DIR, Object.keys(postgame.ROLE_OF));
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const GOAL_FILE = path.join(DATA_DIR, 'goal.json');
const RR_FILE = path.join(DATA_DIR, 'rr.json');
const loadRR = () => { try { return JSON.parse(fs.readFileSync(RR_FILE, 'utf8')); } catch { return []; } };
let lastHistory = [];

// Copia (não move) o que estava na pasta do projeto, só se ainda não existir aqui.
// lineups.json vem junto com o app e serve de semente.
function migrateData() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const old = path.join(ROOT, 'data');
  const files = [[path.join(old, 'lineups.json'), 'lineups.json']];
  if (!process.env.VL_DATA_DIR) {
    files.push([path.join(ROOT, 'config.json'), 'config.json'], [path.join(old, 'img'), 'img'],
      ...['history.json', 'goal.json', 'maps-cache.json', 'history.old.json', 'goal.old.json', 'rr.json']
        .map((f) => [path.join(old, f), f]));
  }
  for (const [from, to] of files) {
    const dest = path.join(DATA_DIR, to);
    if (fs.existsSync(dest) || !fs.existsSync(from)) continue;
    try {
      // instalado, lineups.json está dentro do app.asar: readFileSync funciona lá, cpSync não
      if (fs.statSync(from).isDirectory()) fs.cpSync(from, dest, { recursive: true });
      else fs.writeFileSync(dest, fs.readFileSync(from));
    } catch { /* segue sem esse arquivo */ }
  }
}

function loadGoal() {
  try { return postgame.validateGoal(JSON.parse(fs.readFileSync(GOAL_FILE, 'utf8'))); } catch { return null; }
}
const MODES = ['auto', 'always', 'manual'];
const DEFAULT_CONFIG = {
  mode: 'auto', // auto: só aparece na seleção de agentes | always: sempre visível | manual: sem detecção
  hotkey: 'F8',
  opacity: 0.95,
  startVisible: true, // vale só pra "always" e "manual"
  agent: 'Sova',
  debug: true // grava detector.log (sem dados pessoais) pra ajudar a achar problemas
};

let win = null;
let dash = null; // painel completo (janela normal)
let tray = null;
let lastStats = null; // painel abre com isso, sem chamar a API de novo
let hotkeyOk = true;
let config = { ...DEFAULT_CONFIG };
let detector = null;
let lastState = { connected: false, loopState: null, mapId: null, rawMap: null, error: null };
let prevLoop = null;
let lastShownMatch = null;
let matchStartedAt = 0;
let pgTimer = null;

// Minimapas e callouts: busca 1x por execução; se a valorant-api cair, usa a última cópia salva
let mapsData = null;
async function getMapsData() {
  if (mapsData) return mapsData;
  const file = path.join(DATA_DIR, 'maps-cache.json');
  try {
    mapsData = await postgame.fetchMapsData();
    fs.writeFileSync(file, JSON.stringify(mapsData), 'utf8');
  } catch {
    try { mapsData = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { mapsData = {}; }
  }
  return mapsData;
}

// Geral (últimas 10) + última partida, numa chamada só da API
async function getStats() {
  try {
    // API fora ou no limite: segue com o que está guardado e avisa (só falha se não tiver nada)
    let matches = [];
    let warning = null;
    let history = postgame.loadHistory(HISTORY_FILE);
    try {
      matches = await postgame.fetchMatches(config, 10);
    } catch (e) {
      if (!history.length) throw e;
      warning = `Não deu pra buscar partidas novas (${e.message}). Mostrando as ${history.length} guardadas.`;
    }
    history = postgame.mergeHistory(history, matches.map((m) => postgame.summarize(m, config.riotId)));
    // base pequena, ou partidas antigas sem dado de lado (ataque/defesa): busca de novo as
    // mais antigas (até 3 chamadas extras, até ter 40 completas)
    const needOlder = () => history.length < 40 || history.slice(0, 40).some((e) => !e.sides);
    for (let start = 10; matches.length && needOlder() && start <= 30; start += 10) {
      let older = [];
      try { older = await postgame.fetchMatches(config, 10, start); } catch { break; }
      if (!older.length) break;
      history = postgame.mergeHistory(history, older.map((m) => postgame.summarize(m, config.riotId)));
    }
    postgame.saveHistory(HISTORY_FILE, history);
    // lineups: rotação = mapas das últimas 20 partidas
    try {
      if (store.syncRotation(history.slice(0, 20).map((e) => e.map))) {
        for (const w of [win, dash]) if (w && !w.isDestroyed()) w.webContents.send('data-changed');
      }
    } catch { /* lineups.json com problema não pode derrubar as estatísticas */ }
    lastHistory = history;
    // RR: se a API falhar, usa o que já está guardado
    let rr = loadRR();
    try {
      rr = postgame.mergeRR(rr, await postgame.fetchRR(config));
      const tmp = RR_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(rr), 'utf8');
      fs.renameSync(tmp, RR_FILE);
    } catch { /* segue sem atualizar o RR */ }
    const { _baselines, ...overview } = postgame.overview(history);
    // "Última" precisa da partida completa da API: sem ela, a aba fica vazia
    const last = matches.length ? postgame.analyze(matches[0], config.riotId, _baselines) : null;
    if (last) lastShownMatch = last.matchId;
    const maps = postgame.breakdown(history, 'map');
    const agents = postgame.breakdown(history, 'agent');
    return lastStats = {
      ok: true, warning, overview, last,
      trends: postgame.trends(history),
      maps: { rows: maps, ...postgame.highlights(maps) },
      agents: { rows: agents, ...postgame.highlights(agents) },
      deathMaps: postgame.deathMaps(history, await getMapsData()),
      duels: postgame.duels(history),
      economy: postgame.economy(history),
      sides: postgame.sides(history),
      agentByMap: postgame.agentByMap(history),
      rr: postgame.rrSummary(rr, history),
      lastRR: last ? (rr.find((e) => e.matchId === last.matchId) || {}).change : undefined,
      goal: postgame.goalProgress(history, loadGoal()),
      goalSuggestion: postgame.suggestGoal(overview),
      goalOptions: postgame.goalOptions(),
      stored: history.length
    };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// A API demora alguns minutos pra ter a partida: tenta a cada 30 s por até 10 min.
function pollPostgame(tries = 20) {
  clearTimeout(pgTimer);
  if (!config.henrikKey || tries <= 0) return;
  pgTimer = setTimeout(async () => {
    let match = null;
    try { match = await postgame.fetchLastMatch(config); } catch { /* tenta de novo */ }
    const isDemo = process.argv.includes('--demo');
    const fresh = match && (isDemo || (match.metadata.match_id !== lastShownMatch &&
      Date.parse(match.metadata.started_at) >= matchStartedAt - 5 * 60 * 1000));
    if (!fresh) return pollPostgame(tries - 1);
    const res = await getStats();
    for (const w of [win, dash]) if (w && !w.isDestroyed()) w.webContents.send('stats', { ...res, justFinished: true });
    showWindow();
    if (res.ok && res.last && Notification.isSupported()) {
      const n = new Notification({ ...postgame.notifyText(res.last, res.goal, res.lastRR), icon: nativeImage.createFromPath(path.join(ROOT, 'build', 'icon.png')) });
      n.on('click', () => { showWindow(); win.focus(); });
      n.show();
    }
  }, isDemoRun() ? 5000 : 30000);
}

const isDemoRun = () => process.argv.includes('--demo');

function loadConfig() {
  const errors = [];
  let cfg = { ...DEFAULT_CONFIG };
  try {
    cfg = { ...cfg, ...JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'config.json'), 'utf8')) };
  } catch (e) {
    if (e.code !== 'ENOENT') errors.push(`config.json: ${e.message}`); // sem arquivo: a tela ⚙ cria
  }
  if (!MODES.includes(cfg.mode)) {
    errors.push(`config.json: mode "${cfg.mode}" inválido, usando "auto"`);
    cfg.mode = 'auto';
  }
  return { cfg, errors };
}

function loadAll() {
  const { cfg, errors } = loadConfig();
  config = cfg;
  let data = { maps: [], agents: {} };

  try {
    data = store.loadClient();
  } catch (e) {
    errors.push(`lineups.json: ${e.message}`);
  }

  // a chave da API fica só no processo principal
  return { config: { ...config, henrikKey: undefined }, hasKey: !!config.henrikKey, agentNames: Object.keys(postgame.ROLE_OF).sort(), data, errors, hotkeyOk, detector: lastState };
}

// ---------- configurações (tela ⚙) ----------
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');
const RIOT_ID_RE = /^[^#]{1,32}#[^#s]{1,8}$/;

function startDetector() {
  detector = new Detector({ debug: !!config.debug, logFile: path.join(DATA_DIR, 'detector.log') });
  detector.on('change', onDetectorChange);
  if (isDemoRun()) detector.startDemo();
  else detector.start();
}

// guarda o arquivo antigo em *.old.json (histórico de outra conta não pode misturar)
function archive(file) {
  try { fs.renameSync(file, file.replace(/.json$/, '.old.json')); } catch { /* não existe */ }
}

function saveSettings(p) {
  p = p || {};
  const riotId = String(p.riotId || '').trim();
  if (!RIOT_ID_RE.test(riotId)) throw new Error('Riot ID precisa ser Nome#TAG');
  const key = String(p.henrikKey || '').trim();
  if (key && (key.length > 200 || /s/.test(key))) throw new Error('Chave da API inválida');
  if (!key && !config.henrikKey) throw new Error('Cole a chave da API');
  const hotkey = String(p.hotkey || '').trim() || 'F8';
  const mode = p.detect ? (config.mode === 'manual' ? 'auto' : config.mode) : 'manual';

  // atalho novo: registra antes de soltar o antigo, pra não ficar sem nenhum
  if (hotkey !== config.hotkey) {
    let ok = false;
    try { ok = globalShortcut.register(hotkey, toggleWindow); } catch { ok = false; }
    if (!ok) throw new Error(`Atalho "${hotkey}" indisponível ou inválido (ex.: F8, F9, Alt+S)`);
    if (hotkeyOk) globalShortcut.unregister(config.hotkey);
    hotkeyOk = true;
  }

  let raw = {};
  try { raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { /* arquivo novo */ }
  const next = { ...raw, riotId, hotkey, mode, henrikKey: key || config.henrikKey };
  const tmp = CONFIG_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, CONFIG_FILE);

  const accountChanged = config.riotId && config.riotId.toLowerCase() !== riotId.toLowerCase();
  if (accountChanged) {
    archive(HISTORY_FILE);
    archive(GOAL_FILE);
    archive(RR_FILE);
    lastHistory = [];
  }
  config = { ...config, ...next };

  if (mode === 'manual' && detector) {
    detector.stop();
    detector = null;
    clearTimeout(pgTimer);
  } else if (mode !== 'manual' && !detector) {
    startDetector();
  }
  return { accountChanged };
}

// Executa uma operação de edição e devolve o estado novo (ou o erro, sem derrubar o app)
function edit(fn, payload) {
  try {
    fn(payload);
    return { ok: true, ...loadAll() };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function showWindow() {
  if (!win) return;
  // showInactive: não rouba o foco do jogo
  win.showInactive();
  win.setAlwaysOnTop(true, 'screen-saver');
}

function toggleWindow() {
  if (!win) return;
  if (win.isVisible()) win.hide();
  else showWindow();
}

// ---------- bandeja e iniciar com o Windows ----------
const STARTED_HIDDEN = process.argv.includes('--hidden'); // aberto pelo Windows no login
// em dev o Windows precisa abrir "electron.exe <pasta do projeto>"; instalado, só o .exe
const loginItem = () => ({ path: process.execPath, args: app.isPackaged ? ['--hidden'] : [ROOT, '--hidden'] });
const startsWithWindows = () => app.getLoginItemSettings(loginItem()).openAtLogin;

function sendCommand(cmd) {
  showWindow();
  if (win && !win.isDestroyed()) win.webContents.send('command', cmd);
}

// ---------- atualização automática (só no app instalado) ----------
// Procura release nova no GitHub ao abrir e a cada 6 h; baixa em segundo plano e
// instala quando o app fecha (ou na hora, pelo menu da bandeja).
let updateReady = null; // versão baixada, esperando reiniciar
function setupAutoUpdate() {
  if (!app.isPackaged) return;
  const { autoUpdater } = require('electron-updater');
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on('update-downloaded', (info) => {
    updateReady = info.version;
    updateTrayMenu();
    if (Notification.isSupported()) {
      const n = new Notification({ title: `Postplant ${info.version} pronto`, body: 'Instala quando você fechar o app. Ou clique pra reiniciar agora.' });
      n.on('click', () => autoUpdater.quitAndInstall());
      n.show();
    }
  });
  autoUpdater.on('error', () => { /* sem internet ou GitHub fora: tenta de novo depois */ });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, 6 * 60 * 60 * 1000);
}

// ---------- ver outro jogador ----------
// 2 chamadas (conta + 10 partidas). Guarda o resultado 5 min pra não gastar de novo.
const playerCache = new Map();
async function lookupPlayer(riotId) {
  riotId = String(riotId || '').trim();
  if (!RIOT_ID_RE.test(riotId)) throw new Error('Riot ID precisa ser Nome#TAG');
  const key = riotId.toLowerCase();
  const hit = playerCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.res;
  const matches = await postgame.fetchMatches({ ...config, riotId }, 10);
  const history = postgame.mergeHistory([], matches.map((x) => postgame.summarize(x, riotId)));
  if (!history.length) throw new Error('Nenhuma competitiva dessa pessoa encontrada');
  const { _baselines, ...overview } = postgame.overview(history);
  const maps = postgame.breakdown(history, 'map');
  const agents = postgame.breakdown(history, 'agent');
  const res = {
    riotId, overview,
    maps: { rows: maps, ...postgame.highlights(maps) },
    agents: { rows: agents, ...postgame.highlights(agents) }
  };
  playerCache.set(key, { at: Date.now(), res });
  return res;
}

// ---------- painel completo ----------
function openDashboard() {
  if (dash && !dash.isDestroyed()) {
    if (dash.isMinimized()) dash.restore();
    return dash.focus();
  }
  dash = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 500,
    title: 'Postplant',
    icon: path.join(ROOT, 'build', 'icon.png'),
    backgroundColor: '#111418',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  dash.loadFile(path.join(ROOT, 'renderer', 'index.html'), { query: { view: 'full' } });
  dash.once('ready-to-show', () => dash.show());
  dash.on('closed', () => { dash = null; });
}

function updateTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: `Mostrar/esconder (${config.hotkey})`, click: toggleWindow },
    { label: 'Abrir painel completo', click: openDashboard },
    { label: 'Atualizar estatísticas', click: () => sendCommand('refresh') },
    { label: 'Configurações', click: () => sendCommand('settings') },
    { type: 'separator' },
    {
      label: 'Iniciar com o Windows', type: 'checkbox', checked: startsWithWindows(),
      click: (item) => { app.setLoginItemSettings({ ...loginItem(), openAtLogin: item.checked }); updateTrayMenu(); }
    },
    { type: 'separator' },
    ...(updateReady ? [{ label: `Reiniciar e atualizar pra ${updateReady}`, click: () => require('electron-updater').autoUpdater.quitAndInstall() }] : []),
    { label: `Sair (versão ${app.getVersion()})`, click: () => app.quit() }
  ]));
}

function createTray() {
  tray = new Tray(path.join(ROOT, 'build', 'tray.png'));
  tray.setToolTip('Postplant');
  tray.on('click', toggleWindow);
  updateTrayMenu();
}

function onDetectorChange(s) {
  lastState = s;
  if (win && !win.isDestroyed()) win.webContents.send('detector', s);
  if (config.mode === 'manual') return;

  // A janela só some com F8 ou "–". Aqui só disparamos o pós-jogo.
  if (s.loopState === 'PREGAME' && prevLoop !== 'PREGAME') {
    matchStartedAt = Date.now();
    clearTimeout(pgTimer);
  }
  if (prevLoop === 'INGAME' && s.loopState !== 'INGAME') pollPostgame();

  prevLoop = s.loopState;
}

function createWindow() {
  const { workArea } = screen.getPrimaryDisplay();
  const width = 420;
  const height = 600;

  win = new BrowserWindow({
    width,
    height,
    minWidth: 300,
    minHeight: 300,
    x: workArea.x + workArea.width - width - 16,
    y: workArea.y + 16,
    frame: false,
    icon: path.join(ROOT, 'build', 'icon.png'),
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: true,
    show: false,
    backgroundColor: '#111418',
    webPreferences: {
      preload: path.join(ROOT, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  win.setAlwaysOnTop(true, 'screen-saver');
  win.setOpacity(Math.min(1, Math.max(0.3, Number(config.opacity) || 0.95)));
  win.loadFile(path.join(ROOT, 'renderer', 'index.html'));

  win.once('ready-to-show', () => {
    if (!STARTED_HIDDEN) win.showInactive();
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());

  // Windows só mostra notificação de app com ID; em dev o ID é o próprio electron.exe
  app.setAppUserModelId(app.isPackaged ? 'com.postplant.app' : process.execPath);

  app.whenReady().then(() => {
    const { cfg } = loadConfig();
    config = cfg;

    // Página file:// não manda Referer e o YouTube recusa o player ("Erro 153").
    session.defaultSession.webRequest.onBeforeSendHeaders(
      { urls: ['https://www.youtube-nocookie.com/*'] },
      (d, cb) => {
        if (!d.requestHeaders.Referer) d.requestHeaders.Referer = 'https://www.youtube-nocookie.com/';
        cb({ requestHeaders: d.requestHeaders });
      }
    );
    createWindow();
    createTray();
    setupAutoUpdate();

    try {
      hotkeyOk = globalShortcut.register(config.hotkey, toggleWindow);
    } catch (e) {
      hotkeyOk = false;
    }

    ipcMain.handle('get-data', () => loadAll());
    ipcMain.handle('save-lineup', (_e, p) => edit(store.saveLineup, p));
    ipcMain.handle('delete-lineup', (_e, p) => edit(store.deleteLineup, p));
    ipcMain.handle('set-verified', (_e, p) => edit(store.setVerified, p));
    // cached: o painel abre com o que a janelinha já buscou
    ipcMain.handle('get-stats', (_e, opts) => (opts && opts.cached && lastStats) || getStats());
    ipcMain.on('open-dashboard', openDashboard);
    ipcMain.handle('lookup-player', async (_e, riotId) => {
      try { return { ok: true, ...(await lookupPlayer(riotId)) }; } catch (e) { return { ok: false, error: e.message }; }
    });
    ipcMain.handle('save-settings', (_e, p) => {
      try {
        const { accountChanged } = saveSettings(p);
        updateTrayMenu(); // atalho pode ter mudado
        return { ok: true, accountChanged, ...loadAll() };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    });
    // meta: salva e recalcula com o histórico já carregado (sem chamar a API)
    ipcMain.handle('set-goal', (_e, g) => {
      try {
        const goal = postgame.validateGoal({ key: g && g.key, target: g && g.target });
        fs.writeFileSync(GOAL_FILE, JSON.stringify(goal), 'utf8');
        return { ok: true, goal: postgame.goalProgress(lastHistory, goal) };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    });
    ipcMain.handle('clear-goal', () => {
      try { fs.unlinkSync(GOAL_FILE); } catch { /* já não existe */ }
      return { ok: true, goal: null };
    });
    ipcMain.handle('set-in-rotation', (_e, p) => edit(store.setInRotation, p));
    ipcMain.on('open-external', (_e, url) => {
      if (store.isHttpUrl(url)) shell.openExternal(url);
    });
    ipcMain.on('hide', () => win && win.hide());
    ipcMain.on('quit', () => app.quit());
    ipcMain.on('set-opacity', (_e, v) => {
      const n = Number(v);
      if (win && Number.isFinite(n)) win.setOpacity(Math.min(1, Math.max(0.3, n)));
    });

    if (config.mode !== 'manual') startDetector();
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    if (detector) detector.stop();
  });
  app.on('window-all-closed', () => app.quit());
}
