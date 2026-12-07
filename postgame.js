// Pós-jogo: busca a última competitiva na HenrikDev API e compara você com o resto do lobby.
// O lobby (outros 9 jogadores) serve de referência do seu elo, já que o matchmaking junta ranks parecidos.

const fs = require('fs');
const path = require('path');

const API = 'https://api.henrikdev.xyz';
const TRADE_MS = 5000; // morte "trocada" = o assassino morreu até 5 s depois

async function api(key, path) {
  const res = await fetch(API + path, { headers: { Authorization: key }, signal: AbortSignal.timeout(15000) });
  let body = null;
  try { body = await res.json(); } catch { /* corpo vazio */ }
  if (!res.ok) {
    const msg = body && body.errors && body.errors[0] ? body.errors[0].message : `HTTP ${res.status}`;
    throw new Error(res.status === 429 ? 'Limite da API atingido, tente em 1 minuto' : msg);
  }
  return body.data;
}

function splitRiotId(riotId) {
  const i = String(riotId || '').lastIndexOf('#');
  if (i <= 0) throw new Error('Riot ID precisa ser Nome#TAG (abra as configurações no ⚙)');
  return [riotId.slice(0, i).trim(), riotId.slice(i + 1).trim()];
}

let regionCache = null; // { riotId, region }

// Últimas competitivas, mais recente primeiro (a API limita a 10 por chamada)
async function fetchMatches({ henrikKey, riotId }, size, start = 0) {
  if (!henrikKey) throw new Error('Falta a chave da API (abra as configurações no ⚙)');
  const [name, tag] = splitRiotId(riotId);
  const n = encodeURIComponent(name);
  const t = encodeURIComponent(tag);
  if (!regionCache || regionCache.riotId !== riotId) {
    regionCache = { riotId, region: (await api(henrikKey, `/valorant/v2/account/${n}/${t}`)).region };
  }
  const list = await api(henrikKey, `/valorant/v4/matches/${regionCache.region}/pc/${n}/${t}?mode=competitive&size=${size}&start=${start}`);
  if (!Array.isArray(list) || (!list.length && !start)) throw new Error('Nenhuma competitiva encontrada');
  return list;
}

const fetchLastMatch = async (cfg) => (await fetchMatches(cfg, 1))[0];

// ---------- RR (pontos de rank) ----------
// Últimas ~20 competitivas com o RR ganho/perdido. Só dados seus.
async function fetchRR({ henrikKey, riotId }) {
  if (!henrikKey) throw new Error('Falta a chave da API (abra as configurações no ⚙)');
  const [name, tag] = splitRiotId(riotId);
  const n = encodeURIComponent(name);
  const t = encodeURIComponent(tag);
  if (!regionCache || regionCache.riotId !== riotId) {
    regionCache = { riotId, region: (await api(henrikKey, `/valorant/v2/account/${n}/${t}`)).region };
  }
  const data = await api(henrikKey, `/valorant/v2/mmr-history/${regionCache.region}/pc/${n}/${t}`);
  return (data.history || []).filter((h) => h.match_id && h.date).map((h) => ({
    matchId: h.match_id, date: h.date, rr: h.rr, change: h.last_change, elo: h.elo,
    tierId: h.tier && h.tier.id, map: h.map && h.map.name
  }));
}

const MAX_RR = 500;
function mergeRR(old, list) {
  const byId = new Map((old || []).map((e) => [e.matchId, e]));
  for (const e of list || []) if (e && e.matchId) byId.set(e.matchId, e);
  return [...byId.values()].sort((a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0)).slice(0, MAX_RR);
}

// "Dia de jogatina": vira às 6 h da manhã, pra madrugada contar no dia anterior
const DAY_START_H = 6;
function playDay(iso) {
  const d = new Date(Date.parse(iso) - DAY_START_H * 3600 * 1000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const rankText = (e) => `${tierName(e.tierId) || 'Sem rank'} · ${e.rr} RR`;

// rr: mergeRR (mais recente primeiro); history: partidas guardadas (agente, vitória)
function rrSummary(rr, history, now = new Date()) {
  if (!rr || !rr.length) return null;
  const byMatch = new Map((history || []).map((e) => [e.id, e]));
  const games = rr.map((e) => {
    const m = byMatch.get(e.matchId);
    return { ...e, rank: rankText(e), agent: m ? m.mine.agent : null, won: m ? m.mine.won : e.change > 0 };
  });
  const days = new Map();
  for (const g of games) {
    const k = playDay(g.date);
    if (!days.has(k)) days.set(k, []);
    days.get(k).push(g);
  }
  const all = [...days.entries()].map(([key, list]) => ({
    key,
    games: list.length,
    wins: list.filter((g) => g.won).length,
    losses: list.filter((g) => !g.won).length,
    change: list.reduce((a, g) => a + (g.change || 0), 0),
    end: list[0].rank,
    matches: list.map((g) => ({ date: g.date, map: g.map, agent: g.agent, won: g.won, change: g.change, rank: g.rank }))
  }));
  const todayKey = playDay(now.toISOString());
  return {
    current: games[0].rank,
    today: all.find((d) => d.key === todayKey) || null,
    days: all.filter((d) => d.key !== todayKey).slice(0, 7),
    stored: rr.length,
    // gráfico: valor = elo (rank*100 + RR, sobe e desce contínuo), texto = RR
    series: games.slice(0, 30).reverse().map((g) => ({
      value: g.elo, text: String(g.rr), rank: g.rank, change: g.change, date: g.date, map: g.map, agent: g.agent, won: g.won
    }))
  };
}

// shortcut: lista fixa (valorant-api.com, dez/2026); agente novo fica sem função e cai na comparação por elo, até ser adicionado aqui
const ROLES = {
  Duelista: ['Jett', 'Phoenix', 'Reyna', 'Raze', 'Yoru', 'Neon', 'Iso', 'Waylay', 'Hush'],
  Iniciador: ['Sova', 'Breach', 'Skye', 'KAY/O', 'Fade', 'Gekko', 'Tejo'],
  Controlador: ['Brimstone', 'Viper', 'Omen', 'Astra', 'Harbor', 'Clove', 'Miks'],
  Sentinela: ['Killjoy', 'Cypher', 'Sage', 'Chamber', 'Deadlock', 'Vyse', 'Veto']
};
const ROLE_OF = Object.fromEntries(Object.entries(ROLES).flatMap(([r, as]) => as.map((a) => [a, r])));
const ROLE_PLURAL = { Duelista: 'duelistas', Iniciador: 'iniciadores', Controlador: 'controladores', Sentinela: 'sentinelas' };

// id do tier do Valorant: 3 = Ferro 1 ... 26 = Imortal 3, 27 = Radiante
const DIVS = ['Ferro', 'Bronze', 'Prata', 'Ouro', 'Platina', 'Diamante', 'Ascendente', 'Imortal'];
function tierName(id) {
  if (id >= 27) return 'Radiante';
  if (id < 3) return null;
  return `${DIVS[Math.floor((id - 3) / 3)]} ${((id - 3) % 3) + 1}`;
}

const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

// ---------- economia ----------
// Tipo de compra pelo valor do equipamento no início do round
const ECO_MAX = 1500; // abaixo: eco (pistola + escudo leve)
const FULL_MIN = 3300; // a partir daqui: compra completa (rifle + escudo)
const buyType = (v) => (v < ECO_MAX ? 'eco' : v < FULL_MIN ? 'half' : 'full');
const PISTOL_ROUNDS = new Set([0, 12]); // primeiro round de cada metade
const BUYS = ['eco', 'half', 'full'];

// tipo do time = o que a maioria comprou (empate: pela média de valor)
function teamBuy(entries) {
  const count = { eco: 0, half: 0, full: 0 };
  for (const e of entries) count[buyType(e.economy.loadout_value)]++;
  const top = Math.max(...Object.values(count));
  const tied = BUYS.filter((b) => count[b] === top);
  return tied.length === 1 ? tied[0] : buyType(avg(entries.map((e) => e.economy.loadout_value)));
}

// Contagens de economia por jogador, somadas na partida (guardadas no histórico)
function econStats(match, out) {
  for (const st of out.values()) {
    for (const b of BUYS) { st[`r_${b}`] = 0; st[`k_${b}`] = 0; st[`d_${b}`] = 0; }
    Object.assign(st, { desync: 0, buyRounds: 0, pistolN: 0, pistolW: 0, antiN: 0, antiW: 0, forceN: 0, forceW: 0, weapons: {} });
  }
  match.rounds.forEach((round, r) => {
    const stats = (round.stats || []).filter((x) => x.economy && out.has(x.player.puuid));
    const byTeam = new Map();
    for (const x of stats) {
      const team = out.get(x.player.puuid).team;
      if (!byTeam.has(team)) byTeam.set(team, []);
      byTeam.get(team).push(x);
    }
    const teamType = new Map([...byTeam].map(([t, list]) => [t, teamBuy(list)]));
    for (const x of stats) {
      const st = out.get(x.player.puuid);
      const won = round.winning_team === st.team;
      if (PISTOL_ROUNDS.has(r)) {
        st.pistolN++; if (won) st.pistolW++;
        continue;
      }
      const mine = buyType(x.economy.loadout_value);
      const team = teamType.get(st.team);
      const enemy = [...teamType].find(([t]) => t !== st.team);
      const enemyType = enemy ? enemy[1] : null;
      const kills = (x.stats && x.stats.kills) || 0;
      st.buyRounds++;
      st[`r_${mine}`]++;
      st[`k_${mine}`] += kills;
      st[`d_${mine}`] += (x.damage_events || []).reduce((a, d) => a + (d.damage || 0), 0);
      if (mine !== team) st.desync++;
      // anti-eco: seu time completo contra eco deles (devia ganhar quase sempre)
      if (team === 'full' && enemyType === 'eco') { st.antiN++; if (won) st.antiW++; }
      // force: seu time em meia compra contra compra completa deles
      if (team === 'half' && enemyType === 'full') { st.forceN++; if (won) st.forceW++; }
      const w = x.economy.weapon && x.economy.weapon.name;
      if (w) {
        if (!st.weapons[w]) st.weapons[w] = [0, 0];
        st.weapons[w][0]++;
        st.weapons[w][1] += kills;
      }
    }
  });
}

// Stats por jogador a partir do JSON v4 da partida
function playerStats(match) {
  const rounds = match.rounds.length || 1;
  const kills = [...match.kills].sort((a, b) => a.time_in_match_in_ms - b.time_in_match_in_ms);
  const byRound = new Map();
  for (const k of kills) {
    if (!byRound.has(k.round)) byRound.set(k.round, []);
    byRound.get(k.round).push(k);
  }

  const out = new Map();
  for (const p of match.players) {
    const s = p.stats;
    const shots = s.headshots + s.bodyshots + s.legshots;
    const c = p.ability_casts || {};
    out.set(p.puuid, {
      puuid: p.puuid,
      name: `${p.name}#${p.tag}`,
      team: p.team_id,
      agent: p.agent && p.agent.name,
      role: ROLE_OF[p.agent && p.agent.name] || null,
      tier: p.tier || { id: 0, name: 'Sem rank' },
      ast: s.assists,
      acs: s.score / rounds,
      kd: s.kills / Math.max(1, s.deaths),
      kills: s.kills, deaths: s.deaths, assists: s.assists,
      adr: s.damage.dealt / rounds,
      dtr: s.damage.received / rounds,
      hs: shots ? (100 * s.headshots) / shots : 0,
      util: ((c.grenade || 0) + (c.ability1 || 0) + (c.ability2 || 0)) / rounds,
      fk: 0, fd: 0, kastRounds: 0, deathsTraded: 0,
      rounds, trades: 0, mk2: 0, mk3: 0, mk4: 0, mk5: 0,
      // clutch = último vivo do time contra 1+ inimigos; 1v1 separado, 1v2+ juntos
      cl1Att: 0, cl1Won: 0, clnAtt: 0, clnWon: 0
    });
  }

  const teams = [...new Set(match.players.map((p) => p.team_id))];
  const winnerOf = (r) => match.rounds[r] && match.rounds[r].winning_team;
  for (const [r, list] of byRound) {
    const alive = new Set(match.players.map((p) => p.puuid));
    const aliveIn = (team) => [...alive].filter((id) => out.get(id) && out.get(id).team === team).length;
    const roundKills = new Map();
    const clutchers = new Map(); // time -> último vivo e quantos inimigos tinha na hora
    for (let i = 0; i < list.length; i++) {
      const k = list[i];
      const killer = out.get(k.killer.puuid);
      const victim = out.get(k.victim.puuid);
      alive.delete(k.victim.puuid);
      if (killer && victim && killer.team !== victim.team) {
        roundKills.set(killer.puuid, (roundKills.get(killer.puuid) || 0) + 1);
        // trade: matou quem tinha matado um aliado seu nos últimos 5 s
        const avenged = list.slice(0, i).some((j) =>
          j.killer.puuid === k.victim.puuid &&
          out.get(j.victim.puuid) && out.get(j.victim.puuid).team === killer.team &&
          k.time_in_match_in_ms - j.time_in_match_in_ms <= TRADE_MS);
        if (avenged) killer.trades++;
      }
      // quando um time fica com 1 vivo, esse jogador está em clutch contra os inimigos vivos
      if (victim && !clutchers.has(victim.team) && aliveIn(victim.team) === 1) {
        const lastId = [...alive].find((id) => out.get(id) && out.get(id).team === victim.team);
        const enemies = aliveIn(teams.find((t) => t !== victim.team));
        if (lastId && enemies >= 1) clutchers.set(victim.team, { st: out.get(lastId), enemies });
      }
    }
    for (const c of clutchers.values()) {
      const won = winnerOf(r) === c.st.team;
      if (c.enemies === 1) { c.st.cl1Att++; if (won) c.st.cl1Won++; }
      else { c.st.clnAtt++; if (won) c.st.clnWon++; }
    }
    for (const [id, n] of roundKills) if (n >= 2) out.get(id)[`mk${Math.min(n, 5)}`]++;
  }

  for (const [, list] of byRound) {
    const first = list[0];
    if (out.has(first.killer.puuid)) out.get(first.killer.puuid).fk++;
    if (out.has(first.victim.puuid)) out.get(first.victim.puuid).fd++;
  }

  for (let r = 0; r < match.rounds.length; r++) {
    const list = byRound.get(r) || [];
    for (const st of out.values()) {
      const kill = list.some((k) => k.killer.puuid === st.puuid);
      const assist = list.some((k) => (k.assistants || []).some((a) => a.puuid === st.puuid));
      const death = list.find((k) => k.victim.puuid === st.puuid);
      const traded = death && list.some((k) =>
        k.victim.puuid === death.killer.puuid &&
        k.time_in_match_in_ms >= death.time_in_match_in_ms &&
        k.time_in_match_in_ms - death.time_in_match_in_ms <= TRADE_MS);
      if (traded) st.deathsTraded++;
      if (kill || assist || !death || traded) st.kastRounds++;
    }
  }

  econStats(match, out);

  for (const st of out.values()) {
    st.kast = (100 * st.kastRounds) / rounds;
    st.fdr = st.fd / rounds;
    st.fkr = st.fk / rounds;
    st.untraded = st.deaths ? (100 * (st.deaths - st.deathsTraded)) / st.deaths : 0;
  }
  return out;
}

// [chave, rótulo, casas decimais, maior é melhor?]
const METRICS = [
  ['acs', 'ACS', 0, true],
  ['kd', 'K/D', 2, true],
  ['adr', 'ADR', 0, true],
  ['hs', 'HS%', 0, true],
  ['kast', 'KAST%', 0, true],
  ['fk', 'First kills', 1, true],
  ['fd', 'First deaths', 1, false],
  ['ast', 'Assistências', 1, true],
  ['untraded', 'Mortes sem troca %', 0, false],
  ['util', 'Habilidades/round', 1, true]
];

// Regras de dica. Quando aparecem: ver TIP_MIN_SD em compare().
// ref = quem serve de comparação (ex.: "iniciadores do seu elo"). roles = só vale pra essas funções.
const RULES = [
  { key: 'hs', tip: (m, l, ref) =>
    `Mira: HS% de ${m.toFixed(0)}% contra ${l.toFixed(0)}% de ${ref}. Deixe a mira na altura da cabeça enquanto anda e corte o spray longo (rajadas de 2-3 balas).` },
  { key: 'fk', roles: ['Duelista'], tip: (m, l, ref) =>
    `Como duelista, você abre pouco o round: ${m.toFixed(1)} first kills por partida contra ${l.toFixed(1)} de ${ref}. Entre primeiro usando sua habilidade de entrada e peça flash/drone do iniciador.` },
  { key: 'fd', tip: (m, l, ref) =>
    `Você morre primeiro no round mais que a média (${m.toFixed(1)} por partida, contra ${l.toFixed(1)} de ${ref}). Evite peek seco sem informação ou habilidade, e não fique sozinho longe do time no início do round.` },
  { key: 'ast', roles: ['Iniciador', 'Controlador'], tip: (m, l, ref) =>
    `Poucas assistências: ${m.toFixed(1)} por partida contra ${l.toFixed(1)} de ${ref}. Sua habilidade tem que virar abate do time: solte flash, drone ou smoke junto com a entrada do aliado, não sozinho.` },
  { key: 'untraded', tip: (m, l, ref) =>
    `${m.toFixed(0)}% das suas mortes não foram trocadas (${l.toFixed(0)}% em ${ref}). Você está morrendo longe dos aliados: jogue perto de alguém que consiga trocar.` },
  { key: 'kast', tip: (m, l, ref) =>
    `KAST de ${m.toFixed(0)}% (${l.toFixed(0)}% em ${ref}). Em muitos rounds você não abateu, não deu assistência, não sobreviveu e não foi trocado. Às vezes segurar a vida e jogar o pós-plant vale mais que buscar o abate.` },
  { key: 'dtr', tip: (m, l, ref) =>
    `Você toma ${m.toFixed(0)} de dano por round (${l.toFixed(0)} em ${ref}). Está se expondo demais: peek curto, troque de ângulo depois de atirar.` },
  { key: 'util', tip: (m, l, ref) =>
    `Usa ${m.toFixed(1)} habilidades por round (${l.toFixed(1)} em ${ref}). Habilidade parada não ajuda: use pra tirar informação ou limpar canto antes de entrar.` },
  { key: 'adr', tip: (m, l, ref) =>
    `ADR de ${m.toFixed(0)} (${l.toFixed(0)} em ${ref}): você causa pouco dano por round. Procure duelos com vantagem (com habilidade, trocando com aliado) em vez de esperar o round acontecer.` }
];
const WORSE_IF_HIGHER = new Set(['fd', 'untraded', 'dtr']);
const KEYS = ['acs', 'kd', 'adr', 'hs', 'kast', 'fk', 'fd', 'ast', 'untraded', 'util', 'dtr'];

function findMe(match, riotId) {
  const [name, tag] = splitRiotId(riotId);
  return match.players.find((p) =>
    p.name.toLowerCase() === name.toLowerCase() && p.tag.toLowerCase() === tag.toLowerCase());
}

const meanOf = (list) => Object.fromEntries(KEYS.map((k) => [k, avg(list.map((s) => s[k]))]));

const ELO_RANGE = 2; // até 2 divisões acima ou abaixo (ex.: Platina 3 = Platina 1 a Diamante 2)
const MIN_SAMPLES = 8;

// Com quem comparar: mesma função + elo; se tiver pouca gente, afrouxa um critério por vez.
function baselineFor(role, tierId, pool) {
  const nearElo = (s) => tierId > 2 && Math.abs(s.tier.id - tierId) <= ELO_RANGE;
  const plural = ROLE_PLURAL[role];
  const tries = [
    plural && { label: `${plural} do seu elo`, samples: pool.filter((s) => s.role === role && nearElo(s)) },
    plural && { label: `${plural} dos seus lobbies`, samples: pool.filter((s) => s.role === role) },
    { label: 'jogadores do seu elo', samples: pool.filter(nearElo) }
  ].filter(Boolean);
  return tries.find((t) => t.samples.length >= MIN_SAMPLES) || { label: 'jogadores dos seus lobbies', samples: pool };
}

// Dica aparece quando você está pior que a referência em pelo menos X desvios-padrão dos
// jogadores comparados. Medir em desvio-padrão deixa as métricas na mesma escala: HS% varia
// muito de jogador pra jogador (12 pontos), mortes sem troca quase nada (9 pontos), então
// "10% abaixo" significa coisas bem diferentes em cada uma.
// Média de várias partidas oscila pouco: 0.35 já é diferença real. Uma partida só oscila
// muito: só avisa com 0.6.
const TIP_MIN_SD = { overview: 0.35, match: 0.6 };
const sdOf = (xs) => {
  const m = avg(xs);
  return Math.sqrt(avg(xs.map((x) => (x - m) ** 2)));
};

// mine/ref: médias; pool: amostras pra calcular o "melhor que X%" e o desvio-padrão;
// role: libera dicas específicas; minSd: ver TIP_MIN_SD
function compare(mine, ref, pool, refLabel, role, minSd = TIP_MIN_SD.overview) {
  const rows = METRICS.map(([key, label, dec, higherBetter]) => {
    const diff = mine[key] - ref[key];
    const better = Math.abs(diff) < 1e-9 ? 0 : (diff > 0) === higherBetter ? 1 : -1;
    const beaten = pool.filter((s) => (higherBetter ? s[key] < mine[key] : s[key] > mine[key])).length;
    const pct = pool.length ? Math.round((100 * beaten) / pool.length) : null;
    return { key, label, me: +mine[key].toFixed(dec), ref: +ref[key].toFixed(dec), pct, better };
  });

  // pouca gente pra comparar: o desvio-padrão não é confiável, sem dicas
  const tips = pool.length < MIN_SAMPLES ? [] : RULES.filter((r) => !r.roles || r.roles.includes(role)).map((r) => {
    const m = mine[r.key];
    const l = ref[r.key];
    const sd = Math.max(sdOf(pool.map((s) => s[r.key])), 1e-6);
    const gap = (WORSE_IF_HIGHER.has(r.key) ? m - l : l - m) / sd;
    return { r, m, l, gap };
  })
    .filter((g) => g.gap >= minSd)
    .sort((a, b) => b.gap - a.gap)
    .slice(0, 3)
    .map((g) => g.r.tip(g.m, g.l, refLabel));

  const strengths = rows
    .filter((r) => r.better > 0 && r.pct >= 70)
    .sort((a, b) => b.pct - a.pct)
    .slice(0, 2)
    .map((r) => `${r.label}: ${r.me} (melhor que ${r.pct}% de ${refLabel})`);

  return { rows, tips, strengths };
}

// Junta suas partidas e os outros jogadores delas
function collect(matches, riotId) {
  const mine = [];
  const others = [];
  for (const match of matches) {
    const me = findMe(match, riotId);
    if (!me) continue;
    const stats = playerStats(match);
    const t = match.teams.find((x) => x.team_id === me.team_id);
    mine.push({ ...stats.get(me.puuid), won: !!(t && t.won), match, me, stats });
    others.push(...[...stats.values()].filter((s) => s.puuid !== me.puuid));
  }
  if (!mine.length) throw new Error('Você não está nessas partidas (confira o riotId)');
  const myTierId = (mine.find((s) => s.tier.id > 2) || { tier: { id: 0 } }).tier.id; // mais recente primeiro
  return { mine, others, myTierId };
}

// ---------- histórico (a base de comparação cresce a cada partida) ----------
// Dos outros jogadores guarda só função, agente, rank e números: sem nome nem ID.
// contagens brutas pra duelos/clutch (somadas entre partidas, não tiradas média)
const DUEL_FIELDS = ['rounds', 'trades', 'mk2', 'mk3', 'mk4', 'mk5', 'cl1Att', 'cl1Won', 'clnAtt', 'clnWon',
  'r_eco', 'r_half', 'r_full', 'k_eco', 'k_half', 'k_full', 'd_eco', 'd_half', 'd_full',
  'desync', 'buyRounds', 'pistolN', 'pistolW', 'antiN', 'antiW', 'forceN', 'forceW'];
const slim = (s) => ({
  role: s.role, agent: s.agent, tier: { id: s.tier.id },
  kills: s.kills, deaths: s.deaths, assists: s.assists,
  ...Object.fromEntries(KEYS.map((k) => [k, +s[k].toFixed(3)])),
  ...Object.fromEntries(DUEL_FIELDS.map((k) => [k, s[k]]))
});

function summarize(match, riotId) {
  const me = findMe(match, riotId);
  if (!me) return null;
  const stats = playerStats(match);
  const t = match.teams.find((x) => x.team_id === me.team_id);
  return {
    id: match.metadata.match_id,
    map: match.metadata.map && match.metadata.map.name,
    mapId: match.metadata.map && match.metadata.map.id,
    startedAt: match.metadata.started_at,
    // armas: só as suas, [rounds com a arma, abates]
    mine: { ...slim(stats.get(me.puuid)), won: !!(t && t.won), weapons: stats.get(me.puuid).weapons },
    others: [...stats.values()].filter((s) => s.puuid !== me.puuid).map(slim),
    deaths: myDeaths(match, me),
    sides: mySides(match, me)
  };
}

// Rounds do seu time por lado. Pós-plant: você atacava e a spike foi plantada.
// Retake: você defendia e a spike foi plantada.
function mySides(match, me) {
  const out = { atkN: 0, atkW: 0, defN: 0, defW: 0, postN: 0, postW: 0, retN: 0, retW: 0 };
  for (const r of match.rounds || []) {
    if (!r.winning_team || !r.winning_team_role) continue;
    const won = r.winning_team === me.team_id;
    const atk = (r.winning_team_role === 'Attacker') === won;
    if (atk) { out.atkN++; if (won) out.atkW++; } else { out.defN++; if (won) out.defW++; }
    if (r.plant) {
      if (atk) { out.postN++; if (won) out.postW++; } else { out.retN++; if (won) out.retW++; }
    }
  }
  return out;
}

// Ataque x defesa por mapa, pós-plant e retake. Referência dos dois últimos: todos os rounds
// com plant das suas partidas (os dois times), o "normal" do seu nível.
const SIDE_MIN_ROUNDS = 12;
const pct = (w, n) => (n ? Math.round((100 * w) / n) : null);
function sides(history) {
  const withSides = history.filter((e) => e.sides);
  if (!withSides.length) return null;
  const add = (a, b) => { for (const k of Object.keys(b)) a[k] = (a[k] || 0) + b[k]; return a; };
  const byMap = new Map();
  const total = {};
  for (const e of withSides) {
    if (!byMap.has(e.map)) byMap.set(e.map, { games: 0 });
    const m = byMap.get(e.map);
    m.games++;
    add(m, e.sides);
    add(total, e.sides);
  }
  // rounds com plant (os dois times): atacante ganhou = seus pós-plant ganhos + retakes que você perdeu
  const plants = total.postN + total.retN;
  const lobbyPost = plants ? pct(total.postW + (total.retN - total.retW), plants) : null;
  const row = (name, m) => ({
    name, games: m.games, atk: pct(m.atkW, m.atkN), atkN: m.atkN, def: pct(m.defW, m.defN), defN: m.defN,
    post: pct(m.postW, m.postN), postN: m.postN, ret: pct(m.retW, m.retN), retN: m.retN
  });
  const rows = [...byMap.entries()].map(([name, m]) => row(name, m)).sort((a, b) => b.games - a.games);
  const tips = [];
  for (const r of rows) {
    if (r.atkN < SIDE_MIN_ROUNDS || r.defN < SIDE_MIN_ROUNDS) continue;
    const [weak, wv, sv] = r.atk < r.def ? ['ataque', r.atk, r.def] : ['defesa', r.def, r.atk];
    if (wv < 45 && sv - wv >= 15) {
      tips.push(`Em ${r.name} você ganha só ${wv}% dos rounds de ${weak} (e ${sv}% no outro lado). ${weak === 'ataque'
        ? 'Combine a execução com o time: entrem juntos no mesmo site com as habilidades, em vez de um de cada vez.'
        : 'Reveja seu setup de defesa nesse mapa: posição que não morre sozinha no início e rotação mais cedo quando o site cai.'}`);
    }
  }
  const all = row('Todos os mapas', { ...total, games: withSides.length });
  if (lobbyPost !== null && all.postN >= 10 && all.post <= lobbyPost - 10) {
    tips.push(`Depois de plantar, seu time ganha ${all.post}% dos rounds (nos seus lobbies, ${lobbyPost}%). No pós-plant, segure ângulos que vejam a spike de longe e jogue o tempo: quem precisa ir até a spike é a defesa.`);
  }
  if (lobbyPost !== null && all.retN >= 10 && all.ret <= 100 - lobbyPost - 10) {
    tips.push(`Quando plantam no seu site, seu time recupera ${all.ret}% dos rounds (nos seus lobbies, ${100 - lobbyPost}%). Espere o time pra entrar junto no retake e use habilidade pra limpar os ângulos do pós-plant.`);
  }
  return { games: withSides.length, rows, all, lobbyPost, lobbyRet: lobbyPost === null ? null : 100 - lobbyPost, tips: tips.slice(0, 3) };
}

// Com qual agente você rende melhor em cada mapa (só agentes com 2+ partidas no mapa)
function agentByMap(history) {
  const byMap = new Map();
  for (const e of history) {
    const key = `${e.map}|${e.mine.agent}`;
    if (!byMap.has(key)) byMap.set(key, { map: e.map, agent: e.mine.agent, games: 0, wins: 0, acs: 0 });
    const a = byMap.get(key);
    a.games++;
    if (e.mine.won) a.wins++;
    a.acs += e.mine.acs;
  }
  const maps = new Map();
  for (const a of byMap.values()) {
    if (a.games < 2) continue;
    const r = { agent: a.agent, games: a.games, winRate: pct(a.wins, a.games), acs: Math.round(a.acs / a.games) };
    if (!maps.has(a.map)) maps.set(a.map, []);
    maps.get(a.map).push(r);
  }
  return [...maps.entries()].map(([map, list]) => {
    list.sort((x, y) => y.winRate - x.winRate || y.acs - x.acs);
    return { map, best: list[0], others: list.slice(1) };
  }).sort((a, b) => a.map.localeCompare(b.map));
}

// Suas mortes: onde morreu (coordenadas do jogo), de onde veio o tiro, lado e tempo no round
function myDeaths(match, me) {
  // lado em cada round: o vencedor diz se era atacante ou defensor
  const sideOf = (r) => {
    const round = match.rounds[r];
    if (!round || !round.winning_team_role) return null;
    const winnerAtk = round.winning_team_role === 'Attacker';
    return (round.winning_team === me.team_id) === winnerAtk ? 'ataque' : 'defesa';
  };
  return match.kills
    .filter((k) => k.victim.puuid === me.puuid && k.location)
    .map((k) => {
      const killer = (k.player_locations || []).find((p) => p.player.puuid === k.killer.puuid);
      return {
        x: k.location.x, y: k.location.y,
        kx: killer ? killer.location.x : null, ky: killer ? killer.location.y : null,
        side: sideOf(k.round),
        t: Math.round(k.time_in_round_in_ms / 1000),
        weapon: k.weapon && k.weapon.name
      };
    });
}

const MAX_HISTORY = 500;
const HISTORY_VERSION = 5; // 3: mapId + mortes; 4: duelos e clutch; 5: economia

// junta sem repetir partida, mais recente primeiro
function mergeHistory(history, entries) {
  const byId = new Map(history.map((e) => [e.id, e]));
  for (const e of entries) if (e) byId.set(e.id, e);
  return [...byId.values()]
    .sort((a, b) => (Date.parse(b.startedAt) || 0) - (Date.parse(a.startedAt) || 0))
    .slice(0, MAX_HISTORY);
}

function loadHistory(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    // versão antiga (sem mapa): recomeça e o app busca as partidas de novo
    return data.version === HISTORY_VERSION && Array.isArray(data.matches) ? data.matches : [];
  } catch {
    return []; // primeira vez ou arquivo corrompido: recomeça a base
  }
}

function saveHistory(file, history) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify({ version: HISTORY_VERSION, matches: history }) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

// Geral: sua média nas últimas `recent` partidas contra jogadores da mesma função e elo
// de TODAS as partidas guardadas
function overview(history, recent = 10) {
  if (!history.length) throw new Error('Nenhuma partida guardada ainda');
  const mine = history.slice(0, recent).map((e) => e.mine);
  const others = history.flatMap((e) => e.others);
  const myTierId = (mine.find((s) => s.tier.id > 2) || { tier: { id: 0 } }).tier.id;

  const byRole = new Map();
  for (const s of mine) {
    const key = s.role || '?';
    if (!byRole.has(key)) byRole.set(key, { role: s.role, games: [], base: baselineFor(s.role, myTierId, others) });
    byRole.get(key).games.push(s);
  }
  const groups = [...byRole.values()].sort((a, b) => b.games.length - a.games.length);
  const mainRole = groups[0].role;

  // referência ponderada: cada partida sua vale a média de quem joga a mesma função
  const roleMean = new Map(groups.map((g) => [g.role || '?', meanOf(g.base.samples)]));
  const ref = Object.fromEntries(KEYS.map((k) => [k, avg(mine.map((s) => roleMean.get(s.role || '?')[k]))]));
  const pool = groups.flatMap((g) => g.base.samples);
  const refLabel = groups.length === 1 ? groups[0].base.label : 'jogadores da mesma função e elo';
  const wins = mine.filter((s) => s.won).length;

  return {
    matches: mine.length,
    stored: history.length,
    wins,
    losses: mine.length - wins,
    myTier: tierName(myTierId) || 'Sem rank',
    eloRange: myTierId > 2 ? `${tierName(Math.max(3, myTierId - ELO_RANGE))} a ${tierName(Math.min(27, myTierId + ELO_RANGE))}` : null,
    mainRole,
    roles: groups.map((g) => ({
      role: g.role || 'Outro',
      games: g.games.length,
      agents: [...new Set(g.games.map((s) => s.agent))],
      vs: g.base.label,
      samples: g.base.samples.length
    })),
    ...compare(meanOf(mine), ref, pool, refLabel, mainRole),
    nextElo: nextElo(mine.filter((s) => s.role === mainRole), mainRole, myTierId, others),
    // usado pela "última partida"
    _baselines: { others, myTierId }
  };
}

// ---------- o que o próximo elo faz diferente ----------
// Seu elo = sua divisão (ex.: Platina 1-3); próximo = a divisão de cima (Diamante 1-3), sem sobreposição.
const divTiers = (d) => (d >= 8 ? [27] : [3 * d + 3, 3 * d + 4, 3 * d + 5]);
const NEXT_MIN_GAP = 0.05; // diferença relativa mínima pra virar "foco"

function nextElo(mine, role, myTierId, others) {
  if (!mine.length || myTierId < 3) return { missing: 'Sem rank: não dá pra saber qual é o próximo elo.' };
  if (myTierId >= 27) return { missing: 'Você já está no Radiante.' };
  const div = Math.floor((myTierId - 3) / 3);
  const cur = divTiers(div);
  const nxt = divTiers(div + 1);
  const nextName = DIVS[div + 1] || 'Radiante';
  const inTiers = (ts) => (s) => ts.includes(s.tier.id);
  const plural = ROLE_PLURAL[role];
  let curS = others.filter((s) => s.role === role && inTiers(cur)(s));
  let nextS = others.filter((s) => s.role === role && inTiers(nxt)(s));
  let who = plural;
  if (!plural || nextS.length < MIN_SAMPLES || curS.length < MIN_SAMPLES) {
    // poucos da sua função: compara todas as funções (os dois lados igual, pra ser justo)
    curS = others.filter(inTiers(cur));
    nextS = others.filter(inTiers(nxt));
    who = 'jogadores';
  }
  if (nextS.length < MIN_SAMPLES) {
    return { missing: `Ainda poucos jogadores de ${nextName} nas suas partidas (${nextS.length}). A base cresce a cada partida.` };
  }
  const me = meanOf(mine);
  const c = meanOf(curS);
  const n = meanOf(nextS);
  const rows = METRICS.map(([key, label, dec, higherBetter]) => {
    const sign = higherBetter ? 1 : -1;
    const base = Math.max(Math.abs(n[key]), 0.5);
    return {
      key, label, higherBetter,
      me: +me[key].toFixed(dec), cur: +c[key].toFixed(dec), next: +n[key].toFixed(dec),
      gap: (sign * (n[key] - me[key])) / base // > 0: você está abaixo do próximo elo
    };
  });
  const fmt = (r, v) => `${v}${['hs', 'kast', 'untraded'].includes(r.key) ? '%' : ''}`;
  const focus = rows.filter((r) => r.gap >= NEXT_MIN_GAP)
    .sort((a, b) => b.gap - a.gap).slice(0, 3)
    .map((r) => `${r.label}: você ${fmt(r, r.me)}, ${who} de ${nextName} ${fmt(r, r.next)} (no seu elo, ${fmt(r, r.cur)}).`);
  const ready = rows.filter((r) => r.gap <= 0).map((r) => r.label);
  return {
    label: `${who} de ${nextName}`, curLabel: `${who} de ${DIVS[div]}`, nextName,
    samples: nextS.length, games: mine.length, rows, focus, ready
  };
}

// ---------- evolução ----------
const TREND_KEYS = [['acs', 'ACS', 0], ['hs', 'HS%', 0], ['kast', 'KAST%', 0], ['kd', 'K/D', 2], ['adr', 'ADR', 0], ['fd', 'First deaths', 1]];
const RECENT = 5;

// Série das últimas `n` partidas (mais antiga -> mais nova), com a média da sua função/elo como referência,
// e comparação das últimas 5 contra as anteriores
function trends(history, n = 20) {
  const list = history.slice(0, n).reverse();
  if (!list.length) return { games: 0, series: [] };
  const others = history.flatMap((e) => e.others);
  const myTierId = (history.map((e) => e.mine).find((s) => s.tier.id > 2) || { tier: { id: 0 } }).tier.id;
  const refByRole = new Map();
  const refFor = (role) => {
    const k = role || '?';
    if (!refByRole.has(k)) refByRole.set(k, meanOf(baselineFor(role, myTierId, others).samples));
    return refByRole.get(k);
  };

  const series = TREND_KEYS.map(([key, label, dec]) => {
    const [, , , higherBetter] = METRICS.find((m) => m[0] === key);
    const points = list.map((e) => ({
      date: e.startedAt, map: e.map || '?', agent: e.mine.agent, won: e.mine.won,
      value: +e.mine[key].toFixed(dec), ref: +refFor(e.mine.role)[key].toFixed(dec)
    }));
    const recent = points.slice(-RECENT);
    const before = points.slice(0, -RECENT);
    const recentAvg = avg(recent.map((p) => p.value));
    const beforeAvg = before.length ? avg(before.map((p) => p.value)) : null;
    const delta = beforeAvg === null ? 0 : recentAvg - beforeAvg;
    // muda menos de 10% = estável (5 partidas oscilam muito)
    const moved = beforeAvg !== null && Math.abs(delta) > 0.1 * Math.max(Math.abs(beforeAvg), 0.5);
    return {
      key, label, higherBetter, points,
      recentAvg: +recentAvg.toFixed(dec),
      beforeAvg: beforeAvg === null ? null : +beforeAvg.toFixed(dec),
      direction: !moved ? 0 : (delta > 0) === higherBetter ? 1 : -1
    };
  });
  return { games: list.length, recent: Math.min(RECENT, list.length), series };
}

// ---------- por mapa e por agente ----------
function breakdown(history, field) {
  const groups = new Map();
  for (const e of history) {
    const name = field === 'map' ? e.map : e.mine.agent;
    if (!name) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(e.mine);
  }
  return [...groups.entries()].map(([name, games]) => ({
    name,
    games: games.length,
    winRate: Math.round((100 * games.filter((g) => g.won).length) / games.length),
    acs: Math.round(avg(games.map((g) => g.acs))),
    kd: +avg(games.map((g) => g.kd)).toFixed(2),
    hs: Math.round(avg(games.map((g) => g.hs))),
    kast: Math.round(avg(games.map((g) => g.kast)))
  })).sort((a, b) => b.games - a.games || b.winRate - a.winRate);
}

// Melhor e pior (só com 3+ partidas, pra não tirar conclusão de 1 jogo)
function highlights(rows, min = 3) {
  const ok = rows.filter((r) => r.games >= min);
  if (ok.length < 2) return null;
  const byWin = [...ok].sort((a, b) => b.winRate - a.winRate || b.acs - a.acs);
  return { best: byWin[0], worst: byWin[byWin.length - 1], min };
}

// ---------- duelos e clutch ----------
const sum = (list, k) => list.reduce((a, s) => a + (s[k] || 0), 0);
const ratio = (a, b) => (b ? (100 * a) / b : null);

// Soma as contagens (taxas por partida isolada oscilam demais com poucos rounds)
function pooled(list) {
  const games = list.length || 1;
  const rounds = sum(list, 'rounds') || 1;
  const fk = sum(list, 'fk');
  const fd = sum(list, 'fd');
  return {
    openWin: ratio(fk, fk + fd), openAtt: fk + fd,
    openInv: ratio(fk + fd, rounds),
    trades: sum(list, 'trades') / games,
    cl1: ratio(sum(list, 'cl1Won'), sum(list, 'cl1Att')), cl1Att: sum(list, 'cl1Att'), cl1Won: sum(list, 'cl1Won'),
    cln: ratio(sum(list, 'clnWon'), sum(list, 'clnAtt')), clnAtt: sum(list, 'clnAtt'), clnWon: sum(list, 'clnWon'),
    mk2: sum(list, 'mk2') / games, mk3: sum(list, 'mk3') / games,
    mk4: sum(list, 'mk4') / games, mk5: sum(list, 'mk5') / games
  };
}

// Seus duelos em TODAS as partidas guardadas (clutch é raro, precisa de amostra)
// contra jogadores da mesma função e elo, ponderado por quanto você jogou cada função
function duels(history) {
  const mine = history.map((e) => e.mine).filter((s) => s.rounds);
  if (!mine.length) return null;
  const others = history.flatMap((e) => e.others).filter((s) => s.rounds);
  const myTierId = (mine.find((s) => s.tier.id > 2) || { tier: { id: 0 } }).tier.id;

  const byRole = new Map();
  for (const s of mine) {
    const k = s.role || '?';
    if (!byRole.has(k)) byRole.set(k, { role: s.role, n: 0, ref: pooled(baselineFor(s.role, myTierId, others).samples) });
    byRole.get(k).n++;
  }
  const groups = [...byRole.values()].sort((a, b) => b.n - a.n);
  const weighted = (key) => {
    const gs = groups.filter((g) => g.ref[key] !== null);
    const w = gs.reduce((a, g) => a + g.n, 0);
    return w ? gs.reduce((a, g) => a + g.ref[key] * g.n, 0) / w : null;
  };
  const me = pooled(mine);
  const ref = Object.fromEntries(['openWin', 'openInv', 'trades', 'cl1', 'cln', 'mk2', 'mk3', 'mk4', 'mk5'].map((k) => [k, weighted(k)]));
  const mainRole = groups[0].role;

  const fmt = (v, d = 0) => (v === null ? '—' : +v.toFixed(d));
  const row = (label, key, d, higherBetter, detail) => {
    const better = me[key] === null || ref[key] === null || Math.abs(me[key] - ref[key]) < 1e-9 ? 0
      : (me[key] > ref[key]) === higherBetter ? 1 : -1;
    return { label, me: fmt(me[key], d), ref: fmt(ref[key], d), better, detail };
  };
  const rows = [
    row('Aberturas vencidas %', 'openWin', 0, true, `${sum(mine, 'fk')} de ${me.openAtt}`),
    row('Rounds com abertura %', 'openInv', 0, null),
    row('Trade kills/partida', 'trades', 1, true),
    row('Clutch 1v1 vencidos %', 'cl1', 0, true, `${me.cl1Won} de ${me.cl1Att}`),
    row('Clutch 1v2+ vencidos %', 'cln', 0, true, `${me.clnWon} de ${me.clnAtt}`),
    row('2K/partida', 'mk2', 1, true),
    row('3K/partida', 'mk3', 2, true),
    row('4K+ACE/10 partidas', 'mk4', 1, true)
  ];
  // 4K e ACE juntos, por 10 partidas (raros demais por partida)
  const last = rows[rows.length - 1];
  const mk45 = (p) => (p.mk4 + p.mk5) * 10;
  last.me = +mk45(me).toFixed(1);
  last.ref = ref.mk4 === null ? '—' : +((ref.mk4 + (ref.mk5 || 0)) * 10).toFixed(1);
  last.better = last.ref === '—' || last.me === last.ref ? 0 : last.me > last.ref ? 1 : -1;
  // participação em aberturas não é "melhor" nem "pior": depende da função
  rows[1].better = 0;

  const tips = [];
  if (me.openAtt >= 10 && ref.openWin !== null && me.openWin < ref.openWin - 8) {
    tips.push(`Você vence ${Math.round(me.openWin)}% dos duelos de abertura (${Math.round(ref.openWin)}% na sua função e elo). No primeiro contato do round, jogue com vantagem: habilidade antes do peek, ângulo fora do comum, ou deixe o duelista entrar primeiro.`);
  }
  if (mainRole && mainRole !== 'Duelista' && ref.openInv !== null && me.openInv > ref.openInv * 1.3 && me.openWin !== null && me.openWin < 50) {
    tips.push(`Você está no primeiro duelo de ${Math.round(me.openInv)}% dos rounds (${Math.round(ref.openInv)}% pra ${ROLE_PLURAL[mainRole] || 'sua função'}) e perde a maioria. Como ${mainRole.toLowerCase()}, seu valor é a habilidade e ficar vivo: deixe a entrada pro duelista e troque ele.`);
  }
  if (ref.trades && me.trades < ref.trades * 0.7) {
    tips.push(`Poucas trade kills: ${me.trades.toFixed(1)} por partida (${ref.trades.toFixed(1)} na sua função e elo). Quando um aliado entra, fique perto e mirando onde ele vai ser morto, pra punir quem atirar nele.`);
  }
  if (me.cl1Att >= 5 && ref.cl1 !== null && me.cl1 < ref.cl1 - 15) {
    tips.push(`Você vence ${Math.round(me.cl1)}% dos 1v1 (${Math.round(ref.cl1)}% na média). Em 1v1, use o tempo e o som: quem tem a spike decide o ritmo, não force o peek.`);
  }
  if (me.clnAtt >= 6 && ref.cln !== null && me.cln < ref.cln - 10) {
    tips.push(`Clutches 1v2+ vencidos: ${Math.round(me.cln)}% (${Math.round(ref.cln)}% na média). Isole os duelos: troque de posição depois de cada abate pra não pegar dois de uma vez.`);
  }

  return { games: mine.length, mainRole, rows, tips };
}

// ---------- economia (análise) ----------
const BUY_LABEL = { eco: 'eco', half: 'meia compra', full: 'compra completa' };

function econPooled(list) {
  const p = {};
  const buyRounds = sum(list, 'buyRounds');
  p.desync = ratio(sum(list, 'desync'), buyRounds);
  for (const b of BUYS) {
    const r = sum(list, `r_${b}`);
    p[`share_${b}`] = ratio(r, buyRounds);
    p[`kpr_${b}`] = r ? sum(list, `k_${b}`) / r : null;
    p[`dpr_${b}`] = r ? sum(list, `d_${b}`) / r : null;
    p[`n_${b}`] = r;
  }
  p.pistol = ratio(sum(list, 'pistolW'), sum(list, 'pistolN'));
  p.anti = ratio(sum(list, 'antiW'), sum(list, 'antiN'));
  p.force = ratio(sum(list, 'forceW'), sum(list, 'forceN'));
  Object.assign(p, { buyRounds, pistolN: sum(list, 'pistolN'), antiN: sum(list, 'antiN'), forceN: sum(list, 'forceN') });
  return p;
}

function economy(history) {
  const mine = history.map((e) => e.mine).filter((s) => s.buyRounds);
  if (!mine.length) return null;
  const others = history.flatMap((e) => e.others).filter((s) => s.buyRounds);
  const myTierId = (mine.find((s) => s.tier.id > 2) || { tier: { id: 0 } }).tier.id;

  const byRole = new Map();
  for (const s of mine) {
    const k = s.role || '?';
    if (!byRole.has(k)) byRole.set(k, { n: 0, ref: econPooled(baselineFor(s.role, myTierId, others).samples) });
    byRole.get(k).n++;
  }
  const groups = [...byRole.values()];
  const weighted = (key) => {
    const gs = groups.filter((g) => g.ref[key] !== null);
    const w = gs.reduce((a, g) => a + g.n, 0);
    return w ? gs.reduce((a, g) => a + g.ref[key] * g.n, 0) / w : null;
  };
  const me = econPooled(mine);

  const row = (label, key, d, higherBetter, detail) => {
    const ref = weighted(key);
    const m = me[key];
    const better = higherBetter === null || m === null || ref === null || Math.abs(m - ref) < 1e-9 ? 0
      : (m > ref) === higherBetter ? 1 : -1;
    return { key, label, me: m === null ? '—' : +m.toFixed(d), ref: ref === null ? '—' : +ref.toFixed(d), better, detail, raw: { m, ref } };
  };
  const rows = [
    row('Compra fora do time %', 'desync', 0, false),
    row('Abates/round em eco', 'kpr_eco', 2, true, `${me.n_eco} rounds`),
    row('Abates/round em meia', 'kpr_half', 2, true, `${me.n_half} rounds`),
    row('Abates/round completa', 'kpr_full', 2, true, `${me.n_full} rounds`),
    row('Dano/round completa', 'dpr_full', 0, true),
    row('Pistols vencidos %', 'pistol', 0, true, `${me.pistolN} rounds`),
    row('Anti-eco vencidos %', 'anti', 0, true, `${me.antiN} rounds`),
    row('Force vencidos %', 'force', 0, true, `${me.forceN} rounds`)
  ];
  const share = BUYS.map((b) => ({ buy: BUY_LABEL[b], me: Math.round(me[`share_${b}`] || 0), ref: Math.round(weighted(`share_${b}`) || 0) }));

  // armas: rounds com cada arma (a principal do round) e abates por round com ela
  const weaponMap = new Map();
  for (const s of mine) {
    for (const [w, [r, k]] of Object.entries(s.weapons || {})) {
      const cur = weaponMap.get(w) || [0, 0];
      weaponMap.set(w, [cur[0] + r, cur[1] + k]);
    }
  }
  const weapons = [...weaponMap].map(([name, [r, k]]) => ({ name, rounds: r, kpr: +(k / r).toFixed(2) }))
    .sort((a, b) => b.rounds - a.rounds).slice(0, 8);

  const tips = [];
  const get = (key) => rows.find((r) => r.key === key).raw;
  const ds = get('desync');
  if (me.buyRounds >= 40 && ds.ref !== null && ds.m > ds.ref + 5) {
    tips.push(`Você compra diferente do time em ${Math.round(ds.m)}% dos rounds (${Math.round(ds.ref)}% na sua função e elo). Compra fora de sincronia desperdiça a economia de todo mundo: combine antes (full, force ou eco) e siga o time.`);
  }
  const kf = get('kpr_full');
  if (me.n_full >= 30 && kf.ref && kf.m < kf.ref * 0.8) {
    tips.push(`Com compra completa você faz ${kf.m.toFixed(2)} abates por round (${kf.ref.toFixed(2)} na média). É o round em que o time mais conta com você: jogue posições onde o rifle tem vantagem de distância.`);
  }
  const kh = get('kpr_half');
  if (me.n_half >= 15 && kh.ref && kh.m < kh.ref * 0.75) {
    tips.push(`Suas meias compras rendem pouco (${kh.m.toFixed(2)} abates por round, ${kh.ref.toFixed(2)} na média). Prefira economizar e voltar com compra completa, a não ser que o time todo force junto.`);
  }
  const an = get('anti');
  if (me.antiN >= 8 && an.ref !== null && an.m < an.ref - 10) {
    tips.push(`Seu time vence ${Math.round(an.m)}% dos anti-ecos (${Math.round(an.ref)}% na média). Contra eco, não dê peek perto: segure distância com o rifle e não deixe arma pro inimigo pegar.`);
  }
  const rifles = weapons.filter((w) => ['Vandal', 'Phantom'].includes(w.name) && w.rounds >= 20);
  if (rifles.length === 2) {
    const [a, b] = rifles[0].kpr >= rifles[1].kpr ? rifles : [rifles[1], rifles[0]];
    if (a.kpr >= b.kpr * 1.25) {
      tips.push(`Você rende mais de ${a.name} (${a.kpr} abates por round) que de ${b.name} (${b.kpr}). Na dúvida, compre a ${a.name}.`);
    }
  }

  return { games: mine.length, rows, share, weapons, tips };
}

// ---------- meta de treino ----------
// métricas por partida que dá pra acompanhar, com como treinar cada uma
const GOALS = {
  hs: { label: 'HS%', dec: 0, higherBetter: true, unit: '%', drills: [
    'Range: 5 min de bots no modo difícil só mirando na cabeça, sem atirar no corpo.',
    'Deathmatch: foque na mira na altura da cabeça enquanto anda; não olhe o placar.',
    'Rajadas de 2-3 balas a média distância em vez de spray; pare de andar antes de atirar.'] },
  acs: { label: 'ACS', dec: 0, higherBetter: true, unit: '', drills: [
    'Procure mais duelos com vantagem: habilidade antes do peek, trocando com aliado.',
    'Jogue o pós-plant pra ganhar abates em vez de morrer cedo.'] },
  kast: { label: 'KAST%', dec: 0, higherBetter: true, unit: '%', drills: [
    'Fique perto de um aliado pra ser trocado se morrer.',
    'Em round perdido, salve a arma em vez de morrer sem impacto.',
    'Use habilidade que gera assistência (flash, drone, stun) antes da entrada do time.'] },
  kd: { label: 'K/D', dec: 2, higherBetter: true, unit: '', drills: [
    'Depois de cada abate, troque de posição: não repita o mesmo ângulo.',
    'Evite peek seco sem informação; espere o som ou a habilidade.'] },
  adr: { label: 'ADR', dec: 0, higherBetter: true, unit: '', drills: [
    'Participe de mais duelos com o time em vez de ficar sozinho num canto sem ação.',
    'Use habilidades de dano (molly, shock) em canto comum de pós-plant.'] },
  fd: { label: 'First deaths', dec: 1, higherBetter: false, unit: '', drills: [
    'Nos primeiros 20 s do round, não dê o primeiro peek sem flash ou drone.',
    'No ataque, entre depois do duelista; na defesa, recue um passo do ângulo padrão.'] },
  untraded: { label: 'Mortes sem troca %', dec: 0, higherBetter: false, unit: '%', drills: [
    'Jogue a no máximo um ou dois segundos de distância de um aliado.',
    'Avise no chat de voz antes de dar peek pra alguém poder trocar.'] },
  trades: { label: 'Trade kills', dec: 1, higherBetter: true, unit: '', drills: [
    'Quando um aliado entra, mire onde ele vai ser morto, não no mesmo ângulo que ele.',
    'Ande logo atrás da entrada do time, não 5 s depois.'] }
};

const goalValue = (s, key) => (typeof s[key] === 'number' ? s[key] : null);

// Sugestão: a métrica do Geral em que você está mais abaixo da média da sua função e elo
function suggestGoal(overview) {
  if (!overview) return null;
  let best = null;
  for (const r of overview.rows) {
    const g = GOALS[r.key];
    if (!g || typeof r.ref !== 'number' || typeof r.me !== 'number') continue;
    const gap = (g.higherBetter ? r.ref - r.me : r.me - r.ref) / Math.max(Math.abs(r.ref), 0.5);
    if (gap > 0 && (!best || gap > best.gap)) best = { key: r.key, label: g.label, me: r.me, target: r.ref, gap };
  }
  return best && { key: best.key, label: best.label, me: best.me, target: best.target };
}

function validateGoal(goal) {
  if (!goal || !GOALS[goal.key]) throw new Error('Métrica de meta inválida');
  const target = Number(goal.target);
  if (!Number.isFinite(target) || target < 0 || target > 1000) throw new Error('Alvo inválido');
  return { key: goal.key, target, startedAt: goal.startedAt || new Date().toISOString() };
}

const GOAL_MIN_GAMES = 5;

// Progresso: partidas desde que a meta começou, contra as 10 de antes (ponto de partida)
function goalProgress(history, goal) {
  if (!goal || !GOALS[goal.key]) return null;
  const g = GOALS[goal.key];
  const start = Date.parse(goal.startedAt) || 0;
  const since = history.filter((e) => (Date.parse(e.startedAt) || 0) >= start).reverse(); // antiga -> nova
  const before = history.filter((e) => (Date.parse(e.startedAt) || 0) < start).slice(0, 10);
  const val = (e) => goalValue(e.mine, goal.key);
  const vals = since.map(val).filter((v) => v !== null);
  const baseVals = before.map(val).filter((v) => v !== null);
  const r = (v) => (v === null ? null : +v.toFixed(g.dec));
  const avgSince = vals.length ? avg(vals) : null;
  const last5 = vals.slice(-GOAL_MIN_GAMES);
  const hit = (v) => (g.higherBetter ? v >= goal.target : v <= goal.target);
  const done = last5.length >= GOAL_MIN_GAMES && hit(avg(last5));
  return {
    key: goal.key, label: g.label, unit: g.unit, higherBetter: g.higherBetter,
    target: goal.target, startedAt: goal.startedAt,
    baseline: baseVals.length ? r(avg(baseVals)) : null,
    average: r(avgSince), games: vals.length,
    last: vals.length ? r(vals[vals.length - 1]) : null,
    lastHit: vals.length ? hit(vals[vals.length - 1]) : null,
    hits: vals.filter(hit).length,
    done, needGames: GOAL_MIN_GAMES,
    points: since.map((e) => ({ date: e.startedAt, map: e.map || '?', agent: e.mine.agent, won: e.mine.won, value: r(val(e)) }))
      .filter((p) => p.value !== null),
    drills: g.drills
  };
}

const goalOptions = () => Object.entries(GOALS).map(([key, g]) => ({ key, label: g.label, higherBetter: g.higherBetter }));

// ---------- mapa de mortes ----------
// Minimapa, conversão de coordenadas e nomes de regiões (valorant-api.com, público)
async function fetchMapsData() {
  const res = await fetch('https://valorant-api.com/v1/maps', { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`valorant-api.com: HTTP ${res.status}`);
  const out = {};
  for (const m of (await res.json()).data) {
    if (!m.displayIcon || !m.xMultiplier) continue;
    out[m.uuid] = {
      name: m.displayName,
      icon: m.displayIcon,
      xm: m.xMultiplier, ym: m.yMultiplier, xa: m.xScalarToAdd, ya: m.yScalarToAdd,
      callouts: (m.callouts || []).map((c) => ({
        name: ['A', 'B', 'C', 'Mid'].includes(c.superRegionName) && !c.regionName.startsWith(c.superRegionName + ' ')
          ? `${c.superRegionName} ${c.regionName}` : c.regionName,
        x: c.location.x, y: c.location.y
      }))
    };
  }
  return out;
}

// coordenada do jogo -> fração da imagem do minimapa (0..1); os eixos são trocados
const toImage = (md, x, y) => ({ nx: +(y * md.xm + md.xa).toFixed(4), ny: +(x * md.ym + md.ya).toFixed(4) });

function nearestCallout(md, x, y) {
  let best = null;
  let bestD = Infinity;
  for (const c of md.callouts) {
    const d = (c.x - x) ** 2 + (c.y - y) ** 2;
    if (d < bestD) { bestD = d; best = c.name; }
  }
  return best;
}

const EARLY_S = 20; // morte "cedo" = nos primeiros 20 s do round

function topSpots(deaths, n = 3) {
  const count = new Map();
  for (const d of deaths) if (d.callout) count.set(d.callout, (count.get(d.callout) || 0) + 1);
  return [...count.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([name, c]) => ({ name, deaths: c, pct: Math.round((100 * c) / deaths.length) }));
}

// Por mapa: suas mortes já na posição da imagem, região mais próxima e onde você mais morre
function deathMaps(history, mapsData) {
  const byMap = new Map();
  for (const e of history) {
    const md = e.mapId && mapsData[e.mapId];
    if (!md || !Array.isArray(e.deaths)) continue;
    if (!byMap.has(e.mapId)) byMap.set(e.mapId, { id: e.mapId, name: md.name, icon: md.icon, games: 0, deaths: [] });
    const g = byMap.get(e.mapId);
    g.games++;
    for (const d of e.deaths) {
      const p = toImage(md, d.x, d.y);
      const k = d.kx === null ? null : toImage(md, d.kx, d.ky);
      g.deaths.push({
        ...p, kx: k && k.nx, ky: k && k.ny,
        side: d.side, t: d.t, weapon: d.weapon,
        callout: nearestCallout(md, d.x, d.y),
        date: e.startedAt, agent: e.mine.agent
      });
    }
  }
  return [...byMap.values()].map((g) => {
    const sides = {};
    for (const side of ['ataque', 'defesa']) {
      const ds = g.deaths.filter((d) => d.side === side);
      sides[side] = { deaths: ds.length, top: topSpots(ds) };
    }
    const top = topSpots(g.deaths);
    const early = g.deaths.filter((d) => d.t <= EARLY_S).length;
    const tips = [];
    // 1 partida só não basta pra dizer que é hábito
    if (g.games >= 2) for (const side of ['ataque', 'defesa']) {
      const t0 = sides[side].top[0];
      if (t0 && t0.deaths >= 4 && t0.pct >= 25) {
        tips.push(`Na ${side}, ${t0.pct}% das suas mortes são em ${t0.name}. Você está repetindo a mesma jogada: mude o ângulo, entre com habilidade ou jogue mais perto do time ali.`);
      }
    }
    if (g.games >= 2 && g.deaths.length >= 8 && early / g.deaths.length >= 0.35) {
      tips.push(`${Math.round((100 * early) / g.deaths.length)}% das suas mortes aqui são nos primeiros ${EARLY_S} s do round. Segure o início: espere informação antes de dar peek.`);
    }
    return { ...g, top, sides, earlyPct: g.deaths.length ? Math.round((100 * early) / g.deaths.length) : 0, tips };
  }).sort((a, b) => b.games - a.games);
}

// Uma partida: você contra quem joga a mesma função no seu elo (das últimas partidas)
// e sua posição entre os 10 do lobby
function analyze(match, riotId, context) {
  const { mine: [s], others } = collect([match], riotId);
  const pool = context ? context.others : others;
  const tierId = context ? context.myTierId : s.tier.id;
  const base = baselineFor(s.role, tierId, pool);
  const lobby = [...s.stats.values()];
  const cmp = compare(s, meanOf(base.samples), base.samples, base.label, s.role, TIP_MIN_SD.match);
  for (const row of cmp.rows) {
    const [, , , higherBetter] = METRICS.find((m) => m[0] === row.key);
    const sorted = [...lobby].sort((a, b) => (higherBetter ? b[row.key] - a[row.key] : a[row.key] - b[row.key]));
    row.pos = sorted.findIndex((x) => x.puuid === s.puuid) + 1;
  }
  const ranked = others.map((o) => o.tier.id).filter((id) => id > 2);
  const myTeam = match.teams.find((t) => t.team_id === s.me.team_id) || { rounds: {} };

  return {
    matchId: match.metadata.match_id,
    startedAt: match.metadata.started_at,
    map: match.metadata.map.name,
    agent: s.agent,
    role: s.role,
    vs: base.label,
    myTier: tierName(s.tier.id) || 'Sem rank',
    lobbyTier: ranked.length ? tierName(Math.round(avg(ranked))) : null,
    won: myTeam.won === true,
    score: `${myTeam.rounds.won ?? '?'}-${myTeam.rounds.lost ?? '?'}`,
    kda: `${s.kills}/${s.deaths}/${s.assists}`,
    ...cmp
  };
}

// Texto da notificação do Windows quando uma partida nova é analisada
function notifyText(last, goal, rrChange) {
  const acs = last.rows.find((r) => r.key === 'acs');
  const lines = [`${last.map} · ${last.agent} · K/D/A ${last.kda}${acs ? ` · ACS ${acs.me} (${acs.pos}º do lobby)` : ''}`];
  if (goal && goal.lastHit !== null && Date.parse(last.startedAt) >= Date.parse(goal.startedAt)) {
    lines.push(`Meta ${goal.label}: ${goal.last}${goal.unit} ${goal.lastHit ? '✓ bateu' : '✗ não bateu'}`);
  }
  const tip = last.tips[0];
  if (tip) {
    const first = tip.split(/(?<=\.) /)[0]; // só a primeira frase
    lines.push(first.length > 110 ? first.slice(0, 109) + '…' : first);
  } else {
    lines.push('Nada abaixo da média nessa partida.');
  }
  const rr = typeof rrChange === 'number' ? ` · ${rrChange > 0 ? '+' : ''}${rrChange} RR` : '';
  return { title: `${last.won ? 'Vitória' : 'Derrota'} ${last.score}${rr}`, body: lines.join('\n') };
}

module.exports = { sides, agentByMap, fetchRR, mergeRR, rrSummary, playDay, notifyText, fetchMatches, fetchLastMatch, fetchMapsData, deathMaps, duels, economy, suggestGoal, validateGoal, goalProgress, goalOptions, analyze, overview, trends, breakdown, highlights, summarize, mergeHistory, loadHistory, saveHistory, playerStats, tierName, ROLE_OF };
