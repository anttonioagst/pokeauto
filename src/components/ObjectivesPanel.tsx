import { ArrowUpRight, Check, PanelRightClose, Plus, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Tabs, TabsList, TabsTrigger } from '@/components/shadcn/tabs';
import { Details, Tip } from './kit';
import type { RoutineView } from '../../shared/types';
import { SEASON_ROLLOVER_UTC_HOUR } from '../../electron/autopilot/routes-meta';
import { GameIcon } from './GameHeader';

/*
 * Objetivos: checklist por conta. As tarefas que o Autopilot conhece (passe, Prey, poções, Raid, Showdown, mercado, rota)
 * vêm de `routines` (RoutineView, calculado no processo principal a partir do estado do jogo): quando a rotina está feita,
 * o item aparece marcado e travado com a origem ("auto" = o PokeAuto fez e o jogo confirmou; "no jogo" = o estado do jogo
 * já mostrava feito). Quando não há automação (votar, Top Catch), o item mostra "manual" e o motivo. As demais marcações
 * continuam locais, feitas à mão.
 *
 * Horários de reset (fonte única: SEASON_ROLLOVER_UTC_HOUR, o mesmo do motor do Autopilot):
 * - Dia sazonal: vira às 18h BRT (21:00 UTC), documentado em docs/rotas-comunidade.md (shared/dia-sazonal.mjs do cliente).
 *   É o único reset do jogo com fonte no repositório, por isso é o único mostrado em "Próximos resets do jogo".
 * - Marcações diárias: zeram no dia sazonal (mesma virada). Escolha do app, para o checklist acompanhar o jogo.
 * - Marcações semanais: zeram na segunda-feira, na mesma hora (21:00 UTC). Janela do próprio PokeAuto, não do jogo;
 *   aparece rotulada como "Suas marcações semanais" e não como reset do servidor.
 * - Wiki oficial do PokeIdle (cópia de 2026-12-11): Prey e temporada às 18:00 BRT (= dia sazonal); passe de batalha às
 *   00:00 BRT (03:00 UTC); Raid Gigantamax segunda às 20:00 BRT (inscrições de terça 12:00 a segunda 16:00);
 *   Showdown com inscrições até quarta 20:00 BRT e 1ª rodada às 21:00.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ROLLOVER = SEASON_ROLLOVER_UTC_HOUR * HOUR;

type Kind = 'daily' | 'weekly';
interface Task { id: string; label: string; hint?: string; custom?: boolean; vote?: boolean }
interface Stored { daily: { period: string; done: string[] }; weekly: { period: string; done: string[] }; custom: Record<Kind, Task[]> }

const DEFAULTS: Record<Kind, Task[]> = {
  daily: [
    { id: 'passe', label: 'Resgatar o passe de batalha' },
    { id: 'prey', label: 'Roleta grátis do Prey' },
    { id: 'vote', label: 'Votar no IdleHub', hint: 'Abre a tela Votar', vote: true },
    { id: 'potions', label: 'Conferir poções, Auto Revive e Voltar à hunt' },
    { id: 'topcatch', label: 'Capturar espécies novas para o Top Catch' },
  ],
  weekly: [
    { id: 'raid', label: 'Inscrever-se no Raid' },
    { id: 'showdown', label: 'Inscrever-se no Showdown' },
    { id: 'market', label: 'Conferir o Mercado e vender os drops' },
    { id: 'route', label: 'Revisar a rota de hunt da semana' },
  ],
};

/** Início (ms) do dia sazonal que contém `now`. */
const dayStart = (now: number) => Math.floor((now - ROLLOVER) / DAY) * DAY + ROLLOVER;
/** Início (ms) da semana (segunda, na hora do dia sazonal) que contém `now`. 1970-01-05 foi uma segunda-feira. */
const weekStart = (now: number) => {
  const monday = 4 * DAY;
  return Math.floor((now - ROLLOVER - monday) / (7 * DAY)) * 7 * DAY + monday + ROLLOVER;
};
export const nextDailyReset = (now: number) => dayStart(now) + DAY;
export const nextWeeklyReset = (now: number) => weekStart(now) + 7 * DAY;
const periodKey = (kind: Kind, now: number) => String(kind === 'daily' ? dayStart(now) : weekStart(now));

/**
 * Próximo instante (ms) em `hourUtc`:00 UTC, opcionalmente só no dia da semana `weekdayUtc` (0 = domingo, em UTC).
 * BRT = UTC−3 (sem horário de verão).
 */
export function nextUtcAt(now: number, hourUtc: number, weekdayUtc?: number): number {
  const d = new Date(now);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), hourUtc);
  if (t <= now) t += DAY;
  if (weekdayUtc !== undefined) while (new Date(t).getUTCDay() !== weekdayUtc) t += DAY;
  return t;
}

/** Resets da wiki oficial (horário de Brasília convertido para UTC). */
export const GAME_RESETS: { label: string; title: string; next: (now: number) => number }[] = [
  { label: 'Passe de batalha', title: '00:00 de Brasília (03:00 UTC)', next: (n) => nextUtcAt(n, 3) },
  { label: 'Raid Gigantamax', title: 'Segunda às 20:00 de Brasília. Inscrições de terça 12:00 até segunda 16:00', next: (n) => nextUtcAt(n, 23, 1) },
  { label: 'Showdown: inscrições fecham', title: 'Quarta às 20:00 de Brasília; a 1ª rodada começa às 21:00', next: (n) => nextUtcAt(n, 23, 3) },
];

/** "13 h 59 min" / "3 d 11 h", no formato do print. */
export function fmtCountdown(ms: number): string {
  const totalMin = Math.max(0, Math.floor(ms / 60_000));
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return `${d} d ${h} h`;
  return `${h} h ${String(m).padStart(2, '0')} min`;
}

const storageKey = (accountId: string) => `pokeauto:objectives:v1:${accountId}`;

function load(accountId: string, now: number): Stored {
  const fresh: Stored = {
    daily: { period: periodKey('daily', now), done: [] },
    weekly: { period: periodKey('weekly', now), done: [] },
    custom: { daily: [], weekly: [] },
  };
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey(accountId)) ?? 'null') as Partial<Stored> | null;
    if (!raw) return fresh;
    const out: Stored = { ...fresh, custom: { daily: raw.custom?.daily ?? [], weekly: raw.custom?.weekly ?? [] } };
    for (const k of ['daily', 'weekly'] as const) {
      const cur = raw[k];
      // Período diferente do atual: o reset já passou, começa zerado.
      if (cur && cur.period === periodKey(k, now) && Array.isArray(cur.done)) out[k] = { period: cur.period, done: cur.done.filter((x) => typeof x === 'string') };
    }
    return out;
  } catch { return fresh; }
}

function useObjectives(accountId: string) {
  const [now, setNow] = useState(() => Date.now());
  const [data, setData] = useState<Stored>(() => load(accountId, Date.now()));
  useEffect(() => { setData(load(accountId, Date.now())); }, [accountId]);
  // Marcação feita fora do painel (ex.: voto detectado, src/lib/voteObjective.ts): recarrega a conta citada.
  useEffect(() => {
    const h = (e: Event) => { if ((e as CustomEvent<{ accountId?: string }>).detail?.accountId === accountId) setData(load(accountId, Date.now())); };
    window.addEventListener('pokeauto:objective-changed', h);
    return () => window.removeEventListener('pokeauto:objective-changed', h);
  }, [accountId]);
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, []);
  // Virada de período com o painel aberto: zera as marcações vencidas.
  useEffect(() => {
    setData((d) => {
      let next = d;
      for (const k of ['daily', 'weekly'] as const) {
        const p = periodKey(k, now);
        if (d[k].period !== p) next = { ...next, [k]: { period: p, done: [] } };
      }
      if (next !== d) persist(accountId, next);
      return next;
    });
  }, [now, accountId]);
  const update = (fn: (d: Stored) => Stored) => setData((d) => { const n = fn(d); persist(accountId, n); return n; });
  return { now, data, update };
}

function persist(accountId: string, d: Stored) {
  try { localStorage.setItem(storageKey(accountId), JSON.stringify(d)); } catch { /* armazenamento cheio ou bloqueado: segue só em memória */ }
}

export function ObjectivesPanel({ accountId, onClose, onOpenVote, routines = [], drawer = false }: {
  accountId: string; onClose: () => void; onOpenVote?: () => void; routines?: RoutineView[];
  /** Em janela estreita o painel vira gaveta por cima do conteúdo (a AccountsView cuida do fundo e do Esc). */
  drawer?: boolean;
}) {
  const asideRef = useRef<HTMLElement>(null);
  useEffect(() => { if (drawer) asideRef.current?.focus(); }, [drawer]);
  const routineOf = useMemo(() => new Map(routines.map((r) => [r.id as string, r])), [routines]);
  const { now, data, update } = useObjectives(accountId);
  const [kind, setKind] = useState<Kind>('daily');
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState('');

  const tasks = useMemo(() => {
    const out = {} as Record<Kind, Task[]>;
    for (const k of ['daily', 'weekly'] as const) {
      out[k] = [...DEFAULTS[k], ...data.custom[k].map((t) => ({ ...t, custom: true }))].filter((t) => !t.vote || onOpenVote);
    }
    return out;
  }, [data.custom, onOpenVote]);
  const autoDone = (id: string) => routineOf.get(id)?.state === 'done';
  const isDone = (k: Kind, id: string) => autoDone(id) || data[k].done.includes(id);
  const doneCount = (k: Kind) => tasks[k].filter((t) => isDone(k, t.id)).length;
  const list = tasks[kind];
  const done = doneCount(kind);
  const pct = list.length ? (done / list.length) * 100 : 0;
  const dailyLeft = fmtCountdown(nextDailyReset(now) - now);

  const toggle = (id: string) => update((d) => {
    const cur: string[] = d[kind].done;
    return { ...d, [kind]: { ...d[kind], done: cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id] } };
  });
  const addTask = () => {
    const label = draft.trim().slice(0, 80);
    if (!label) return;
    update((d) => ({ ...d, custom: { ...d.custom, [kind]: [...d.custom[kind], { id: `c${Date.now().toString(36)}`, label }] } }));
    setDraft('');
    setAdding(false);
  };
  const removeTask = (id: string) => update((d) => ({
    ...d, [kind]: { ...d[kind], done: (d[kind].done as string[]).filter((x) => x !== id) }, custom: { ...d.custom, [kind]: d.custom[kind].filter((t) => t.id !== id) },
  }));

  return (
    <aside
      ref={asideRef}
      tabIndex={drawer ? -1 : undefined}
      aria-label="Objetivos"
      className={`pa-ring-in flex min-h-0 flex-col overflow-y-auto border border-line-subtle bg-card p-3 outline-none ${drawer ? 'h-full w-full rounded-l-lg shadow-2xl shadow-black/60' : 'w-[clamp(17rem,21vw,21rem)] shrink-0 rounded-lg'}`}
    >
      <header className="flex items-center gap-2.5 px-1 pb-3">
        <GameIcon size={32} />
        <div className="min-w-0 flex-1">
          <h2 className="flex items-center gap-1 pa-h3 text-ink">Objetivos<Tip label="Sobre os Objetivos">Itens "auto" foram feitos pelo Autopilot e confirmados pelo jogo. Marcações manuais ficam só neste computador e zeram na virada. Horários do jogo pela wiki oficial, em horário de Brasília.</Tip></h2>
          <p className="truncate text-xs text-mute" title="Checklist local desta conta. A meta da hunt (XP, ouro, shiny, drops) fica em Contas › Autopilot.">Diárias e semanais do jogo</p>
        </div>
        <button type="button" aria-label="Fechar painel de Objetivos" title="Fechar painel" onClick={onClose} className="grid h-7 w-7 place-items-center rounded-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink">
          <PanelRightClose size={16} aria-hidden />
        </button>
      </header>

      <Tabs value={kind} onValueChange={(v) => { setKind(v as 'daily' | 'weekly'); setAdding(false); }}>
        <TabsList aria-label="Período" className="grid h-9 w-full grid-cols-2 bg-recess">
          {(['daily', 'weekly'] as const).map((k) => (
            <TabsTrigger key={k} value={k} className="text-body data-active:bg-strong">
              {k === 'daily' ? 'Diárias' : 'Semanais'}
              <span className="pa-num text-mute">{doneCount(k)}/{tasks[k].length}</span>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <div role="progressbar" aria-label={`Progresso das ${kind === 'daily' ? 'diárias' : 'semanais'}`} aria-valuemin={0} aria-valuemax={list.length} aria-valuenow={done} className="mt-3 h-1 overflow-hidden rounded-full bg-strong">
        <div className="h-full rounded-full bg-brand transition-[width]" style={{ width: `${pct}%` }} />
      </div>

      <ul className="mt-2">
        {list.map((t) => {
          const r = t.custom ? undefined : routineOf.get(t.id);
          const locked = r?.state === 'done';
          const checked = locked || data[kind].done.includes(t.id);
          const tag = locked ? (r?.origin === 'game' ? 'no jogo' : 'auto') : r?.mode === 'manual' ? 'manual' : null;
          const hint = r && !locked ? r.message : t.hint;
          return (
            <li key={t.id} className="group flex items-start">
              <button
                type="button"
                role="checkbox"
                aria-checked={checked}
                aria-disabled={locked || undefined}
                title={locked ? (r?.origin === 'game' ? 'O jogo já mostra esta tarefa feita' : 'Feito pelo PokeAuto e confirmado pelo jogo') : undefined}
                onClick={() => { if (!locked) toggle(t.id); }}
                className="flex min-h-9 min-w-0 flex-1 items-start gap-2.5 rounded-sm px-1 py-2 text-left transition-colors hover:bg-raised"
              >
                <span className={`mt-px grid h-[18px] w-[18px] shrink-0 place-items-center rounded-[5px] border ${checked ? 'border-brand bg-brand text-bg' : 'border-line-strong bg-recess'}`} aria-hidden>
                  {checked && <Check size={12} strokeWidth={3} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={`block text-body leading-snug ${checked ? 'text-mute line-through' : 'text-ink'}`}>
                    {t.label}
                    {tag && <span className={`ml-1.5 inline-block rounded-full px-1.5 align-middle text-micro font-medium no-underline ${tag === 'manual' ? 'bg-strong text-mute' : 'bg-brand/15 text-brand'}`}>{tag}</span>}
                  </span>
                  {hint && !checked && <span className="mt-0.5 block truncate text-xs text-mute" title={hint}>{hint}</span>}
                </span>
                {kind === 'daily' && !checked && !t.vote && <span className="pa-num shrink-0 pt-px text-xs text-mute" title="Tempo até o reset das marcações diárias">{dailyLeft.split(' ').slice(0, 2).join(' ')}</span>}
              </button>
              {t.vote && (
                <button type="button" aria-label="Abrir a tela Votar" title="Abrir a tela Votar" onClick={onOpenVote} className="mt-1 grid h-7 w-7 shrink-0 place-items-center rounded-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink">
                  <ArrowUpRight size={15} aria-hidden />
                </button>
              )}
              {t.custom && (
                <button type="button" aria-label={`Remover tarefa ${t.label}`} title="Remover tarefa" onClick={() => removeTask(t.id)} className="mt-1 grid h-7 w-7 shrink-0 place-items-center rounded-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink">
                  <X size={14} aria-hidden />
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {adding ? (
        <form className="mt-1 flex items-center gap-1.5 px-1" onSubmit={(e) => { e.preventDefault(); addTask(); }}>
          <input aria-label="Nova tarefa" autoFocus maxLength={80} className="h-8 min-w-0 flex-1 py-0 text-body" placeholder="Nome da tarefa" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { setAdding(false); setDraft(''); } }} />
          <button type="submit" disabled={!draft.trim()} className="h-8 rounded-sm bg-brand px-2.5 text-xs font-medium text-bg transition-colors disabled:opacity-40">Adicionar</button>
        </form>
      ) : (
        <button type="button" onClick={() => setAdding(true)} className="mt-1 flex h-9 items-center gap-2.5 rounded-sm px-1 text-body text-ink-2 transition-colors hover:bg-raised hover:text-ink">
          <Plus size={16} className="mx-px shrink-0" aria-hidden />Adicionar tarefa
        </button>
      )}

      <Details summary={<span className="flex items-center gap-2">Próximos resets <span className="pa-num text-ink-2">{dailyLeft}</span></span>} className="mt-4 px-1">
      <dl className="flex flex-col gap-2.5 rounded-lg bg-recess px-3 py-3 text-body">
        <div className="flex items-baseline justify-between gap-3">
          <dt className="min-w-0 text-pretty text-ink-2" title="Vira às 18h de Brasília (21:00 UTC)">Dia sazonal · Prey · temporada</dt>
          <dd className="pa-num shrink-0 font-medium text-ink">{dailyLeft}</dd>
        </div>
        {GAME_RESETS.map((r) => (
          <div key={r.label} className="flex items-center justify-between gap-3">
            <dt className="min-w-0 text-pretty text-ink-2" title={r.title}>{r.label}</dt>
            <dd className="pa-num shrink-0 font-medium text-ink">{fmtCountdown(r.next(now) - now)}</dd>
          </div>
        ))}
        <div className="flex items-baseline justify-between gap-3">
          <dt className="min-w-0 text-pretty text-ink-2" title="Janela do PokeAuto: segunda-feira às 18h de Brasília">Suas marcações semanais</dt>
          <dd className="pa-num shrink-0 font-medium text-ink">{fmtCountdown(nextWeeklyReset(now) - now)}</dd>
        </div>
      </dl>
      </Details>
    </aside>
  );
}
