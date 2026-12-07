(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  // painel completo: mesma página numa janela normal, com layout de tela cheia
  const FULL = new URLSearchParams(location.search).get('view') === 'full';
  if (FULL) document.body.classList.add('full');

  // helper pra montar DOM sem innerHTML (os textos vêm do JSON do usuário)
  function h(tag, props = {}, children = []) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (v !== undefined && v !== null) el.setAttribute(k, v);
    }
    for (const c of [].concat(children)) if (c) el.append(c);
    return el;
  }

  const store = {
    get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignora */ } }
  };

  const state = {
    config: {},
    data: { maps: [], agents: {} },
    errors: [],
    hotkeyOk: true,
    detector: null,
    agent: null,
    map: null,
    side: 'todos',
    site: 'todos',
    status: 'todos',
    showOthers: false,
    editor: { id: null, image: null, existing: null }
  };

  const SIDE_LABEL = { ataque: 'Ataque', defesa: 'Defesa' };
  const ABILITY_LABEL = { recon: 'Recon', shock: 'Shock', ult: 'Ult', drone: 'Drone', smoke: 'Smoke', setup: 'Setup', outro: 'Outro' };

  // ---------- dados ----------
  function currentList() {
    const byAgent = state.data.agents?.[state.agent] || {};
    const list = byAgent[state.map];
    return Array.isArray(list) ? list : [];
  }

  function countFor(mapId) {
    const l = (state.data.agents?.[state.agent] || {})[mapId];
    return Array.isArray(l) ? l.length : 0;
  }

  function mapName(id) {
    return (state.data.maps.find((m) => m.id === id) || {}).name || id;
  }

  function flash(msg) {
    const el = $('error');
    el.hidden = false;
    el.textContent = msg;
    clearTimeout(flash.t);
    flash.t = setTimeout(renderErrors, 4000);
  }

  // aplica o resultado de uma operação de edição vinda do main
  function applyResult(res) {
    if (!res || !res.ok) {
      flash((res && res.error) || 'Erro desconhecido');
      return false;
    }
    state.data = res.data;
    state.errors = res.errors || [];
    renderErrors();
    renderMaps();
    renderFilters();
    renderList();
    return true;
  }

  // ---------- render ----------
  function renderAgent() {
    const agents = [...new Set([...Object.keys(state.data.agents || {}), ...(state.agentNames || [])])].sort();
    $('agent-block').hidden = agents.length <= 1;
    const sel = $('agent');
    sel.replaceChildren(...agents.map((a) => h('option', { value: a, text: a })));
    sel.value = state.agent;
  }

  function mapChip(m) {
    const n = countFor(m.id);
    return h('button', {
      class: 'chip' + (state.map === m.id ? ' active' : '') + (n === 0 ? ' dim' : ''),
      title: m.inRotation ? 'Clique direito: tirar da rotação' : 'Clique direito: pôr na rotação',
      onclick: () => selectMap(m.id),
      oncontextmenu: async (e) => {
        e.preventDefault();
        applyResult(await window.api.setInRotation({ map: m.id, inRotation: !m.inRotation }));
      }
    }, [m.name, h('span', { class: 'count', text: String(n) })]);
  }

  function renderMaps() {
    const maps = state.data.maps || [];
    const inRot = maps.filter((m) => m.inRotation);
    const others = maps.filter((m) => !m.inRotation);

    $('maps').replaceChildren(...inRot.map(mapChip));

    const btn = $('toggle-others');
    btn.hidden = others.length === 0;
    btn.textContent = state.showOthers ? 'ocultar outros mapas' : `outros mapas (${others.length})`;
    btn.onclick = () => { state.showOthers = !state.showOthers; renderMaps(); };

    const box = $('maps-others');
    box.hidden = !state.showOthers;
    box.replaceChildren(...others.map(mapChip));
  }

  function renderFilters() {
    const list = currentList();
    const sides = ['todos', ...new Set(list.map((l) => l.side).filter(Boolean))];
    const sites = ['todos', ...new Set(list.map((l) => l.site).filter(Boolean))];
    if (!sides.includes(state.side)) state.side = 'todos';
    if (!sites.includes(state.site)) state.site = 'todos';

    const mk = (value, key, label) => h('button', {
      class: 'chip' + (state[key] === value ? ' active' : ''),
      text: label,
      onclick: () => { state[key] = value; renderFilters(); renderList(); }
    });

    $('f-side').replaceChildren(...sides.map((s) =>
      mk(s, 'side', s === 'todos' ? 'Todos' : (SIDE_LABEL[s] || s))));
    $('f-site').replaceChildren(...sites.map((s) =>
      mk(s, 'site', s === 'todos' ? 'Todos' : s)));
    $('f-status').replaceChildren(
      mk('todos', 'status', 'Todos'),
      mk('verificados', 'status', 'Verificados'));
  }

  function row(label, value) {
    return value ? h('div', { class: 'row' }, [h('b', { text: label }), value]) : null;
  }

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
  }

  // Link do YouTube (watch, youtu.be, shorts, embed) -> { id, start, vertical } ou null
  function parseYouTube(url) {
    let u;
    try { u = new URL(url); } catch { return null; }
    const host = u.hostname.replace(/^(www\.|m\.)/, '');
    let id = null;
    if (host === 'youtu.be') id = u.pathname.slice(1);
    else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
      const m = u.pathname.match(/^\/(shorts|embed|live)\/([^/]+)/);
      id = m ? m[2] : u.searchParams.get('v');
    }
    if (!id || !/^[\w-]{6,20}$/.test(id)) return null;
    // t=90, t=90s, t=1m30s
    const t = u.searchParams.get('t') || u.searchParams.get('start') || '';
    const tm = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(\d+)?s?$/);
    const start = tm ? (+(tm[1] || 0)) * 3600 + (+(tm[2] || 0)) * 60 + (+(tm[3] || 0)) : 0;
    return { id, start, vertical: u.pathname.startsWith('/shorts/') };
  }

  function videoBlock(url) {
    const yt = parseYouTube(url);
    const box = h('div', { class: 'video' });
    const open = h('button', { class: 'src', text: 'abrir no navegador', onclick: () => window.api.openExternal(url) });
    if (!yt) return h('div', { class: 'row' }, [h('b', { text: 'Vídeo:' }), open]);

    const play = h('button', { class: 'src play', text: '▶ ver vídeo' });
    play.addEventListener('click', () => {
      if (box.firstChild) { box.replaceChildren(); play.textContent = '▶ ver vídeo'; return; }
      const q = new URLSearchParams({ autoplay: '1', mute: '1', rel: '0', playsinline: '1', loop: '1', playlist: yt.id });
      if (yt.start) q.set('start', String(yt.start));
      box.append(h('iframe', {
        class: yt.vertical ? 'vertical' : '',
        src: `https://www.youtube-nocookie.com/embed/${yt.id}?${q}`,
        allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen',
        allowfullscreen: '',
        referrerpolicy: 'strict-origin-when-cross-origin'
      }));
      play.textContent = '■ fechar vídeo';
    });
    return h('div', {}, [h('div', { class: 'row' }, [h('b', { text: 'Vídeo:' }), play, open]), box]);
  }

  async function toggleVerified(lu) {
    applyResult(await window.api.setVerified({
      agent: state.agent, map: state.map, id: lu.id, verified: lu.verified !== true
    }));
  }

  function deleteButton(lu) {
    const b = h('button', { class: 'act', title: 'Apagar', text: '🗑' });
    let armed = false;
    let timer = null;
    b.addEventListener('click', async () => {
      if (!armed) {
        armed = true;
        b.textContent = 'Apagar?';
        b.classList.add('danger');
        timer = setTimeout(() => {
          armed = false;
          b.textContent = '🗑';
          b.classList.remove('danger');
        }, 3000);
        return;
      }
      clearTimeout(timer);
      applyResult(await window.api.deleteLineup({ agent: state.agent, map: state.map, id: lu.id }));
    });
    return b;
  }

  function card(lu) {
    const verified = lu.verified === true;

    const badges = [];
    if (lu.site) badges.push(h('span', { class: 'badge', text: lu.site }));
    if (lu.side) badges.push(h('span', { class: 'badge', text: SIDE_LABEL[lu.side] || lu.side }));
    if (lu.ability) badges.push(h('span', { class: 'badge', text: ABILITY_LABEL[lu.ability] || lu.ability }));
    badges.push(h('span', {
      class: 'badge ' + (verified ? 'ok' : 'warn'),
      text: verified ? 'verificado' : 'não verificado'
    }));

    const title = h('h3', { text: lu.title || 'Sem título' });
    if (lu.example) title.append(h('span', { class: 'example-tag', text: 'EXEMPLO — apague' }));

    const actions = h('div', { class: 'actions' }, [
      h('button', {
        class: 'act',
        title: verified ? 'Marcar como não verificado' : 'Marcar como verificado (testei no jogo)',
        text: verified ? '↺' : '✓',
        onclick: () => toggleVerified(lu)
      }),
      lu.video ? null : h('button', { class: 'act', title: 'Buscar vídeo no YouTube', text: '▶', onclick: () => searchVideo([state.agent, mapName(state.map), lu.site, ABILITY_LABEL[lu.ability]]) }),
      h('button', { class: 'act', title: 'Editar', text: '✎', onclick: () => openEditor(lu) }),
      deleteButton(lu)
    ]);

    const kids = [
      h('div', { class: 'card-head' }, [title, actions]),
      h('div', { class: 'badges' }, badges),
      row('Posição:', lu.spot),
      row('Mira:', lu.aim),
      row('Lançamento:', lu.throw),
      row('Obs.:', lu.notes),
      lu.video ? videoBlock(lu.video) : null
    ];

    if (Array.isArray(lu.sources) && lu.sources.length) {
      kids.push(h('div', { class: 'row' }, [
        h('b', { text: 'Fontes:' }),
        ...lu.sources.map((u) => h('button', {
          class: 'src', text: hostOf(u), title: u, onclick: () => window.api.openExternal(u)
        }))
      ]));
    }

    if (lu.image) {
      const img = h('img', { src: lu.image, alt: lu.title || 'lineup', loading: 'lazy' });
      img.addEventListener('click', () => img.classList.toggle('big'));
      img.addEventListener('error', () => img.remove());
      kids.push(img);
    }

    return h('article', { class: 'card ' + (lu.side || '') }, kids);
  }

  function searchVideo(parts) {
    const q = ['valorant', ...parts, 'lineup'].filter(Boolean).join(' ');
    window.api.openExternal('https://www.youtube.com/results?search_query=' + encodeURIComponent(q));
  }

  function renderList() {
    const box = $('list');
    if (!state.map) {
      box.replaceChildren(h('div', { class: 'empty', text: 'Escolha um mapa.' }));
      return;
    }
    const all = currentList();
    let list = all;
    if (state.side !== 'todos') list = list.filter((l) => l.side === state.side);
    if (state.site !== 'todos') list = list.filter((l) => l.site === state.site);
    if (state.status === 'verificados') list = list.filter((l) => l.verified === true);

    if (list.length === 0) {
      box.replaceChildren(h('div', { class: 'empty' }, all.length > 0
        ? ['Nenhum lineup com esses filtros.']
        : [`Nenhum lineup de ${state.agent} em ${mapName(state.map)}.`, h('br'), 'Use o botão + pra adicionar.']));
      return;
    }
    box.replaceChildren(...list.map(card));
  }

  function renderErrors() {
    const el = $('error');
    el.hidden = state.errors.length === 0;
    el.textContent = state.errors.join(' | ');
  }

  function statusText() {
    if (state.config.mode === 'manual') return 'modo manual';
    const d = state.detector;
    if (!d || !d.connected) return 'aguardando Valorant/Riot Client';
    if (d.loopState === 'PREGAME') return 'seleção de agentes';
    if (d.loopState === 'INGAME') return 'em partida';
    if (d.loopState === 'MENUS') return 'nos menus';
    return 'conectado';
  }

  function renderFooter() {
    const f = $('footer');
    f.replaceChildren();
    if (!state.hotkeyOk) {
      f.append(h('span', { class: 'warn', text: `Atalho ${state.config.hotkey} indisponível — mude no ⚙` }));
    } else {
      f.append(`${state.config.hotkey} mostra/esconde · ${statusText()}`);
    }
  }

  function applyDetected() {
    const d = state.detector;
    if (!d || !d.mapId) return;
    const m = state.data.maps.find((x) => x.id === d.mapId);
    if (!m) return;
    if (!m.inRotation) state.showOthers = true; // garante que o mapa detectado apareça
    selectMap(d.mapId);
  }

  function selectMap(id) {
    state.map = id;
    store.set('map', id);
    renderMaps();
    renderFilters();
    renderList();
  }

  // ---------- editor ----------
  function updatePreview() {
    const src = state.editor.image || state.editor.existing;
    const img = $('paste-preview');
    img.hidden = !src;
    if (src) img.src = src; else img.removeAttribute('src');
    $('paste-hint').textContent = src
      ? 'Cole outro print (Ctrl+V) pra trocar.'
      : 'Tire o print (Win+Shift+S) e cole aqui com Ctrl+V.';
  }

  function openEditor(lu) {
    if (!state.agent || !state.map) return;
    const v = lu || {};
    state.editor = { id: lu ? lu.id : null, image: null, existing: lu && lu.image ? lu.image : null };
    $('editor-title').textContent = `${lu ? 'Editar' : 'Novo'} lineup · ${state.agent} · ${mapName(state.map)}`;
    $('f-title').value = v.title || '';
    $('f-site-in').value = v.site || '';
    $('f-side-in').value = v.side || '';
    $('f-ability').value = v.ability || '';
    $('f-spot').value = v.spot || '';
    $('f-aim').value = v.aim || '';
    $('f-throw').value = v.throw || '';
    $('f-notes').value = v.notes || '';
    $('f-sources').value = (v.sources || []).join('\n');
    $('f-video').value = v.video || '';
    $('f-verified').checked = v.verified === true;
    $('form-error').textContent = '';
    updatePreview();
    $('editor').hidden = false;
    $('f-title').focus();
  }

  function closeEditor() {
    $('editor').hidden = true;
    state.editor = { id: null, image: null, existing: null };
  }

  // reduz o print (máx. 1280 px de largura) e converte pra JPEG: arquivo pequeno e carregamento rápido
  function shrink(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, 1280 / img.width);
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.onerror = () => reject(new Error('Não consegui ler a imagem'));
      img.src = dataUrl;
    });
  }

  document.addEventListener('paste', (ev) => {
    if ($('editor').hidden) return;
    const items = ev.clipboardData ? [...ev.clipboardData.items] : [];
    const item = items.find((i) => i.kind === 'file' && i.type.startsWith('image/'));
    if (!item) return; // texto colado nos campos continua normal
    ev.preventDefault();
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        state.editor.image = await shrink(reader.result);
        updatePreview();
      } catch (e) {
        $('form-error').textContent = e.message;
      }
    };
    reader.readAsDataURL(item.getAsFile());
  });

  $('form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const lineup = {
      id: state.editor.id || undefined,
      title: $('f-title').value,
      site: $('f-site-in').value,
      side: $('f-side-in').value,
      ability: $('f-ability').value,
      spot: $('f-spot').value,
      aim: $('f-aim').value,
      throw: $('f-throw').value,
      notes: $('f-notes').value,
      sources: $('f-sources').value.split('\n').map((s) => s.trim()).filter(Boolean),
      video: $('f-video').value.trim(),
      verified: $('f-verified').checked
    };
    const res = await window.api.saveLineup({
      agent: state.agent,
      map: state.map,
      lineup,
      imageBase64: state.editor.image || undefined
    });
    if (!res.ok) {
      $('form-error').textContent = res.error;
      return;
    }
    applyResult(res);
    closeEditor();
  });

  $('btn-cancel').addEventListener('click', closeEditor);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('editor').hidden) closeEditor();
  });
  $('btn-add').addEventListener('click', () => openEditor(null));
  $('f-video-search').addEventListener('click', () => searchVideo([state.agent, mapName(state.map), $('f-site-in').value.trim(), ABILITY_LABEL[$('f-ability').value]]));

  // ---------- estatísticas ----------
  const stats = { res: null, tab: 'overview', loading: false };

  function statTable(rows, refHead, withPos) {
    return h('table', { class: 'pg-table' }, [
      h('tr', {}, [
        h('th', { text: '' }), h('th', { text: 'Você' }), h('th', { text: refHead }),
        h('th', { text: withPos ? 'Lobby' : 'Melhor que' })
      ]),
      ...rows.map((row) => h('tr', { class: row.better > 0 ? 'good' : row.better < 0 ? 'bad' : '' }, [
        h('td', { text: row.label }),
        h('td', { class: 'me', text: String(row.me) }),
        h('td', { text: String(row.ref) }),
        h('td', { text: withPos ? `${row.pos}º` : `${row.pct}%` })
      ]))
    ]);
  }

  function tipsBlock(r) {
    const kids = [
      h('div', { class: 'label', text: 'O que melhorar' }),
      r.tips.length
        ? h('ul', { class: 'pg-tips' }, r.tips.map((t) => h('li', { text: t })))
        : h('div', { class: 'muted', text: 'Nada abaixo da média de forma relevante.' })
    ];
    if (r.strengths.length) {
      kids.push(h('div', { class: 'label', text: 'Pontos fortes' }),
        h('ul', { class: 'pg-tips good' }, r.strengths.map((t) => h('li', { text: t }))));
    }
    return kids;
  }

  function overviewView(o, rr) {
    return [
      h('div', { class: 'pg-summary' }, [
        h('span', { class: 'badge', text: `últimas ${o.matches} competitivas` }),
        h('span', { class: 'badge', title: 'Partidas guardadas que formam a base de comparação', text: `base: ${o.stored} partidas` }),
        h('span', { class: 'badge ok', text: `${o.wins}V` }),
        h('span', { class: 'badge warn', text: `${o.losses}D` }),
        h('span', { class: 'badge', text: o.myTier }),
        rr && rr.today ? h('span', { class: 'badge ' + (rr.today.change >= 0 ? 'ok' : 'warn'), text: `hoje: ${signed(rr.today.change)} RR` }) : null
      ]),
      h('div', { class: 'roles' }, o.roles.map((g) =>
        h('div', { class: 'muted small', text: `${g.role}: ${g.games} partida(s) (${g.agents.join(', ')}). Comparado com ${g.vs} (${g.samples} amostras)` }))),
      statTable(o.rows, 'Média', false),
      ...tipsBlock(o),
      ...nextEloBlock(o.nextElo)
    ];
  }

  function nextEloBlock(n) {
    const title = h('div', { class: 'label', text: 'O que o próximo elo faz diferente' });
    if (!n) return [];
    if (n.missing) return [title, h('div', { class: 'muted', text: n.missing })];
    return [
      title,
      h('div', { class: 'muted small', text: `Suas ${n.games} partidas na função principal contra ${n.curLabel} (seu elo) e ${n.label} (${n.samples} amostras).` }),
      h('table', { class: 'pg-table' }, [
        h('tr', {}, [h('th', { text: '' }), h('th', { text: 'Você' }), h('th', { text: 'Seu elo' }), h('th', { text: n.nextName })]),
        ...n.rows.map((r) => h('tr', { class: r.gap <= 0 ? 'good' : r.gap >= 0.05 ? 'bad' : '' }, [
          h('td', { text: r.label }),
          h('td', { class: 'me', text: String(r.me) }),
          h('td', { text: String(r.cur) }),
          h('td', { text: String(r.next) })
        ]))
      ]),
      n.focus.length
        ? h('ul', { class: 'pg-tips' }, n.focus.map((t) => h('li', { text: t })))
        : h('div', { class: 'muted', text: `Você já está no nível de ${n.nextName} em tudo.` }),
      n.ready.length ? h('div', { class: 'muted small', text: `Já no nível de ${n.nextName}: ${n.ready.join(', ')}.` }) : null
    ];
  }

  function lastView(r, goal) {
    // linha da meta, se a partida é depois do início dela
    const g = goal && goal.last !== null && Date.parse(r.startedAt) >= Date.parse(goal.startedAt) ? goal : null;
    return [
      g ? h('div', { class: 'goal-line ' + (g.lastHit ? 'hit' : 'miss'), text: `Meta ${g.label}: ${g.last}${g.unit} nessa partida, alvo ${g.higherBetter ? '≥' : '≤'} ${g.target}${g.unit} ${g.lastHit ? '✓ bateu' : '✗ não bateu'}` }) : null,
      h('div', { class: 'pg-summary' }, [
        h('span', { class: 'badge', text: `${r.map} · ${r.agent}` }),
        h('span', { class: 'badge ' + (r.won ? 'ok' : 'warn'), text: r.won ? `Vitória ${r.score}` : `Derrota ${r.score}` }),
        h('span', { class: 'badge', text: `K/D/A ${r.kda}` })
      ]),
      h('div', { class: 'muted small', text: `Comparado com ${r.vs}. "Lobby" é sua posição entre os 10 da partida${r.lobbyTier ? ` (elo médio: ${r.lobbyTier})` : ''}.` }),
      statTable(r.rows, 'Média', true),
      ...tipsBlock(r)
    ];
  }

  // ---------- evolução (gráficos) ----------
  const SVG = 'http://www.w3.org/2000/svg';
  function s(tag, attrs = {}, children = []) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    for (const c of [].concat(children)) if (c) el.append(c);
    return el;
  }
  const shortDate = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`; };

  // Linha de uma métrica: você (azul) e a média da sua função/elo (cinza tracejado)
  // Tooltip único, instantâneo (o <title> do SVG demora e não dá pra estilizar)
  const tip = h('div', { class: 'spark-tip', hidden: '' });
  document.body.append(tip);
  function showTip(e, lines) {
    tip.replaceChildren(h('b', { text: lines[0] }), ...lines.slice(1).map((t) => h('div', { text: t })));
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    const left = Math.min(e.clientX + 12, window.innerWidth - r.width - 6);
    const top = e.clientY - r.height - 10 < 4 ? e.clientY + 14 : e.clientY - r.height - 10;
    tip.style.left = `${Math.max(4, left)}px`;
    tip.style.top = `${top}px`;
  }

  function sparkline(serie, refName = 'média') {
    const W = 340, H = 76, PX = 8, PY = 13; // PY: espaço pros números em cima e embaixo
    const pts = serie.points;
    const hasRef = pts.every((p) => typeof p.ref === 'number');
    const vals = pts.flatMap((p) => (hasRef ? [p.value, p.ref] : [p.value]));
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (hi === lo) { hi += 1; lo -= 1; }
    const x = (i) => PX + (pts.length === 1 ? (W - 2 * PX) / 2 : (i * (W - 2 * PX)) / (pts.length - 1));
    const y = (v) => H - PY - ((v - lo) * (H - 2 * PY)) / (hi - lo);
    const path = (key) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[key]).toFixed(1)}`).join(' ');
    const last = pts.length - 1;

    const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'spark', role: 'img', 'aria-label': `${serie.label} nas últimas ${pts.length} partidas` }, [
      s('line', { x1: PX, x2: W - PX, y1: H - PY, y2: H - PY, class: 'spark-axis' }),
      hasRef ? s('path', { d: path('ref'), class: 'spark-ref' }) : null,
      s('path', { d: path('value'), class: 'spark-line' }),
      ...pts.map((p, i) => s('circle', { cx: x(i), cy: y(p.value), r: i === last ? 4 : 2.2, class: i === last ? 'spark-last' : 'spark-pt' }))
    ]);
    // número fixo só no maior, no menor e no último (em todos ficaria ilegível)
    const values = pts.map((p) => p.value);
    const marks = new Set([values.indexOf(Math.max(...values)), values.indexOf(Math.min(...values)), last]);
    for (const i of marks) {
      const isMin = i === values.indexOf(Math.min(...values)) && i !== values.indexOf(Math.max(...values));
      svg.append(s('text', {
        x: x(i), y: isMin ? y(pts[i].value) + 11 : y(pts[i].value) - 6, class: 'spark-val',
        'text-anchor': i === last ? 'end' : i === 0 ? 'start' : 'middle'
      }, String(pts[i].text ?? pts[i].value)));
    }
    // alvo de hover maior que o ponto
    pts.forEach((p, i) => {
      const lines = serie.tip ? serie.tip(p) : [`${serie.label}: ${p.value}`, `${refName}: ${p.ref}`, `${shortDate(p.date)} · ${p.map} · ${p.agent}`, p.won ? 'Vitória' : 'Derrota'];
      const hit = s('g', { class: 'spark-hit' }, [
        s('rect', { x: x(i) - (W - 2 * PX) / pts.length / 2, y: 0, width: (W - 2 * PX) / pts.length, height: H, fill: 'transparent' }),
        s('circle', { cx: x(i), cy: y(p.value), r: 4.5, class: 'spark-dot' })
      ]);
      hit.addEventListener('mousemove', (e) => showTip(e, lines));
      hit.addEventListener('mouseleave', () => { tip.hidden = true; });
      svg.append(hit);
    });
    return svg;
  }

  function trendView(t) {
    if (!t.games) return [h('div', { class: 'empty', text: 'Sem partidas guardadas ainda.' })];
    const arrow = (d) => (d > 0 ? '▲ melhorando' : d < 0 ? '▼ piorando' : '● estável');
    return [
      h('div', { class: 'muted small', text: `Suas últimas ${t.games} competitivas, da mais antiga (esquerda) pra mais nova. Os números marcam o maior, o menor e o último valor; passe o mouse em qualquer ponto pra ver o valor exato e a partida.` }),
      h('div', { class: 'legend' }, [
        h('span', { class: 'key key-line' }), 'você',
        h('span', { class: 'key key-ref' }), 'média da sua função e elo'
      ]),
      ...t.series.map((sr) => h('div', { class: 'trend' }, [
        h('div', { class: 'trend-head' }, [
          h('b', { text: sr.label }),
          h('span', {
            class: 'trend-dir ' + (sr.direction > 0 ? 'up' : sr.direction < 0 ? 'down' : ''),
            text: sr.beforeAvg === null
              ? `média ${sr.recentAvg}`
              : `${arrow(sr.direction)}: ${sr.recentAvg} nas últimas ${t.recent} (antes ${sr.beforeAvg})`
          })
        ]),
        sparkline(sr)
      ]))
    ];
  }

  // ---------- por mapa e agente ----------
  function breakdownTable(title, b) {
    const kids = [h('div', { class: 'label', text: title })];
    if (b.best) {
      kids.push(h('div', { class: 'muted small', text:
        `Melhor: ${b.best.name} (${b.best.winRate}% de vitórias em ${b.best.games}). Pior: ${b.worst.name} (${b.worst.winRate}% em ${b.worst.games}). Só conta quem tem ${b.min}+ partidas.` }));
    }
    kids.push(h('table', { class: 'pg-table' }, [
      h('tr', {}, ['', 'Jogos', 'Vit.%', 'ACS', 'K/D', 'HS%'].map((t) => h('th', { text: t }))),
      ...b.rows.map((r) => h('tr', { class: b.best && r.name === b.best.name ? 'good' : b.worst && r.name === b.worst.name ? 'bad' : '' }, [
        h('td', { text: r.name }),
        h('td', { text: String(r.games) }),
        h('td', { class: 'me', text: `${r.winRate}%` }),
        h('td', { text: String(r.acs) }),
        h('td', { text: String(r.kd) }),
        h('td', { text: String(r.hs) })
      ]))
    ]));
    return kids;
  }

  function mapsView(res) {
    return [
      h('div', { class: 'muted small', text: `Todas as ${res.stored} partidas guardadas.` }),
      ...breakdownTable('Por mapa', res.maps),
      ...breakdownTable('Por agente', res.agents),
      ...sidesBlock(res.sides),
      ...agentByMapBlock(res.agentByMap)
    ];
  }

  // % com cor: abaixo de 45 vermelho, 55+ verde (rounds no title)
  const pctCell = (v, n) => h('td', { class: v === null ? '' : v < 45 ? 'rr-down' : v >= 55 ? 'rr-up' : '', title: `${n} rounds`, text: v === null ? '—' : `${v}%` });

  function sidesBlock(sd) {
    if (!sd) return [];
    const tr = (r, cls) => h('tr', { class: cls || '' }, [
      h('td', { text: r.name }), pctCell(r.atk, r.atkN), pctCell(r.def, r.defN), pctCell(r.post, r.postN), pctCell(r.ret, r.retN)
    ]);
    return [
      h('div', { class: 'label', text: 'Ataque x defesa (rounds ganhos pelo seu time)' }),
      h('div', { class: 'muted small', text: `Pós-plant: você atacava e plantaram. Retake: você defendia e plantaram. Nos seus lobbies, quem planta ganha ${sd.lobbyPost}% desses rounds. ${sd.games} partidas; passe o mouse pra ver quantos rounds.` }),
      h('table', { class: 'pg-table' }, [
        h('tr', {}, ['', 'Ataque', 'Defesa', 'Pós-plant', 'Retake'].map((t) => h('th', { text: t }))),
        ...sd.rows.map((r) => tr(r)),
        tr(sd.all, 'total')
      ]),
      ...(sd.tips.length ? [h('ul', { class: 'pg-tips' }, sd.tips.map((t) => h('li', { text: t })))] : [])
    ];
  }

  function agentByMapBlock(list) {
    if (!list || !list.length) return [];
    return [
      h('div', { class: 'label', text: 'Melhor agente em cada mapa' }),
      h('div', { class: 'muted small', text: 'Por vitórias, depois ACS. Só agentes com 2+ partidas no mapa; pouca partida ainda é palpite.' }),
      h('table', { class: 'pg-table' }, [
        h('tr', {}, ['', 'Agente', 'Jogos', 'Vit.%', 'ACS'].map((t) => h('th', { text: t }))),
        ...list.map((m) => h('tr', {}, [
          h('td', { text: m.map }),
          h('td', { class: 'me' }, [m.best.agent, m.others.length ? h('span', { class: 'detail', text: ` (vs ${m.others.map((o) => `${o.agent} ${o.winRate}%`).join(', ')})` }) : null]),
          h('td', { text: String(m.best.games) }),
          h('td', { text: `${m.best.winRate}%` }),
          h('td', { text: String(m.best.acs) })
        ]))
      ])
    ];
  }

  // ---------- mapa de mortes ----------
  const SIDES = [['todos', 'Todos'], ['ataque', 'Ataque'], ['defesa', 'Defesa']];

  function deathsView(res) {
    const maps = res.deathMaps || [];
    if (!maps.length) return [h('div', { class: 'empty', text: 'Sem mortes guardadas ainda (ou os minimapas não carregaram).' })];
    if (!maps.some((m) => m.id === stats.dmMap)) stats.dmMap = maps[0].id;
    const g = maps.find((m) => m.id === stats.dmMap);
    const side = stats.dmSide || 'todos';
    const deaths = side === 'todos' ? g.deaths : g.deaths.filter((d) => d.side === side);
    const top = side === 'todos' ? g.top : g.sides[side].top;

    const chips = (items, current, onPick) => h('div', { class: 'chips small' }, items.map(([v, label]) =>
      h('button', { class: 'chip' + (v === current ? ' active' : ''), text: label, onclick: () => { onPick(v); renderStats(); } })));

    // pontos por cima do minimapa (coordenadas 0..100); hover mostra de onde veio o tiro
    const overlay = s('svg', { viewBox: '0 0 100 100', class: 'dm-overlay', preserveAspectRatio: 'none' });
    for (const d of deaths) {
      const kids = [];
      if (d.kx !== null && d.kx !== undefined) {
        kids.push(s('line', { x1: d.kx * 100, y1: d.ky * 100, x2: d.nx * 100, y2: d.ny * 100, class: 'dm-shot' }),
          s('circle', { cx: d.kx * 100, cy: d.ky * 100, r: 1, class: 'dm-killer' }));
      }
      kids.push(s('circle', { cx: d.nx * 100, cy: d.ny * 100, r: 1.3, class: 'dm-dot' }),
        s('circle', { cx: d.nx * 100, cy: d.ny * 100, r: 3, class: 'dm-hit' }),
        s('title', {}, `${d.callout || '?'} · ${d.side || '?'} · ${d.t}s no round\n${shortDate(d.date)} · ${d.agent} · morto com ${d.weapon || '?'}`));
      overlay.append(s('g', { class: 'dm-death' }, kids));
    }

    const img = h('img', { src: g.icon, alt: `Minimapa de ${g.name}`, class: 'dm-img' });
    img.addEventListener('error', () => img.replaceWith(h('div', { class: 'error', text: 'Não consegui carregar o minimapa (sem internet?).' })));

    return [
      chips(maps.map((m) => [m.id, `${m.name} (${m.games})`]), g.id, (v) => { stats.dmMap = v; }),
      h('div', { class: 'gap' }),
      chips(SIDES, side, (v) => { stats.dmSide = v; }),
      h('div', { class: 'legend' }, [
        h('span', { class: 'dot dot-death' }), `sua morte (${deaths.length})`,
        h('span', { class: 'key key-shot' }), 'de onde veio o tiro (passe o mouse)'
      ]),
      h('div', { class: 'dm-wrap' }, [img, overlay]),
      h('div', { class: 'label', text: 'Onde você mais morre' }),
      top.length
        ? h('ul', { class: 'pg-tips' }, top.map((t) => h('li', { text: `${t.name}: ${t.deaths} mortes (${t.pct}%)` })))
        : h('div', { class: 'muted', text: 'Nenhuma morte nesse filtro.' }),
      h('div', { class: 'muted small', text: `${g.earlyPct}% das suas mortes aqui foram nos primeiros 20 s do round. ${g.games} partida(s) nesse mapa.` }),
      ...(g.tips.length ? [h('div', { class: 'label', text: 'O que melhorar' }), h('ul', { class: 'pg-tips' }, g.tips.map((t) => h('li', { text: t })))] : [])
    ];
  }

  // ---------- duelos e clutch ----------
  function duelsView(res) {
    const d = res.duels;
    if (!d) return [h('div', { class: 'empty', text: 'Sem partidas guardadas ainda.' })];
    return [
      h('div', { class: 'muted small', text: `Todas as ${d.games} partidas guardadas, contra jogadores da mesma função e elo. Abertura = primeiro abate do round. Clutch = você foi o último vivo do time.` }),
      h('table', { class: 'pg-table' }, [
        h('tr', {}, [h('th', { text: '' }), h('th', { text: 'Você' }), h('th', { text: 'Média' })]),
        ...d.rows.map((r) => h('tr', { class: r.better > 0 ? 'good' : r.better < 0 ? 'bad' : '' }, [
          h('td', {}, [r.label, r.detail ? h('span', { class: 'detail', text: ` (${r.detail})` }) : null]),
          h('td', { class: 'me', text: String(r.me) }),
          h('td', { text: String(r.ref) })
        ]))
      ]),
      h('div', { class: 'label', text: 'O que melhorar' }),
      d.tips.length
        ? h('ul', { class: 'pg-tips' }, d.tips.map((t) => h('li', { text: t })))
        : h('div', { class: 'muted', text: 'Nada abaixo da média de forma relevante nos duelos.' })
    ];
  }

  // ---------- economia ----------
  function economyView(res) {
    const e = res.economy;
    if (!e) return [h('div', { class: 'empty', text: 'Sem partidas guardadas ainda.' })];
    const cmpTable = (head, rows, cells) => h('table', { class: 'pg-table' }, [
      h('tr', {}, head.map((t) => h('th', { text: t }))),
      ...rows.map(cells)
    ]);
    return [
      h('div', { class: 'muted small', text: `Todas as ${e.games} partidas guardadas, contra a mesma função e elo. Eco = menos de 1500 em equipamento; meia = até 3300; completa = 3300 ou mais. Pistols (rounds 1 e 13) ficam de fora, menos na linha deles.` }),
      cmpTable(['', 'Você', 'Média'], e.rows, (r) => h('tr', { class: r.better > 0 ? 'good' : r.better < 0 ? 'bad' : '' }, [
        h('td', {}, [r.label, r.detail ? h('span', { class: 'detail', text: ` (${r.detail})` }) : null]),
        h('td', { class: 'me', text: String(r.me) }),
        h('td', { text: String(r.ref) })
      ])),
      h('div', { class: 'label', text: 'Como você compra (% dos rounds)' }),
      cmpTable(['', 'Você', 'Média'], e.share, (s) => h('tr', {}, [
        h('td', { text: s.buy }), h('td', { class: 'me', text: `${s.me}%` }), h('td', { text: `${s.ref}%` })
      ])),
      h('div', { class: 'label', text: 'Suas armas (arma principal do round)' }),
      cmpTable(['', 'Rounds', 'Abates/round'], e.weapons, (w) => h('tr', {}, [
        h('td', { text: w.name }), h('td', { text: String(w.rounds) }), h('td', { class: 'me', text: String(w.kpr) })
      ])),
      h('div', { class: 'label', text: 'O que melhorar' }),
      e.tips.length
        ? h('ul', { class: 'pg-tips' }, e.tips.map((t) => h('li', { text: t })))
        : h('div', { class: 'muted', text: 'Nada abaixo da média de forma relevante na economia.' })
    ];
  }

  // ---------- meta de treino ----------
  async function applyGoal(promise) {
    const r = await promise;
    if (!r.ok) return flash(r.error);
    stats.res.goal = r.goal;
    stats.pickingGoal = false;
    renderStats();
  }

  function goalPicker(res) {
    const sug = res.goalSuggestion;
    const rowRef = (key) => {
      const row = res.overview && res.overview.rows.find((x) => x.key === key);
      return row && typeof row.ref === 'number' ? row.ref : '';
    };
    const select = h('select', { class: 'goal-select' }, res.goalOptions.map((o) =>
      h('option', { value: o.key, text: `${o.label} (${o.higherBetter ? 'subir' : 'baixar'})` })));
    const target = h('input', { type: 'number', step: 'any', min: '0', class: 'goal-target' });
    select.value = sug ? sug.key : res.goalOptions[0].key;
    target.value = sug ? sug.target : rowRef(select.value);
    select.addEventListener('change', () => { target.value = rowRef(select.value); });

    const kids = [h('div', { class: 'muted small', text: 'Escolha uma métrica pra focar. O app acompanha cada partida a partir de agora contra o alvo. A meta é batida quando a média das últimas 5 partidas chega no alvo.' })];
    if (sug) {
      kids.push(h('div', { class: 'goal-sug' }, [
        h('div', { text: `Sugestão: ${sug.label}. Você está em ${sug.me}, a média da sua função e elo é ${sug.target}.` }),
        h('button', { class: 'btn primary', text: `Focar em ${sug.label}`, onclick: () => applyGoal(window.api.setGoal({ key: sug.key, target: sug.target })) })
      ]));
    }
    kids.push(
      h('div', { class: 'label', text: 'Ou escolha' }),
      h('div', { class: 'goal-form' }, [
        select,
        h('label', { class: 'muted small' }, ['alvo ', target]),
        h('button', { class: 'btn', text: 'Começar', onclick: () => applyGoal(window.api.setGoal({ key: select.value, target: target.value })) })
      ])
    );
    if (res.goal) kids.push(h('button', { class: 'link', text: 'cancelar', onclick: () => { stats.pickingGoal = false; renderStats(); } }));
    return kids;
  }

  function progressBar(pct) {
    const fill = h('div', { class: 'goal-fill' });
    fill.style.width = `${pct.toFixed(0)}%`; // via CSSOM: o CSP da página bloqueia o atributo style
    return h('div', { class: 'goal-bar', title: 'Do ponto de partida até o alvo' }, [fill]);
  }

  function goalView(res) {
    const g = res.goal;
    if (!g || stats.pickingGoal) return goalPicker(res);
    const sign = g.higherBetter ? '≥' : '≤';
    // barra: ponto de partida -> alvo, marcando onde está sua média
    let pct = 0;
    if (g.baseline !== null && g.average !== null && g.target !== g.baseline) {
      pct = Math.max(0, Math.min(100, (100 * (g.average - g.baseline)) / (g.target - g.baseline)));
    }
    const kids = [
      h('div', { class: 'goal-head' }, [
        h('b', { text: `Meta: ${g.label} ${sign} ${g.target}${g.unit}` }),
        h('span', { class: 'muted small', text: ` desde ${shortDate(g.startedAt)}` })
      ]),
      g.done ? h('div', { class: 'goal-line hit', text: `✓ Meta batida! Média das últimas ${g.needGames} partidas no alvo. Escolha a próxima.` }) : null,
      h('table', { class: 'pg-table' }, [
        h('tr', {}, [h('td', { text: 'Antes da meta (10 partidas)' }), h('td', { class: 'me', text: g.baseline === null ? '—' : `${g.baseline}${g.unit}` })]),
        h('tr', {}, [h('td', { text: `Média desde o início (${g.games} partidas)` }), h('td', { class: 'me', text: g.average === null ? '—' : `${g.average}${g.unit}` })]),
        h('tr', {}, [h('td', { text: 'Última partida' }), h('td', { class: 'me', text: g.last === null ? '—' : `${g.last}${g.unit} ${g.lastHit ? '✓' : '✗'}` })]),
        h('tr', {}, [h('td', { text: 'Partidas no alvo' }), h('td', { class: 'me', text: `${g.hits} de ${g.games}` })])
      ]),
      g.baseline !== null && g.average !== null ? progressBar(pct) : null,
      g.baseline !== null && g.average !== null ? h('div', { class: 'muted small', text: `${pct.toFixed(0)}% do caminho entre ${g.baseline}${g.unit} e ${g.target}${g.unit}` }) : null,
      g.points.length
        ? sparkline({ label: g.label, points: g.points.map((p) => ({ ...p, ref: g.target })) }, 'alvo')
        : h('div', { class: 'muted', text: 'Jogue uma competitiva: o progresso aparece aqui quando a partida acabar.' }),
      g.points.length ? h('div', { class: 'legend' }, [h('span', { class: 'key key-line' }), 'você', h('span', { class: 'key key-ref' }), 'alvo']) : null,
      h('div', { class: 'label', text: 'Como treinar' }),
      h('ul', { class: 'pg-tips' }, g.drills.map((t) => h('li', { text: t }))),
      h('div', { class: 'goal-actions' }, [
        h('button', { class: 'btn', text: 'Trocar meta', onclick: () => { stats.pickingGoal = true; renderStats(); } }),
        h('button', { class: 'btn', text: 'Encerrar meta', onclick: () => applyGoal(window.api.clearGoal()) })
      ])
    ];
    return kids;
  }

  // ---------- rank e RR ----------
  const signed = (n) => `${n > 0 ? '+' : ''}${n}`;
  const rrClass = (n) => (n > 0 ? 'rr-up' : n < 0 ? 'rr-down' : '');
  const dayName = (key) => {
    const [y, m, d] = key.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return `${dt.toLocaleDateString('pt-BR', { weekday: 'short' })} ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}`;
  };

  function dayCard(title, d) {
    return [
      h('div', { class: 'label', text: title }),
      h('div', { class: 'rr-day' }, [
        h('div', { class: 'rr-big ' + rrClass(d.change), text: `${signed(d.change)} RR` }),
        h('div', { class: 'muted small', text: `${d.games} partida(s) · ${d.wins}V ${d.losses}D · terminou em ${d.end}` })
      ]),
      h('table', { class: 'pg-table' }, [
        h('tr', {}, [h('th', { text: '' }), h('th', { text: 'Agente' }), h('th', { text: '' }), h('th', { text: 'RR' })]),
        ...d.matches.map((g) => h('tr', {}, [
          h('td', { text: g.map || '—' }),
          h('td', { text: g.agent || '—' }),
          h('td', { class: g.won ? 'rr-up' : 'rr-down', text: g.won ? 'V' : 'D' }),
          h('td', { class: 'me ' + rrClass(g.change), text: signed(g.change) })
        ]))
      ])
    ];
  }

  function rankView(res) {
    const r = res.rr;
    if (!r) return [h('div', { class: 'empty', text: 'Sem dados de RR ainda. Clique em ↻.' })];
    const t = r.today;
    return [
      h('div', { class: 'pg-summary' }, [
        h('span', { class: 'badge', text: r.current }),
        h('span', { class: 'badge ' + (t ? (t.change >= 0 ? 'ok' : 'warn') : ''), text: t ? `hoje: ${signed(t.change)} RR` : 'hoje: sem partidas' })
      ]),
      h('div', { class: 'muted small', text: 'O dia de jogatina vira às 6 h: partidas de madrugada contam no dia anterior.' }),
      ...(t ? dayCard('Hoje', t) : r.days[0] ? dayCard(`Último dia (${dayName(r.days[0].key)})`, r.days[0]) : []),
      h('div', { class: 'label', text: 'Dias anteriores' }),
      h('table', { class: 'pg-table' }, [
        h('tr', {}, [h('th', { text: '' }), h('th', { text: 'Partidas' }), h('th', { text: 'V-D' }), h('th', { text: 'RR' })]),
        ...r.days.map((d) => h('tr', {}, [
          h('td', { text: dayName(d.key) }),
          h('td', { text: String(d.games) }),
          h('td', { text: `${d.wins}-${d.losses}` }),
          h('td', { class: 'me ' + rrClass(d.change), text: signed(d.change) })
        ]))
      ]),
      h('div', { class: 'trend' }, [
        h('div', { class: 'trend-head' }, [h('b', { text: 'RR nas últimas partidas' }), h('span', { class: 'trend-dir', text: r.current })]),
        sparkline({
          label: 'RR',
          points: r.series,
          tip: (p) => [p.rank, `${signed(p.change)} RR · ${p.won ? 'Vitória' : 'Derrota'}`, `${shortDate(p.date)} · ${p.map || ''}${p.agent ? ' · ' + p.agent : ''}`]
        })
      ]),
      h('div', { class: 'muted small', text: `${r.stored} partidas com RR guardadas. A API só devolve as últimas 20; o resto o app vai juntando.` })
    ];
  }

  // ---------- outro jogador ----------
  // buscas recentes ficam só neste PC (localStorage)
  const player = { query: '', loading: false, res: null };
  const recentPlayers = () => { try { return JSON.parse(store.get('recentPlayers', '[]')); } catch { return []; } };

  async function lookup(riotId) {
    player.query = riotId;
    player.loading = true;
    renderStats();
    player.res = await window.api.lookupPlayer(riotId);
    player.loading = false;
    if (player.res.ok) {
      store.set('recentPlayers', JSON.stringify([player.res.riotId, ...recentPlayers().filter((x) => x.toLowerCase() !== player.res.riotId.toLowerCase())].slice(0, 6)));
    }
    renderStats();
  }

  function playerView() {
    const input = h('input', { type: 'text', class: 'player-input', placeholder: 'Nome#TAG', maxlength: '42', value: player.query });
    const go = () => input.value.trim() && lookup(input.value.trim());
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    const recents = recentPlayers();
    const r = player.res;
    const kids = [
      h('div', { class: 'player-form' }, [input, h('button', { class: 'btn primary', text: 'Ver', onclick: go, disabled: player.loading ? '' : null })]),
      recents.length ? h('div', { class: 'chips small' }, recents.map((id) => h('button', { class: 'chip', text: id, onclick: () => lookup(id) }))) : null,
      h('div', { class: 'muted small', text: 'Últimas 10 competitivas da pessoa, comparadas com quem jogou nos lobbies dela. Gasta 2 chamadas da sua chave; nada dessa pessoa é guardado.' })
    ];
    if (player.loading) return [...kids, h('div', { class: 'empty', text: `Buscando ${player.query}…` })];
    if (!r) return kids;
    if (!r.ok) return [...kids, h('div', { class: 'error', text: r.error })];
    return [
      ...kids,
      h('div', { class: 'label', text: r.riotId }),
      ...overviewView(r.overview, null),
      ...breakdownTable('Por mapa', r.maps),
      ...breakdownTable('Por agente', r.agents)
    ];
  }

  const VIEWS = {
    overview: (res) => overviewView(res.overview, res.rr),
    rank: rankView,
    last: (res) => (res.last ? lastView(res.last, res.goal) : [h('div', { class: 'empty', text: 'A última partida precisa da API. Tente ↻ em 1 minuto.' })]),
    trend: (res) => trendView(res.trends),
    maps: mapsView,
    deaths: deathsView,
    duels: duelsView,
    economy: economyView,
    goal: goalView,
    player: playerView,
    lineups: () => []
  };

  function renderStats() {
    for (const t of Object.keys(VIEWS)) $(`tab-${t}`).classList.toggle('active', stats.tab === t);
    const onLineups = stats.tab === 'lineups';
    $('lineups').hidden = !onLineups;
    $('stats-body').hidden = onLineups;
    $('btn-add').hidden = !onLineups;
    if (onLineups) return;
    const body = $('stats-body');
    const res = stats.res;
    if (stats.loading && !res) return body.replaceChildren(h('div', { class: 'empty', text: 'Buscando suas partidas…' }));
    if (!res) return body.replaceChildren();
    if (!res.ok) return body.replaceChildren(h('div', { class: 'error', text: res.error }));
    const kids = [res.warning ? h('div', { class: 'warn-line', text: res.warning }) : null, ...VIEWS[stats.tab](res)].filter(Boolean);
    body.replaceChildren(...(FULL ? groupForFull(kids) : kids));
  }

  // Tela cheia: quebra a aba em blocos (cada título, gráfico ou minimapa começa um) pra
  // virarem colunas. O que vem antes do primeiro bloco é o cabeçalho, de largura inteira.
  function groupForFull(kids) {
    const starts = (el) => el.classList && ['label', 'trend', 'dm-wrap'].some((c) => el.classList.contains(c));
    const groups = [h('div', { class: 'full-head' })];
    for (const el of kids) {
      if (starts(el)) groups.push(h('div', { class: 'full-card' }));
      groups[groups.length - 1].append(el);
    }
    return groups.filter((g) => g.childNodes.length);
  }

  async function refreshStats(opts) {
    stats.loading = true;
    $('btn-refresh').disabled = true;
    renderStats();
    stats.res = await window.api.getStats(opts);
    stats.loading = false;
    $('btn-refresh').disabled = false;
    renderStats();
  }

  for (const t of Object.keys(VIEWS)) $(`tab-${t}`).addEventListener('click', () => { stats.tab = t; renderStats(); });
  $('btn-refresh').addEventListener('click', () => refreshStats());
  $('btn-full').addEventListener('click', () => window.api.openDashboard());
  // partida acabou: abre direto na última partida
  window.api.onStats((res) => { stats.res = res; stats.tab = 'last'; renderStats(); });
  refreshStats(FULL ? { cached: true } : undefined);

  // ---------- configurações ----------
  function openSettings() {
    $('s-riotid').value = state.config.riotId || '';
    $('s-key').value = '';
    $('s-key').placeholder = state.hasKey ? 'Salva. Deixe em branco pra manter' : 'Cole a chave aqui';
    $('s-hotkey').value = state.config.hotkey || 'F8';
    $('s-detect').checked = state.config.mode !== 'manual';
    $('s-error').textContent = '';
    $('settings').hidden = false;
    $('stats').hidden = true;
    $('s-riotid').focus();
  }

  function closeSettings() {
    $('settings').hidden = true;
    $('stats').hidden = false;
  }

  $('btn-settings').addEventListener('click', () => ($('settings').hidden ? openSettings() : closeSettings()));
  $('s-cancel').addEventListener('click', closeSettings);
  $('s-key-link').addEventListener('click', () => window.api.openExternal('https://api.henrikdev.xyz/dashboard/'));
  $('settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    const res = await window.api.saveSettings({
      riotId: $('s-riotid').value,
      henrikKey: $('s-key').value,
      hotkey: $('s-hotkey').value,
      detect: $('s-detect').checked
    });
    $('s-key').value = '';
    if (!res.ok) { $('s-error').textContent = res.error; return; }
    state.config = res.config;
    state.hasKey = res.hasKey;
    state.agentNames = res.agentNames || [];
    state.hotkeyOk = res.hotkeyOk;
    state.detector = res.detector;
    renderFooter();
    closeSettings();
    if (res.accountChanged) flash('Conta trocada. O histórico da anterior ficou em history.old.json.');
    refreshStats();
  });

  // comandos do menu da bandeja
  window.api.onCommand((c) => {
    if (c === 'refresh') { closeSettings(); refreshStats(); }
    if (c === 'settings') openSettings();
  });

  // ---------- carga ----------
  async function load() {
    const res = await window.api.getData();
    state.config = res.config;
    state.data = res.data && res.data.maps ? res.data : { maps: [], agents: {} };
    state.errors = res.errors || [];
    state.hotkeyOk = res.hotkeyOk;
    state.detector = res.detector;
    state.hasKey = res.hasKey;
    state.agentNames = res.agentNames || [];

    const agents = [...new Set([...Object.keys(state.data.agents || {}), ...(state.agentNames || [])])].sort();
    const wanted = store.get('agent', state.config.agent);
    state.agent = agents.includes(wanted) ? wanted
      : agents.includes(state.config.agent) ? state.config.agent
      : agents[0] || null;

    const ids = state.data.maps.map((m) => m.id);
    const savedMap = store.get('map', null);
    if (!ids.includes(state.map)) {
      state.map = ids.includes(savedMap) ? savedMap
        : (state.data.maps.find((m) => m.inRotation) || state.data.maps[0] || {}).id || null;
    }

    renderErrors();
    renderAgent();
    renderMaps();
    renderFilters();
    renderList();
    applyDetected();
    renderFooter();
    // primeira vez: sem conta configurada, abre direto nas configurações
    if (!state.hasKey || !state.config.riotId) openSettings();
  }

  window.api.onDataChanged(() => load());

  window.api.onDetector((s) => {
    state.detector = s;
    applyDetected();
    renderFooter();
  });

  $('agent').addEventListener('change', (e) => {
    state.agent = e.target.value;
    store.set('agent', state.agent);
    renderAgent();
    renderMaps();
    renderFilters();
    renderList();
  });
  $('btn-reload').addEventListener('click', load);
  $('btn-hide').addEventListener('click', () => window.api.hide());
  $('btn-quit').addEventListener('click', () => window.api.quit());
  $('opacity').addEventListener('input', (e) => window.api.setOpacity(Number(e.target.value) / 100));

  load();
})();
