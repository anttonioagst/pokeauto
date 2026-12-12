// Motor de rotinas do Autopilot: os objetivos diários e semanais viram tarefas automáticas.
// Cada tarefa tem disponibilidade (lida do estado do jogo), ação (payload igual ao do app.js v1.540.10),
// confirmação (estado ou resposta do servidor, nunca "enviei, então deu certo") e recusa em pt-BR.
// Fila por conta: uma ação por vez, espaçamento humano com variação, tudo pelo ActionGate.
// Puro: sem Electron, testável em Node.
import type { AutopilotMode, DecisionLog, RoutineId, RoutineMark, RoutineView, RoutinesConfig } from '../../shared/types';
import type { Dict } from '../pokeidle/protocol';
import { type SendResult, ERROR_ATTRIBUTION_MS, jitter } from './gate';
import {
  PASSE_NIVEL_MIN, RAID_TOKEN_ID, RAID_TOKEN_QTD, SHOWDOWN_NIVEL_MIN, type RaidInfo, type ShowdownInfo,
  automacoesDesligadas, chaveDoDiaSazonal, diaDoPasse, estadoDoPasse, pacoteAutoSet, parseRaidReply, parseShowdownReply,
  preyDoDia, preyFreeRolls, raidDaVez, raidInscricoesAbertas, showdownAberto,
} from './game-rules';
import type { SpendLedger } from './ledger';

/** Primeira ação depois de ficar online (deixa o welcome e o estado assentarem). */
export const FIRST_DELAY_MS: [number, number] = [30_000, 60_000];
/** Espaço entre duas ações, como uma pessoa clicando. */
export const GAP_MS: [number, number] = [8_000, 20_000];
/** Sem confirmação até aqui, a ação conta como falha. */
export const CONFIRM_TIMEOUT_MS = 15_000;
/** Resposta de raid.info / showdown.info vale por esse tempo. */
export const INFO_TTL_MS = 10 * 60_000;
/** Depois de uma recusa ou falta de confirmação, espera isso antes de tentar a mesma rotina. */
export const RETRY_AFTER_MS = 15 * 60_000;
/** Tentativas por rotina e período. */
export const MAX_ATTEMPTS = 3;

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Mesma semana do painel de Objetivos: segunda às 18:00 BRT (21:00 UTC). */
export const weekKey = (t: number): string => {
  const roll = 21 * HOUR;
  const monday = 4 * DAY;
  return String(Math.floor((t - roll - monday) / (7 * DAY)) * 7 * DAY + monday + roll);
};

export interface RoutineDeps {
  now(): number;
  /** Relógio do servidor (estado.servidorAgora + deslocamento). */
  serverNow(): number;
  estado(): Dict;
  level(): number;
  /** Estoque de poções e revives (null = desconhecido). */
  supplies(): { potions: number | null; revives: number | null };
  minSupplies(): { potions: number; revives: number };
  send(msg: Dict): SendResult;
  blockReason(): string | null;
  noteSuccess(): void;
  config(): RoutinesConfig;
  ledger: SpendLedger;
  marks(): Partial<Record<RoutineId, RoutineMark>>;
  setMark(id: RoutineId, mark: RoutineMark): void;
  log(kind: DecisionLog['kind'], message: string): void;
  /** Linha do Top Catch da semana (null = sem dados ainda). Só leitura: a rotina continua manual. */
  topCatch?(): string | null;
  /** A ação tirou a conta da hunt: pedir a volta (HuntSwitcher, com as travas de combate/troca). */
  returnToHunt(slug: string): void;
  external(): { marketEnabled: boolean; marketDryRun: boolean; autopilotMode: AutopilotMode };
  random?(): number;
}

interface Action {
  msg: Dict;
  /** Texto curto do que a ação faz ("resgatar o passe"). */
  what: string;
  /** Consulta (raid.info/showdown.info): não conclui a rotina. */
  info?: boolean;
  /** Gasto em simulação: registra, não envia. */
  simulate?: string;
  confirmed(): boolean;
  /** Resposta do servidor: 'ok' confirma; texto = recusa; null = não é sobre esta ação. */
  reply?(m: Dict): 'ok' | string | null;
  onConfirmed?(): void;
}

type Eval =
  | { state: 'done'; message: string; period: string }
  | { state: 'available'; message: string; period: string; act: Action }
  | { state: 'waiting' | 'blocked' | 'unknown' | 'pending'; message: string; period: string; nextAt?: number };

interface Spec { id: RoutineId; label: string; period: 'daily' | 'weekly'; manual?: string; toggle?: keyof RoutinesConfig }

export const ROUTINES: Spec[] = [
  { id: 'passe', label: 'Resgatar o passe de batalha', period: 'daily', toggle: 'passe' },
  { id: 'prey', label: 'Roleta grátis do Prey', period: 'daily', toggle: 'prey' },
  { id: 'vote', label: 'Votar no IdleHub', period: 'daily', manual: 'Site externo com captcha: o voto é sempre seu.' },
  { id: 'potions', label: 'Conferir poções, Auto Revive e Voltar à hunt', period: 'daily', toggle: 'potions' },
  { id: 'topcatch', label: 'Capturar espécies novas para o Top Catch', period: 'daily', manual: 'A captura é sua (ou do modo Pokédex do Autopilot); não há comando que faça isso.' },
  { id: 'raid', label: 'Inscrever-se no Raid', period: 'weekly', toggle: 'raid' },
  { id: 'showdown', label: 'Inscrever-se no Showdown', period: 'weekly', toggle: 'showdown' },
  { id: 'market', label: 'Conferir o Mercado e vender os drops', period: 'weekly' },
  { id: 'route', label: 'Revisar a rota de hunt da semana', period: 'weekly' },
];

const REFUSALS: Record<string, string> = {
  'prey.jaRoletada': 'A roleta grátis desta cartela já foi usada.',
  'prey.diaVirou': 'O dia do Prey virou (18:00); tento no novo dia.',
  'prey.cartelaBloqueada': 'Cartela bloqueada.',
  'raid.recusa.semToken': 'Sem Boss Token para a inscrição.',
  'raid.recusa.fechadas': 'Inscrições do Raid fechadas.',
};
const refusalText = (key: string, msg?: string): string => REFUSALS[key] ?? (msg || `O jogo recusou (${key || 'sem motivo'}).`);

interface Attempt { period: string; n: number; retryAt: number; last: string }

export class RoutineRunner {
  private pending: { id: RoutineId; act: Action; sentAt: number; preHunt: string | null; period: string } | null = null;
  private nextAt = 0;
  private attempts = new Map<RoutineId, Attempt>();
  private simulated = new Map<RoutineId, string>();
  private raidInfo: RaidInfo | null = null;
  private showdownInfo: ShowdownInfo | null = null;
  private lastDone: { what: string; at: number } | null = null;
  private views: RoutineView[] = [];

  constructor(private deps: RoutineDeps) {}

  private rnd(): number { return this.deps.random?.() ?? Math.random(); }

  /** Conexão nova: recomeça o espaçamento inicial e esquece o que estava pendente. */
  reset(): void {
    this.pending = null;
    this.nextAt = 0;
    this.raidInfo = null;
    this.showdownInfo = null;
  }

  get busy(): boolean { return !!this.pending; }

  // ------------------------------------------------------------ avaliação
  private evaluate(spec: Spec): Eval {
    const st = this.deps.serverNow();
    const estado = this.deps.estado();
    const loaded = Object.keys(estado).length > 2;
    switch (spec.id) {
      case 'passe': {
        const period = `passe:${diaDoPasse(st)}`;
        if (!loaded) return { state: 'unknown', message: 'Aguardando o estado do jogo.', period };
        if (this.deps.level() < PASSE_NIVEL_MIN) return { state: 'blocked', message: `O passe libera no nível ${PASSE_NIVEL_MIN}.`, period };
        const p = estadoDoPasse(estado.passe, st);
        if (p.jaPegouHoje && !p.vipPendenteHoje) return { state: 'done', message: `Dia ${p.degrau} do passe resgatado.`, period };
        return {
          state: 'available', period, message: `Resgatar o dia ${p.degrau}${p.vipPendenteHoje ? ' (prêmio VIP)' : ''}.`,
          act: {
            msg: { t: 'passe.resgatar' }, what: `resgatar o dia ${p.degrau} do passe`,
            confirmed: () => { const q = estadoDoPasse(this.deps.estado().passe, this.deps.serverNow()); return q.jaPegouHoje && !q.vipPendenteHoje; },
            reply: (m) => (m.t === 'passe' && isObj(m.resgate) ? 'ok' : null),
          },
        };
      }
      case 'prey': {
        const dia = chaveDoDiaSazonal(st);
        const period = `prey:${dia}`;
        if (!loaded || !isObj(estado.automation)) return { state: 'unknown', message: 'Aguardando o estado do jogo.', period };
        const free = preyFreeRolls(estado.automation, dia);
        if (!free.length) {
          const { cartelas, liberadas } = preyDoDia(estado.automation, dia);
          const semPk = cartelas.slice(0, liberadas).map((c, i) => (c && c.pk === null ? i + 1 : 0)).filter(Boolean);
          return { state: 'done', period, message: semPk.length ? `Roletada. Falta escolher o pokémon na cartela ${semPk.join(' e ')} (escolha sua).` : 'Roleta grátis usada.' };
        }
        const i = free[0];
        return {
          state: 'available', period, message: `Roletar de graça a cartela ${i + 1}.`,
          act: {
            msg: { t: 'prey.roletar', cartela: i, categoria: 'tudo', dia, n: 0 }, what: `roletar de graça a cartela ${i + 1} do Prey`,
            confirmed: () => !preyFreeRolls(this.deps.estado().automation, dia).includes(i),
            reply: (m) => {
              if (m.t !== 'batalha' || !Array.isArray(m.ev)) return null;
              return (m.ev as unknown[]).some((e) => isObj(e) && e.k === 'preyRoletou' && Number(e.cartela) === i) ? 'ok' : null;
            },
          },
        };
      }
      case 'potions': {
        const period = `potions:${chaveDoDiaSazonal(st)}`;
        if (!loaded) return { state: 'unknown', message: 'Aguardando o estado do jogo.', period };
        const off = automacoesDesligadas(estado.automation);
        if (off === null) return { state: 'unknown', message: 'O jogo ainda não mandou as automações da conta.', period };
        if (off.length) {
          if (!this.deps.config().fixAutomations) return { state: 'blocked', period, message: `Desligado no jogo: ${off.join(', ')}. Ligue lá ou permita a correção.` };
          return {
            state: 'available', period, message: `Religar ${off.join(', ')}.`,
            act: {
              msg: pacoteAutoSet(estado.automation, { autoPotion: true, autoRevive: true, autoVoltarHunt: true }), what: `religar ${off.join(', ')}`,
              confirmed: () => automacoesDesligadas(this.deps.estado().automation)?.length === 0,
            },
          };
        }
        const s = this.deps.supplies();
        const min = this.deps.minSupplies();
        const low = [
          s.potions !== null && s.potions < min.potions ? `poções ${s.potions}/${min.potions}` : '',
          s.revives !== null && s.revives < min.revives ? `revives ${s.revives}/${min.revives}` : '',
        ].filter(Boolean);
        if (low.length) return { state: 'blocked', period, message: `Automações ligadas, mas o estoque está baixo: ${low.join(', ')}.` };
        const stock = s.potions === null && s.revives === null ? '' : ` Estoque: ${s.potions ?? '?'} poções, ${s.revives ?? '?'} revives.`;
        return { state: 'done', period, message: `Poções, Revive e Voltar à hunt ligados.${stock}` };
      }
      case 'raid': {
        const c = raidDaVez(st);
        const period = `raid:${c.id}`;
        const info = this.raidInfo && this.raidInfo.editionId === c.id ? this.raidInfo : null;
        if (info?.inscrito) return { state: 'done', period, message: `Inscrito no Raid #${c.numero}.` };
        if (!raidInscricoesAbertas(c, st)) {
          return st < c.inscricoesDe
            ? { state: 'waiting', period, message: 'Inscrições abrem terça às 12:00.', nextAt: this.toLocal(c.inscricoesDe) }
            : { state: 'waiting', period, message: `Inscrições do Raid #${c.numero} fechadas; batalha segunda às 20:00.` };
        }
        if (!info || this.deps.now() - info.at > INFO_TTL_MS) {
          return {
            state: 'available', period, message: 'Consultar a inscrição do Raid.',
            act: {
              msg: { t: 'raid.info' }, what: 'consultar o Raid', info: true,
              confirmed: () => !!this.raidInfo && this.raidInfo.editionId === c.id && this.deps.now() - this.raidInfo.at < INFO_TTL_MS,
              reply: (m) => (m.t === 'raid' && typeof m.recusa === 'string' ? refusalText(m.recusa) : null),
            },
          };
        }
        const tokens = Math.floor(Number(isObj(estado.items) ? estado.items[RAID_TOKEN_ID] : 0) || 0);
        if (tokens < RAID_TOKEN_QTD) return { state: 'blocked', period, message: 'Sem Boss Token para a inscrição.' };
        if (this.deps.ledger.raidTokensFor(c.id) >= 1) return { state: 'blocked', period, message: 'Já gastei 1 Boss Token nesta edição; não inscrevo de novo.' };
        const simulate = this.deps.config().raidSpendToken ? undefined : `[simulação] inscreveria no Raid #${c.numero} gastando 1 Boss Token (você tem ${tokens}).`;
        return {
          state: 'available', period, message: simulate ? `Simulação: inscreveria no Raid #${c.numero} (1 Boss Token).` : `Inscrever no Raid #${c.numero} (gasta 1 Boss Token).`,
          act: {
            msg: { t: 'raid.inscrever' }, what: `inscrever no Raid #${c.numero} (1 Boss Token)`, simulate,
            confirmed: () => !!this.raidInfo && this.raidInfo.editionId === c.id && this.raidInfo.inscrito,
            reply: (m) => (m.t !== 'raid' ? null : typeof m.recusa === 'string' ? refusalText(m.recusa) : m.acao === 'inscreveu' ? 'ok' : null),
            onConfirmed: () => this.deps.ledger.addRaidToken(c.id, this.deps.now()),
          },
        };
      }
      case 'showdown': {
        const c = showdownAberto(st);
        const period = `showdown:${c.id}`;
        const info = this.showdownInfo && this.showdownInfo.editionId === c.id ? this.showdownInfo : null;
        if (info?.inscrito) return { state: 'done', period, message: 'Inscrito no Showdown desta semana.' };
        if (this.deps.level() < SHOWDOWN_NIVEL_MIN) return { state: 'blocked', period, message: `O Showdown pede nível ${SHOWDOWN_NIVEL_MIN}.` };
        if (st < c.inscricoesDe || st >= c.inscricoesAte) return { state: 'waiting', period, message: 'Inscrições fechadas; abrem quarta às 20:00.' };
        if (!info || this.deps.now() - info.at > INFO_TTL_MS) {
          return {
            state: 'available', period, message: 'Consultar a inscrição do Showdown.',
            act: {
              msg: { t: 'showdown.info', id: c.id }, what: 'consultar o Showdown', info: true,
              confirmed: () => !!this.showdownInfo && this.showdownInfo.editionId === c.id && this.deps.now() - this.showdownInfo.at < INFO_TTL_MS,
              reply: (m) => (m.t === 'showdown' && m.recusa ? refusalText(String(isObj(m.recusa) ? m.recusa.chave ?? '' : m.recusa)) : null),
            },
          };
        }
        return {
          state: 'available', period, message: 'Inscrever no Showdown (até quarta 20:00).',
          act: {
            msg: { t: 'showdown.inscrever', id: c.id }, what: 'inscrever no Showdown',
            confirmed: () => !!this.showdownInfo && this.showdownInfo.editionId === c.id && this.showdownInfo.inscrito,
            reply: (m) => (m.t === 'showdown' && m.recusa ? refusalText(String(isObj(m.recusa) ? m.recusa.chave ?? '' : m.recusa)) : null),
          },
        };
      }
      case 'market': {
        const period = `market:${weekKey(this.deps.now())}`;
        const ext = this.deps.external();
        if (!ext.marketEnabled) return { state: 'pending', period, message: 'Mercado inteligente desligado nesta conta.' };
        if (ext.marketDryRun) return { state: 'waiting', period, message: 'Mercado em simulação: avalia os drops, mas não anuncia.' };
        return { state: 'waiting', period, message: 'O Mercado anuncia na próxima rodada com item que valha a pena.' };
      }
      case 'route': {
        const period = `route:${weekKey(this.deps.now())}`;
        const mode = this.deps.external().autopilotMode;
        if (mode === 'manual') return { state: 'pending', period, message: 'Autopilot em Manual: revise a rota à mão.' };
        return { state: 'waiting', period, message: mode === 'meta-rush' ? 'O Autopilot mede o XP/h das hunts e trava a melhor.' : 'O Autopilot escolhe a Outland liberada.' };
      }
      default:
        return { state: 'pending', period: '', message: spec.manual ?? '' };
    }
  }

  private toLocal(serverMs: number): number { return serverMs + (this.deps.now() - this.deps.serverNow()); }

  private enabled(spec: Spec): boolean {
    const cfg = this.deps.config();
    return cfg.enabled && !!spec.toggle && cfg[spec.toggle] === true;
  }

  /** Rotina externa (Mercado / rota do Autopilot) concluída nesta semana. */
  markExternal(id: 'market' | 'route'): void {
    const period = `${id}:${weekKey(this.deps.now())}`;
    const cur = this.deps.marks()[id];
    if (cur?.period === period) return;
    this.deps.setMark(id, { period, at: this.deps.now(), origin: 'auto' });
  }

  // ------------------------------------------------------------ ciclo
  /** Chamar ~1×/s com a conta online em Modo Leve. */
  tick(): void {
    const now = this.deps.now();
    if (this.pending) {
      const p = this.pending;
      if (p.act.confirmed()) this.finish(true, 'confirmado pelo estado do jogo');
      else if (now - p.sentAt > CONFIRM_TIMEOUT_MS) this.finish(false, 'o jogo não confirmou');
    }
    const evals = new Map<RoutineId, Eval>();
    for (const spec of ROUTINES) evals.set(spec.id, this.evaluate(spec));
    this.views = ROUTINES.map((spec) => this.toView(spec, evals.get(spec.id)!, now));

    const cfg = this.deps.config();
    if (!cfg.enabled || this.pending) return;
    if (!this.nextAt) { this.nextAt = now + jitter(FIRST_DELAY_MS[0], FIRST_DELAY_MS[1], () => this.rnd()); return; }
    if (now < this.nextAt || this.deps.blockReason()) return;

    for (const spec of ROUTINES) {
      const ev = evals.get(spec.id)!;
      if (ev.state !== 'available' || !this.enabled(spec)) continue;
      const at = this.attempts.get(spec.id);
      if (at && at.period === ev.period && (at.n >= MAX_ATTEMPTS || now < at.retryAt)) continue;
      if (ev.act.simulate) {
        if (this.simulated.get(spec.id) !== ev.period) { this.simulated.set(spec.id, ev.period); this.deps.log('info', ev.act.simulate); }
        continue;
      }
      const r = this.deps.send(ev.act.msg);
      if (!r.ok) return; // pausa, limite ou socket: o motivo aparece no status
      this.pending = { id: spec.id, act: ev.act, sentAt: now, preHunt: this.huntSlug(), period: ev.period };
      this.nextAt = now + jitter(GAP_MS[0], GAP_MS[1], () => this.rnd());
      if (!ev.act.info) this.deps.log('auto', `Rotina: ${ev.act.what}`);
      this.views = ROUTINES.map((s) => this.toView(s, evals.get(s.id)!, now));
      return;
    }
  }

  private huntSlug(): string | null {
    const h = this.deps.estado().huntSlug;
    return typeof h === 'string' && h ? h : null;
  }

  private finish(ok: boolean, why: string): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    this.views = []; // recalcula o status na próxima leitura
    const now = this.deps.now();
    if (ok) {
      this.deps.noteSuccess();
      this.attempts.delete(p.id);
      if (!p.act.info) {
        p.act.onConfirmed?.();
        this.deps.setMark(p.id, { period: p.period, at: now, origin: 'auto' });
        this.lastDone = { what: p.act.what, at: now };
        this.deps.log('auto', `Feito: ${p.act.what} (${why})`);
      }
    } else {
      const prev = this.attempts.get(p.id);
      const n = (prev && prev.period === p.period ? prev.n : 0) + 1;
      this.attempts.set(p.id, { period: p.period, n, retryAt: now + RETRY_AFTER_MS, last: why });
      this.deps.log('warn', `Não deu: ${p.act.what}: ${why}${n >= MAX_ATTEMPTS ? ' (desisti por hoje)' : ` (tento de novo em ${RETRY_AFTER_MS / 60_000} min)`}`);
    }
    // Ação que tirou a conta da hunt: volta para ela (o HuntSwitcher respeita as travas de combate e de troca).
    const after = this.huntSlug();
    if (p.preHunt && after !== p.preHunt) {
      this.deps.log('switch', `A rotina tirou a conta de ${p.preHunt}; voltando para lá`);
      this.deps.returnToHunt(p.preHunt);
    }
  }

  /** Toda mensagem do servidor (respostas de raid/showdown, eventos de batalha). */
  onMessage(m: Dict): void {
    const at = this.deps.now();
    const raid = parseRaidReply(m, at);
    if (raid) this.raidInfo = raid;
    const sd = parseShowdownReply(m, at);
    if (sd) this.showdownInfo = sd;
    const p = this.pending;
    if (!p?.act.reply) return;
    const r = p.act.reply(m);
    if (r === 'ok') this.finish(true, 'confirmado pela resposta do jogo');
    else if (r) this.finish(false, r);
  }

  /** Recusa {t:'erro'}. Devolve true se foi atribuída à ação pendente. */
  onError(err: { chave: string; msg: string }): boolean {
    const p = this.pending;
    if (!p || this.deps.now() - p.sentAt > ERROR_ATTRIBUTION_MS) return false;
    this.finish(false, refusalText(err.chave, err.msg));
    return true;
  }

  // ------------------------------------------------------------ status
  private toView(spec: Spec, ev: Eval, now: number): RoutineView {
    const base = { id: spec.id, label: spec.label, period: spec.period };
    if (spec.manual) {
      const live = spec.id === 'topcatch' ? this.deps.topCatch?.() ?? null : null;
      return { ...base, mode: 'manual', state: 'pending', origin: null, message: live ? `${live} ${spec.manual}` : spec.manual, nextAt: null };
    }
    const mark = this.deps.marks()[spec.id];
    const markedAuto = mark?.period === ev.period && mark.origin === 'auto';
    const external = spec.id === 'market' || spec.id === 'route';
    const ext = this.deps.external();
    const mode: RoutineView['mode'] = external
      ? ((spec.id === 'market' ? ext.marketEnabled : ext.autopilotMode !== 'manual') ? 'auto' : 'off')
      : this.enabled(spec) ? 'auto' : 'off';
    // Poções: a conferência vale pelo estado atual (estoque pode baixar depois da marcação).
    if (markedAuto && !(spec.id === 'potions' && ev.state !== 'done')) return { ...base, mode, state: 'done', origin: 'auto', message: ev.state === 'done' ? ev.message : `Feito pelo PokeAuto às ${hhmm(mark!.at)}.`, nextAt: null };
    if (ev.state === 'done') {
      // Rotina ligada que só confere (poções): a conferência é do PokeAuto.
      const origin = spec.id === 'potions' && mode === 'auto' ? 'auto' : 'game';
      return { ...base, mode, state: 'done', origin, message: ev.message, nextAt: null };
    }
    if (this.pending?.id === spec.id) return { ...base, mode, state: 'running', origin: null, message: `Enviado: ${this.pending.act.what}. Aguardando o jogo confirmar.`, nextAt: null };
    const at = this.attempts.get(spec.id);
    if (at && at.period === ev.period && mode === 'auto') {
      if (at.n >= MAX_ATTEMPTS) return { ...base, mode, state: 'blocked', origin: null, message: `Parei depois de ${at.n} tentativas: ${at.last}`, nextAt: null };
      if (now < at.retryAt) return { ...base, mode, state: 'waiting', origin: null, message: `${at.last}. Tento de novo às ${hhmm(at.retryAt)}.`, nextAt: at.retryAt };
    }
    if (ev.state === 'available') {
      if (mode !== 'auto') return { ...base, mode, state: 'pending', origin: null, message: ev.message, nextAt: null };
      const block = this.deps.blockReason();
      const next = Math.max(this.nextAt, now);
      return {
        ...base, mode, state: block ? 'waiting' : 'pending', origin: null,
        message: block ? `${ev.message} ${block}.` : ev.act.simulate ? ev.message : `${ev.message} ${this.nextAt ? `Em ${Math.max(1, Math.ceil((next - now) / 1000))} s.` : ''}`.trim(),
        nextAt: block ? null : next,
      };
    }
    return { ...base, mode, state: ev.state, origin: null, message: ev.message, nextAt: 'nextAt' in ev ? ev.nextAt ?? null : null };
  }

  routineViews(): RoutineView[] {
    if (!this.views.length) this.views = ROUTINES.map((s) => this.toView(s, this.evaluate(s), this.deps.now()));
    return this.views;
  }

  /** Linha de status do Autopilot: o que fez, o que vai fazer, por que parou. */
  summary(): string {
    const cfg = this.deps.config();
    if (!cfg.enabled) return 'Rotinas desligadas nesta conta.';
    const block = this.deps.blockReason();
    if (block) return `${block}.`;
    if (this.pending) return `Fazendo agora: ${this.pending.act.what}.`;
    const views = this.routineViews();
    const next = views.find((v) => v.mode === 'auto' && v.state === 'pending');
    const done = this.lastDone ? `Último: ${this.lastDone.what} às ${hhmm(this.lastDone.at)}. ` : '';
    if (next) return `${done}Próximo: ${next.label.toLowerCase()}.`;
    const auto = views.filter((v) => v.mode === 'auto');
    if (auto.length && auto.every((v) => v.state === 'done')) return `${done}Rotinas de hoje feitas.`;
    return `${done}Nada para fazer agora.`;
  }
}

const hhmm = (t: number): string => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
