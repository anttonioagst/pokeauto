import { RefreshCw, ThumbsUp } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Snapshot } from '../../shared/types';
import { useSnapshot } from '../lib/store';
import { markVoteObjective } from '../lib/voteObjective';
import { Button } from '@/components/shadcn/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/shadcn/card';
import { Input } from '@/components/shadcn/input';
import { RadioGroup, RadioGroupItem } from '@/components/shadcn/radio-group';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/shadcn/table';
import { cn } from '@/lib/utils';
import { Banner, Tip } from './kit';
import { Empty } from './ui';
import { PokeIdleIcon } from './BrandIcons';

const IDLEHUB_URL = 'https://idlehub.io/?lang=pt';
const COOLDOWN_MS = 24 * 60 * 60 * 1000;
const KEY = 'pokeauto.vote.v1';

/** Estado local do voto: nick escolhido por conta, voto por nick (o IdleHub libera 1 voto a cada 24 h por nick) e conta que recebe. */
interface VoteState { nicks: Record<string, string>; votedAt: Record<string, number>; recipient: string | null }

function load(): VoteState {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<VoteState>;
    return { nicks: raw.nicks ?? {}, votedAt: raw.votedAt ?? {}, recipient: raw.recipient ?? null };
  } catch { return { nicks: {}, votedAt: {}, recipient: null }; }
}
function save(s: VoteState) { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* armazenamento indisponível */ } }

/** Texto do estado do voto; `null` quando já está liberado. */
function waitLabel(votedAt: number | undefined, now: number): string | null {
  if (!votedAt) return null;
  const left = votedAt + COOLDOWN_MS - now;
  if (left <= 0) return null;
  const h = Math.floor(left / 3_600_000);
  const m = Math.ceil((left % 3_600_000) / 60_000);
  return h >= 1 ? `Libera em ${h} h ${m} min` : `Libera em ${m} min`;
}

function StateDot({ ready }: { ready: boolean }) {
  return <span aria-hidden className={cn('size-2 shrink-0 rounded-full', ready ? 'bg-brand' : 'bg-dim')} />;
}

/** `snap` é opcional: sem ele a tela assina o estado sozinha (o App atual não passa nada). */
export function VoteView({ snap: given }: { snap?: Snapshot }) {
  const own = useSnapshot();
  const snap = given ?? own;
  const [state, setState] = useState<VoteState>(load);
  const [now, setNow] = useState(() => Date.now());
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  // O aviso de voto chega do main a qualquer momento; guarda quem recebe agora sem reassinar o evento.
  const target = useRef<{ id: string; nick: string } | null>(null);

  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const refresh = useCallback(() => { setState(load()); setNow(Date.now()); }, []);
  const update = useCallback((fn: (s: VoteState) => VoteState) => setState((prev) => { const next = fn(prev); save(next); return next; }), []);

  // A janela de voto avisa quando o envio do voto passa pela rede: conta o dia e marca o objetivo sem o clique manual.
  useEffect(() => window.pokeauto.vote.onVoted((info) => {
    const t = target.current;
    if (!t) return;
    update((s) => ({ ...s, votedAt: { ...s.votedAt, [t.nick.toLowerCase()]: info.ts } }));
    markVoteObjective(t.id, info.ts);
    setNow(Date.now());
    setNotice({ ok: true, text: `Voto detectado para ${t.nick}. O objetivo Votar foi marcado.` });
  }), [update]);

  if (!snap) return null;
  const nickOf = (id: string, fallback: string) => (state.nicks[id] ?? fallback).trim();
  const rows = snap.accounts.map((a) => ({ id: a.id, label: a.label, nick: nickOf(a.id, a.nick ?? a.label) }));
  const recipient = rows.find((r) => r.id === (state.recipient ?? snap.selectedId)) ?? rows[0];
  const key = (nick: string) => nick.toLowerCase();
  const wait = recipient ? waitLabel(state.votedAt[key(recipient.nick)], now) : null;
  const ready = !!recipient && recipient.nick !== '' && wait === null;
  target.current = recipient && recipient.nick ? { id: recipient.id, nick: recipient.nick } : null;

  const vote = async () => {
    if (!recipient) return;
    setNotice(null);
    const r = await window.pokeauto.vote.open();
    setNotice(r.ok
      ? { ok: true, text: 'Janela do IdleHub aberta. Entre uma vez; o login fica salvo no app. O captcha e o clique do voto são seus.' }
      : { ok: false, text: r.error ?? 'Não foi possível abrir a janela do voto.' });
  };
  const markVoted = () => {
    if (!recipient) return;
    update((s) => ({ ...s, votedAt: { ...s.votedAt, [key(recipient.nick)]: Date.now() } }));
    markVoteObjective(recipient.id);
    setNow(Date.now());
  };
  const undo = () => { if (!recipient) return; update((s) => { const votedAt = { ...s.votedAt }; delete votedAt[key(recipient.nick)]; return { ...s, votedAt }; }); };

  return (
    <div>
      <header className="border-b border-line-subtle pb-6 pt-3">
        <div className="pa-page flex flex-wrap items-end justify-between gap-4">
          <div className="min-w-0">
            <h1 className="pa-h1 text-ink">Votar</h1>
            <p className="mt-1 flex items-center gap-1.5 text-body text-mute">
              Um voto por dia em cada jogo do IdleHub. O prêmio cai no nick que você escolher.
              <Tip label="Como o voto funciona">O voto abre numa janela do app, com o login do IdleHub salvo só aqui (o PokeAuto não vê a senha). Captcha e clique são seus. Se o app perceber o envio, conta as 24 h sozinho; se não perceber, use “Marcar como votado”.</Tip>
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="outline" onClick={() => window.pokeauto.ui.openExternal(IDLEHUB_URL)}>Abrir o IdleHub</Button>
            <Button variant="outline" size="icon" onClick={refresh} aria-label="Atualizar o estado dos votos" title="Atualizar o estado dos votos"><RefreshCw aria-hidden /></Button>
          </div>
        </div>
      </header>

      <div className="pa-page py-8">
        <div className="max-w-[60rem]">
          {!recipient ? (
            <Empty>Adicione uma conta para escolher o nick que recebe o prêmio.</Empty>
          ) : (
            <Card className="@container gap-0 py-0" aria-label="PokeIdle">
              <CardHeader className="flex flex-wrap items-center gap-3 border-b px-5 py-4 [.border-b]:pb-4">
                <PokeIdleIcon size={32} />
                <div className="min-w-0">
                  <CardTitle className="pa-h3 text-ink">PokeIdle</CardTitle>
                  <CardDescription className="text-body text-mute">pokeidle.io · {rows.length} {rows.length === 1 ? 'conta' : 'contas'}</CardDescription>
                </div>
                <CardAction className="col-start-auto row-span-1 row-start-auto ml-auto flex flex-wrap items-center gap-2 self-center">
                  <span role="status" className="mr-1 inline-flex items-center gap-2 whitespace-nowrap text-body text-ink">
                    <StateDot ready={ready} />{wait ?? (recipient.nick ? 'Voto liberado' : 'Informe o nick')}
                  </span>
                  <Button onClick={() => void vote()} disabled={!ready} className="max-w-full">
                    <ThumbsUp data-icon="inline-start" aria-hidden /><span className="truncate">Abrir o voto de {recipient.nick || 'o nick'}</span>
                  </Button>
                  <Button variant="outline" onClick={markVoted} disabled={!!wait || !recipient.nick}>Marcar como votado</Button>
                  {wait && <Button variant="ghost" onClick={undo}>Desfazer</Button>}
                </CardAction>
              </CardHeader>

              <CardContent className="px-5 py-4">
                {notice && <Banner className="mb-4" tone={notice.ok ? 'ok' : 'danger'} title={notice.text} />}
                <h3 className="text-md font-semibold text-ink">Quem recebe o prêmio</h3>
                <p className="mt-0.5 text-xs text-mute">Confira se é o nick do jogo.</p>
                <RadioGroup
                  value={recipient.id}
                  onValueChange={(id) => update((s) => ({ ...s, recipient: id }))}
                  aria-label="Conta que recebe o voto"
                  className="mt-3 block"
                >
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        {rows.length > 1 && <TableHead className="w-10"><span className="sr-only">Recebe o voto</span></TableHead>}
                        <TableHead>Conta</TableHead>
                        <TableHead>Nick no jogo</TableHead>
                        <TableHead className="text-right">Voto</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {rows.map((r) => {
                        const w = waitLabel(state.votedAt[key(r.nick)], now);
                        return (
                          <TableRow key={r.id}>
                            {rows.length > 1 && (
                              <TableCell><RadioGroupItem value={r.id} aria-label={`${r.label} recebe o voto`} /></TableCell>
                            )}
                            <TableCell className="max-w-[12rem] truncate text-ink-2" title={r.label}>{r.label}</TableCell>
                            <TableCell>
                              <Input
                                aria-label={`Nick no jogo da conta ${r.label}`}
                                value={state.nicks[r.id] ?? r.nick}
                                onChange={(e) => update((s) => ({ ...s, nicks: { ...s.nicks, [r.id]: e.target.value } }))}
                                maxLength={32}
                                spellCheck={false}
                                className="h-8 max-w-[16rem]"
                              />
                            </TableCell>
                            <TableCell className="text-right">
                              <span className="pa-num inline-flex items-center gap-1.5 text-xs text-ink-2"><StateDot ready={!w} />{w ?? 'Liberado'}</span>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </RadioGroup>
              </CardContent>
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
