import { Clock, Eye, LogIn, LogOut, Plus, Radio, RefreshCw, SkipForward, SlidersHorizontal, Trash2, Tv } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import type { LiveChannelStatus, LivePlatform, LivePlatformConfig, LiveSlotChoice, LivesPlatformView, Snapshot } from '../../shared/types';
import { bestDay, summarizeHistory } from '../../shared/livesStats';
import { bonusHours, rankChannels } from '../../shared/livesRanking';
import { type BonusProgress, bonusProgressOf, channelAvatar } from '../lib/central';
import { boostIcon } from '../lib/gameIcons';
import { fmt, fmtCompact, fmtDur, usePlatformSnapshot, useSnapshotSelector } from '../lib/store';
import { useNow } from './AccountFarmCard';
import { GoogleIcon, PlatformIcon } from './BrandIcons';
import { GameImg } from './GameIcon';
import { Banner, Chip, ConfirmDialog, Details, Dot, EmptyState, Meter, Metric, Select, Switch, Tip, toast } from './kit';
import { Segmented } from './ui';
import { ChevronDown } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/shadcn/collapsible';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/shadcn/tabs';
import { Button, buttonVariants } from '@/components/shadcn/button';
import { Input } from '@/components/shadcn/input';
import { cn } from '@/lib/utils';

/*
 * Farming de lives (Twitch e Kick), na ordem do que o usuário quer saber:
 * 1) está farmando? o que toca em cada vaga e quais bônus estão ativos;
 * 2) canais: saldo de cada um, quanto falta para o próximo bônus, estado (tocando, fora, sem crédito);
 * 3) hoje e histórico; 4) ajustes, recolhidos quando tudo já está ligado.
 * Explicações ficam em Tip/Details, não em parágrafo.
 */

const NAMES: Record<LivePlatform, string> = { twitch: 'Twitch', kick: 'Kick' };
const TOS: Record<LivePlatform, string> = {
  twitch: 'https://www.twitch.tv/p/legal/terms-of-service/',
  kick: 'https://kick.com/terms-of-service',
};
const LINK_HINT: Record<LivePlatform, string> = { twitch: 'twitch.tv/...', kick: 'kick.com/...' };
const DASH = '—';
/** Twitch e Kick só creditam pontos em 2 lives por vez por conta; o app abre no máximo 2 players por plataforma. */
const MAX_CREDITED = 2;

const hhmm = (ts: number) => new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' }).format(ts);
const fmtDay = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

const BONUS_NAMES: Record<string, string> = { xp: 'XP', captura: 'Captura', shiny: 'Shiny' };
/** Custos da wiki oficial; o valor do jogo (estado.*.recompensas) tem prioridade quando chega. */
const BONUS_COST: Record<LivePlatform, Record<'xp' | 'captura' | 'shiny', number>> = { twitch: { xp: 300, captura: 500, shiny: 1000 }, kick: { xp: 200, captura: 500, shiny: 1000 } };

const REDEMPTION_LABEL = { pending: 'Pendente', credited: 'Creditado', refunded: 'Devolvido (provável)', unknown: 'Inconclusivo' };
type Lives = Snapshot['lives'];
type RedemptionView = LivesPlatformView & { redeemBlock?: string | null; redemptionState?: keyof typeof REDEMPTION_LABEL };

const EMPTY_VIEW: LivesPlatformView = { channels: [], officialCount: 0, followingOfficial: false, rewards: [], lastPollAt: null, pollError: null, lastRedeem: null };

function setPlatform(platform: LivePlatform, patch: Partial<LivePlatformConfig>) {
  void window.pokeauto.lives.setPlatform(platform, patch);
}

const BoostIcon = ({ type, size = 16 }: { type: string | null | undefined; size?: number }) => {
  const src = boostIcon(type);
  return src ? <GameImg src={src} size={size} /> : null;
};

function ExternalLink({ url, children }: { url: string; children: string }) {
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer noopener"
      onClick={(e) => { e.preventDefault(); window.pokeauto.ui.openExternal(url); }}
      className="text-ink-2 underline underline-offset-2 hover:text-ink"
    >{children}</a>
  );
}

const slotValue = (c: LiveSlotChoice): string => (typeof c === 'object' ? `ch:${c.channel}` : c);
const slotFromValue = (v: string): LiveSlotChoice => (v.startsWith('ch:') ? { channel: v.slice(3) } : v === 'off' ? 'off' : 'auto');

/** Bônus preferido para medir "quanto falta": o que o cérebro escolheu, o fixo do usuário ou XP. */
function preferredReward(platform: LivePlatform, cfg: LivePlatformConfig, view: LivesPlatformView): { type: string; cost: number } {
  const type = cfg.redeemReward === 'auto' ? view.redeemBrain?.type ?? 'xp' : cfg.redeemReward ?? 'xp';
  const cost = view.rewards.find((r) => r.type === type)?.cost ?? (BONUS_COST[platform] as Record<string, number>)[type] ?? BONUS_COST[platform].xp;
  return { type, cost };
}

/* ---------- Cabeçalho: estado, conta da plataforma, login ---------- */

type Phase = { tone: 'ok' | 'warn' | 'neutral' | 'accent'; label: string };

function phaseOf(lives: Lives, platform: LivePlatform, cfg: LivePlatformConfig, view: LivesPlatformView): Phase {
  const auth = lives.auth[platform];
  if (auth.pending) return { tone: 'warn', label: 'Login em andamento' };
  if (!auth.connected) return { tone: 'neutral', label: 'Sem login' };
  if (!cfg.enabled) return { tone: 'neutral', label: 'Desligado' };
  const playing = lives.today[platform].activeSessions;
  if (playing > 0) return { tone: 'ok', label: `Farmando · ${playing} ${playing === 1 ? 'live' : 'lives'}` };
  if (view.verificationRequired) return { tone: 'warn', label: 'Verificação necessária' };
  if (view.lastPollAt === null) return { tone: 'accent', label: 'Conferindo canais…' };
  if (view.channels.length === 0) return { tone: 'neutral', label: 'Sem canais' };
  return { tone: 'neutral', label: 'Nenhum canal ao vivo' };
}

function Header({ lives, platform, cfg, view }: { lives: Lives; platform: LivePlatform; cfg: LivePlatformConfig; view: LivesPlatformView }) {
  const auth = lives.auth[platform];
  const name = NAMES[platform];
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const phase = phaseOf(lives, platform, cfg, view);
  const updatedAt = view.lastPollAt;

  const disconnect = async () => {
    setAsk(false);
    setBusy(true);
    await window.pokeauto.lives.disconnect(platform);
    setBusy(false);
  };
  const refresh = async () => {
    setRefreshing(true);
    await window.pokeauto.lives.sync(platform).catch(() => undefined);
    setRefreshing(false);
  };

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-strong" aria-hidden>
        <PlatformIcon platform={platform} size={platform === 'kick' ? 15 : 18} />
      </span>
      <h1 className="pa-h2 text-ink">{name}</h1>
      <Chip tone={phase.tone} icon={<Dot tone={phase.tone === 'neutral' ? 'off' : phase.tone} pulse={phase.tone === 'accent'} />}>{phase.label}</Chip>
      <span className="flex-1" />
      {updatedAt !== null && <span className="pa-num text-xs text-mute" title="Última leitura dos canais">{hhmm(updatedAt)}</span>}
      <button
        type="button" aria-label="Atualizar agora" title="Atualizar agora" disabled={refreshing} onClick={() => void refresh()}
        className={cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'text-ink-2')}
      ><RefreshCw size={15} aria-hidden className={refreshing ? 'motion-safe:animate-spin' : undefined} /></button>
      {auth.connected && (
        <span className="inline-flex items-center gap-1">
          <span className="inline-flex h-8 max-w-[14rem] items-center gap-2 rounded-md border border-line bg-strong px-3 text-body text-ink">
            <Dot tone="ok" />
            <span className="truncate">{auth.username ?? `Conta da ${name}`}</span>
          </span>
          <button
            type="button" aria-label={`Sair da conta da ${name}`} title="Sair" disabled={busy} onClick={() => setAsk(true)}
            className={cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'text-ink-2')}
          ><LogOut size={15} aria-hidden /></button>
          <ConfirmDialog
            open={ask} onOpenChange={setAsk} title={`Sair da conta da ${name}?`}
            description="O PokeAuto apaga a sessão dela neste computador e o farming para."
            confirm="Sair da conta" onConfirm={() => void disconnect()}
          />
        </span>
      )}
    </div>
  );
}

/** Sem login: um bloco com o botão e as alternativas; o "como funciona" fica recolhido. */
function LoginPanel({ lives, accounts, platform }: { lives: Lives; accounts: number; platform: LivePlatform }) {
  const auth = lives.auth[platform];
  const name = NAMES[platform];
  const [busy, setBusy] = useState(false);
  const [google, setGoogle] = useState<{ accountId: string; label: string }[]>([]);
  useEffect(() => {
    let alive = true;
    void window.pokeauto.lives.googleSessions().then((l) => { if (alive) setGoogle(l); }).catch(() => undefined);
    return () => { alive = false; };
  }, [accounts]);
  const connect = async (googleFrom?: string) => {
    setBusy(true);
    const r = await window.pokeauto.lives.connect(platform, googleFrom ? { googleFrom } : undefined);
    setBusy(false);
    if (!r.ok && r.error) toast({ title: `Não deu para entrar na ${name}`, detail: r.error, tone: 'danger' });
  };
  return (
    <EmptyState
      icon={<PlatformIcon platform={platform} size={28} />}
      title={auth.pending ? `Termine o login na janela da ${name}` : `Entre na ${name} para juntar pontos`}
      action={
        <div className="flex flex-col items-center gap-3">
          <div className="flex flex-wrap justify-center gap-2">
            <button
              type="button" disabled={busy && !auth.pending} onClick={() => void connect()}
              className={cn(buttonVariants(), 'h-9 px-4')}
            ><LogIn size={15} aria-hidden />{auth.pending ? 'Mostrar janela de login' : `Entrar na ${name}`}</button>
            {google.map((g) => (
              <button
                key={g.accountId} type="button" disabled={busy} onClick={() => void connect(g.accountId)}
                className={cn(buttonVariants({ variant: 'outline' }), 'h-9')}
              ><GoogleIcon size={14} />Google de {g.label}</button>
            ))}
          </div>
          <Details summary="Como funciona o login">
            <ul className="max-w-md flex flex-col gap-1 text-left text-xs text-mute">
              <li>Abre a página oficial da {name} numa janela do PokeAuto. A senha vai direto para a {name}; o PokeAuto não vê nem guarda.</li>
              <li>Se o Google recusar, entre com e-mail e senha da {name} na mesma janela (pode pedir um código por e-mail).</li>
              {platform === 'kick' && <li>Sem senha na Kick? Use “Esqueceu a senha?” na página para criar uma.</li>}
            </ul>
          </Details>
        </div>
      }
    >
      {auth.pending ? 'A janela fecha sozinha quando o login terminar.' : 'Os pontos de canal viram bônus de XP, Captura e Shiny no PokeIdle.'}
    </EmptyState>
  );
}

/* ---------- Agora: vagas tocando e bônus ativos ---------- */

function SlotCard({ index, platform, cfg, view, choice }: { index: number; platform: LivePlatform; cfg: LivePlatformConfig; view: LivesPlatformView; choice: LiveSlotChoice }) {
  const slot = view.slots?.[index];
  const playing = slot?.slug ? view.channels.find((c) => c.slug === slot.slug) ?? null : null;
  const names = new Map(view.channels.map((c) => [c.slug, c.name]));
  const choices = Array.from({ length: Math.min(cfg.maxConcurrent, MAX_CREDITED) }, (_, i) => cfg.slotChoices?.[i] ?? 'auto');
  const set = (v: string) => {
    const next = choices.slice();
    next[index] = slotFromValue(v);
    setPlatform(platform, { slotChoices: next });
  };
  const options = [
    { id: 'auto', label: 'Automático' },
    ...(typeof choice === 'object' && !names.has(choice.channel) ? [{ id: slotValue(choice), label: choice.channel }] : []),
    ...view.channels.map((ch) => ({ id: `ch:${ch.slug}`, label: ch.name })),
    { id: 'off', label: 'Desligada' },
  ];
  const fixedName = typeof choice === 'object' ? names.get(choice.channel) ?? choice.channel : null;
  return (
    <div className="flex min-w-0 flex-1 basis-64 flex-col gap-2 rounded-lg border border-line bg-panel p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-micro font-medium text-mute">Vaga {index + 1}</span>
        <Select label={`Vaga ${index + 1}`} value={slotValue(choice)} onChange={set} options={options} className="w-40" />
      </div>
      {playing ? (
        <div className="flex min-w-0 items-center gap-2.5">
          <Dot tone="danger" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-body font-medium text-ink" title={playing.name}>{playing.name}</p>
            <p className="pa-num truncate text-micro text-mute">
              {playing.viewers !== null ? `${fmtCompact(playing.viewers)} assistindo` : 'ao vivo'}
              {playing.pointsToday > 0 && <span className="text-ok"> · +{fmt(playing.pointsToday)} hoje</span>}
            </p>
          </div>
          {slot?.standIn && fixedName && <Chip tone="info" title={`${fixedName} está offline; este canal cobre até ele voltar`}>cobrindo {fixedName}</Chip>}
        </div>
      ) : (
        <p className="flex items-center gap-2 text-body text-mute">
          <Dot tone="off" ring />
          {choice === 'off' ? 'Vaga desligada' : fixedName ? `${fixedName} offline` : 'Esperando um canal ao vivo'}
        </p>
      )}
    </div>
  );
}

function NowStrip({ platform, cfg, view, now }: { platform: LivePlatform; cfg: LivePlatformConfig; view: LivesPlatformView; now: number }) {
  const name = NAMES[platform];
  const active = Object.entries(view.bonusUntil ?? {}).filter(([, until]) => until > now);
  const slots = Math.min(cfg.maxConcurrent, MAX_CREDITED);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-3">
        {Array.from({ length: slots }, (_, i) => (
          <SlotCard key={i} index={i} platform={platform} cfg={cfg} view={view} choice={cfg.slotChoices?.[i] ?? 'auto'} />
        ))}
      </div>
      {(active.length > 0 || view.rewardAccount || (cfg.redeemReward && view.redeemBrain) || view.lastRedeem) && (
        <div className="flex flex-wrap items-center gap-2">
          {active.map(([t, until]) => (
            <Chip key={t} tone="xp" icon={<BoostIcon type={t} size={14} />} title={`Bônus de ${BONUS_NAMES[t] ?? t} ativo no jogo`}>
              {BONUS_NAMES[t] ?? t} até {hhmm(until)}
            </Chip>
          ))}
          {cfg.redeemReward === 'auto' && view.redeemBrain && <BrainChip brain={view.redeemBrain} />}
          {view.lastRedeem && (
            <Chip tone="neutral" icon={<BoostIcon type={view.lastRedeem.title} size={14} />} title={`Último resgate: ${view.lastRedeem.title} em ${view.lastRedeem.slug}`}>
              {REDEMPTION_LABEL[(view as RedemptionView).redemptionState ?? 'unknown']} · {view.lastRedeem.slug} às {hhmm(view.lastRedeem.at)}
            </Chip>
          )}
          {view.rewardAccount && (
            <span className="inline-flex items-center gap-1 text-xs text-mute">
              Prêmios vão para <b className="font-medium text-ink-2">{view.rewardAccount}</b>
              <Tip>Só uma conta do PokeIdle pode ter a {name} vinculada (painel do treinador) e só ela recebe. Cada resgate dá 60 min de bônus e as horas se somam. Sem vínculo o jogo recusa e os pontos voltam.</Tip>
            </span>
          )}
        </div>
      )}
    </div>
  );
}

/** Decisão do resgate inteligente num chip; o placar de cada bônus fica no balão. */
function BrainChip({ brain }: { brain: NonNullable<LivesPlatformView['redeemBrain']> }) {
  const label = brain.type ? BONUS_NAMES[brain.type] ?? brain.type : null;
  return (
    <span className="inline-flex items-center gap-1">
      <Chip tone={brain.action === 'redeem' ? 'accent' : 'neutral'} icon={<BoostIcon type={brain.type} size={14} />}>
        {brain.action === 'redeem' ? `Próximo: ${label ?? 'bônus'}` : 'Guardando pontos'}
      </Chip>
      <Tip label="Por que esse bônus">
        <span className="block text-ink">{brain.text}</span>
        {brain.scores.map((x) => (
          <span key={x.type} className="mt-1 flex items-center justify-between gap-3">
            <span className={x.type === brain.type ? 'text-ink' : undefined}>{BONUS_NAMES[x.type] ?? x.title}{x.active ? ' · ativo' : ''}{!x.affordable ? ' · sem saldo' : ''}</span>
            <span className="pa-num">{x.perPoint.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}/mil pts</span>
          </span>
        ))}
        <span className="mt-1 block text-mute">Decidido às {hhmm(brain.at)}</span>
      </Tip>
    </span>
  );
}

/* ---------- Ajustes (recolhidos quando tudo está ligado) ---------- */

function SettingsPanel({ platform, cfg, view, defaultOpen }: { platform: LivePlatform; cfg: LivePlatformConfig; view: LivesPlatformView; defaultOpen: boolean }) {
  const name = NAMES[platform];
  const concurrent = Math.min(cfg.maxConcurrent, MAX_CREDITED) as 1 | 2;
  const rewardOptions = [
    { id: '', label: 'Desligado' },
    { id: 'auto', label: 'Automático (inteligente)' },
    ...(['xp', 'captura', 'shiny'] as const).map((t) => ({ id: t, label: `Sempre ${BONUS_NAMES[t]} · ${fmt(view.rewards.find((x) => x.type === t)?.cost ?? BONUS_COST[platform][t])} pts` })),
    ...view.rewards.filter((r) => !BONUS_NAMES[r.type]).map((r) => ({ id: r.type, label: `Sempre ${r.title} · ${fmt(r.cost)} pts` })),
  ];
  return (
    <details open={defaultOpen} className="group/set rounded-lg border border-line bg-panel">
      <summary className="flex h-11 cursor-pointer list-none items-center gap-2 px-4 text-body font-medium text-ink [&::-webkit-details-marker]:hidden">
        <SlidersHorizontal size={15} aria-hidden className="text-ink-2" />
        Ajustes
        <span className="ml-1 truncate text-xs font-normal text-mute">
          {cfg.enabled ? 'farmando' : 'farming desligado'} · {cfg.mode === 'ultra-light' ? 'ultra leve' : 'normal'} · {concurrent} {concurrent === 1 ? 'live' : 'lives'}
          {cfg.redeemReward ? ' · resgate ligado' : ''}
        </span>
        <span className="flex-1" />
        <span className="text-xs text-mute group-open/set:hidden">Mostrar</span>
        <span className="hidden text-xs text-mute group-open/set:inline">Esconder</span>
      </summary>
      <div className="grid gap-x-8 gap-y-4 border-t border-line-subtle p-4 @min-[52rem]:grid-cols-3">
        <fieldset className="min-w-0 flex flex-col gap-2">
          <legend className="mb-2 text-micro font-medium text-mute">Farming</legend>
          <Switch label="Farmar pontos" checked={cfg.enabled} onChange={(v) => setPlatform(platform, { enabled: v })} />
          <div className="flex items-center gap-2.5">
            <Segmented label="Modo de farming" value={cfg.mode} onChange={(v) => setPlatform(platform, { mode: v })} options={[{ id: 'normal', label: 'Normal' }, { id: 'ultra-light', label: 'Ultra leve' }]} />
            <Tip>Ultra leve toca na menor qualidade e corta imagens e rastreadores da página, para gastar menos memória.</Tip>
          </div>
          <Switch label="Lives em 160p" checked={cfg.quality160p || cfg.mode === 'ultra-light'} disabled={cfg.mode === 'ultra-light'} title={cfg.mode === 'ultra-light' ? 'O Ultra leve já toca na menor qualidade.' : undefined} onChange={(v) => setPlatform(platform, { quality160p: v })} />
        </fieldset>
        <fieldset className="min-w-0 flex flex-col gap-2">
          <legend className="mb-2 text-micro font-medium text-mute">Lives ao mesmo tempo</legend>
          <div className="flex items-center gap-2.5">
            <Segmented label="Lives ao mesmo tempo" value={concurrent} onChange={(v) => setPlatform(platform, { maxConcurrent: v })} options={([1, 2] as const).map((n) => ({ id: n, label: String(n) }))} />
            <span className="text-xs text-mute">máximo 2</span>
            <Tip>A {name} só credita pontos em 2 lives por vez por conta. Uma terceira live tocaria sem render nada.</Tip>
          </div>
          {cfg.maxConcurrent > MAX_CREDITED && <p className="text-xs text-warn">Estava em {cfg.maxConcurrent}: o app toca só {MAX_CREDITED}.</p>}
        </fieldset>
        <fieldset className="min-w-0 flex flex-col gap-2">
          <legend className="mb-2 text-micro font-medium text-mute">Resgate automático</legend>
          {platform === 'twitch' && (
            <Switch label="Pegar o baú" checked={cfg.autoClaimBonus} onChange={(v) => setPlatform(platform, { autoClaimBonus: v })} />
          )}
          <div className="flex items-center gap-2">
            <Select
              label="Resgatar bônus do PokeIdle"
              value={cfg.redeemReward ?? ''}
              onChange={(v) => setPlatform(platform, { redeemReward: v || null })}
              options={rewardOptions}
              className="w-60 max-w-full"
            />
            <Tip>
              Troca pontos de canal pelo bônus do PokeIdle num canal oficial quando o bônus daquele tipo acabou e o saldo cobre o custo.
              No Automático escolhe XP, Captura ou Shiny pelo que a conta está fazendo e pelo custo. Precisa de uma conta em Modo Leve com a {name} vinculada.
            </Tip>
          </div>
        </fieldset>
      </div>
    </details>
  );
}

/* ---------- Canais ---------- */

function RedeemButton({ c, platform, prefer, block }: { block?: string | null; c: LiveChannelStatus; platform: LivePlatform; prefer: string | null }) {
  const [busy, setBusy] = useState(false);
  const list = c.redeemables ?? [];
  const pick = list.find((r) => r.type === prefer) ?? list[0];
  if (!pick) return null;
  const label = `${BONUS_NAMES[pick.type] ?? pick.type} ${pick.hours} h`;
  const redeem = async () => {
    setBusy(true);
    const r = await window.pokeauto.lives.redeemNow(platform, c.slug, pick.rewardId).catch((e: Error) => ({ ok: false, error: e.message }));
    setBusy(false);
    if (r.ok) toast({ title: `Aguardando crédito de ${label}`, detail: `${fmt(pick.cost)} pontos de ${c.name}`, tone: 'ok' });
    else toast({ title: 'Não deu para resgatar', detail: r.error ?? undefined, tone: 'danger' });
  };
  return (
    <button
      type="button" disabled={busy || !!block} onClick={() => void redeem()}
      title={block ?? `Troca ${fmt(pick.cost)} pontos de ${c.name} por "${pick.title}" no PokeIdle`}
      className={cn(buttonVariants({ size: 'sm' }), 'shrink-0')}
    ><BoostIcon type={pick.type} size={14} />{busy ? 'Resgatando…' : label}</button>
  );
}

/** Foto do canal com o ícone da plataforma no canto; aro vermelho quando está ao vivo. */
function ChannelAvatar({ c, platform }: { c: LiveChannelStatus; platform: LivePlatform }) {
  const src = channelAvatar(c);
  const [broken, setBroken] = useState(false);
  return (
    <span className="relative shrink-0">
      <span className={`grid size-11 place-items-center overflow-hidden rounded-full bg-strong ring-2 ${c.live === true ? 'ring-danger' : 'ring-line'}`}>
        {src && !broken
          ? <img src={src} alt="" width={44} height={44} loading="lazy" onError={() => setBroken(true)} className="size-full object-cover" />
          : <span className="text-sm font-bold uppercase text-ink-2" aria-hidden>{c.name.charAt(0)}</span>}
      </span>
      <span className="absolute -bottom-0.5 -right-0.5 grid size-5 place-items-center rounded-full bg-panel ring-2 ring-panel" title={NAMES[platform]}>
        <PlatformIcon platform={platform} size={13} />
      </span>
      {c.live === true && <span className="sr-only">ao vivo</span>}
    </span>
  );
}

/** "Bônus de +15% Shiny Boost" vira "+15% Shiny Boost": o ícone já diz que é bônus. */
const shortBonus = (t: string) => t.replace(/^b[ôo]nus\s+(de\s+)?/i, '').replace(/\s+poke\s?idle$/i, '');

/** Um bônus do PokeIdle: quanto falta, pronto ou em espera. A barra no fundo é o progresso. */
function BonusPill({ b, balance, now }: { b: BonusProgress; balance: number | null; now: number }) {
  const cooling = b.cooldownUntil && b.cooldownUntil > now ? b.cooldownUntil : null;
  const f = b.ready ? 1 : balance != null && b.cost > 0 ? Math.min(1, balance / b.cost) : 0;
  const state = cooling ? `volta ${hhmm(cooling)}` : b.ready ? 'pronto' : `faltam ${fmtCompact(b.missing)}`;
  const tone = cooling ? 'text-mute' : b.ready ? 'text-ok' : 'text-ink-2';
  return (
    <li
      className={`relative flex min-w-0 items-center gap-1.5 overflow-hidden rounded-md border px-2 py-1 text-xs ${b.ready && !cooling ? 'border-ok/40' : 'border-line-subtle'}`}
      title={`${b.title}: custa ${fmt(b.cost)} pontos${b.hours ? `, dura ${b.hours} h` : ''}. ${cooling ? `Em espera até ${hhmm(cooling)}.` : b.ready ? 'Saldo cobre: pronto pra resgatar.' : `Faltam ${fmt(b.missing)} pontos.`}`}
    >
      <span aria-hidden className={`absolute inset-y-0 left-0 ${b.ready && !cooling ? 'bg-ok/12' : 'bg-brand/10'}`} style={{ width: `${f * 100}%` }} />
      <GameImg src={boostIcon(b.type) ?? boostIcon(b.title)} size={16} />
      <span className="relative truncate font-semibold text-ink">{shortBonus(b.title)}</span>
      <span className={`pa-num relative shrink-0 ${tone}`}>{state}</span>
    </li>
  );
}

/** Bônus do canal numa linha ("3 prontos", ou o mais perto); os 4 bônus abrem embaixo. */
function BonusSummary({ name, bonuses, balance, now }: { name: string; bonuses: BonusProgress[]; balance: number | null; now: number }) {
  const ready = bonuses.filter((b) => b.ready && !(b.cooldownUntil && b.cooldownUntil > now));
  const next = [...bonuses].filter((b) => !b.ready).sort((a, b) => a.missing - b.missing)[0];
  const cooling = bonuses.map((b) => b.cooldownUntil ?? 0).filter((t) => t > now).sort((a, b) => a - b)[0];
  return (
    <Collapsible className="group/bonus mt-1.5 pl-14">
      <CollapsibleTrigger className="inline-flex items-center gap-1.5 rounded-sm text-xs text-mute transition-colors hover:text-ink">
        <ChevronDown size={13} aria-hidden className="-rotate-90 transition-transform group-data-[state=open]/bonus:rotate-0" />
        {ready.length > 0
          ? <span className="font-medium text-ok">{ready.length === 1 ? '1 bônus pronto' : `${ready.length} bônus prontos`}</span>
          : next ? <span>próximo: {shortBonus(next.title)} · faltam <span className="pa-num">{fmtCompact(next.missing)}</span></span>
          : cooling ? <span>bônus voltam <span className="pa-num">{hhmm(cooling)}</span></span> : <span>Bônus</span>}
      </CollapsibleTrigger>
      <CollapsibleContent forceMount className="data-[state=closed]:hidden">
        <ul className="mt-2 grid gap-1.5 [grid-template-columns:repeat(auto-fill,minmax(11rem,1fr))]" aria-label={`Bônus de ${name}`}>
          {bonuses.map((b) => <BonusPill key={b.type} b={b} balance={balance} now={now} />)}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}

function ChannelRow({ c, platform, prefer, cost, block, now }: { block?: string | null; c: LiveChannelStatus; platform: LivePlatform; prefer: string | null; cost: number; now: number }) {
  const skipped = c.skippedUntil && c.skippedUntil > now && !c.watching ? c.skippedUntil : null;
  const noCredit = c.noCreditUntil && c.noCreditUntil > now ? c.noCreditUntil : null;
  const ready = (c.redeemables?.length ?? 0) > 0;
  const missing = c.balance !== null ? Math.max(0, cost - c.balance) : null;
  const bonuses = c.source === 'official' ? bonusProgressOf(c) : undefined;
  return (
    <li className="py-3">
      <div className="flex items-center gap-3">
        <ChannelAvatar c={c} platform={platform} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="truncate text-sm font-bold text-ink" title={c.name}>{c.name}</span>
            {c.watching && <Chip tone="accent" icon={<Tv size={11} />}>Tocando</Chip>}
            {noCredit && <Chip tone="warn" title="Tocou sem creditar pontos: fica no fim da fila das vagas automáticas">Sem crédito até {hhmm(noCredit)}</Chip>}
            {skipped && <Chip tone="neutral" title="Tirado das vagas à mão">Fora até {hhmm(skipped)}</Chip>}
            {c.source === 'official' && (
              <span className="text-micro text-mute" title={c.origin === 'semente' ? 'Da lista embutida; trocada pela lista do jogo quando uma conta entrar no Modo Leve' : 'Da lista oficial do jogo'}>
                oficial{c.origin === 'semente' ? ' · semente' : ''}
              </span>
            )}
          </div>
          <p className="mt-0.5 flex min-w-0 items-center gap-1.5 truncate text-xs text-mute">
            {c.error ? <span className="truncate text-warn">{c.error}</span> : c.live === true ? (
              <>
                {c.viewers !== null && <span className="pa-num inline-flex items-center gap-1"><Eye size={11} aria-hidden />{fmtCompact(c.viewers)}</span>}
                {c.title && <span className="truncate">{c.title}</span>}
              </>
            ) : <span>{c.live === false ? 'Offline' : 'Conferindo…'}</span>}
          </p>
        </div>
        <div className="hidden w-32 shrink-0 text-right @min-[30rem]:block">
          <div className="pa-stat text-xl text-ink">{c.balance !== null ? fmt(c.balance) : DASH}</div>
          <div className="text-micro text-mute">
            pontos{c.pointsToday > 0 ? <> · <span className="pa-num text-ok">+{fmt(c.pointsToday)} hoje</span></> : c.watchedMsToday > 0 ? <> · <span className="pa-num">{fmtDur(c.watchedMsToday)}</span></> : null}
          </div>
        </div>
        <div className="flex w-[8.75rem] shrink-0 items-center justify-end gap-0.5">
          <RedeemButton block={block} c={c} platform={platform} prefer={prefer} />
          {c.watching && (
            <button
              type="button" aria-label={`Pular ${c.name} por 30 min`} title="Pular por 30 min"
              onClick={() => void window.pokeauto.lives.skipChannel(platform, c.slug)}
              className={cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'text-ink-2')}
            ><SkipForward size={14} aria-hidden /></button>
          )}
          {c.source === 'custom' && (
            <button
              type="button" aria-label={`Remover ${c.name}`} title="Remover"
              onClick={() => void window.pokeauto.lives.removeChannel(platform, c.slug)}
              className={cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'text-ink-2 hover:text-danger')}
            ><Trash2 size={14} aria-hidden /></button>
          )}
        </div>
      </div>
      {/* o bônus do PokeIdle só sai em canal oficial: nos outros, só o saldo */}
      {bonuses && bonuses.length > 0 ? (
        <BonusSummary name={c.name} bonuses={bonuses} balance={c.balance} now={now} />
      ) : c.balance !== null && c.source === 'official' && (
        <div className="mt-2 flex items-center gap-3 pl-14">
          <Meter value={c.balance} max={cost} tone={ready || missing === 0 ? 'ok' : 'accent'} size="sm" label={`Pontos de ${c.name} até o próximo bônus`} className="max-w-56 flex-1" />
          <span className="text-xs text-mute">{block && ready ? 'resgate bloqueado' : ready ? 'pronto pra resgatar' : missing ? `faltam ${fmt(missing)} para o bônus` : 'saldo cobre o bônus'}</span>
        </div>
      )}
    </li>
  );
}

function Channels({ platform, cfg, view, now }: { platform: LivePlatform; cfg: LivePlatformConfig; view: LivesPlatformView; now: number }) {
  const name = NAMES[platform];
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const { type: prefType, cost } = preferredReward(platform, cfg, view);
  const prefer = cfg.redeemReward === 'auto' ? view.redeemBrain?.type ?? null : cfg.redeemReward;
  const block = (view as RedemptionView).redeemBlock;
  const live = view.channels.filter((c) => c.live === true).length;

  const add = async () => {
    if (!input.trim() || adding) return;
    setAdding(true);
    const r = await window.pokeauto.lives.addChannel(input, platform);
    setAdding(false);
    if (r.ok) { setInput(''); setError(null); } else setError(r.error ?? 'Não foi possível adicionar.');
  };

  const originText = view.officialOrigin === 'jogo' ? 'Lista oficial recebida do jogo agora.'
    : view.officialOrigin === 'salva' ? `Lista oficial salva do jogo${view.officialSavedAt ? ` em ${new Date(view.officialSavedAt).toLocaleDateString('pt-BR')} às ${hhmm(view.officialSavedAt)}` : ''}.`
      : 'Lista oficial embutida; trocada pela do jogo quando uma conta entrar no Modo Leve.';

  return (
    <section aria-labelledby={`canais-${platform}`} className="@container min-w-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 id={`canais-${platform}`} className="pa-h3 text-ink">Canais</h2>
        <span className="pa-num text-xs text-mute">{live} ao vivo · {view.channels.length}</span>
        <span className="flex-1" />
        <span className="inline-flex items-center gap-1">
          <Switch
            label={view.officialCount > 0 ? `Seguir os ${view.officialCount} oficiais` : 'Seguir os oficiais'}
            checked={cfg.followOfficial} onChange={(v) => setPlatform(platform, { followOfficial: v })}
          />
          {cfg.followOfficial && view.officialOrigin && <Tip>{originText} Só os canais ao vivo tocam.</Tip>}
        </span>
      </div>

      <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <Input
          aria-label={`Canal da ${name} (nome ou link)`} className="h-9 min-w-0 flex-1"
          placeholder={`Adicionar canal: nome ou ${LINK_HINT[platform]}`}
          value={input} onChange={(e) => { setInput(e.target.value); setError(null); }}
        />
        <Button type="submit" variant="outline" className="h-9" disabled={!input.trim() || adding}>
          <Plus data-icon="inline-start" aria-hidden />Adicionar
        </Button>
      </form>
      {error && <p role="alert" className="mt-2 text-body text-danger">{error}</p>}

      {block && !view.redeemPausedReason && <p role="status" className="mt-2 text-xs text-mute">{block}</p>}
      {view.channels.length === 0 ? (
        <div className="mt-4">
          <EmptyState
            compact icon={<Radio size={22} />}
            title={cfg.followOfficial && view.officialCount === 0 ? 'Esperando a lista oficial' : 'Nenhum canal ainda'}
            action={!cfg.followOfficial ? <Button onClick={() => setPlatform(platform, { followOfficial: true })}><Plus data-icon="inline-start" aria-hidden />Seguir os canais oficiais</Button> : undefined}
          >
            {cfg.followOfficial && view.officialCount === 0 ? 'Os canais oficiais aparecem quando uma conta do jogo estiver aberta.' : 'Siga os oficiais do PokeIdle ou adicione um canal acima.'}
          </EmptyState>
        </div>
      ) : (
        <>
          <div className="mt-3 hidden items-center justify-end gap-1.5 pr-1 text-micro text-mute @min-[34rem]:flex">
            <BoostIcon type={prefType} size={14} />saldo até o próximo bônus de {BONUS_NAMES[prefType] ?? prefType} ({fmt(cost)} pts)
          </div>
          <ul className="mt-1 divide-y divide-line-subtle border-y border-line-subtle">
            {view.channels.map((c) => <ChannelRow block={block} key={c.slug} c={c} platform={platform} prefer={prefer} cost={cost} now={now} />)}
          </ul>
        </>
      )}

      <p className="mt-4 text-pretty text-xs text-mute">
        Farming e resgate automático podem contrariar os termos da {name}; o risco é seu. <ExternalLink url={TOS[platform]}>Termos de uso</ExternalLink>
      </p>
    </section>
  );
}

/* ---------- Hoje, histórico e ranking ---------- */

function Summary({ lives, platform, view, cfg }: { lives: Lives; platform: LivePlatform; view: LivesPlatformView; cfg: LivePlatformConfig }) {
  const [days, setDays] = useState<7 | 30 | 90>(30);
  const auth = lives.auth[platform];
  const today = lives.today[platform];
  const measured = auth.connected && view.lastPollAt !== null;
  const show = (n: number, f: (n: number) => string) => (measured || n > 0 ? f(n) : DASH);

  const summary = useMemo(() => summarizeHistory(lives.history, days, platform), [lives.history, days, platform]);
  const best = bestDay(summary.series);
  const max = Math.max(1, ...summary.series.map((d) => d.points));
  const bar = platform === 'kick' ? 'bg-kick/80' : 'bg-twitch';

  return (
    <aside aria-label="Resumo" className="min-w-0 flex flex-col gap-4">
      <div className="rounded-lg border border-line bg-card p-4">
        <h2 className="text-micro font-medium text-mute">Hoje</h2>
        <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-4">
          <Metric icon={<PlatformIcon platform={platform} size={12} />} label="Pontos" value={show(today.points, fmt)}
            sub={platform === 'twitch' && (measured || today.chests > 0) ? `${fmt(today.chests)} baús` : undefined} />
          <Metric icon={<Clock size={12} />} label="Assistido" value={show(today.watchedMs, fmtDur)}
            sub={auth.connected ? `${today.activeSessions} tocando agora` : undefined} />
        </div>
      </div>

      <Tabs defaultValue="history" className="gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <TabsList className="h-8 bg-recess">
          <TabsTrigger value="history" className="text-xs data-active:bg-strong">Histórico</TabsTrigger>
          <TabsTrigger value="ranking" className="text-xs data-active:bg-strong">Que mais pagam</TabsTrigger>
        </TabsList>
        <Segmented label="Período do histórico" value={days} onChange={setDays} options={([7, 30, 90] as const).map((d) => ({ id: d, label: `${d}d` }))} />
      </div>
      <TabsContent value="history">
      <div className="rounded-lg border border-line bg-card p-4">
        <div className="flex items-end justify-between gap-4">
          <Metric label={`${days} dias`} value={summary.totals.points > 0 ? fmt(summary.totals.points) : DASH} sub="pontos" size="sm" />
          <div className="text-right"><Metric label="Melhor dia" value={best ? fmt(best.points) : DASH} sub={best ? fmtDay(best.date) : undefined} size="sm" /></div>
        </div>
        {summary.totals.points > 0 ? (
          <div className="mt-3">
            <div className="flex h-24 items-end gap-px" role="img" aria-label={`Pontos por dia nos últimos ${days} dias. Total ${fmt(summary.totals.points)}.`}>
              {summary.series.map((d) => (
                <div key={d.date} className="flex h-full min-w-0 flex-1 items-end" title={`${fmtDay(d.date)} · ${fmt(d.points)} pontos · ${fmtDur(d.watchedMs)} · ${d.chests} baús`}>
                  <div className={`w-full rounded-t-xs ${d.points > 0 ? bar : 'bg-strong'}`} style={{ height: d.points > 0 ? `${Math.max(4, (d.points / max) * 100)}%` : '2px' }} />
                </div>
              ))}
            </div>
            <div className="mt-1 flex justify-between text-micro pa-mono text-mute"><span>{fmtDay(summary.series[0].date)}</span><span>hoje</span></div>
          </div>
        ) : (
          <p className="mt-3 flex h-24 items-center justify-center rounded-md border border-dashed border-line px-4 text-center text-xs text-mute">Aparece depois da primeira live com login.</p>
        )}
      </div>
      </TabsContent>
      <TabsContent value="ranking"><PayoutRanking lives={lives} platform={platform} view={view} cfg={cfg} days={days} /></TabsContent>
      </Tabs>
    </aside>
  );
}

const perH = (n: number) => `${fmt(Math.round(n))}/h`;
const hours1 = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 1 });

/** Canais que mais pagam: barra empilhada passivo / baú / bônus por hora; o detalhe de sub fica no balão. */
function PayoutRanking({ lives, platform, view, cfg, days }: { lives: Lives; platform: LivePlatform; view: LivesPlatformView; cfg: LivePlatformConfig; days: 7 | 30 | 90 }) {
  const ranks = useMemo(() => rankChannels(lives.channelHistory, platform, days).slice(0, 8), [lives.channelHistory, platform, days]);
  const names = new Map(view.channels.map((c) => [c.slug, c.name]));
  const { type, cost } = preferredReward(platform, cfg, view);
  const label = BONUS_NAMES[type] ?? type;
  const top = Math.max(1, ...ranks.map((r) => r.perHour));
  return (
    <div className="rounded-lg border border-line bg-panel p-4">
      <div className="flex items-center gap-1">
        <h2 className="text-micro font-medium text-mute">Canais que mais pagam</h2>
        <Tip>Pontos por hora tocando nos últimos {days} dias, medidos pelo saldo. Bônus de {label} custa {fmt(cost)} pontos por 60 min, no mesmo canal.</Tip>
      </div>
      {ranks.length === 0 ? (
        <p className="mt-2 text-xs text-mute">Sem tempo tocando neste período.</p>
      ) : (
        <>
          <div className="mt-2 flex gap-3 text-micro text-mute">
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-xs bg-primary" />passivo</span>
            {platform === 'twitch' && <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-xs bg-gold" />baú</span>}
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-xs bg-xp" />bônus</span>
          </div>
          <ol className="mt-2 flex flex-col gap-2.5">
            {ranks.map((r) => {
              const seg = (v: number) => `${Math.max(0, (v / top) * 100)}%`;
              return (
                <li key={r.slug} className="text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-ink-2">{names.get(r.slug) ?? r.slug}</span>
                      {r.short && <Chip tone="warn" title="Menos de 1 h tocando: o número ainda pode mudar bastante.">amostra curta</Chip>}
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      <span className="pa-num font-medium text-ink">{perH(r.perHour)}</span>
                      <Tip label={`Detalhes de ${names.get(r.slug) ?? r.slug}`} side="bottom">
                        <span className="pa-mono block">passivo {perH(r.passivePerHour)}{platform === 'twitch' ? ` · baú ${perH(r.chestPerHour)}` : ''} · bônus {perH(r.bonusPerHour)}</span>
                        <span className="block">≈ {hours1(bonusHours(r.pointsPerDay, cost))} h de {label}/dia ({hours1(r.hoursPerDay)} h ao vivo/dia)</span>
                        {r.withSub.map((s) => (
                          <span key={s.tier} className="block">com sub {s.tier}: {perH(s.perHour)} (+{hours1(bonusHours(s.gainPerHour * r.hoursPerDay, cost))} h/dia · {s.price})</span>
                        ))}
                      </Tip>
                    </span>
                  </div>
                  <div className="mt-1 flex h-1.5 overflow-hidden rounded-full bg-strong" role="img" aria-label={`${perH(r.perHour)}`}>
                    <div className="bg-primary" style={{ width: seg(r.passivePerHour) }} />
                    {platform === 'twitch' && <div className="bg-gold" style={{ width: seg(r.chestPerHour) }} />}
                    <div className="bg-xp" style={{ width: seg(r.bonusPerHour) }} />
                  </div>
                </li>
              );
            })}
          </ol>
        </>
      )}
    </div>
  );
}

/* ---------- Diagnóstico e avisos ---------- */

function Notices({ lives, platform, cfg, view }: { lives: Lives; platform: LivePlatform; cfg: LivePlatformConfig; view: LivesPlatformView }) {
  const auth = lives.auth[platform];
  const redeemStatus = cfg.redeemReward && view.redeemStatus && view.redeemStatus !== view.redeemBrain?.text && view.redeemStatus !== view.redeemPausedReason ? view.redeemStatus : null;
  const [verifyError, setVerifyError] = useState('');
  const verify = async () => {
    setVerifyError('');
    try {
      const result = await window.pokeauto.lives.connect(platform);
      if (!result.ok) setVerifyError(result.error || 'Falha ao abrir a Twitch.');
    } catch { setVerifyError('Não foi possível abrir a Twitch. Tente novamente.'); }
  };
  const [syncing, setSyncing] = useState(false);
  const retry = async () => { setSyncing(true); await window.pokeauto.lives.sync(platform).catch(() => undefined); setSyncing(false); };
  return (
    <>
      {view.verificationRequired && auth.connected ? (
        <Banner tone="warn" title={view.pollError ? "Leitura de canais e resgates pausados" : "Coleta de baús e resgates pausados"}
          action={<div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => void verify()}>{auth.pending ? 'Mostrar Twitch' : 'Abrir Twitch'}</Button>
            <Button variant="outline" size="sm" disabled={auth.pending} onClick={() => void window.pokeauto.lives.resumeRedeem(platform)}>Já verifiquei, retomar</Button>
          </div>}>
          A Twitch recusou uma solicitação do PokeAuto. Abra a Twitch para conferir sua conta e concluir a verificação, se a plataforma pedir.
          {verifyError && <span role="alert" className="block text-danger">{verifyError}</span>}
        </Banner>
      ) : view.redeemPausedReason && (
        <Banner
          tone="warn" title="Resgates pausados"
          action={<Button variant="outline" size="sm" onClick={() => void window.pokeauto.lives.resumeRedeem(platform)}>Retomar</Button>}
        >{view.redeemPausedReason}</Banner>
      )}
      {auth.connected && !view.verificationRequired && view.pollError && (
        <Banner
          tone="warn" title="Não deu para ler os canais"
          action={<Button variant="outline" size="sm" disabled={syncing} onClick={() => void retry()}><RefreshCw data-icon="inline-start" aria-hidden />Tentar de novo</Button>}
        >{view.pollError}</Banner>
      )}
      {redeemStatus && <Banner tone="info" title="Resgate">{redeemStatus}</Banner>}
      {view.notes && view.notes.length > 0 && (
        <Details summary={<>Diagnóstico <span className="pa-num">({view.notes.length})</span> · último às {hhmm(view.notes[0].at)}</>}>
          <ul className="flex flex-col gap-1 text-xs text-ink-2">
            {view.notes.map((n) => <li key={`${n.at}-${n.text}`} className="text-pretty"><span className="pa-mono text-mute">{hhmm(n.at)}</span> {n.text}</li>)}
          </ul>
        </Details>
      )}
    </>
  );
}

export const selectLives = (s: Snapshot) => s.lives;
export const selectAccountCount = (s: Snapshot) => s.accounts.length;

/**
 * Lê só a fatia das lives (seletores): o tick do snapshot não re-renderiza a aba.
 * Os prazos ("até 14:20", "volta 15:00") andam pelo relógio próprio de 30 s.
 */
export const LivesTab = memo(function LivesTab({ platform = 'twitch' }: { platform?: LivePlatform }) {
  const cfg = useSnapshotSelector(useCallback((s: Snapshot) => s.config.lives.platforms[platform], [platform]));
  const view = usePlatformSnapshot(platform) ?? EMPTY_VIEW;
  const lives = useSnapshotSelector(selectLives);
  const accounts = useSnapshotSelector(selectAccountCount) ?? 0;
  const now = useNow(30_000);
  if (!cfg || !lives) return null;
  const auth = lives.auth[platform];
  // Ajustes abertos enquanto ainda há o que ligar; recolhidos quando o farming já roda.
  const settingsOpen = !cfg.enabled || !auth.connected;
  return (
    <div className="@container min-h-full bg-bg">
      <div className="pa-page flex flex-col gap-5 py-6">
        <Header lives={lives} platform={platform} cfg={cfg} view={view} />
        <Notices lives={lives} platform={platform} cfg={cfg} view={view} />
        {auth.connected ? (
          <>
            {cfg.enabled && <NowStrip platform={platform} cfg={cfg} view={view} now={now} />}
            <SettingsPanel platform={platform} cfg={cfg} view={view} defaultOpen={settingsOpen} />
            {/* canais e resumo lado a lado só quando o miolo comporta os dois; abaixo disso o resumo desce */}
            <div className="grid gap-6 @min-[60rem]:grid-cols-[minmax(0,1fr)_minmax(19rem,23rem)]">
              <Channels platform={platform} cfg={cfg} view={view} now={now} />
              <Summary lives={lives} platform={platform} view={view} cfg={cfg} />
            </div>
          </>
        ) : (
          <>
            <LoginPanel lives={lives} accounts={accounts} platform={platform} />
            <SettingsPanel platform={platform} cfg={cfg} view={view} defaultOpen={false} />
          </>
        )}
      </div>
    </div>
  );
});
