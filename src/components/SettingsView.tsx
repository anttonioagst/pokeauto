import { Archive, ArrowRight, Bell, CircleHelp, Gauge, HardDrive, Info, Monitor, Settings2, Trash2, UserRound } from 'lucide-react';
import { type ComponentType, type ReactNode, useState } from 'react';
import type { AccountView, ArchivedAccountView, FpsLimit, SettingsSection, Snapshot } from '../../shared/types';
import { ALERT_KIND_ORDER, ALERT_KIND_UI } from '../lib/alertKinds';
import { setSoundsEnabled, useSoundsEnabled } from '../lib/sound';
import { AccountAvatar } from './AccountAvatar';
import { DiscordIcon } from './BrandIcons';
import { buttonVariants } from '@/components/shadcn/button';
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/shadcn/card';
import { Input } from '@/components/shadcn/input';
import { cn } from '@/lib/utils';
import { Banner, ConfirmDialog, RowMenu, Select, Tip, toast } from './kit';
import { PaIcon } from './PaIcons';
import { Button, Segmented, StatusBadge, Toggle } from './ui';

type NavIcon = ComponentType<{ size?: number; 'aria-hidden'?: boolean }>;
type Visible = Exclude<SettingsSection, 'plan'>;

const GROUPS: { label: string; items: { id: Visible; label: string; icon: NavIcon }[] }[] = [
  { label: 'Sua conta', items: [{ id: 'account', label: 'Conta', icon: UserRound }] },
  { label: 'Aplicativo', items: [
    { id: 'general', label: 'Geral', icon: Settings2 },
    { id: 'performance', label: 'Desempenho', icon: Gauge },
    { id: 'notifications', label: 'Notificações', icon: Bell },
  ] },
  { label: 'Suporte', items: [
    { id: 'help', label: 'Ajuda', icon: CircleHelp },
    { id: 'about', label: 'Sobre', icon: Info },
  ] },
];

const TITLES: Record<Visible, string> = {
  account: 'Conta', general: 'Geral', performance: 'Desempenho', notifications: 'Notificações', help: 'Ajuda', about: 'Sobre',
};

const setPerf = (patch: Partial<Snapshot['config']['performance']>) => void window.pokeauto.settings.set({ performance: patch });
type AlertPatch = Parameters<typeof window.pokeauto.alerts.setConfig>[0];

/** Grava a config de alertas; se falhar, avisa (o controle volta sozinho, porque lê o snapshot). */
export async function saveAlertConfig(
  patch: AlertPatch, failTitle: string,
  deps: { save: (p: AlertPatch) => Promise<void>; notify: typeof toast } = { save: (p) => window.pokeauto.alerts.setConfig(p), notify: toast },
): Promise<boolean> {
  try {
    await deps.save(patch);
    return true;
  } catch {
    deps.notify({ title: failTitle, detail: 'A gravação falhou; a configuração anterior continua valendo.', tone: 'danger' });
    return false;
  }
}
const setAlerts = (patch: AlertPatch, failTitle = 'Não deu para salvar os alertas') => void saveAlertConfig(patch, failTitle);

const fmtDate = (ts: number) => new Date(ts).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });

const osName = () => {
  const ua = navigator.userAgent;
  return /Mac/i.test(ua) ? 'macOS' : /Win/i.test(ua) ? 'Windows' : /Linux/i.test(ua) ? 'Linux' : 'Este sistema';
};

/** Cartão de ajuste (Card do shadcn): título e descrição à esquerda, ação à direita, conteúdo opcional embaixo. */
function SettingCard({ title, description, action, children }: { title: string; description?: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return (
    <Card className="gap-4 py-4">
      <CardHeader className="px-5">
        <CardTitle className="text-body font-medium text-ink">{title}</CardTitle>
        {description && <CardDescription className="text-pretty text-xs text-ink-2">{description}</CardDescription>}
        {action && <CardAction className="max-w-full self-center">{action}</CardAction>}
      </CardHeader>
      {children && <CardContent className="px-5">{children}</CardContent>}
    </Card>
  );
}


function SettingRow({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0 flex-1 basis-[14rem]"><div className="text-sm text-ink">{title}</div>{hint && <div className="mt-0.5 text-xs text-mute">{hint}</div>}</div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function Choice({ label, value, options, onChange }: { label: string; value: number; options: { v: number; t: string }[]; onChange: (v: number) => void }) {
  return (
    <Select className="w-36" label={label} value={String(value)} onChange={(v) => onChange(Number(v))} options={options.map((o) => ({ id: String(o.v), label: o.t }))} />
  );
}

function removalFailed() {
  toast({ title: 'Exclusão incompleta', detail: 'Confira as contas do jogo e as arquivadas. Tente apagar novamente.', tone: 'danger' });
}

function GameAccountRow({ account }: { account: AccountView }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const archive = async () => {
    try { await window.pokeauto.accounts.remove(account.id, { keepData: true }); }
    catch { toast({ title: 'Não foi possível concluir o arquivamento', tone: 'danger' }); return; }
    toast({ title: `${account.label} arquivada`, detail: 'Login e configurações guardados', action: { label: 'Desfazer', onClick: () => void window.pokeauto.accounts.restore(account.id) } });
  };
  const purge = async () => {
    setBusy(true);
    try { await window.pokeauto.accounts.remove(account.id, { keepData: false }); } catch { removalFailed(); } finally { setBusy(false); setConfirming(false); }
  };
  return (
    <li className="flex flex-wrap items-center gap-3 py-2.5">
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Apagar ${account.label} de vez?`}
        description="Apaga o login desta conta neste computador. Não dá para desfazer."
        confirm="Apagar de vez"
        onConfirm={() => void purge()}
      />
      <AccountAvatar account={account} size={28} />
      <div className="min-w-0 flex-1 basis-[10rem]">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-body font-medium text-ink" title={account.label}>{account.label}</span>
          {account.active ? <StatusBadge status={account.status} /> : <span className="text-micro text-mute">desligada</span>}
        </div>
        <div className="truncate text-xs text-mute">{busy ? 'Apagando…' : account.nick ?? 'sem login'}</div>
      </div>
      {(
        <RowMenu
          label={`Ações de ${account.label}`}
          items={[
            { id: 'archive', label: 'Arquivar', icon: <Archive size={14} aria-hidden />, onSelect: () => void archive() },
            { id: 'delete', label: 'Apagar de vez…', icon: <Trash2 size={14} aria-hidden />, danger: true, separatorBefore: true, onSelect: () => setConfirming(true) },
          ]}
        />
      )}
    </li>
  );
}

function ArchivedAccountRow({ account, full, max }: { account: ArchivedAccountView; full: boolean; max: number }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const restore = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await window.pokeauto.accounts.restore(account.id);
      if (!r.ok) setError(r.error ?? 'Não deu para restaurar');
    } finally { setBusy(false); }
  };
  const purge = async () => {
    setBusy(true);
    try { await window.pokeauto.accounts.remove(account.id); }
    catch { setError('Exclusão incompleta. Tente apagar novamente.'); }
    finally { setBusy(false); }
  };
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line-subtle bg-recess px-4 py-3">
      <div className="min-w-0 flex-1 basis-[12rem]">
        <div className="truncate text-sm text-ink" title={account.label}>{account.label}</div>
        <div className="text-pretty text-xs text-mute">
          {error || (confirming ? 'Apaga o login guardado desta conta. Não dá para desfazer.' : `${account.nick ?? 'sem login'} · arquivada em ${fmtDate(account.archivedAt)}`)}
        </div>
      </div>
      {confirming ? (
        <div className="flex shrink-0 gap-2">
          <Button small variant="ghost" onClick={() => setConfirming(false)} disabled={busy}>Cancelar</Button>
          <Button small variant="danger" onClick={() => void purge()} disabled={busy}>{busy ? 'Apagando…' : error ? 'Tentar novamente' : 'Confirmar'}</Button>
        </div>
      ) : (
        <div className="flex shrink-0 gap-2">
          <Button small onClick={() => void restore()} disabled={busy || full} title={full ? `Limite de ${max} contas atingido` : `Restaurar ${account.label}`}>Restaurar</Button>
          <Button small variant="ghost" onClick={() => setConfirming(true)} disabled={busy} title={`Apagar ${account.label} de vez`}>Apagar</Button>
        </div>
      )}
    </li>
  );
}

function RemoveAllCard({ accounts }: { accounts: AccountView[] }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const n = accounts.length;
  const run = async () => {
    setBusy(true);
    try { for (const a of accounts) await window.pokeauto.accounts.remove(a.id); } catch { removalFailed(); } finally { setBusy(false); setOpen(false); }
  };
  return (
    <>
      <SettingCard
        title="Remover todas as contas"
        description="Apaga os logins das contas da lista de jogo. As arquivadas ficam guardadas."
        action={<Button variant="danger" disabled={n === 0 || busy} onClick={() => setOpen(true)}>{busy ? 'Removendo…' : 'Remover todas'}</Button>}
      />
      <ConfirmDialog
        open={open}
        onOpenChange={setOpen}
        title={`Remover ${n} ${n === 1 ? 'conta' : 'contas'}?`}
        description="Os logins salvos neste computador serão apagados. Não dá para desfazer."
        confirm="Sim, remover tudo"
        onConfirm={() => void run()}
      />
    </>
  );
}

function AccountSection({ snap }: { snap: Snapshot }) {
  return (
    <>
      <Card className="flex-row items-center gap-4 px-5 py-4">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-full border border-line bg-strong text-ink-2"><HardDrive size={18} aria-hidden /></span>
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-ink">Sessão local</h3>
          <p className="mt-0.5 text-xs text-ink-2">Dados só neste computador. O PokeAuto não tem login próprio.</p>
        </div>
      </Card>

      <SettingCard
        title="Contas do jogo"
        description="Cada uma numa sessão isolada, só neste computador."
        action={<span className="pa-num text-xs text-ink-2">{snap.accounts.length} de {snap.maxAccounts}</span>}
      >
        {snap.accounts.length === 0
          ? <p className="rounded-lg border border-dashed border-line-strong px-4 py-5 text-center text-sm text-mute">Nenhuma conta cadastrada. Use o botão + em Meus jogos para adicionar.</p>
          : <ul className="divide-y divide-line-subtle">{snap.accounts.map((a) => <GameAccountRow key={a.id} account={a} />)}</ul>}
      </SettingCard>

      {!!snap.archivedAccounts?.length && (
        <SettingCard
          title="Contas arquivadas"
          description="Restaurar traz a conta de volta como estava."
          action={<span className="pa-num text-xs text-ink-2">{snap.archivedAccounts.length}</span>}
        >
          <ul className="flex flex-col gap-2">
            {snap.archivedAccounts.map((a) => <ArchivedAccountRow key={a.id} account={a} full={snap.accounts.length >= snap.maxAccounts} max={snap.maxAccounts} />)}
          </ul>
        </SettingCard>
      )}

      <SettingCard title="Este computador" description="O sistema cifra os tokens de login e o webhook do Discord.">
        <div className="flex items-center gap-3 rounded-lg border border-line-subtle bg-recess px-4 py-3">
          <Monitor size={16} className="shrink-0 text-ink-2" aria-hidden />
          <div className="min-w-0">
            <div className="text-sm text-ink">{osName()}</div>
            <div className="text-xs text-mute">este computador · PokeAuto <span className="pa-mono">{snap.appVersion}</span></div>
          </div>
        </div>
      </SettingCard>

      <div className="pt-4"><RemoveAllCard accounts={snap.accounts} /></div>
    </>
  );
}

function GeneralSection({ snap }: { snap: Snapshot }) {
  const { general } = snap.config;
  const sounds = useSoundsEnabled();
  const set = (patch: Partial<Snapshot['config']['general']>) => void window.pokeauto.settings.set({ general: patch });
  return (
    <Card className="gap-0 divide-y divide-line-subtle px-5 py-2">
      <Toggle label="Abrir minimizado" description="Inicia o PokeAuto na barra de tarefas ou no Dock." checked={general.startMinimized} onChange={(v) => set({ startMinimized: v })} />
      <Toggle label="Confirmar ao fechar" description="Pergunta antes de fechar a janela principal." checked={general.confirmClose} onChange={(v) => set({ confirmClose: v })} />
      <Toggle label="Sons da interface" description="Um som curto quando uma ação dá certo, falha ou chega um alerta. Nunca ao passar o mouse." checked={sounds} onChange={setSoundsEnabled} />
      <Toggle label="Etiquetas de preço no Mercado" description="No Modo Visual, marca cada anúncio com o veredito (de “Excepcional” a “Caro”) comparando com vendas parecidas. Só lê a tela do jogo. Recarrega as janelas abertas." checked={snap.config.marketBadges} onChange={(v) => void window.pokeauto.market.setBadges(v)} />
    </Card>
  );
}

function PerformanceSection({ snap }: { snap: Snapshot }) {
  const perf = snap.config.performance;
  return (
    <>
      <SettingCard
        title="Limite de FPS"
        description="Quadros por segundo das janelas do jogo. Menos quadros gastam menos CPU."
        action={<Segmented<FpsLimit> label="Limite de FPS" value={perf.fpsLimit} onChange={(v) => setPerf({ fpsLimit: v })} options={[{ id: 15, label: '15' }, { id: 30, label: '30' }, { id: 60, label: '60' }, { id: 0, label: 'Sem limite' }]} />}
      />
      <SettingCard title="Economia de recursos" description="Ações automáticas para contas que ficam sem uso.">
        <div className="divide-y divide-line-subtle">
          <SettingRow title="Economia máxima" hint="Reduz ao mínimo uma janela parada depois de">
            <Choice label="Economia máxima" value={perf.ecoAfterMin} onChange={(v) => setPerf({ ecoAfterMin: v })} options={[{ v: 0, t: 'Desligada' }, { v: 2, t: '2 min' }, { v: 5, t: '5 min' }, { v: 10, t: '10 min' }]} />
          </SettingRow>
          <SettingRow title="Modo Leve automático" hint="Passa a conta para o Modo Leve depois de">
            <Choice label="Modo Leve automático" value={perf.lightAfterMin} onChange={(v) => setPerf({ lightAfterMin: v })} options={[{ v: 0, t: 'Desligado' }, { v: 5, t: '5 min' }, { v: 10, t: '10 min' }, { v: 30, t: '30 min' }]} />
          </SettingRow>
          <SettingRow title="Recarga periódica" hint="Recarrega a janela do jogo a cada">
            <Choice label="Recarga periódica" value={perf.autoReloadMin} onChange={(v) => setPerf({ autoReloadMin: v })} options={[{ v: 0, t: 'Desligada' }, { v: 30, t: '30 min' }, { v: 60, t: '1 h' }, { v: 180, t: '3 h' }]} />
          </SettingRow>
        </div>
      </SettingCard>
      <SettingCard title="Modo Visual mais leve" description="Vale para as janelas do jogo abertas no Modo Visual. O Modo Leve não tem janela e não muda.">
        <div className="divide-y divide-line-subtle">
          <Toggle
            label="Reduzir animações"
            description="Pede ao jogo a versão com menos movimento, como o ajuste de acessibilidade do sistema. Corta as animações contínuas e poupa CPU. Vale na hora, sem recarregar."
            checked={!!perf.reducedMotionVisual}
            onChange={(v) => setPerf({ reducedMotionVisual: v })}
          />
          <Toggle
            label="Modo ULTRA do jogo"
            description="Liga o “Modo ULTRA Economia” do próprio PokeIdle em todas as contas. Recarrega as janelas abertas quando muda."
            checked={!!perf.ultraGameMode}
            onChange={(v) => setPerf({ ultraGameMode: v })}
          />
        </div>
      </SettingCard>
      <SettingCard
        title="Lives por plataforma"
        description={<span className="inline-flex items-center gap-1">Twitch e Kick só creditam 2 lives por vez por conta.<Tip label="Por que no máximo 2">Cada live é uma página de vídeo em segundo plano, com uns 300 a 450 MB de RAM. Uma live já rende cerca de 320 pontos por hora; a segunda dobra os canais que rendem.</Tip></span>}
        action={<Segmented<number> label="Lives por plataforma" value={Math.min(2, perf.maxLivesPerPlatform ?? 2)} onChange={(v) => setPerf({ maxLivesPerPlatform: v })} options={[{ id: 1, label: '1 live' }, { id: 2, label: '2 lives' }]} />}
      >
        {(perf.maxLivesPerPlatform ?? 2) > 2 && <Banner tone="warn" title={`Estava em ${perf.maxLivesPerPlatform}.`}>O app abre só 2; escolha 1 ou 2 para salvar.</Banner>}
      </SettingCard>
    </>
  );
}

function NotificationsSection({ snap, onOpenActivity }: { snap: Snapshot; onOpenActivity?: () => void }) {
  const d = snap.config.discord;
  const configured = (d as typeof d & { webhookConfigured?: boolean }).webhookConfigured;
  const [url, setUrl] = useState('');
  const [testing, setTesting] = useState(false);
  const save = async (webhookUrl: string) => {
    setTesting(true);
    try {
      await window.pokeauto.alerts.setConfig({ webhookUrl });
      setUrl('');
    } catch {
      toast({ title: 'Não foi possível salvar. Verifique o webhook e o chaveiro.', tone: 'danger' });
    } finally { setTesting(false); }
  };

  const test = async () => {
    setTesting(true);
    try {
      const r = await window.pokeauto.alerts.test();
      toast(r.ok ? { title: 'Mensagem de teste enviada', tone: 'ok' } : { title: 'O Discord recusou o teste', detail: r.error ?? 'erro desconhecido', tone: 'danger' });
    } catch {
      toast({ title: 'Não deu para enviar o teste', tone: 'danger' });
    } finally {
      setTesting(false);
    }
  };
  const on = ALERT_KIND_ORDER.filter((k) => d.kinds[k]).length;

  return (
    <>
      <SettingCard title="Discord" description="Manda os alertas ligados abaixo para um canal do seu servidor." action={<DiscordIcon size={20} />}>
        <Toggle label="Enviar alertas ao Discord" checked={d.enabled} onChange={(v) => setAlerts({ enabled: v }, `Não deu para ${v ? 'ligar' : 'desligar'} o envio ao Discord`)} />
        <div className="mt-2 flex flex-wrap gap-2">
          <Input type="password" aria-label="URL do webhook do Discord" autoComplete="off" className="h-8 min-w-48 flex-1" placeholder={configured ? "Webhook configurado" : "https://discord.com/api/webhooks/…"} value={url} onChange={(e) => setUrl(e.target.value)} disabled={testing} />
          <Button onClick={() => void save(url.trim())} disabled={testing || !url.trim()}>{configured ? 'Substituir' : 'Salvar'}</Button>
          {configured && <Button variant="ghost" onClick={() => void save('')} disabled={testing}>Remover</Button>}
          <Button onClick={() => void test()} disabled={testing || !configured || !!url.trim()}>{testing ? 'Enviando…' : 'Enviar teste'}</Button>
        </div>
      </SettingCard>

      <SettingCard title="Tipos de alerta" action={<span className="pa-num text-xs text-ink-2">{on} de {ALERT_KIND_ORDER.length}</span>}>
        <ul className="grid gap-x-6 @min-[36rem]:grid-cols-2">
          {ALERT_KIND_ORDER.map((id) => {
            const k = ALERT_KIND_UI[id];
            const color = k.weight === 'critical' ? 'text-danger' : k.weight === 'good' ? 'text-gold' : 'text-ink-2';
            return (
              <li key={id} className="flex items-center gap-2.5">
                <span className={`shrink-0 ${color}`} aria-hidden><PaIcon name={k.icon} size={16} /></span>
                <div className="min-w-0 flex-1"><Toggle label={k.label} checked={!!d.kinds[id]} onChange={(v) => setAlerts({ kinds: { ...d.kinds, [id]: v } }, `Não deu para ${v ? 'ligar' : 'desligar'} o alerta “${k.label}”`)} /></div>
              </li>
            );
          })}
        </ul>
        <div className="mt-2 flex items-center justify-between gap-3 border-t border-line-subtle pt-3 text-sm text-ink">
          <span className="flex items-center gap-1">Conta parada depois de<Tip label="O que é conta parada">Minutos sem batalha para uma conta online contar como parada.</Tip></span>
          <span className="flex items-center gap-2 text-sm text-ink-2">
            <Input type="number" min={1} aria-label="Minutos sem batalha" className="h-8 w-20 pa-num" value={snap.config.stalledMinutes} onChange={(e) => setAlerts({ stalledMinutes: Math.max(1, Number(e.target.value) || 5) })} />
            min
          </span>
        </div>
      </SettingCard>

      {onOpenActivity && (
        <SettingCard
          title="Histórico de alertas"
          description={snap.alerts.length ? `${snap.alerts.length} recentes, com o que chegou ao Discord.` : 'Nenhum alerta ainda.'}
          action={<Button onClick={onOpenActivity}>Ver em Atividade<ArrowRight size={14} aria-hidden /></Button>}
        />
      )}
    </>
  );
}

function HelpSection({ onTutorial }: { onTutorial: () => void }) {
  return (
    <>
      <SettingCard title="Tutorial" description="Quatro passos sobre contas lado a lado, extensões e farming oficial." action={<Button onClick={onTutorial}>Rever o tutorial</Button>} />
      <SettingCard title="Perguntas rápidas">
        <dl className="flex flex-col gap-4 text-sm">
          <div><dt className="text-ink">Por que o Modo Leve não mostra o jogo?</dt><dd className="mt-0.5 text-xs text-ink-2">Ele fecha a janela e fala com o servidor por WebSocket. Volte ao Modo Visual quando quiser ver o jogo.</dd></div>
          <div><dt className="text-ink">A barra /hunt está desabilitada.</dt><dd className="mt-0.5 text-xs text-ink-2">Ela só envia comandos com a conta online no Modo Leve.</dd></div>
          <div><dt className="text-ink">Onde ficam meus logins?</dt><dd className="mt-0.5 text-xs text-ink-2">Neste computador, cifrados pelo sistema quando ele oferece esse recurso.</dd></div>
        </dl>
      </SettingCard>
    </>
  );
}

function AboutSection({ snap }: { snap: Snapshot }) {
  return (
    <SettingCard title="PokeAuto" description={<>Versão <span className="pa-mono">{snap.appVersion}</span></>}>
      <p className="text-pretty text-sm text-ink-2">Orquestrador multi-conta para o pokeidle.io. App independente, sem vínculo com o jogo. Usa apenas ações oficiais do cliente e não contorna nenhuma regra.</p>
    </SettingCard>
  );
}

export function SettingsView({ snap, section, onSection, onTutorial, onOpenActivity }: {
  snap: Snapshot; section: SettingsSection; onSection: (s: SettingsSection) => void; onTutorial: () => void; onOpenActivity?: () => void;
}) {
  const current: Visible = section === 'plan' ? 'account' : section;
  return (
    // Centrado e com largura de leitura: em tela larga o conjunto menu + conteúdo não gruda na esquerda.
    <div className="@container pa-gutter pb-10 pt-3">
     <div className="mx-auto flex max-w-[62rem] flex-col gap-6 @min-[44rem]:flex-row @min-[44rem]:gap-12">
      <nav aria-label="Configurações" className="flex w-full shrink-0 flex-col gap-6 @min-[44rem]:sticky @min-[44rem]:top-0 @min-[44rem]:w-52 @min-[44rem]:self-start">
        {GROUPS.map((g) => (
          <div key={g.label}>
            <p className="mb-1.5 px-3 text-xs text-mute">{g.label}</p>
            <ul className="flex flex-col gap-0.5">
              {g.items.map(({ id, label, icon: Icon }) => (
                <li key={id}>
                  <button
                    type="button"
                    aria-current={id === current ? 'page' : undefined}
                    onClick={() => onSection(id)}
                    className={cn(buttonVariants({ variant: 'ghost' }), 'h-9 w-full justify-start gap-2.5 px-3 text-body font-normal', id === current ? 'bg-strong text-ink hover:bg-strong' : 'text-ink-2')}
                  ><Icon size={16} aria-hidden />{label}</button>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <div className="min-w-0 max-w-[720px] flex-1">
        <h1 className="pa-h1 mb-5 text-ink">{TITLES[current]}</h1>
        <div className="flex flex-col gap-4">
          {current === 'account' && <AccountSection snap={snap} />}
          {current === 'general' && <GeneralSection snap={snap} />}
          {current === 'performance' && <PerformanceSection snap={snap} />}
          {current === 'notifications' && <NotificationsSection snap={snap} onOpenActivity={onOpenActivity} />}
          {current === 'help' && <HelpSection onTutorial={onTutorial} />}
          {current === 'about' && <AboutSection snap={snap} />}
        </div>
      </div>
     </div>
    </div>
  );
}
