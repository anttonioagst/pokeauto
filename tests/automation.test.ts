import { describe, expect, it } from 'vitest';
import { DEFAULT_ROUTINES, DEFAULT_SNIPER, type RoutineId, type RoutineMark, type RoutinesConfig, type SniperConfig, type SpendData } from '../shared/types';
import { ActionGate, isSecurityError, tfaRequestReason } from '../electron/automation/gate';
import { chaveDoDiaSazonal, diaDoPasse, estadoDoPasse, pacoteAutoSet, preyFreeRolls, raidDaVez } from '../electron/automation/game-rules';
import { SpendLedger } from '../electron/automation/ledger';
import { CONFIRM_TIMEOUT_MS, RETRY_AFTER_MS, RoutineRunner } from '../electron/automation/routines';
import { RotomSniper, planSnipe } from '../electron/automation/sniper';
import { AutopilotEngine, DEFAULT_AUTOPILOT } from '../electron/autopilot/engine';
import { MetricsTracker, emptyEstado, mergeEstado, type Dict } from '../electron/pokeidle/protocol';

// Quinta 2026-12-10, 12:00 BRT: passe e Prey do dia abertos, inscrições do Raid abertas (terça 12:00 → segunda 16:00).
const T0 = Date.UTC(2026, 11, 10, 15, 0);

function makeGate(clock: { now: number }, opts: { paused?: () => boolean } = {}) {
  const raw: Dict[] = [];
  const logs: string[] = [];
  let haltSaved: string | null = null;
  const gate = new ActionGate({
    now: () => clock.now,
    rawSend: (m) => { raw.push(m); return true; },
    accountPaused: opts.paused ?? (() => false),
    globalPaused: () => false,
    onHaltChange: (r) => { haltSaved = r; },
    log: (_k, m) => logs.push(m),
  });
  return { gate, raw, logs, halt: () => haltSaved };
}

function harness(over: Partial<RoutinesConfig> = {}, estadoInit: Dict = {}) {
  const clock = { now: T0 };
  let paused = false;
  const g = makeGate(clock, { paused: () => paused });
  const cfg: RoutinesConfig = { ...DEFAULT_ROUTINES, enabled: true, passe: false, prey: false, potions: false, raid: false, showdown: false, ...over };
  const marks: Partial<Record<RoutineId, RoutineMark>> = {};
  let spend: SpendData | undefined;
  const ledger = new SpendLedger(() => spend, (d) => { spend = d; });
  const logs: string[] = [];
  const returned: string[] = [];
  const st = {
    estado: { nivel: 50, huntSlug: 'pidgey', passe: {}, automation: { autoPotion: true, autoRevive: true, autoVoltarHunt: true }, items: {}, ...estadoInit } as Dict,
    level: 50,
    supplies: { potions: 50 as number | null, revives: 20 as number | null },
  };
  const runner = new RoutineRunner({
    now: () => clock.now,
    serverNow: () => clock.now,
    estado: () => st.estado,
    level: () => st.level,
    supplies: () => st.supplies,
    minSupplies: () => ({ potions: 10, revives: 5 }),
    send: (m) => g.gate.send(m),
    blockReason: () => g.gate.blockReason(),
    noteSuccess: () => g.gate.noteSuccess(),
    config: () => cfg,
    ledger,
    marks: () => marks,
    setMark: (id, m) => { marks[id] = m; },
    log: (k, m) => logs.push(`${k}:${m}`),
    returnToHunt: (s) => returned.push(s),
    external: () => ({ marketEnabled: false, marketDryRun: true, autopilotMode: 'manual' }),
    random: () => 0,
  });
  /** Liga, espera o atraso inicial (30 s com random 0) e roda um tick. */
  const start = () => { runner.tick(); clock.now += 30_000; runner.tick(); };
  const view = (id: RoutineId) => runner.routineViews().find((v) => v.id === id)!;
  return { clock, cfg, runner, raw: g.raw, gate: g.gate, logs, marks, returned, st, ledger, start, view, setPaused: (v: boolean) => { paused = v; }, spend: () => spend };
}

// ------------------------------------------------------------------ regras do jogo
describe('regras do jogo (portadas do cliente)', () => {
  it('passe: disponível sem resgate hoje, feito com ultimo = hoje, VIP pendente reabre', () => {
    const hoje = diaDoPasse(T0);
    expect(estadoDoPasse({}, T0)).toEqual({ degrau: 1, jaPegouHoje: false, vipPendenteHoje: false });
    expect(estadoDoPasse({ ultimo: hoje - 1, degrau: 4 }, T0).degrau).toBe(5);
    expect(estadoDoPasse({ ultimo: hoje, degrau: 4 }, T0).jaPegouHoje).toBe(true);
    expect(estadoDoPasse({ ultimo: hoje, degrau: 4, vipAte: T0 + 1000 }, T0).vipPendenteHoje).toBe(true);
  });
  it('Prey: roletada grátis só na cartela sem bônus e sem lista; 2ª cartela só se liberada', () => {
    const dia = chaveDoDiaSazonal(T0);
    expect(preyFreeRolls({}, dia)).toEqual([0]);
    expect(preyFreeRolls({ preyCartela2: 1 }, dia)).toEqual([0, 1]);
    expect(preyFreeRolls({ prey: { dia, cartelas: [{ lista: [1, 2], pk: null }] } }, dia)).toEqual([]);
    // Cartela de outro dia sazonal não conta (virada das 18:00).
    expect(preyFreeRolls({ prey: { dia: '2000-01-01', cartelas: [{ bonus: 'x' }] } }, dia)).toEqual([0]);
  });
  it('auto.set reenvia todos os campos atuais e muda só o patch', () => {
    const msg = pacoteAutoSet({ autoBall: true, ballIds: [1], autoPotion: false, outro: 1 }, { autoPotion: true });
    expect(msg).toEqual({ t: 'auto.set', autoBall: true, ballIds: [1], autoPotion: true });
  });
});

// ------------------------------------------------------------------ gate
describe('ActionGate: limite, pausa, backoff e parada', () => {
  it('limite de rajada e por minuto', () => {
    const clock = { now: T0 };
    const { gate, raw } = makeGate(clock);
    for (let i = 0; i < 6; i++) expect(gate.send({ t: 'x' }).ok).toBe(true);
    const r = gate.send({ t: 'x' });
    expect(r.ok).toBe(false);
    expect(raw).toHaveLength(6);
    for (let i = 0; i < 4; i++) { clock.now += 10_000; for (let j = 0; j < 6; j++) gate.send({ t: 'x' }); }
    expect(gate.lastMinute()).toBe(30);
    clock.now += 10_000;
    expect(gate.send({ t: 'x' })).toEqual({ ok: false, reason: 'Limite de 30 mensagens por minuto' });
  });
  it('pausa da conta bloqueia envio automático, mas não o pedido manual', () => {
    const clock = { now: T0 };
    let paused = true;
    const { gate } = makeGate(clock, { paused: () => paused });
    expect(gate.send({ t: 'x' }).ok).toBe(false);
    expect(gate.sendManual({ t: 'hunt.select' }).ok).toBe(true);
    paused = false;
    expect(gate.send({ t: 'x' }).ok).toBe(true);
  });
  it('3 recusas seguidas logo após envios automáticos abrem backoff; recusa sem envio recente não conta', () => {
    const clock = { now: T0 };
    const { gate } = makeGate(clock);
    expect(gate.noteError()).toBe(false); // nada foi enviado
    for (let i = 0; i < 3; i++) { gate.send({ t: 'x' }); clock.now += 1000; gate.noteError(); clock.now += 3000; }
    expect(gate.blockReason()).toMatch(/recusas seguidas/);
    clock.now += 61_000;
    expect(gate.blockReason()).toBeNull();
    // Recusa depois de envio manual não entra na conta.
    const c2 = { now: T0 };
    const g2 = makeGate(c2).gate;
    g2.sendManual({ t: 'hunt.select' });
    expect(g2.noteError()).toBe(false);
  });
  it('2FA e sessão param a conta até Retomar', () => {
    const clock = { now: T0 };
    const { gate, halt } = makeGate(clock);
    expect(isSecurityError('auth.sessaoExpirada')).toBe(true);
    expect(isSecurityError('tfa.codigoInvalido')).toBe(true);
    expect(isSecurityError('market.semSaldo')).toBe(false);
    const why = tfaRequestReason({ k: 'tfaPedir', acao: 'compra' });
    expect(why).toMatch(/2FA para comprar no mercado/);
    gate.halt(why!);
    expect(halt()).toBe(why);
    expect(gate.send({ t: 'x' }).ok).toBe(false);
    clock.now += 3_600_000;
    expect(gate.blockReason()).toMatch(/Parada por segurança/);
    gate.resume();
    expect(halt()).toBeNull();
    expect(gate.send({ t: 'x' }).ok).toBe(true);
  });
});

// ------------------------------------------------------------------ rotinas
describe('RoutineRunner', () => {
  it('disponibilidade do passe: bloqueado abaixo do nível 10, feito quando o jogo mostra resgatado', () => {
    const h = harness({ passe: true });
    h.st.level = 5;
    h.runner.tick();
    expect(h.view('passe').state).toBe('blocked');
    h.st.level = 50;
    h.runner.tick();
    expect(h.view('passe').state).toBe('pending');
    h.st.estado = { ...h.st.estado, passe: { ultimo: diaDoPasse(T0), degrau: 3 } };
    h.runner.tick();
    expect(h.view('passe')).toMatchObject({ state: 'done', origin: 'game' });
  });

  it('desligadas não enviam nada; manual mostra o motivo', () => {
    const h = harness({ enabled: false, passe: true });
    h.start();
    h.clock.now += 120_000; h.runner.tick();
    expect(h.raw).toHaveLength(0);
    expect(h.view('vote')).toMatchObject({ mode: 'manual', state: 'pending' });
    expect(h.view('vote').message).toMatch(/captcha/);
    expect(h.view('topcatch').mode).toBe('manual');
  });

  it('fila: uma ação por vez, espaçamento, confirmação pela resposta e payload exato', () => {
    const h = harness({ passe: true, prey: true });
    h.runner.tick();
    expect(h.raw).toHaveLength(0); // atraso inicial
    h.clock.now += 30_000; h.runner.tick();
    expect(h.raw).toEqual([{ t: 'passe.resgatar' }]);
    h.clock.now += 9_000; h.runner.tick();
    expect(h.raw).toHaveLength(1); // passe ainda pendente: nada mais sai
    expect(h.view('passe').state).toBe('running');
    // Resposta do servidor confirma.
    h.runner.onMessage({ t: 'passe', resgate: { dia: 1 } });
    expect(h.marks.passe).toMatchObject({ origin: 'auto', period: `passe:${diaDoPasse(T0)}` });
    h.st.estado = { ...h.st.estado, passe: { ultimo: diaDoPasse(T0), degrau: 1 } };
    h.runner.tick();
    expect(h.view('passe')).toMatchObject({ state: 'done', origin: 'auto' });
    // Gap de 8 s (random 0) contado desde o envio do passe: já passou, então o Prey sai agora.
    h.runner.tick();
    expect(h.raw[1]).toEqual({ t: 'prey.roletar', cartela: 0, categoria: 'tudo', dia: chaveDoDiaSazonal(T0), n: 0 });
  });

  it('espaçamento: a próxima ação espera o gap mesmo com a anterior confirmada na hora', () => {
    const h = harness({ passe: true, prey: true });
    h.start();
    h.runner.onMessage({ t: 'passe', resgate: {} });
    h.st.estado = { ...h.st.estado, passe: { ultimo: diaDoPasse(T0), degrau: 1 } };
    h.clock.now += 1_000; h.runner.tick();
    expect(h.raw).toHaveLength(1);
    h.clock.now += 7_000; h.runner.tick();
    expect(h.raw).toHaveLength(2);
  });

  it('confirmação pelo estado do jogo (Prey roletado)', () => {
    const h = harness({ prey: true });
    h.start();
    expect(h.raw.at(-1)?.t).toBe('prey.roletar');
    const dia = chaveDoDiaSazonal(T0);
    h.st.estado = { ...h.st.estado, automation: { ...(h.st.estado.automation as Dict), prey: { dia, cartelas: [{ lista: [1, 2, 3], pk: null }] } } };
    h.clock.now += 1_000; h.runner.tick();
    expect(h.marks.prey?.origin).toBe('auto');
    expect(h.view('prey').state).toBe('done');
    expect(h.view('prey').message).toMatch(/escolher o pokémon/);
  });

  it('nunca "enviei, então deu certo": sem confirmação em 15 s conta como falha e espera para tentar de novo', () => {
    const h = harness({ passe: true });
    h.start();
    h.clock.now += CONFIRM_TIMEOUT_MS + 1; h.runner.tick();
    expect(h.marks.passe).toBeUndefined();
    expect(h.logs.some((l) => l.includes('o jogo não confirmou'))).toBe(true);
    expect(h.view('passe').state).toBe('waiting');
    h.clock.now += 60_000; h.runner.tick();
    expect(h.raw).toHaveLength(1);
    h.clock.now += RETRY_AFTER_MS; h.runner.tick();
    expect(h.raw).toHaveLength(2);
  });

  it('recusa do jogo vira mensagem em pt-BR e para depois de 3 tentativas', () => {
    const h = harness({ prey: true });
    h.start();
    expect(h.runner.onError({ chave: 'prey.jaRoletada', msg: '' })).toBe(true);
    expect(h.logs.at(-1)).toMatch(/A roleta grátis desta cartela já foi usada/);
    expect(h.view('prey').message).toMatch(/já foi usada/);
    for (let i = 0; i < 2; i++) {
      h.clock.now += RETRY_AFTER_MS + 1; h.runner.tick();
      h.runner.onError({ chave: 'prey.jaRoletada', msg: '' });
    }
    expect(h.raw).toHaveLength(3);
    h.clock.now += RETRY_AFTER_MS + 1; h.runner.tick();
    expect(h.raw).toHaveLength(3);
    expect(h.view('prey')).toMatchObject({ state: 'blocked' });
    expect(h.view('prey').message).toMatch(/Parei depois de 3 tentativas/);
  });

  it('recusa que chega tarde demais não é atribuída à rotina', () => {
    const h = harness({ prey: true });
    h.start();
    h.clock.now += 9_000;
    expect(h.runner.onError({ chave: 'x', msg: 'y' })).toBe(false);
  });

  it('pausa e parada por segurança seguram a fila', () => {
    const h = harness({ passe: true });
    h.setPaused(true);
    h.start();
    expect(h.raw).toHaveLength(0);
    expect(h.view('passe').message).toMatch(/Pausado nesta conta/);
    expect(h.runner.summary()).toMatch(/Pausado/);
    h.setPaused(false);
    h.gate.halt('o jogo pediu o código 2FA');
    h.runner.tick();
    expect(h.raw).toHaveLength(0);
    h.gate.resume();
    h.runner.tick();
    expect(h.raw).toEqual([{ t: 'passe.resgatar' }]);
  });

  it('ação que tira a conta da hunt pede a volta', () => {
    const h = harness({ passe: true });
    h.start();
    h.st.estado = { ...h.st.estado, huntSlug: 'outra' };
    h.runner.onMessage({ t: 'passe', resgate: {} });
    expect(h.returned).toEqual(['pidgey']);
  });

  it('poções: bloqueado sem permissão; com permissão manda auto.set completo e confirma pelo estado', () => {
    const auto = { autoBall: true, ballIds: [4], autoPotion: false, autoRevive: true, autoVoltarHunt: false };
    const h = harness({ potions: true }, { automation: auto });
    h.start();
    expect(h.raw).toHaveLength(0);
    expect(h.view('potions').state).toBe('blocked');
    h.cfg.fixAutomations = true;
    h.clock.now += 1_000; h.runner.tick();
    expect(h.raw[0]).toEqual({ t: 'auto.set', autoBall: true, ballIds: [4], autoPotion: true, autoRevive: true, autoVoltarHunt: true });
    h.st.estado = { ...h.st.estado, automation: { ...auto, autoPotion: true, autoVoltarHunt: true } };
    h.clock.now += 1_000; h.runner.tick();
    expect(h.view('potions')).toMatchObject({ state: 'done', origin: 'auto' });
    // Estoque baixo: avisa, não compra.
    h.st.supplies = { potions: 2, revives: 20 };
    h.runner.tick();
    expect(h.view('potions').message).toMatch(/estoque está baixo: poções 2\/10/);
  });

  it('Raid: consulta, simula sem permissão (dryRun), gasta 1 token com permissão e respeita o teto por edição', () => {
    const h = harness({ raid: true }, { items: { 70000: 2 } });
    const ed = raidDaVez(T0);
    h.start();
    expect(h.raw).toEqual([{ t: 'raid.info' }]);
    h.runner.onMessage({ t: 'raid', edicao: { id: ed.id }, eu: { inscrito: false } });
    h.clock.now += 1_000; h.runner.tick(); // confirma a consulta pelo estado
    h.clock.now += 10_000; h.runner.tick();
    expect(h.raw).toHaveLength(1); // simulação: nada enviado
    expect(h.logs.filter((l) => l.includes('[simulação] inscreveria no Raid'))).toHaveLength(1);
    h.clock.now += 10_000; h.runner.tick();
    expect(h.logs.filter((l) => l.includes('[simulação]'))).toHaveLength(1); // um aviso por período, sem spam
    h.cfg.raidSpendToken = true;
    h.clock.now += 10_000; h.runner.tick();
    expect(h.raw.at(-1)).toEqual({ t: 'raid.inscrever' });
    h.runner.onMessage({ t: 'raid', acao: 'inscreveu', edicao: { id: ed.id }, eu: { inscrito: true } });
    expect(h.ledger.raidTokensFor(ed.id)).toBe(1);
    expect(h.view('raid')).toMatchObject({ state: 'done', origin: 'auto' });
  });

  it('Raid: com 1 token já gasto na edição, não inscreve de novo', () => {
    const h = harness({ raid: true, raidSpendToken: true }, { items: { 70000: 5 } });
    const ed = raidDaVez(T0);
    h.ledger.addRaidToken(ed.id, T0);
    h.start();
    h.runner.onMessage({ t: 'raid', edicao: { id: ed.id }, eu: { inscrito: false } });
    h.clock.now += 20_000; h.runner.tick();
    h.clock.now += 20_000; h.runner.tick();
    expect(h.raw.filter((m) => m.t === 'raid.inscrever')).toHaveLength(0);
    expect(h.view('raid').message).toMatch(/Já gastei 1 Boss Token/);
  });

  it('Raid: recusa do servidor vira texto em pt-BR', () => {
    const h = harness({ raid: true, raidSpendToken: true }, { items: { 70000: 1 } });
    const ed = raidDaVez(T0);
    h.start();
    h.runner.onMessage({ t: 'raid', edicao: { id: ed.id }, eu: { inscrito: false } });
    h.clock.now += 20_000; h.runner.tick();
    h.runner.onMessage({ t: 'raid', recusa: 'raid.recusa.semToken' });
    expect(h.logs.at(-1)).toMatch(/Sem Boss Token/);
    expect(h.ledger.raidTokensFor(ed.id)).toBe(0);
  });

  it('Showdown: pede nível 100', () => {
    const h = harness({ showdown: true });
    h.start();
    expect(h.view('showdown')).toMatchObject({ state: 'blocked' });
    expect(h.raw).toHaveLength(0);
  });
});

// ------------------------------------------------------------------ ledger
describe('SpendLedger', () => {
  it('zera o gasto do dia na meia-noite de Brasília e mantém o token do Raid', () => {
    let d: SpendData | undefined;
    const l = new SpendLedger(() => d, (x) => { d = x; });
    l.add('sniperGold', 1500, T0);
    l.addRaidToken('gx-1', T0);
    expect(l.left('sniperGold', 2000, T0)).toBe(500);
    const nextDay = Date.UTC(2026, 11, 11, 3, 0); // 00:00 BRT
    expect(l.used('sniperGold', nextDay)).toBe(0);
    expect(l.raidTokensFor('gx-1')).toBe(1);
  });
});

// ------------------------------------------------------------------ sniper
describe('Rotom Sniper', () => {
  const tiers = [{ qtd: 3, preco: 100 }, { qtd: 5, preco: 150 }, { qtd: 10, preco: 300 }];

  it('planSnipe respeita preço máximo, quantidade e orçamento', () => {
    expect(planSnipe(tiers, 200, 6, 10_000)).toEqual({ qtd: 6, precoMax: 150, total: 750 });
    expect(planSnipe(tiers, 200, 20, 500)).toEqual({ qtd: 4, precoMax: 150, total: 450 });
    expect(planSnipe(tiers, 90, 20, 10_000).qtd).toBe(0);
  });

  function sniperHarness(over: Partial<SniperConfig> = {}) {
    const clock = { now: T0 };
    const g = makeGate(clock);
    const cfg: SniperConfig = { ...DEFAULT_SNIPER, enabled: true, targets: [{ itemId: '5', maxPrice: 200, maxQty: 6 }], ...over };
    let spend: SpendData | undefined;
    const ledger = new SpendLedger(() => spend, (d) => { spend = d; });
    const logs: string[] = [];
    const st = { gold: 1_000_000 as number | null };
    const s = new RotomSniper({
      now: () => clock.now, config: () => cfg, send: (m) => g.gate.send(m), blockReason: () => g.gate.blockReason(),
      noteSuccess: () => g.gate.noteSuccess(), gold: () => st.gold, itemName: (id) => `item ${id}`, tradable: () => new Set(['5']),
      ledger, log: (k, m) => logs.push(`${k}:${m}`), random: () => 0,
    });
    const quote = (seq: number) => ({ t: 'market', aba: 'cotacaoLote', seq, tipo: 'item', moeda: 'gold', itemId: 5, disponivel: 18, faixas: tiers });
    const firstQuote = () => { s.tick(); clock.now += 60_000; s.tick(); };
    return { clock, cfg, s, raw: g.raw, ledger, logs, st, quote, firstQuote };
  }

  it('nasce em simulação e desligado', () => {
    expect(DEFAULT_SNIPER.enabled).toBe(false);
    expect(DEFAULT_SNIPER.dryRun).toBe(true);
    expect(DEFAULT_ROUTINES.enabled).toBe(false);
    expect(DEFAULT_ROUTINES.raidSpendToken).toBe(false);
    expect(DEFAULT_ROUTINES.fixAutomations).toBe(false);
  });

  it('simulação: cota, registra o que compraria e não compra', () => {
    const h = sniperHarness();
    h.firstQuote();
    expect(h.raw).toEqual([{ t: 'market.cotarLote', tipo: 'item', itemId: 5, moeda: 'gold', qtd: 6, seq: 1 }]);
    h.s.onMessage(h.quote(1));
    expect(h.raw).toHaveLength(1);
    expect(h.logs.at(-1)).toMatch(/\[simulação\] Sniper compraria 6× item 5/);
    expect(h.ledger.used('sniperGold', h.clock.now)).toBe(0);
  });

  it('compra real só soma o gasto quando o jogo confirma', () => {
    const h = sniperHarness({ dryRun: false });
    h.firstQuote();
    h.s.onMessage(h.quote(1));
    expect(h.raw.at(-1)).toEqual({ t: 'market.comprarLote', tipo: 'item', itemId: 5, moeda: 'gold', qtd: 6, precoMax: 150, totalMax: 750 });
    expect(h.ledger.used('sniperGold', h.clock.now)).toBe(0);
    h.s.onMessage({ t: 'batalha', ev: [{ k: 'marketCompradoLote', itemId: 5, qtd: 6, total: 740 }] });
    expect(h.ledger.used('sniperGold', h.clock.now)).toBe(740);
    expect(h.s.status).toMatch(/Comprou 6× item 5/);
  });

  it('confirma pelo evento oficial sem itemId ({k:marketCompradoLote, qtd, total}) e ignora compra de outro item', () => {
    const h = sniperHarness({ dryRun: false });
    h.firstQuote();
    h.s.onMessage(h.quote(1));
    h.s.onMessage({ t: 'batalha', ev: [{ k: 'marketCompradoLote', itemId: 9, qtd: 1, total: 99 }] });
    expect(h.ledger.used('sniperGold', h.clock.now)).toBe(0);
    h.s.onMessage({ t: 'batalha', ev: [{ k: 'marketCompradoLote', qtd: 6, total: 740 }] });
    expect(h.ledger.used('sniperGold', h.clock.now)).toBe(740);
  });

  it('sem confirmação mas com o ouro caindo, o gasto entra no teto (até o total mandado)', () => {
    const h = sniperHarness({ dryRun: false });
    h.firstQuote();
    h.s.onMessage(h.quote(1));
    h.st.gold = 1_000_000 - 5_000; // caiu mais que o total por outro motivo: conta só até 750
    h.clock.now += 21_000; h.s.tick();
    expect(h.ledger.used('sniperGold', h.clock.now)).toBe(750);
    expect(h.logs.some((l) => l.includes('o ouro caiu'))).toBe(true);
  });

  it('teto diário e reserva de ouro limitam a compra', () => {
    const h = sniperHarness({ dryRun: false, dailyGoldCap: 500 });
    h.firstQuote();
    h.s.onMessage(h.quote(1));
    expect(h.raw.at(-1)).toMatchObject({ t: 'market.comprarLote', qtd: 4, totalMax: 450 });
    h.s.onMessage({ t: 'batalha', ev: [{ k: 'marketCompradoLote', itemId: 5, qtd: 4, total: 500 }] });
    h.clock.now += 10 * 60_000; h.s.tick();
    expect(h.raw.filter((m) => m.t === 'market.cotarLote')).toHaveLength(1);
    expect(h.s.status).toMatch(/teto diário/);
    // Reserva: com o ouro abaixo dela, não consulta.
    const r = sniperHarness({ dryRun: false, minGoldReserve: 100_000 });
    r.st.gold = 90_000;
    r.firstQuote();
    expect(r.raw).toHaveLength(0);
    expect(r.s.status).toMatch(/reserva/);
  });

  it('compra sem confirmação não conta como gasto; recusa é registrada', () => {
    const h = sniperHarness({ dryRun: false });
    h.firstQuote();
    h.s.onMessage(h.quote(1));
    h.clock.now += 21_000; h.s.tick();
    expect(h.logs.some((l) => l.includes('não foi confirmada'))).toBe(true);
    expect(h.ledger.used('sniperGold', h.clock.now)).toBe(0);
    const r = sniperHarness({ dryRun: false });
    r.firstQuote();
    r.s.onMessage(r.quote(1));
    expect(r.s.onError({ chave: 'market.semSaldo', msg: 'Ouro insuficiente' })).toBe(true);
    expect(r.s.status).toMatch(/recusou a compra: Ouro insuficiente/);
  });
});

// ------------------------------------------------------------------ Outland fallback
describe('Autopilot: Outland sem tier liberado', () => {
  it('cai para hunt normal com um único aviso, sem spam', () => {
    let now = 9_000_000;
    const sent: Dict[] = [];
    const logs: string[] = [];
    const hunts = [{ slug: 'a', nome: 'A', nivelMin: 1 }, { slug: 'b', nome: 'B', nivelMin: 10 }];
    const engine = new AutopilotEngine(
      {
        send: (m) => { sent.push(m); return true; },
        now: () => now,
        getEstado: () => mergeEstado(emptyEstado(), { nivel: 20 }),
        getCatalogs: () => ({ hunts }),
        metrics: new MetricsTracker(now),
        log: (d) => logs.push(d.message),
      },
      { ...DEFAULT_AUTOPILOT, mode: 'outland-farm' },
    );
    for (let i = 0; i < 30; i++) { engine.tick(); now += 5_000; }
    expect(logs.filter((l) => l.includes('Outland ainda não liberada'))).toHaveLength(1);
    expect(logs.some((l) => l.includes('Nenhum tier de Outland liberado'))).toBe(false);
    expect(sent.some((m) => m.t === 'hunt.select')).toBe(true);
    expect(sent.some((m) => m.t === 'outland.tier')).toBe(false);
    expect(engine.status().fallback).toMatch(/nível 20/);
  });
});
