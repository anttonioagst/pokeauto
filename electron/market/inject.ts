// Overlay injetado na janela do jogo (modo Visualizar): etiqueta de preço nos anúncios do Mercado.
// Self-contained (roda no mundo da página). Lógica de avaliação espelha electron/market/evaluator.ts.
// Baseado em hook.js + radar-nucleo.js + etiquetas.js (Multideck, MIT).
// Sem backticks nem interpolação dentro do script: é uma string crua.

export const MARKET_OVERLAY_JS = String.raw`(() => {
  if (window.top !== window || window.__pokeautoMarket || !/(^|\.)pokeidle\.io$/.test(location.hostname)) return;
  Object.defineProperty(window, '__pokeautoMarket', { value: true });

  // ───────── escuta do socket (Proxy mantém prototype/instanceof) ─────────
  const listeners = new Set();
  const WANT = new Set(['welcome', 'estado', 'market']);
  const bus = {
    socket: null,
    send(obj) { if (bus.socket && bus.socket.readyState === 1) { nativeSend.call(bus.socket, JSON.stringify(obj)); return true; } return false; },
    ok: () => !!bus.socket && bus.socket.readyState === 1,
  };
  const emit = (m) => { for (const f of listeners) { try { f(m); } catch (e) {} } };
  const Native = window.WebSocket;
  const nativeSend = Native && Native.prototype && Native.prototype.send;
  if (typeof Native !== 'function') return;
  const sameHost = (u) => { try { return new URL(String(u), location.href).host === location.host; } catch (e) { return false; } };
  const watched = new WeakSet();
  function watch(ws) {
    bus.socket = ws;
    emit({ t: '__newSocket' });
    if (watched.has(ws)) return;
    watched.add(ws);
    ws.addEventListener('message', (e) => {
      if (ws !== bus.socket || typeof e.data !== 'string') return;
      const head = /^\{"t":"([^"]*)"/.exec(e.data);
      if (head && !WANT.has(head[1])) return;
      let m; try { m = JSON.parse(e.data); } catch (err) { return; }
      emit(m);
    });
  }
  window.WebSocket = new Proxy(Native, {
    construct(target, args, nt) {
      const ws = Reflect.construct(target, args, nt);
      try { if (sameHost(args[0])) watch(ws); } catch (e) {}
      return ws;
    },
  });
  // O jogo pode já ter aberto o socket antes da injeção: pega no próximo send (ping).
  try {
    Native.prototype.send = function (d) {
      try { if (this !== bus.socket && this.url && sameHost(this.url)) watch(this); } catch (e) {}
      return nativeSend.call(this, d);
    };
  } catch (e) {}

  // ───────── avaliador (espelho de evaluator.ts) ─────────
  const VERDICTS = [
    { id: 'exceptional', name: 'EXCEPCIONAL', upTo: 0.65 }, { id: 'great', name: 'ÓTIMO', upTo: 0.8 },
    { id: 'good', name: 'BOM', upTo: 0.92 }, { id: 'fair', name: 'JUSTO', upTo: 1.08 }, { id: 'expensive', name: 'CARO', upTo: Infinity },
  ];
  const MIN_REFS = 3, MIN_EXC = 6, HALF = 7, DAY = 86400000;
  const STEPS = [{ g: 0.35, a: 8, p: 0.12 }, { g: 0.7, a: 15, p: 0.25 }, { g: 1.2, a: 25, p: 0.4 }];
  let gradeOf = null, skew = 0;
  const profile = (f) => {
    if (!f || !(Number(f.speciesId) > 0)) return null;
    let g = null;
    try { g = gradeOf ? gradeOf(f) : (f.nota != null && Number.isFinite(Number(f.nota)) ? Number(f.nota) : null); } catch (e) { g = null; }
    return { sp: Number(f.speciesId), sh: !!f.shiny, pot: Math.min(5, Math.max(1, Number(f.potencia) || 1)), tm: !!f.tmElemental, lv: Math.max(1, Number(f.level) || 1), grade: Number.isFinite(g) ? g : null };
  };
  const reduce = (l) => {
    if (!l || l.tipo !== 'pokemon' || !l.ficha || l.ficha.leilao === true) return null;
    const p = profile(l.ficha), price = Number(l.bruto) / Math.max(1, Number(l.qtd) || 1), at = Number(l.em);
    if (!p || !(price > 0) || !Number.isFinite(at) || (l.moeda !== 'orb' && l.moeda !== 'gold')) return null;
    return Object.assign({}, p, { price: price, currency: l.moeda, at: at });
  };
  const comparables = (t, cur, sales) => {
    const base = (sales || []).filter((v) => v.sp === t.sp && v.sh === t.sh && v.pot === t.pot && v.tm === t.tm && v.currency === cur);
    let l = [];
    for (const d of STEPS) {
      const tol = Math.max(d.a, t.lv * d.p);
      l = base.filter((v) => Math.abs(v.lv - t.lv) <= tol && (t.grade == null || v.grade == null || Math.abs(v.grade - t.grade) <= d.g));
      if (l.length >= MIN_REFS) return l;
    }
    return l;
  };
  const weight = (v, t, now) => {
    const rec = Math.pow(0.5, Math.max(0, (now - v.at) / DAY) / HALF);
    const dg = t.grade == null || v.grade == null ? 0 : Math.abs(v.grade - t.grade);
    return rec / (1 + dg * 2 + Math.abs(v.lv - t.lv) / t.lv);
  };
  const quantile = (pairs, q) => {
    const l = pairs.filter((p) => p.w > 0).sort((a, b) => a.v - b.v);
    if (!l.length) return null;
    const total = l.reduce((s, p) => s + p.w, 0);
    let acc = 0;
    for (const p of l) { acc += p.w; if (acc >= q * total - total * 1e-9) return p.v; }
    return l[l.length - 1].v;
  };
  const verdictOf = (r, n) => { for (const v of VERDICTS) if (r <= v.upTo) return v.id === 'exceptional' && n < MIN_EXC ? 'great' : v.id; return 'expensive'; };
  const valueOf = (t, cur, sales, now) => {
    const refs = comparables(t, cur, sales);
    if (refs.length < MIN_REFS) return { n: refs.length, value: null };
    return { n: refs.length, value: quantile(refs.map((v) => ({ v: v.price, w: weight(v, t, now) })), 0.5) };
  };
  const evaluate = (t, price, cur, sales, now) => {
    if (!t || !(price > 0)) return { verdict: 'insufficient', n: 0 };
    const e = valueOf(t, cur, sales, now);
    if (e.value == null || !(e.value > 0)) return { verdict: 'insufficient', n: e.n };
    return { verdict: verdictOf(price / e.value, e.n), n: e.n };
  };
  // Espelho de backtestPriceConfidence: walk-forward, acerto = valor estimado a até 25% do preço real.
  const backtest = (sales, cur) => {
    const ordered = sales.filter((s) => s.currency === cur).sort((a, b) => a.at - b.at);
    const prev = [];
    let hits = 0, evaluated = 0;
    for (let start = 0; start < ordered.length;) {
      let end = start;
      while (end < ordered.length && ordered[end].at === ordered[start].at) {
        const s = ordered[end++];
        const e = valueOf(s, cur, prev, s.at);
        if (e.value == null) continue;
        evaluated++;
        if (Math.abs(e.value - s.price) <= s.price * 0.25) hits++;
      }
      for (const s of ordered.slice(start, end)) prev.push(s);
      start = end;
    }
    return { evaluated: evaluated, acc: evaluated ? Math.round(100 * hits / evaluated) : null, reliable: evaluated >= 10 };
  };
  const nameOf = (id) => { const v = VERDICTS.find((x) => x.id === id); return v ? v.name : 'POUCAS VENDAS'; };

  // ───────── catálogo/nota do próprio jogo ─────────
  const species = new Map();
  (async () => {
    for (const f of ['/assets/creatures.json', '/assets/creatures-novos.json', '/assets/creatures-outland-novos.json', '/assets/creatures-formas.json']) {
      try { const j = await fetch(f).then((r) => (r.ok ? r.json() : null)); for (const c of (j && j.creatures) || []) if (c && c.pokeId) species.set(c.pokeId, c); } catch (e) {}
    }
    try {
      const np = await import('/shared/nota-pokemon.mjs');
      gradeOf = (f) => np.notaDePokemon(f, species.get(Number(f.speciesId)) || null);
    } catch (e) { gradeOf = null; }
    paint();
  })();

  // ───────── pedidos em fila: 1 por vez, 1,5 s de folga ─────────
  const now = () => Date.now();
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
  const queue = [];
  let pending = null, last = 0, seq = 800000 + Math.floor(Math.random() * 90000);
  setInterval(() => {
    if (pending && now() - pending.at > 8000) { const p = pending; pending = null; try { p.cb(null); } catch (e) {} }
    if (pending || !queue.length || now() - last < 1500 || !bus.ok()) return;
    pending = queue.shift();
    pending.at = last = now();
    if (!bus.send(pending.msg)) { const p = pending; pending = null; try { p.cb(null); } catch (e) {} }
  }, 250);

  const TTL = 20 * 60000;
  const cache = new Map();
  function salesOf(sp, sh, cur, cb) {
    const k = sp + ':' + (sh ? 1 : 0) + ':' + cur;
    let c = cache.get(k);
    if (!c) { const s = read('pokeauto-mkt:' + k); if (s && now() - s.at < TTL) cache.set(k, c = { at: s.at, sales: s.sales, waiting: [] }); }
    if (c && c.sales && now() - c.at < TTL) return cb(c.sales);
    if (c && c.loading) { c.waiting.push(cb); return; }
    cache.set(k, c = { at: 0, sales: null, loading: true, waiting: [cb] });
    const s = ++seq;
    const sp0 = species.get(sp);
    const msg = { t: 'market.historicoGlobal', pagina: 0, seq: s, tipo: 'pokemon', moeda: cur, busca: sp0 ? sp0.name : '#' + sp };
    if (sh) msg.soShiny = 1;
    queue.push({ msg: msg, match: (m) => m.aba === 'historicoGlobal' && m.seq === s, cb: (m) => {
      const sales = [];
      for (const l of (m && m.linhas) || []) if (Number(l && l.ficha && l.ficha.speciesId) === sp) { const v = reduce(l); if (v) sales.push(v); }
      c.loading = false;
      if (m) { c.sales = sales; c.at = now(); write('pokeauto-mkt:' + k, { at: c.at, sales: sales }); } else c.at = now() - TTL + 60000;
      for (const f of c.waiting.splice(0)) { try { f(c.sales || [], !c.sales); } catch (e) {} }
    } });
  }

  // ───────── anúncios → avaliação ─────────
  const verdicts = new Map();
  let grid = [];
  function appraise(a) {
    if (!a || a.tipo !== 'pokemon' || !a.ficha || a.ficha.leilao === true) return;
    const p = profile(a.ficha);
    if (!p) return;
    const prev = verdicts.get(a.id);
    if (prev && prev.price === a.preco && now() - prev.ts < TTL) return;
    salesOf(p.sp, p.sh, a.moeda, (sales, failed) => {
      if (failed) return;
      const r = evaluate(p, Number(a.preco), a.moeda, sales, now() - skew);
      const bt = backtest(sales.filter((v) => v.sp === p.sp && v.sh === p.sh), a.moeda);
      verdicts.set(a.id, { price: a.preco, verdict: r.verdict, n: r.n, bt: bt, ts: now() });
      if (verdicts.size > 600) for (const key of verdicts.keys()) { if (verdicts.size <= 480) break; verdicts.delete(key); }
      paint();
    });
  }
  listeners.add((m) => {
    if (m.t === '__newSocket') { const p = pending; pending = null; if (p) { try { p.cb(null); } catch (e) {} } return; }
    if ((m.t === 'welcome' || m.t === 'estado') && m.estado && m.estado.servidorAgora) skew = now() - Number(m.estado.servidorAgora);
    if (m.t !== 'market') return;
    if (pending && pending.match(m)) { const p = pending; pending = null; try { p.cb(m); } catch (e) {} }
    if (Array.isArray(m.linhas) && (m.aba === 'vitrine' || m.aba === 'favoritos')) {
      grid = m.linhas.filter((a) => a && a.tipo !== 'diamante');
      for (const a of grid) if (a && a.tipo === 'pokemon') appraise(a);
      paint();
    }
  });

  // ───────── selos ─────────
  const CSS = '.pa-et{display:inline-flex;align-items:center;margin:3px 0 2px;padding:1px 7px;border-radius:999px;font:800 10px/1.6 system-ui,sans-serif;letter-spacing:.3px;white-space:nowrap;cursor:help}' +
    '.pa-et.v-exceptional{background:#ffd34d;color:#3b2400}.pa-et.v-great{background:#2fbf6b;color:#062814}.pa-et.v-good{background:#1f7a45;color:#d7ffe6}' +
    '.pa-et.v-fair{background:#3a3550;color:#d9d4ef}.pa-et.v-expensive{background:#7a2a36;color:#ffd9de}.pa-et.v-insufficient,.pa-et.v-loading{background:#2a2438;color:#9f97b8}';
  let scheduled = false;
  function paint() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(() => { scheduled = false; try { paintNow(); } catch (e) {} }, 250);
  }
  function paintNow() {
    const list = document.getElementById('cm-lista');
    if (!list) return;
    if (!document.getElementById('pa-et-css') && document.head) { const s = document.createElement('style'); s.id = 'pa-et-css'; s.textContent = CSS; document.head.appendChild(s); }
    const cards = [...list.querySelectorAll('.cm-card.poke')];
    const pokes = grid.filter((a) => a && a.tipo === 'pokemon' && a.ficha);
    if (!cards.length || cards.length !== pokes.length) return;
    cards.forEach((card, i) => {
      const a = pokes[i];
      const sub = card.querySelector('.cm-sub');
      const lv = sub && sub.textContent ? sub.textContent.replace(/\D/g, '') : '';
      if (lv && Number(lv) !== Number(a.ficha.level)) return;
      const it = verdicts.get(a.id);
      const mark = a.id + ':' + (it ? it.verdict : '-');
      if (card.dataset.paEt === mark) return;
      card.dataset.paEt = mark;
      const old = card.querySelector('.pa-et');
      if (old) old.remove();
      const el = document.createElement('span');
      el.className = 'pa-et v-' + (it ? it.verdict : 'loading');
      el.textContent = it ? nameOf(it.verdict) : '…';
      const btText = it && it.bt && it.bt.acc != null
        ? ' Acerto da mediana nesta espécie: ' + it.bt.acc + '% em ' + it.bt.evaluated + ' venda(s)' + (it.bt.reliable ? '' : ' (amostra pequena)') + '.' + (it.bt.reliable && it.bt.acc < 50 ? ' Preço instável: confira antes de comprar.' : '')
        : '';
      el.title = it ? 'Comparado com ' + it.n + ' venda(s) parecida(s) da Tabela de preços.' + btText : 'Carregando as vendas parecidas…';
      (card.querySelector('.cm-info') || card).insertAdjacentElement('afterbegin', el);
    });
  }
  const observe = () => {
    if (!document.body) { setTimeout(observe, 100); return; }
    new MutationObserver(paint).observe(document.body, { childList: true, subtree: true });
  };
  observe();
})();`;
