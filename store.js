// Leitura/escrita do data/lineups.json (e das imagens em data/img).
// Separado do main.js pra poder ser testado sem o Electron.

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const SIDES = ['ataque', 'defesa'];
const ABILITIES = ['recon', 'shock', 'drone', 'ult', 'smoke', 'setup', 'outro'];
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 20) || 'x';

function str(v, max) {
  return typeof v === 'string' ? v.trim().slice(0, max) : '';
}

function isHttpUrl(s) {
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function sanitize(input) {
  if (!input || typeof input !== 'object') throw new Error('Lineup inválido');
  const out = {};
  const title = str(input.title, 120);
  if (!title) throw new Error('O título é obrigatório');
  out.title = title;

  const fields = { site: 20, spot: 600, aim: 600, throw: 300, notes: 800 };
  for (const [k, max] of Object.entries(fields)) {
    const v = str(input[k], max);
    if (v) out[k] = v;
  }
  if (SIDES.includes(input.side)) out.side = input.side;
  if (ABILITIES.includes(input.ability)) out.ability = input.ability;

  const sources = (Array.isArray(input.sources) ? input.sources : [])
    .filter((s) => typeof s === 'string' && isHttpUrl(s.trim()))
    .map((s) => s.trim().slice(0, 300))
    .slice(0, 5);
  if (sources.length) out.sources = sources;

  const video = str(input.video, 300);
  if (video && isHttpUrl(video)) out.video = video;

  out.verified = input.verified === true;
  return out;
}

// knownAgents: agentes que podem ganhar lineup mesmo sem ter nenhum ainda
function createStore(dataDir, knownAgents = []) {
  const file = path.join(dataDir, 'lineups.json');
  const imgDir = path.join(dataDir, 'img');

  function readRaw() {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  }

  function writeRaw(data) {
    try { fs.copyFileSync(file, file + '.bak'); } catch { /* primeira escrita */ }
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
  }

  function newId(agent, map) {
    const rand = Math.random().toString(36).slice(2, 6);
    return `${slug(agent)}-${slug(map)}-${Date.now().toString(36)}${rand}`;
  }

  // Garante que todo lineup tenha id (necessário pra editar/apagar).
  function ensureIds(data) {
    let changed = false;
    for (const [agent, maps] of Object.entries(data.agents || {})) {
      for (const [map, list] of Object.entries(maps || {})) {
        if (!Array.isArray(list)) continue;
        for (const lu of list) {
          if (lu && !lu.id) {
            lu.id = newId(agent, map);
            changed = true;
          }
        }
      }
    }
    return changed;
  }

  function load() {
    const data = readRaw();
    if (ensureIds(data)) writeRaw(data);
    return data;
  }

  function toClient(data) {
    const copy = JSON.parse(JSON.stringify(data));
    for (const maps of Object.values(copy.agents || {})) {
      for (const list of Object.values(maps || {})) {
        if (!Array.isArray(list)) continue;
        for (const lu of list) {
          if (lu && lu.image && !/^(file|https?|data):/i.test(lu.image)) {
            lu.image = pathToFileURL(path.join(dataDir, lu.image)).href;
          } else if (lu && !lu.image) {
            delete lu.image;
          }
        }
      }
    }
    return copy;
  }

  function loadClient() {
    return toClient(load());
  }

  // Só apaga arquivos dentro de data/img
  function removeImage(rel) {
    if (!rel || typeof rel !== 'string') return;
    const full = path.resolve(dataDir, rel);
    if (path.dirname(full) !== path.resolve(imgDir)) return;
    try { fs.unlinkSync(full); } catch { /* já não existe */ }
  }

  function saveImage(id, b64) {
    const clean = String(b64).replace(/^data:image\/[a-z+]+;base64,/i, '');
    const buf = Buffer.from(clean, 'base64');
    if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) throw new Error('Imagem vazia ou grande demais (máx. 8 MB)');
    const isPng = buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    const isJpg = buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    if (!isPng && !isJpg) throw new Error('A imagem precisa ser PNG ou JPEG');
    fs.mkdirSync(imgDir, { recursive: true });
    const name = `${id}-${Date.now().toString(36)}.${isPng ? 'png' : 'jpg'}`;
    fs.writeFileSync(path.join(imgDir, name), buf);
    return `img/${name}`;
  }

  function locate(data, agent, map) {
    if (typeof agent !== 'string') throw new Error('Agente desconhecido');
    if (!has(data.agents || {}, agent)) {
      if (!knownAgents.includes(agent)) throw new Error('Agente desconhecido');
      data.agents = data.agents || {};
      data.agents[agent] = {};
    }
    if (!(data.maps || []).some((m) => m.id === map)) throw new Error('Mapa desconhecido');
    const byMap = data.agents[agent];
    if (!has(byMap, map) || !Array.isArray(byMap[map])) byMap[map] = [];
    return byMap[map];
  }

  function saveLineup({ agent, map, lineup, imageBase64 }) {
    const data = load();
    const list = locate(data, agent, map);
    const clean = sanitize(lineup);
    const idx = lineup && lineup.id ? list.findIndex((l) => l.id === lineup.id) : -1;
    const existing = idx >= 0 ? list[idx] : null;
    const id = existing ? existing.id : newId(agent, map);

    const entry = { id, ...clean };
    if (imageBase64) {
      entry.image = saveImage(id, imageBase64);
      if (existing && existing.image) removeImage(existing.image);
    } else if (existing && existing.image) {
      entry.image = existing.image;
    }

    if (existing) list[idx] = entry;
    else list.push(entry);
    writeRaw(data);
    return toClient(data);
  }

  function deleteLineup({ agent, map, id }) {
    const data = load();
    const list = locate(data, agent, map);
    const idx = list.findIndex((l) => l.id === id);
    if (idx < 0) throw new Error('Lineup não encontrado');
    removeImage(list[idx].image);
    list.splice(idx, 1);
    writeRaw(data);
    return toClient(data);
  }

  function setVerified({ agent, map, id, verified }) {
    const data = load();
    const list = locate(data, agent, map);
    const lu = list.find((l) => l.id === id);
    if (!lu) throw new Error('Lineup não encontrado');
    lu.verified = verified === true;
    writeRaw(data);
    return toClient(data);
  }

  function setInRotation({ map, inRotation }) {
    const data = load();
    const m = (data.maps || []).find((x) => x.id === map);
    if (!m) throw new Error('Mapa desconhecido');
    m.inRotation = inRotation === true;
    writeRaw(data);
    return toClient(data);
  }

  // Rotação automática: mapas das suas partidas recentes. Só mexe quando essa lista muda,
  // então o clique direito manual vale até a próxima mudança. Mapa novo entra na lista.
  function syncRotation(recentNames) {
    const names = [...new Set(recentNames.filter((n) => typeof n === 'string' && n))].sort();
    if (!names.length) return false;
    const data = load();
    if (JSON.stringify(data.rotationFrom || []) === JSON.stringify(names)) return false;
    data.maps = data.maps || [];
    for (const n of names) {
      if (!data.maps.some((m) => m.name.toLowerCase() === n.toLowerCase())) data.maps.push({ id: slug(n), name: n });
    }
    for (const m of data.maps) m.inRotation = names.some((n) => n.toLowerCase() === m.name.toLowerCase());
    data.rotationFrom = names;
    writeRaw(data);
    return true;
  }

  return { loadClient, saveLineup, deleteLineup, setVerified, setInRotation, syncRotation, isHttpUrl };
}

module.exports = { createStore, sanitize, isHttpUrl };
