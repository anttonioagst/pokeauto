// Regras de calendário e disponibilidade copiadas dos módulos públicos do cliente oficial
// (pokeidle.io/shared/*.mjs, importados pelo app.js v1.540.10). Puro: sem Electron, testável em Node.
// `t` é sempre o relógio do servidor em ms (estado.servidorAgora + deslocamento).
import type { Dict } from '../pokeidle/protocol';

const HORA_MS = 3_600_000;
const DIA_MS = 24 * HORA_MS;
const SEMANA_MS = 7 * DIA_MS;
/** fuso-brasilia.mjs */
export const FUSO_BRASILIA_MS = 3 * HORA_MS;

const isObj = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);
const two = (n: number) => String(n).padStart(2, '0');
const dayText = (t: number) => { const d = new Date(t); return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`; };

/** Dia do calendário em Brasília (AAAA-MM-DD): base dos tetos diários de gasto. */
export const brasiliaDay = (t: number): string => dayText(t - FUSO_BRASILIA_MS);

// ---------------------------------------------------------------- dia sazonal (dia-sazonal.mjs): vira às 18:00 BRT
const DESLOCAMENTO_SAZONAL_MS = FUSO_BRASILIA_MS - 6 * HORA_MS;
export const chaveDoDiaSazonal = (t: number): string => new Date(t - DESLOCAMENTO_SAZONAL_MS).toISOString().slice(0, 10);

// ---------------------------------------------------------------- passe de batalha (passe-batalha.mjs): vira às 00:00 BRT
export const PASSE_NIVEL_MIN = 10;
const PASSE_DIAS = 30;
export const diaDoPasse = (t: number): number => Math.floor((t - FUSO_BRASILIA_MS) / DIA_MS);

export interface PasseHoje { degrau: number; jaPegouHoje: boolean; vipPendenteHoje: boolean }

/** Mesma conta do `estadoDoPasse` do cliente, só com o que decide o resgate. */
export function estadoDoPasse(passe: unknown, t: number): PasseHoje {
  const o = isObj(passe) ? passe : {};
  const int = (v: unknown) => (Number.isSafeInteger(Number(v)) && v !== null && v !== undefined && v !== '' ? Number(v) : null);
  const ultimo = int(o.ultimo);
  const degrauRaw = int(o.degrau);
  const degrau = degrauRaw !== null && degrauRaw >= 0 && degrauRaw <= PASSE_DIAS ? degrauRaw : 0;
  const hoje = diaDoPasse(t);
  let st: { degrau: number; jaPegouHoje: boolean };
  if (ultimo === null || degrau < 1) st = { degrau: 1, jaPegouHoje: false };
  else if (ultimo === hoje) st = { degrau, jaPegouHoje: true };
  else if (ultimo === hoje - 1) st = { degrau: degrau >= PASSE_DIAS ? 1 : degrau + 1, jaPegouHoje: false };
  else st = { degrau: 1, jaPegouHoje: false };
  const vip = Math.max(0, Number(o.vipAte) || 0) > t;
  const vipPegouHoje = int(o.ultimoVip) === hoje;
  return { ...st, vipPendenteHoje: vip && st.jaPegouHoje && !vipPegouHoje };
}

// ---------------------------------------------------------------- Prey (prey.mjs)
export interface PreyCartela { lista: boolean; pk: number | null; bonus: string | null }

/** Cartelas do dia sazonal `dia`; dia diferente = cartelas zeradas (virada das 18:00). */
export function preyDoDia(automation: unknown, dia: string): { cartelas: (PreyCartela | null)[]; liberadas: number } {
  const a = isObj(automation) ? automation : {};
  const liberadas = Number(a.preyCartela2) > 0 ? 2 : 1;
  const p = isObj(a.prey) ? a.prey : null;
  const brutas = p && p.dia === dia && Array.isArray(p.cartelas) ? p.cartelas : [];
  const cartelas = [0, 1].map((i) => {
    const c = brutas[i];
    if (!isObj(c)) return null;
    const lista = Array.isArray(c.lista) && c.lista.length > 0;
    const pk = c.pk == null ? null : Number(c.pk);
    const bonus = typeof c.bonus === 'string' && c.bonus ? c.bonus : null;
    return { lista, pk: Number.isFinite(pk) ? pk : null, bonus };
  });
  return { cartelas, liberadas };
}

/** Índices das cartelas liberadas que ainda têm a roletada grátis (`planoDaRoletada`: sem bônus e sem lista). */
export function preyFreeRolls(automation: unknown, dia: string): number[] {
  const { cartelas, liberadas } = preyDoDia(automation, dia);
  const out: number[] = [];
  for (let i = 0; i < liberadas; i++) {
    const c = cartelas[i];
    if (!c || (!c.bonus && !c.lista)) out.push(i);
  }
  return out;
}

// ---------------------------------------------------------------- Raid Gigantamax (raid.mjs)
const RAID_DESDE = Date.UTC(2026, 9, 26); // segunda 2026-10-26
export const RAID_TOKEN_ID = '70000';
export const RAID_TOKEN_QTD = 1;

export interface RaidEdition { id: string; numero: number; inscricoesDe: number; inscricoesAte: number; batalhaEm: number }

function raidDoDia(t: number): RaidEdition {
  const hora = (h: number, dias = 0) => t + dias * DIA_MS + h * HORA_MS + FUSO_BRASILIA_MS;
  return {
    id: `gx-${dayText(t)}`,
    numero: Math.round((t - RAID_DESDE) / SEMANA_MS) + 1,
    inscricoesDe: hora(12, -6),
    inscricoesAte: hora(16),
    batalhaEm: hora(20),
  };
}

/** Edição da vez: a da segunda seguinte (vira na terça às 12:00 BRT). */
export function raidDaVez(t: number): RaidEdition {
  const primeiro = raidDoDia(RAID_DESDE);
  if (t < primeiro.inscricoesDe) return primeiro;
  const s = new Date(t - FUSO_BRASILIA_MS - 12 * HORA_MS);
  const desdeATerca = (s.getUTCDay() - 2 + 7) % 7;
  const terca = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()) - desdeATerca * DIA_MS;
  return raidDoDia(terca + 6 * DIA_MS);
}

export function raidInscricoesAbertas(c: RaidEdition, t: number): boolean { return t >= c.inscricoesDe && t < c.inscricoesAte; }

/** Resposta `{t:'raid'}` (app.js aoReceberRaid): edição, se já está inscrito e recusa. */
export interface RaidInfo { at: number; editionId: string | null; inscrito: boolean }
export function parseRaidReply(m: Dict, at: number): RaidInfo | null {
  if (m.t !== 'raid' || m.recusa) return null;
  const ed = isObj(m.edicao) ? m.edicao : null;
  return { at, editionId: ed && typeof ed.id === 'string' ? ed.id : null, inscrito: !!(isObj(m.eu) && m.eu.inscrito) };
}

// ---------------------------------------------------------------- Showdown (showdown.mjs)
export const SHOWDOWN_NIVEL_MIN = 100;

export interface ShowdownEdition { id: string; inscricoesDe: number; inscricoesAte: number }

/** Edição com inscrições abertas (`showdownAberto`): a da próxima quarta às 20:00 BRT. */
export function showdownAberto(t: number): ShowdownEdition {
  const s = new Date(t - FUSO_BRASILIA_MS - 20 * HORA_MS);
  const desdeAQuarta = (s.getUTCDay() - 3 + 7) % 7;
  const inicio = Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()) - desdeAQuarta * DIA_MS;
  const dia = inicio + SEMANA_MS;
  const fecha = dia + 20 * HORA_MS + FUSO_BRASILIA_MS;
  return { id: `sd-${dayText(dia)}`, inscricoesDe: fecha - SEMANA_MS, inscricoesAte: fecha };
}

/** Resposta `{t:'showdown'}` (app.js aoReceberShowdown). Recusa e fita ficam de fora. */
export interface ShowdownInfo { at: number; editionId: string | null; inscrito: boolean }
export function parseShowdownReply(m: Dict, at: number): ShowdownInfo | null {
  if (m.t !== 'showdown' || m.recusa || m.fita || m.andou) return null;
  const camp = isObj(m.campeonato) ? m.campeonato : null;
  const id = camp && typeof camp.id === 'string' ? camp.id : typeof m.id === 'string' ? m.id : null;
  if (!id && !isObj(m.eu)) return null;
  return { at, editionId: id, inscrito: !!(isObj(m.eu) && m.eu.inscrito) };
}

// ---------------------------------------------------------------- automações do jogo (auto-set.mjs)
export const CAMPOS_AUTO_SET = [
  'autoBallAteCapturar', 'autoBallSemParar', 'autoBall', 'ballIds', 'autoRevive', 'reviveIds', 'autoPotion', 'potionIds',
  'hpLimiar', 'autoVoltarHunt', 'pvpAutoFila',
] as const;

/** `pacoteAutoSet` do cliente: reenvia todos os campos atuais e muda só os do patch. */
export function pacoteAutoSet(automation: unknown, patch: Dict = {}): Dict {
  const a = isObj(automation) ? automation : {};
  const campos: Dict = {};
  for (const c of CAMPOS_AUTO_SET) if (Object.hasOwn(a, c)) campos[c] = a[c];
  return { t: 'auto.set', ...campos, ...patch };
}

/** O que está desligado entre Usar Poções, Usar Revive e Voltar à hunt. `null` = estado sem `automation`. */
export function automacoesDesligadas(automation: unknown): string[] | null {
  if (!isObj(automation)) return null;
  const out: string[] = [];
  if (automation.autoPotion === false) out.push('Usar Poções');
  if (automation.autoRevive === false) out.push('Usar Revive');
  if (automation.autoVoltarHunt === false) out.push('Voltar à hunt');
  return out;
}
