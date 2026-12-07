const fs = require('fs');
// node postgame.test.js
const assert = require('assert');
const { playerStats, analyze } = require('./postgame');

const P = (id, team) => ({
  puuid: id, name: id, tag: 'T', team_id: team, agent: { name: 'Sova' }, tier: { id: 12 },
  stats: { score: 400, kills: 1, deaths: 1, assists: 0, headshots: 1, bodyshots: 3, legshots: 0, damage: { dealt: 300, received: 200 } },
  ability_casts: { grenade: 1, ability1: 1, ability2: 1 }
});
const K = (round, t, killer, victim, assistants = []) => ({
  round, time_in_match_in_ms: t, killer: { puuid: killer }, victim: { puuid: victim },
  assistants: assistants.map((a) => ({ puuid: a }))
});
const match = {
  metadata: { match_id: 'x', started_at: '', map: { name: 'Ascent' } },
  teams: [{ team_id: 'A', won: true, rounds: { won: 2, lost: 0 } }, { team_id: 'B', won: false, rounds: { won: 0, lost: 2 } }],
  players: [P('me', 'A'), P('ally', 'A'), P('foe', 'B'), P('foe2', 'B')],
  rounds: [{}, {}],
  kills: [
    // round 0: me morre primeiro, ally troca em 3 s
    K(0, 1000, 'foe', 'me'), K(0, 4000, 'ally', 'foe'),
    // round 1: foe2 morre (me abate), ally morre sem troca 10 s depois
    K(1, 20000, 'me', 'foe2', ['ally']), K(1, 30000, 'foe', 'ally')
  ]
};

const s = playerStats(match);
assert.strictEqual(s.get('me').fd, 1);
assert.strictEqual(s.get('me').fk, 1);
assert.strictEqual(s.get('me').deathsTraded, 1); // trocado pelo ally
assert.strictEqual(s.get('me').kast, 100); // r0 trocado, r1 abate
assert.strictEqual(s.get('ally').kast, 100); // r0 abate, r1 assistência
assert.strictEqual(s.get('foe2').kast, 50); // r0 sobreviveu, r1 morreu sem troca
assert.strictEqual(s.get('foe2').untraded, 100);
const r = analyze(match, 'me#t');
assert.strictEqual(r.score, '2-0');
assert.strictEqual(r.rows.length, 10);
assert.strictEqual(s.get('me').role, 'Iniciador'); // Sova
assert.ok(r.rows.every((row) => row.pos >= 1 && row.pos <= 4));
// histórico: guarda sem nome/ID dos outros, não repete partida, mais recente primeiro
const { summarize, mergeHistory, overview } = require('./postgame');
const e1 = summarize(match, 'me#t');
assert.strictEqual(e1.others.length, 3);
assert.ok(e1.others.every((o) => !('puuid' in o) && !('name' in o)));
const e2 = { ...e1, id: 'y', startedAt: '2030-01-01T00:00:00Z' };
const hist = mergeHistory(mergeHistory([], [e1]), [e1, e2, null]);
assert.deepStrictEqual(hist.map((e) => e.id), ['y', 'x']);
const o = overview(hist);
assert.strictEqual(o.matches, 2);
assert.strictEqual(o.stored, 2);

// evolução e quebra por mapa
const { trends, breakdown, highlights } = require('./postgame');
const mk = (id, day, map, won, acs) => ({ ...e1, id, map, startedAt: `2030-01-${String(day).padStart(2, '0')}T00:00:00Z`, mine: { ...e1.mine, won, acs } });
const h2 = mergeHistory([], [
  ...[1, 2, 3, 4, 5].map((d) => mk('a' + d, d, 'Ascent', false, 100)),
  ...[6, 7, 8, 9, 10].map((d) => mk('b' + d, d, 'Bind', true, 300))
]);
const tr = trends(h2);
const acs = tr.series.find((s) => s.key === 'acs');
assert.strictEqual(acs.points[0].value, 100); // mais antiga primeiro
assert.strictEqual(acs.recentAvg, 300);
assert.strictEqual(acs.beforeAvg, 100);
assert.strictEqual(acs.direction, 1); // melhorou
const maps = breakdown(h2, 'map');
assert.deepStrictEqual(maps.map((m) => [m.name, m.games, m.winRate]), [['Bind', 5, 100], ['Ascent', 5, 0]]);
const hl = highlights(maps);
assert.strictEqual(hl.best.name, 'Bind');
assert.strictEqual(hl.worst.name, 'Ascent');
assert.strictEqual(highlights(maps, 6), null); // pouca partida: sem conclusão

// mapa de mortes: lado pelo vencedor do round, região mais próxima, posição na imagem
const { deathMaps } = require('./postgame');
const m2 = JSON.parse(JSON.stringify(match));
m2.metadata.map.id = 'MAP';
m2.rounds = [{ winning_team: 'A', winning_team_role: 'Defender' }, { winning_team: 'B', winning_team_role: 'Defender' }];
m2.kills[0].location = { x: 100, y: 0 };
const sum = summarize(m2, 'me#t');
assert.strictEqual(sum.deaths.length, 1);
assert.strictEqual(sum.deaths[0].side, 'defesa'); // time A venceu defendendo
const mapsData = { MAP: { name: 'Teste', icon: '', xm: 0.0001, ym: -0.0001, xa: 0.5, ya: 0.5,
  callouts: [{ name: 'B Boba', x: 120, y: 0 }, { name: 'A Site', x: 3000, y: 3000 }] } };
const dm = deathMaps([sum], mapsData);
assert.strictEqual(dm[0].deaths[0].callout, 'B Boba');
assert.deepStrictEqual([dm[0].deaths[0].nx, dm[0].deaths[0].ny], [0.5, 0.49]);

// duelos: 2v2 num round só. foe2 mata ally (A fica 1v2), me mata foe2 (1v1), me mata foe. A vence.
const m3 = JSON.parse(JSON.stringify(match));
m3.rounds = [{ winning_team: 'A', winning_team_role: 'Attacker' }];
m3.kills = [K(0, 1000, 'foe2', 'ally'), K(0, 3000, 'me', 'foe2'), K(0, 9000, 'me', 'foe')];
const d3 = playerStats(m3);
assert.strictEqual(d3.get('me').clnAtt, 1); // virou 1v2
assert.strictEqual(d3.get('me').clnWon, 1);
assert.strictEqual(d3.get('foe').cl1Att, 1); // foe ficou 1v1 depois
assert.strictEqual(d3.get('foe').cl1Won, 0);
assert.strictEqual(d3.get('me').trades, 1); // matou quem matou o ally em 2 s
assert.strictEqual(d3.get('me').mk2, 1);
assert.strictEqual(d3.get('ally').fd, 1);

// meta: 10 partidas antes (hs 10), depois 5 com hs 30 -> alvo 25 batido
const { goalProgress, validateGoal, suggestGoal } = require('./postgame');
const hsEntry = (id, day, hs) => ({ ...e1, id, startedAt: `2031-01-${String(day).padStart(2, '0')}T00:00:00Z`, mine: { ...e1.mine, hs } });
const hg = mergeHistory([], [
  ...Array.from({ length: 10 }, (_, i) => hsEntry('o' + i, i + 1, 10)),
  ...Array.from({ length: 5 }, (_, i) => hsEntry('n' + i, i + 20, 30))
]);
const goal = validateGoal({ key: 'hs', target: '25', startedAt: '2031-01-15T00:00:00Z' });
const gp = goalProgress(hg, goal);
assert.strictEqual(gp.baseline, 10);
assert.strictEqual(gp.average, 30);
assert.strictEqual(gp.games, 5);
assert.strictEqual(gp.done, true);
assert.strictEqual(goalProgress(hg, { ...goal, target: 40 }).done, false);
assert.throws(() => validateGoal({ key: 'xyz', target: 1 }));
assert.throws(() => validateGoal({ key: 'hs', target: 'abc' }));
assert.strictEqual(suggestGoal({ rows: [{ key: 'hs', me: 15, ref: 25 }, { key: 'acs', me: 250, ref: 200 }] }).key, 'hs');
// próximo elo: você Platina 3 (17) com hs 15; iniciadores de Platina hs 20, de Diamante hs 30
const { overview: ov } = require('./postgame');
const other = (tier, hs) => ({ ...e1.others[0], role: 'Iniciador', tier: { id: tier }, hs });
const hn = [{ ...e1, mine: { ...e1.mine, role: 'Iniciador', tier: { id: 17 }, hs: 15 },
  others: [...Array(8).fill(other(16, 20)), ...Array(8).fill(other(19, 30))] }];
const ne = ov(hn).nextElo;
assert.strictEqual(ne.nextName, 'Diamante');
const neHs = ne.rows.find((x) => x.key === 'hs');
assert.deepStrictEqual([neHs.me, neHs.cur, neHs.next], [15, 20, 30]);
assert.ok(ne.focus.some((t) => t.startsWith('HS%: você 15%')));
assert.ok(ov([{ ...hn[0], others: hn[0].others.slice(0, 8) }]).nextElo.missing); // sem Diamante
// dicas por desvio-padrão: base com HS% 20 e 30 (média 25, desvio 5). 15 = 2 desvios abaixo: dica;
// 24 = 0.2 desvio: sem dica
const hsTip = (hs) => ov([{ ...hn[0], mine: { ...hn[0].mine, hs }, others: [...Array(8).fill(other(17, 20)), ...Array(8).fill(other(17, 30))] }])
  .tips.some((x) => x.startsWith('Mira'));
assert.strictEqual(hsTip(15), true);
assert.strictEqual(hsTip(24), false);

// notificação: título com resultado, meta só se a partida é depois do início dela, só a 1ª frase da dica
const { notifyText } = require('./postgame');
const lastN = { map: 'Bind', agent: 'Sova', kda: '20/12/5', won: true, score: '13-9', startedAt: '2031-01-02T00:00:00Z',
  rows: [{ key: 'acs', me: 254, pos: 2 }], tips: ['Mira: HS% de 15%. Deixe a mira na cabeça.'] };
const goalN = { label: 'HS%', unit: '%', last: 18, lastHit: false, startedAt: '2031-01-01T00:00:00Z' };
const nt = notifyText(lastN, goalN);
assert.strictEqual(nt.title, 'Vitória 13-9');
assert.deepStrictEqual(nt.body.split('\n'), ['Bind · Sova · K/D/A 20/12/5 · ACS 254 (2º do lobby)', 'Meta HS%: 18% ✗ não bateu', 'Mira: HS% de 15%.']);
assert.strictEqual(notifyText(lastN, { ...goalN, startedAt: '2031-02-01T00:00:00Z' }).body.split('\n').length, 2);
// lados: round 0 A venceu atacando com plant (me no A: pós-plant ganho); round 1 B venceu defendendo
const { sides, agentByMap } = require('./postgame');
const m4 = JSON.parse(JSON.stringify(match));
m4.rounds = [{ winning_team: 'A', winning_team_role: 'Attacker', plant: { site: 'A' } }, { winning_team: 'B', winning_team_role: 'Defender' }];
const sd4 = summarize(m4, 'me#t').sides;
assert.deepStrictEqual(sd4, { atkN: 2, atkW: 1, defN: 0, defW: 0, postN: 1, postW: 1, retN: 0, retW: 0 });
const sdAll = sides([{ ...e1, sides: sd4 }, { ...e1, id: 'z', sides: undefined }]); // a sem "sides" fica de fora
assert.strictEqual(sdAll.games, 1);
assert.deepStrictEqual([sdAll.all.atk, sdAll.all.post, sdAll.lobbyPost], [50, 100, 100]);
const abm = agentByMap([{ ...e1, mine: { ...e1.mine, agent: 'Sova', won: true, acs: 200 } }, { ...e1, id: 'q', mine: { ...e1.mine, agent: 'Sova', won: false, acs: 300 } }, { ...e1, id: 'w', mine: { ...e1.mine, agent: 'Fade', won: true } }]);
assert.deepStrictEqual([abm[0].map, abm[0].best.agent, abm[0].best.winRate, abm[0].best.acs], ['Ascent', 'Sova', 50, 250]);

// RR: dia vira às 6 h (local); saldo soma as mudanças; mesma partida não duplica
const { mergeRR, rrSummary, playDay } = require('./postgame');
const local = (y, mo, d, hh) => new Date(y, mo - 1, d, hh).toISOString();
assert.strictEqual(playDay(local(2031, 3, 10, 2)), '2031-03-09'); // 2 h da manhã = dia anterior
assert.strictEqual(playDay(local(2031, 3, 10, 7)), '2031-03-10');
const rrE = (id, when, change, rr) => ({ matchId: id, date: when, change, rr, elo: 1400 + rr, tierId: 17 });
const rrList = mergeRR([rrE('a', local(2031, 3, 9, 22), 20, 40)], [
  rrE('a', local(2031, 3, 9, 22), 20, 40), rrE('b', local(2031, 3, 10, 1), -15, 25), rrE('c', local(2031, 3, 10, 20), 18, 43)
]);
assert.deepStrictEqual(rrList.map((e) => e.matchId), ['c', 'b', 'a']);
const rs = rrSummary(rrList, [], new Date(local(2031, 3, 10, 21)));
assert.strictEqual(rs.today.games, 1);
assert.strictEqual(rs.today.change, 18);
assert.deepStrictEqual([rs.days[0].key, rs.days[0].games, rs.days[0].change], ['2031-03-09', 2, 5]); // 22 h e 1 h da manhã
assert.strictEqual(rs.current, 'Platina 3 · 43 RR');
assert.strictEqual(notifyText(lastN, null, -13).title, 'Vitória 13-9 · -13 RR');
// rotação automática dos lineups: marca os mapas jogados, adiciona mapa novo, não repete
{
  const os = require('os');
  const tmp = fs.mkdtempSync(require('path').join(os.tmpdir(), 'pp-'));
  fs.writeFileSync(tmp + '/lineups.json', JSON.stringify({ maps: [{ id: 'ascent', name: 'Ascent', inRotation: true }, { id: 'bind', name: 'Bind' }], agents: {} }));
  const st = require('./store').createStore(tmp, ['Sova']);
  assert.strictEqual(st.syncRotation(['Bind', 'Summit', 'Bind']), true);
  const maps = JSON.parse(fs.readFileSync(tmp + '/lineups.json', 'utf8')).maps;
  assert.deepStrictEqual(maps.map((m) => [m.name, !!m.inRotation]), [['Ascent', false], ['Bind', true], ['Summit', true]]);
  assert.strictEqual(st.syncRotation(['Summit', 'Bind']), false); // mesma lista: não mexe (vale o manual)
  fs.rmSync(tmp, { recursive: true });
}
console.log('ok');
