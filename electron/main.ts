import path from 'node:path';
import { startAgentControl } from './agent-control';
import { ClaudeRmt, isAnthropicKey } from './autopilot/claude-rmt';
import crypto from 'node:crypto';
import { BrowserWindow, WebContentsView, app, dialog, ipcMain, net, powerSaveBlocker, safeStorage, session, shell } from 'electron';
import {
  type AccountRecord, type AccountMode, type AlertEntry, type ArchivedAccountRecord, type AlertKind, type AppConfig,
  type Bounds, type ExtensionsConfig, type LivePlatform, type MarketConfig, type MetricsPoint,
  type ProcessCategory, normalizeMarket, normalizeRoutines, normalizeSniper, type RoutinesConfig, type SniperConfig, type SettingsPatch, type Snapshot, type SystemMetricsSnapshot, type Tab,
  DEFAULT_EXTENSIONS, MAX_ACCOUNTS, type EconomyConfig, normalizeEconomy, type ProgressionConfig,
} from '../shared/types';
import { pushMetricsHistory } from '../shared/monitor';
import { summarizeAppMetrics } from './metrics';
import { alertText, DiscordNotifier, WEBHOOK_RE } from './alerts/discord';
import { DEFAULT_AUTOPILOT } from './autopilot/engine';
import { LivesManager } from './lives/manager';
import { clampLivesCap } from './lives/lean';
import { InsightsHub } from './insights';
import { openVoteWindow } from './vote';
import { HUNT_SLUG_RE } from './pokeidle/hunt';
import os from 'node:os';
import { AccountRuntime, type RuntimeHost } from './runtime';
import { simulateTeamPurchase } from './autopilot/team-purchases';
import { checkResetArgs } from './farm/integration';
import { externalUrlFor, isAppPermissionAllowed, isGamePermissionAllowed, isTrustedUrl } from './security';
import { CACHE_CHECK_MS, trimCaches } from './cache-guard';
import { DebouncedWriter } from './persist-queue';
import { StatePusher } from './state-push';
import { createErrorLogger } from './crash-log';
import { AUTH_PARTITION } from './lives/auth';
import { VOTE_PARTITION } from './vote-rules';
import { publicConfig, SecretUnavailable, sessionCodec, Store, writeJsonAtomic } from './store';
import { installActivity } from './activity-log';
import { fetchGameJson, installAssetProtocol, registerAssetScheme } from './assets';
import { captureCaps } from './automation/capture-stage';
import { parseCreatures, speciesCatalog } from './autopilot/species';
import { playerLevel } from './autopilot/routes-meta';
import { ITEMS_JSON_URL, itemCatalog, parseBaseItems } from './pokeidle/item-base';
import fs from 'node:fs';

const DEV_URL = process.env.VITE_DEV_SERVER_URL;

let win: BrowserWindow | null = null;
let store: Store;
let config: AppConfig;
let notifier: DiscordNotifier;
let lives: LivesManager;
let selectedId: string | null = null;
let bounds: Bounds | null = null;
/** Contas removidas mantendo os dados (Configurações › Conta e Sidebar podem restaurar). */
let archived: ArchivedAccountRecord[] = [];
let viewBounds: Record<string, Bounds> = {};
let visibleAccounts = new Set<string>();
let floatingWin: BrowserWindow | null = null;
let systemMetrics: SystemMetricsSnapshot = { updatedAt: 0, totalCpuPercent: 0, totalRamMb: 0, processes: [] };
let psbId: number | null = null;
let quitting = false;
let emitTimer: NodeJS.Timeout | null = null;
const runtimes = new Map<string, AccountRuntime>();
const insights = new InsightsHub(() => runtimes.values());
const alertLog: AlertEntry[] = [];
let metricsHistory: MetricsPoint[] = [];

// ---------- views ----------
const guardedGameSessions = new WeakSet<Electron.Session>();
/** Página do jogo: só as permissões de jogo, e só para o pokeidle.io (o Electron aprovaria tudo). */
function guardGameSession(ses: Electron.Session): void {
  if (guardedGameSessions.has(ses)) return;
  guardedGameSessions.add(ses);
  ses.setPermissionRequestHandler((wc, perm, cb, details) => cb(isGamePermissionAllowed(perm, details.requestingUrl, wc?.getURL())));
  ses.setPermissionCheckHandler((wc, perm, origin, details) => isGamePermissionAllowed(perm, origin, details.embeddingOrigin ?? wc?.getURL()));
}

function createView(partition: string, backgroundThrottling = false): WebContentsView {
  const view = new WebContentsView({
    webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling },
  });
  guardGameSession(view.webContents.session);
  view.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });
  return view;
}

/**
 * O renderer mede o placeholder com getBoundingClientRect (pixels CSS), mas WebContentsView.setBounds usa
 * pixels da janela (DIP). Com zoom na página (Cmd +/-, zoom salvo da origem) os dois diferem por zoomFactor
 * e a view do jogo saía deslocada e menor que o cartão. Por isso a conversão CSS -> DIP é feita aqui.
 */
const cssToDip = (n: number): number => {
  const zoom = win && !win.isDestroyed() ? win.webContents.getZoomFactor() : 1;
  return (Number(n) || 0) * (Number.isFinite(zoom) && zoom > 0 ? zoom : 1);
};
// Arredonda as BORDAS (e não origem e tamanho em separado): com x e largura fracionários, round(x) + round(w) podia
// errar a borda direita/inferior em 1 px e a view do jogo sobrava ou faltava em relação ao cartão.
const sanitizeBounds = (b: Bounds): Bounds => {
  const x = Math.round(cssToDip(b.x)), y = Math.round(cssToDip(b.y));
  return {
    x, y,
    width: Math.max(0, Math.round(cssToDip(b.x + b.width)) - x),
    height: Math.max(0, Math.round(cssToDip(b.y + b.height)) - y),
  };
};

/** Mostra só as views que o renderer reservou com retângulo válido; as demais ficam ocultas. */
function layout(): void {
  for (const [id, rt] of runtimes) {
    if (!rt.view) continue;
    const b = viewBounds[id];
    const show = !!b && b.width > 0 && b.height > 0;
    rt.view.setVisible(show);
    if (show) rt.view.setBounds(b);
  }
  updateOnScreen();
}

function windowActive(): boolean {
  return !!win && !win.isDestroyed() && !win.isMinimized() && win.isVisible() && win.isFocused();
}

/** Informa cada runtime se a conta está à vista (janela ativa + retângulo reservado ou exibida na aba Contas). */
function updateOnScreen(): void {
  const active = windowActive();
  for (const [id, rt] of runtimes) {
    const b = viewBounds[id];
    const shown = (!!b && b.width > 0 && b.height > 0) || visibleAccounts.has(id);
    rt.setOnScreen(active && shown);
  }
}

/** Degrau de captura por espécie (catálogo público do jogo); vazio até carregar. */
let captureCapMap = new Map<number, number>();
async function loadCaptureCaps(): Promise<void> {
  const [base, extra] = await Promise.all([fetchGameJson('/assets/creatures.json'), fetchGameJson('/assets/creatures-novos.json')]);
  const caps = captureCaps(base, extra);
  if (caps.size) captureCapMap = caps;
  // Mesmo creatures.json alimenta o cérebro de hunt (tipos, stats, golpes e evoluções de cada espécie).
  const species = [...parseCreatures(base), ...parseCreatures(extra)];
  if (species.length) speciesCatalog.setBase(species);
}

/**
 * accounts.json: cada amostra de hunt, gasto ou rotina pedia uma gravação com fsync + .bak. Agora os pedidos de
 * 1,5 s viram uma escrita; token renovado, conta nova/removida/restaurada e a saída gravam na hora.
 */
const accountsWriter = new DebouncedWriter(() => store.saveAccounts([...runtimes.values()].map((r) => r.record)), 1_500);

let claudeRmt: ClaudeRmt | null = null;
const host: RuntimeHost = {
  saveGameCatalog: (accountId, data) => {
    try { writeJsonAtomic(path.join(app.getPath('userData'), 'data', 'game-catalog', accountId.replace(/[^\w-]/g, '') + '.json'), data); } catch { /* auxiliar */ }
  },
  adviseRmt: (evidence, now) => claudeRmt ? claudeRmt.advise(evidence, now) : null,
  persist: () => accountsWriter.schedule(),
  persistNow: () => accountsWriter.now(),
  createView,
  attachView: (_id, view) => { win?.contentView.addChildView(view); layout(); },
  destroyView: (view) => {
    try { win?.contentView.removeChildView(view); } catch { /* já removida */ }
    if (!view.webContents.isDestroyed()) view.webContents.close();
  },
  alert: (kind, rt, raw) => {
    const message = alertText(kind, raw);
    const entry: AlertEntry = { ts: Date.now(), kind, accountId: rt.record.id, label: rt.record.label, message, delivered: null };
    alertLog.unshift(entry);
    alertLog.length = Math.min(alertLog.length, 100);
    store.logEvent('alert', { kind, account: rt.record.id, message });
    emit();
    void notifier.send(kind, rt.record.id, rt.record.label, message).then((ok) => { entry.delivered = ok; emit(); });
  },
  getMinGradeAlert: () => config.discord.minGradeAlert,
  getStalledMinutes: () => config.stalledMinutes,
  globalPaused: () => config.automationPaused,
  getPerformanceConfig: () => config.performance,
  getMarketBadges: () => config.marketBadges,
  changed: () => emit(),
  log: (type, data) => store.logEvent(type, data),
  captureCap: (pokeId) => captureCapMap.get(pokeId) ?? null,
};

// ---------- estado para o renderer ----------
function snapshot(): Snapshot {
  const accounts = [...runtimes.values()].map(runtime => runtime.toView());
  if (accounts.length > 1 && accounts.some(account => account.purchaseGoal?.goal?.state === 'active')) {
    const team = accounts.map(account => {
      const runtime = runtimes.get(account.id);
      return {
        id: account.id,
        nick: account.nick,
        gold: account.bag?.gold ?? null,
        availableGold: account.purchaseGoal?.availableGold ?? runtime?.teamPurchaseBudget() ?? null,
        purchase: account.purchaseGoal,
        prices: account.farm?.stale || account.bag == null ? [] : account.farm?.prices ?? [],
        market: (ids: ReadonlySet<number>) => runtime?.teamMarketStock(ids) ?? null,
      };
    });
    const now = Date.now();
    for (const account of team) {
      if (account.purchase?.goal?.state === 'active') account.purchase.team = simulateTeamPurchase(account, team, now);
    }
  }
  return {
    accounts,
    archivedAccounts: archived.map((a) => ({ id: a.id, label: a.label, nick: a.nick, archivedAt: a.archivedAt })),
    selectedId,
    config: publicConfig(config),
    lives: lives.view(),
    alerts: alertLog,
    maxAccounts: MAX_ACCOUNTS,
    appVersion: app.getVersion(),
    systemMetrics,
    floatingReportOpen: !!floatingWin && !floatingWin.isDestroyed(),
  };
}

const statePusher = new StatePusher();

function emit(): void {
  if (emitTimer) return;
  emitTimer = setTimeout(() => {
    emitTimer = null;
    const sinks = [win, floatingWin].filter((w): w is BrowserWindow => !!w && !w.isDestroyed()).map((w) => w.webContents);
    if (sinks.length) statePusher.push(snapshot(), sinks);
  }, 200);
}

function updatePowerSave(): void {
  const active = [...runtimes.values()].some((r) => r.record.active);
  if (active && psbId === null) psbId = powerSaveBlocker.start('prevent-app-suspension');
  else if (!active && psbId !== null) { powerSaveBlocker.stop(psbId); psbId = null; }
}

// ---------- contas ----------
function newAccount(label: string): AccountRecord {
  return { id: crypto.randomUUID().slice(0, 8), label, mode: 'visual', active: true, autopilot: structuredClone(DEFAULT_AUTOPILOT), createdAt: Date.now() };
}

function addRuntime(rec: AccountRecord): AccountRuntime {
  const rt = new AccountRuntime(rec, host);
  runtimes.set(rec.id, rt);
  rt.start();
  updatePowerSave();
  return rt;
}

const INDEX_FILE = path.join(__dirname, '../dist/index.html');
function trusted(e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  const owner = [win, floatingWin].some(w => w && !w.isDestroyed() && w.webContents === e.sender);
  const frame = e.senderFrame;
  return owner && !e.sender.isDestroyed() && !!frame && frame === e.sender.mainFrame
    && isTrustedUrl(frame.url, DEV_URL, INDEX_FILE);
}

function handle(channel: string, fn: (e: Electron.IpcMainInvokeEvent, ...args: any[]) => unknown): void {
  ipcMain.handle(channel, (e, ...args) => {
    if (!trusted(e)) throw new Error('IPC de origem não confiável');
    return fn(e, ...args);
  });
}

function on(channel: string, fn: (e: Electron.IpcMainEvent, ...args: any[]) => void): void {
  ipcMain.on(channel, (e, ...args) => { if (trusted(e)) fn(e, ...args); });
}

/**
 * Catálogo base de itens (items.json do jogo): lê o cache em disco na hora e atualiza da rede (1×/dia ou sem cache).
 * Sem ele a Economia e o Mercado só enxergam os itens do welcome (ex.: só a Golden Potion como poção).
 */
function loadBaseItems(file: string): void {
  let age = Infinity;
  try {
    const items = parseBaseItems(JSON.parse(fs.readFileSync(file, 'utf8')));
    if (items.length) { itemCatalog.setBase(items); age = Date.now() - fs.statSync(file).mtimeMs; }
  } catch { /* sem cache ainda */ }
  if (age < 24 * 3600_000) return;
  void net.fetch(ITEMS_JSON_URL, { headers: { Referer: 'https://pokeidle.io/app', Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) })
    .then(async (res) => {
      if (!res.ok) return;
      const json = await res.json() as unknown;
      const items = parseBaseItems(json);
      if (items.length < 50) return;
      itemCatalog.setBase(items);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(json));
      store.logEvent('catalog', { items: items.length });
    })
    .catch(() => undefined);
}

function selectAccountHunt(id: string, slug: string) {
  const rt = runtimes.get(id);
  if (!rt) return { ok: false, error: 'Conta não encontrada' };
  if (typeof slug !== 'string' || !slug) return { ok: false, error: 'Hunt inválida' };
  const clean = slug.trim().toLowerCase();
  if (!HUNT_SLUG_RE.test(clean)) return { ok: false, error: 'Hunt inválida' };
  if (rt.record.mode === 'light' && !rt.client?.isOnline) return { ok: false, error: 'Conta em Modo Leve ainda conectando; tente em instantes' };
  const r = rt.selectHunt(clean);
  emit();
  return r;
}

let stopAgentControl: (() => void) | undefined;

function dispatchAgentRequest(request: unknown) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) {
    return { ok: false, error: 'invalid-request' };
  }
  const { method, accountId, slug } = request as Record<string, unknown>;
  if (method === 'accounts.list') {
    return { ok: true, accounts: [...runtimes.values()].map(rt => ({ id: rt.record.id, label: rt.record.label })) };
  }
  if (method !== 'account.read' && method !== 'hunt.select' && method !== 'route.manual') {
    return { ok: false, error: 'unknown-method' };
  }
  const rt = typeof accountId === 'string' ? runtimes.get(accountId) : undefined;
  if (!rt) return { ok: false, error: 'unknown-account' };
  if (method === 'route.manual') {
    rt.setAutopilot({ mode: 'manual' });
    emit();
    return { ok: true, mode: rt.record.autopilot.mode };
  }
  const account = rt.toView();
  if (method === 'account.read') {
    return {
      ok: true, id: account.id, label: account.label, level: account.level, status: account.status,
      mode: account.mode, routeMode: account.autopilot.mode, hunt: account.huntSlug, huntSwitch: account.huntSwitch,
      hunts: account.hunts.filter(hunt => hunt.minLevel <= account.level),
      team: account.bag?.team ?? null, balls: account.bag?.balls ?? null,
      starterAo2: account.bag?.starterProgress ?? null,
      captures: account.recentCaptures?.slice(0, 15).map(capture => ({
        id: capture.pokemonId, speciesId: capture.speciesId, name: capture.name, level: capture.level,
        shiny: capture.shiny, potency: capture.potencia, quality: capture.quality, ivs: capture.ivs,
        grade: capture.grade, timestamp: capture.ts,
      })) ?? [],
    };
  }
  if (account.mode !== 'light' || account.autopilot.mode !== 'manual') {
    return { ok: false, error: 'route-requires-light-and-manual' };
  }
  const clean = typeof slug === 'string' ? slug.trim().toLowerCase() : '';
  if (!account.hunts.some(hunt => hunt.slug === clean && hunt.minLevel <= account.level)) {
    return { ok: false, error: 'hunt-unavailable' };
  }
  return selectAccountHunt(account.id, clean);
}

function registerIpc(): void {
  handle('state:get', () => snapshot());

  handle('accounts:add', (_e, label: string) => {
    if (runtimes.size >= MAX_ACCOUNTS) return { ok: false, error: `Limite de ${MAX_ACCOUNTS} contas do jogo` };
    const rec = newAccount(String(label || '').trim().slice(0, 40) || `Conta ${runtimes.size + 1}`);
    addRuntime(rec);
    selectedId = rec.id;
    accountsWriter.now();
    emit();
    return { ok: true };
  });
  const removing = new Set<string>();
  handle('accounts:remove', async (_e, id: string, opts?: { keepData?: boolean }) => {
    if (removing.has(id)) throw new Error('Exclusão em andamento');
    removing.add(id);
    try {
      const rt = runtimes.get(id);
      if (rt) {
        rt.flushFarm();
        const next = [...archived.filter(a => a.id !== id), { ...rt.record, archivedAt: Date.now() }];
        store.saveArchivedAccounts(next);
        archived = next;
        rt.destroy();
        runtimes.delete(id);
        delete viewBounds[id];
        visibleAccounts.delete(id);
        if (selectedId === id) selectedId = runtimes.keys().next().value ?? null;
        updatePowerSave();
        layout();
      }
      if (!archived.some(a => a.id === id)) throw new Error('Conta não encontrada');
      accountsWriter.now();
      if (opts?.keepData === true) return;
      await store.purgeArchived(id, async () => {
        const partition = session.fromPartition(`persist:pokeauto-acc-${id}`);
        await partition.clearStorageData();
        await partition.clearAuthCache();
        await partition.clearCache();
      });
      archived = archived.filter(a => a.id !== id);
    } finally {
      removing.delete(id);
      emit();
    }
  });
  handle('accounts:restore', (_e, id: string) => {
    if (removing.has(id) || runtimes.has(id)) return { ok: false, error: 'Conta em uso ou em exclusão' };
    const i = archived.findIndex((a) => a.id === id);
    if (i < 0) return { ok: false, error: 'Conta arquivada não encontrada' };
    if (runtimes.size >= MAX_ACCOUNTS) return { ok: false, error: `Limite de ${MAX_ACCOUNTS} contas do jogo. Remova ou arquive outra antes.` };
    const [{ archivedAt: _at, ...rec }] = archived.splice(i, 1);
    store.saveArchivedAccounts(archived);
    addRuntime(rec);
    selectedId = rec.id;
    accountsWriter.now();
    layout();
    emit();
    return { ok: true };
  });
  handle('accounts:setActive', (_e, id: string, active: boolean) => {
    const rt = runtimes.get(id);
    if (!rt || typeof active !== 'boolean') return;
    rt.setActive(active);
    if (!active) delete viewBounds[id];
    updatePowerSave();
    layout();
    emit();
  });
  handle('accounts:setMuted', (_e, id: string, muted: boolean) => {
    const rt = runtimes.get(id);
    if (rt && typeof muted === 'boolean') rt.setMuted(muted);
  });
  handle('accounts:select', (_e, id: string) => { if (runtimes.has(id)) { selectedId = id; layout(); emit(); } });
  handle('accounts:rename', (_e, id: string, label: string) => {
    const rt = runtimes.get(id);
    if (rt && typeof label === 'string' && label.trim()) { rt.record.label = label.trim().slice(0, 40); host.persist(); emit(); }
  });
  handle('accounts:setMode', async (_e, id: string, mode: AccountMode) => {
    const rt = runtimes.get(id);
    if (!rt) return { ok: false, error: 'Conta não encontrada' };
    if (!rt.record.active) return { ok: false, error: 'Conta desligada. Ligue a conta antes de trocar de modo.' };
    if (mode === 'light' && rt.record.mode !== 'light') { const r = await rt.goLight(); layout(); emit(); return r; }
    if (mode === 'visual' && rt.record.mode !== 'visual') rt.goVisual();
    layout();
    emit();
    return { ok: true };
  });
  handle('accounts:reload', (_e, id: string) => runtimes.get(id)?.reloadView());
  handle('accounts:reconnect', (_e, id: string) => runtimes.get(id)?.reconnect());
  handle('accounts:selectHunt', (_e, id: string, slug: string) => selectAccountHunt(id, slug));
  handle('accounts:cancelHunt', (_e, id: string) => {
    const rt = runtimes.get(id);
    if (!rt) return;
    rt.hunt.cancel();
    emit();
  });
  handle('automation:setRoutines', (_e, id: string, patch: Partial<RoutinesConfig>) => {
    const rt = runtimes.get(id);
    if (!rt || !patch || typeof patch !== 'object') return;
    rt.record.routines = normalizeRoutines({ ...normalizeRoutines(rt.record.routines), ...patch });
    host.persist();
    emit();
  });
  handle('automation:setSniper', (_e, id: string, patch: Partial<SniperConfig>) => {
    const rt = runtimes.get(id);
    if (!rt || !patch || typeof patch !== 'object') return;
    rt.record.sniper = normalizeSniper({ ...normalizeSniper(rt.record.sniper), ...patch });
    rt.record.extensions = { ...DEFAULT_EXTENSIONS, ...rt.record.extensions, rotomSniper: rt.record.sniper.enabled };
    host.persist();
    emit();
  });
  handle('automation:pause', (_e, id: unknown, paused: unknown) => {
    const p = paused === true;
    if (id === null) {
      config = { ...config, automationPaused: p };
      store.saveConfig(config);
      store.logEvent('automation_pause', { scope: 'global', paused: p });
    } else {
      const rt = runtimes.get(String(id));
      if (!rt) return;
      rt.setPaused(p);
    }
    emit();
  });
  handle('automation:resume', (_e, id: string) => {
    const rt = runtimes.get(id);
    if (!rt) return;
    rt.gate.resume();
    emit();
  });
  handle('extensions:set', (_e, id: string, patch: Partial<ExtensionsConfig>) => {
    const rt = runtimes.get(id);
    if (!rt) return;
    const cur: ExtensionsConfig = { ...DEFAULT_EXTENSIONS, ...rt.record.extensions };
    rt.record.extensions = {
      huntBar: typeof patch.huntBar === 'boolean' ? patch.huntBar : cur.huntBar,
      rotomSniper: typeof patch.rotomSniper === 'boolean' ? patch.rotomSniper : cur.rotomSniper,
    };
    // O liga/desliga do Sniper mora na config dele; o campo antigo fica espelhado.
    if (typeof patch.rotomSniper === 'boolean') rt.record.sniper = normalizeSniper({ ...normalizeSniper(rt.record.sniper), enabled: patch.rotomSniper });
    host.persist();
    emit();
  });
  handle('market:set', (_e, id: string, patch: Partial<MarketConfig>) => {
    const rt = runtimes.get(id);
    if (!rt || !patch || typeof patch !== 'object') return;
    const current = normalizeMarket(rt.record.market);
    if (patch.saleReserves && current.enabled && !current.dryRun) throw new Error('Pause os anúncios reais antes de mudar a reserva.');
    rt.record.market = normalizeMarket({ ...current, ...patch, saleReserves: { ...current.saleReserves, ...patch.saleReserves } });
    host.persist();
    emit();
  });
  handle('market:setBadges', (_e, enabled: unknown) => {
    if (typeof enabled !== 'boolean' || enabled === config.marketBadges) return;
    config = { ...config, marketBadges: enabled };
    store.saveConfig(config);
    // O overlay é injetado no carregamento da página: recarrega as janelas visuais abertas para ligar/desligar.
    for (const rt of runtimes.values()) if (rt.hasVisualView) rt.reloadView();
    emit();
  });
  handle('economy:set', (_e, id: string, patch: Partial<EconomyConfig>) => {
    const rt = runtimes.get(id);
    if (!rt || !patch || typeof patch !== 'object') return;
    const cur = rt.record.economy ?? {};
    const next = normalizeEconomy({ ...normalizeEconomy(cur), ...patch });
    // Guarda o liga/desliga só quando foi escolhido: sem ele, vale o padrão do modo (Autopilot completo = ligado).
    const enabled = typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled;
    const { enabled: _ignored, ...rest } = next;
    rt.record.economy = typeof enabled === 'boolean' ? { ...rest, enabled } : rest;
    host.persist();
    emit();
  });
  handle('settings:set', (_e, patch: SettingsPatch) => {
    const p = patch ?? {};
    const perf = { ...config.performance, ...p.performance };
    const fps = [0, 15, 30, 60].includes(perf.fpsLimit) ? perf.fpsLimit : config.performance.fpsLimit;
    const mins = (v: number, d: number) => (Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), 1440) : d);
    config = {
      ...config,
      onboardingCompleted: typeof p.onboardingCompleted === 'boolean' ? p.onboardingCompleted : config.onboardingCompleted,
      general: { ...config.general, ...p.general },
      performance: {
        fpsLimit: fps,
        ecoAfterMin: mins(perf.ecoAfterMin, config.performance.ecoAfterMin),
        lightAfterMin: mins(perf.lightAfterMin, config.performance.lightAfterMin),
        autoReloadMin: mins(perf.autoReloadMin, config.performance.autoReloadMin),
        maxLivesPerPlatform: clampLivesCap(perf.maxLivesPerPlatform),
        reducedMotionVisual: perf.reducedMotionVisual === true,
        ultraGameMode: perf.ultraGameMode === true,
      },
    };
    store.saveConfig(config);
    for (const rt of runtimes.values()) rt.applyPerformance();
    emit();
  });

  handle('autopilot:set', (_e, id: unknown, patch: unknown) => {
    const rt = typeof id === 'string' ? runtimes.get(id) : undefined;
    if (!rt) return;
    // Validated merge: mode enum, objective and shiny species; a mode change pauses the farm reading.
    rt.setAutopilot(patch);
    emit();
  });
  // Narrow: closes the account's current farm reading. No game command, lock, Astra memory, ledger or economy change.
  handle('autopilot:resetMeasurement', (_e, id: unknown, expectedVisitId: unknown) => {
    const args = checkResetArgs(id, expectedVisitId, (x) => runtimes.has(x));
    if (!('id' in args)) return args;
    const result = runtimes.get(args.id)!.resetMeasurement(args.visitId);
    if (result.ok) emit();
    return result;
  });
  handle('autopilot:setPurchaseGoal', (_e, id: unknown, goal: unknown) => {
    const rt = typeof id === 'string' ? runtimes.get(id) : undefined;
    if (!rt) return { ok: false, message: 'Conta indisponível.' };
    const result = rt.setPurchaseGoal(goal);
    if (result.ok) emit();
    return result;
  });
  handle('autopilot:setProgression', (_e, id: string, patch: Partial<ProgressionConfig>) => {
    const rt = runtimes.get(id);
    if (!rt || !patch || typeof patch !== 'object') return;
    rt.setProgression(patch);
    emit();
  });

  handle('lives:set', (_e, patch: Partial<AppConfig['lives']>) => lives.setLegacy(patch));
  handle('lives:setPlatform', (_e, platform: unknown, patch: unknown) => {
    const p = asPlatform(platform);
    if (p && patch && typeof patch === 'object') lives.setPlatform(p, patch as Partial<AppConfig['lives']['platforms']['twitch']>);
  });
  handle('lives:sync', (_e, platform: unknown) => { const p = asPlatform(platform); if (p) return lives.refresh(p); lives.sync(); });
  handle('lives:addChannel', (_e, input: unknown, defaultPlatform: unknown) => lives.addChannel(String(input ?? ''), asPlatform(defaultPlatform) ?? 'twitch'));
  handle('lives:removeChannel', (_e, platform: unknown, slug: unknown) => { const p = asPlatform(platform); if (p) lives.removeChannel(p, String(slug ?? '')); });
  handle('lives:connect', (_e, platform: unknown, opts: unknown) => {
    const p = asPlatform(platform);
    const googleFrom = opts && typeof opts === 'object' && typeof (opts as { googleFrom?: unknown }).googleFrom === 'string' ? (opts as { googleFrom: string }).googleFrom : undefined;
    return p ? lives.connect(p, googleFrom ? { googleFrom } : undefined) : { ok: false, error: 'Plataforma inválida' };
  });
  handle('lives:disconnect', (_e, platform: unknown) => { const p = asPlatform(platform); if (p) return lives.disconnect(p); });
  handle('lives:checkAuth', (_e, platform: unknown) => { const p = asPlatform(platform); return p ? lives.checkAuth(p) : null; });
  handle('lives:googleSessions', () => lives.googleSessions());
  handle('lives:redeemNow', (_e, platform: unknown, slug: unknown, rewardId: unknown) => {
    const p = asPlatform(platform);
    return p && typeof slug === 'string' && typeof rewardId === 'string' ? lives.redeemNow(p, slug, rewardId) : { ok: false, error: 'Pedido inválido' };
  });
  handle('lives:resumeRedeem', (_e, platform: unknown) => { const p = asPlatform(platform); if (p) lives.resumeRedeem(p); });
  handle('lives:skipChannel', (_e, platform: unknown, slug: unknown) => { const p = asPlatform(platform); if (p && typeof slug === 'string') lives.skipChannel(p, slug); });
  handle('insights:get', () => insights.view());
  handle('vote:open', () => openVoteWindow({ getParent: () => win, onVoted: (info) => win?.webContents.send('vote:voted', info) }));

  handle('alerts:setConfig', (_e, patch: Partial<AppConfig['discord']> & { stalledMinutes?: number }) => {
    const { stalledMinutes, ...discord } = patch;
    if (discord.webhookUrl && !WEBHOOK_RE.test(discord.webhookUrl)) throw new Error('Webhook inválido');
    const next = {
      ...config,
      discord: { ...config.discord, ...discord, kinds: { ...config.discord.kinds, ...(discord.kinds ?? {}) } as Record<AlertKind, boolean> },
      stalledMinutes: stalledMinutes ?? config.stalledMinutes,
    };
    store.saveConfig(next);
    config = next;
    emit();
  });
  handle('alerts:test', () => notifier.test());

  on('ui:setTab', (_e, _t: Tab) => undefined); // legado: a visibilidade das views vem de ui:setViewBounds
  on('ui:setBounds', (_e, b: Bounds | null) => {
    bounds = b ? sanitizeBounds(b) : null;
    viewBounds = bounds && selectedId ? { [selectedId]: bounds } : {};
    layout();
  });
  on('ui:setViewBounds', (_e, map: Record<string, Bounds>) => {
    const next: Record<string, Bounds> = {};
    if (map && typeof map === 'object') for (const [id, b] of Object.entries(map)) if (runtimes.has(id) && b) next[id] = sanitizeBounds(b);
    viewBounds = next;
    layout();
  });
  on('ui:setVisibleAccounts', (_e, ids: string[]) => {
    visibleAccounts = new Set(Array.isArray(ids) ? ids.filter((i) => typeof i === 'string' && runtimes.has(i)) : []);
    updateOnScreen();
  });
  on('ui:setFloatingReport', (_e, open: boolean) => { setFloatingReport(!!open); });
  on('ui:openExternal', (_e, url: string) => {
    try { const u = new URL(String(url)); if (u.protocol === 'https:') void shell.openExternal(u.toString()).catch(() => undefined); } catch { /* url inválida */ }
  });
}

// ---------- lives (lógica em lives/manager.ts) ----------
const asPlatform = (p: unknown): LivePlatform | null => (p === 'twitch' || p === 'kick' ? p : null);

type ProcessOwner = { category: ProcessCategory; owner: string; accountId?: string };

/** pid → categoria e dono: janelas do jogo, players de farming, interface (com os processos dos iframes). */
function processCategories(): Map<number, ProcessOwner> {
  const out = new Map<number, ProcessOwner>();
  const add = (wc: Electron.WebContents | undefined, o: ProcessOwner) => {
    if (!wc || wc.isDestroyed()) return;
    const pids = new Set<number>([wc.getOSProcessId()]);
    try { for (const f of wc.mainFrame.framesInSubtree) pids.add(f.osProcessId); } catch { /* frame sendo destruído */ }
    for (const pid of pids) if (pid > 0 && !out.has(pid)) out.set(pid, o);
  };
  add(win?.webContents, { category: 'app', owner: 'Interface do PokeAuto' });
  add(floatingWin?.webContents, { category: 'app', owner: 'Relatório flutuante' });
  for (const rt of runtimes.values()) add(rt.view?.webContents, { category: 'accounts', owner: `Conta ${rt.record.label}`, accountId: rt.record.id });
  for (const { pid, platform, owner } of lives.pids()) out.set(pid, { category: platform, owner });
  return out;
}

// ---------- relatório flutuante ----------
function setFloatingReport(open: boolean): void {
  if (open) {
    if (floatingWin && !floatingWin.isDestroyed()) { floatingWin.show(); return; }
    const fw = new BrowserWindow({
      width: 340, height: 280, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
      alwaysOnTop: true, backgroundColor: '#181818', title: 'PokeAuto — Relatório', titleBarStyle: 'hiddenInset',
      webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    floatingWin = fw;
    fw.setAlwaysOnTop(true, 'floating');
    fw.webContents.on('will-navigate', (e) => e.preventDefault());
    fw.webContents.setWindowOpenHandler(openOutside);
    if (DEV_URL) void fw.loadURL(`${DEV_URL}?mode=floating`);
    else void fw.loadFile(INDEX_FILE, { query: { mode: 'floating' } });
    fw.webContents.on('did-finish-load', () => { statePusher.invalidate(); emit(); });
    fw.on('closed', () => { if (floatingWin === fw) floatingWin = null; emit(); });
    emit();
  } else if (floatingWin && !floatingWin.isDestroyed()) {
    floatingWin.close();
  }
}

// ---------- janela ----------
/** Janela nova pedida pela interface (target=_blank, clique do meio): https vai para o navegador; nada abre no app. */
function openOutside({ url }: { url: string }): { action: 'deny' } {
  const ext = externalUrlFor(url);
  if (ext) void shell.openExternal(ext).catch(() => undefined);
  return { action: 'deny' };
}

/** A janela principal: recria se foi fechada (macOS segue rodando sem ela) e traz para frente. */
function showMainWindow(): void {
  if (!win || win.isDestroyed()) { createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 980, minHeight: 640,
    backgroundColor: '#181818', title: 'PokeAuto', titleBarStyle: 'hiddenInset',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win.webContents.on('will-navigate', (e, url) => { if (!DEV_URL || !isTrustedUrl(url, DEV_URL, INDEX_FILE)) e.preventDefault(); });
  win.webContents.setWindowOpenHandler(openOutside);
  if (DEV_URL) void win.loadURL(DEV_URL);
  else void win.loadFile(path.join(__dirname, '../dist/index.html'));
  const created = win;
  for (const ev of ['minimize', 'restore', 'hide', 'show', 'blur', 'focus'] as const) created.on(ev as 'show', updateOnScreen);
  if (config.general.startMinimized) created.once('ready-to-show', () => created.minimize());
  created.on('close', (e) => {
    if (quitting || !config.general.confirmClose) return;
    const detail = process.platform === 'darwin'
      ? 'A janela será fechada (as sessões em segundo plano continuam até encerrar o app).'
      : 'Todas as contas abertas serão desconectadas.';
    const r = dialog.showMessageBoxSync(created, { type: 'question', buttons: ['Fechar', 'Cancelar'], defaultId: 1, cancelId: 1, message: 'Fechar a janela do PokeAuto?', detail });
    if (r !== 0) e.preventDefault();
  });
  created.on('closed', () => {
    // Players de lives são janelas próprias ocultas: no macOS seguem rodando com o app; nos outros
    // sistemas o app fecha junto com a janela, então fecha tudo para o window-all-closed disparar.
    if (process.platform !== 'darwin') lives?.shutdown();
    if (floatingWin && !floatingWin.isDestroyed()) floatingWin.close();
    if (win === created) win = null;
  });
  win.webContents.on('did-finish-load', () => {
    for (const rt of runtimes.values()) if (rt.view) win?.contentView.addChildView(rt.view); // reanexa na janela nova
    layout();
    statePusher.invalidate();
    emit();
  });
}

// Erros sem tratamento: vão para o events.ndjson em vez da caixa modal do Electron (ver crash-log.ts).
let logMainError: ((kind: 'uncaughtException' | 'unhandledRejection', err: unknown) => void) | null = null;
process.on('uncaughtException', (err) => { if (logMainError) logMainError('uncaughtException', err); else console.error(err); });
process.on('unhandledRejection', (err) => { if (logMainError) logMainError('unhandledRejection', err); else console.error(err); });

// Nenhum conteúdo do app usa <webview>; barrar fecha uma porta para página de terceiros embutir outra com outras preferências.
app.on('web-contents-created', (_e, wc) => {
  wc.on('will-attach-webview', (ev) => ev.preventDefault());
  // A live player page (Twitch/Kick) can register beforeunload; while quitting, that would cancel the app quit.
  wc.on('will-prevent-unload', (ev) => { if (quitting) ev.preventDefault(); });
});

/** Cache HTTP e de código das partições (players de live chegam a GB): mede e limpa o que passou do limite. */
async function trimPartitionCaches(): Promise<void> {
  const partitions = [
    ...Object.values(AUTH_PARTITION),
    VOTE_PARTITION,
    ...[...runtimes.keys()].map((id) => `persist:pokeauto-acc-${id}`),
  ];
  const results = await trimCaches(partitions.map((partition) => {
    const ses = session.fromPartition(partition);
    return { partition, session: { getCacheSize: () => ses.getCacheSize(), clearCache: () => ses.clearCache(), clearCodeCaches: (o) => ses.clearCodeCaches(o), storagePath: ses.storagePath } };
  }));
  for (const r of results) if (r.clearedHttp || r.clearedCode) store.logEvent('cache_trim', { ...r });
}

// Uma instância só: duas cópias abririam as mesmas contas e brigariam pela sessão do jogo.
registerAssetScheme();
const importRmtKey = process.argv.includes('--import-rmt-key');
const singleInstance = importRmtKey || app.requestSingleInstanceLock();
if (!singleInstance) app.quit();
app.on('second-instance', () => { if (app.isReady()) showMainWindow(); });

void app.whenReady().then(() => {
  const rmtKeyPath = path.join(app.getPath('userData'), 'data', 'anthropic-rmt.enc');
  if (importRmtKey) {
    try {
      const key = fs.readFileSync(0, 'utf8').trim();
      if (!isAnthropicKey(key) || !safeStorage.isEncryptionAvailable() ||
        (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) {
        app.exit(1);
        return;
      }
      fs.mkdirSync(path.dirname(rmtKeyPath), { recursive: true });
      const temp = rmtKeyPath + '.' + crypto.randomUUID();
      fs.writeFileSync(temp, safeStorage.encryptString(key), { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, rmtKeyPath);
      app.exit(0);
    } catch { app.exit(1); }
    return;
  }
  if (!singleInstance) return; // a cópia recusada sai sem abrir janela nem tocar nos arquivos
  // Interface do app (sessão padrão): o Electron aprovaria qualquer permissão pedida.
  session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(isAppPermissionAllowed(perm)));
  session.defaultSession.setPermissionCheckHandler((_wc, perm) => isAppPermissionAllowed(perm));
  let records: AccountRecord[];
  try {
    const codec = sessionCodec(safeStorage);
    store = new Store(path.join(app.getPath('userData'), 'data'), codec);
    logMainError = createErrorLogger((type, data) => store.logEvent(type, data));
    archived = store.loadArchivedAccounts(true);
    records = store.loadAccounts();
    if (records.length > MAX_ACCOUNTS) throw new Error('Limite de contas excedido');
    config = store.loadConfig();
    try {
      if (safeStorage.isEncryptionAvailable() && fs.existsSync(rmtKeyPath)) {
        const key = safeStorage.decryptString(fs.readFileSync(rmtKeyPath));
        if (isAnthropicKey(key)) claudeRmt = new ClaudeRmt(key);
      }
    } catch {
      store.logEvent('rmt_ai_key_unavailable', {});
    }
  } catch (error) {
    dialog.showErrorBox('PokeAuto • Dados indisponíveis', error instanceof SecretUnavailable
      ? error.message : 'Verifique o acesso à pasta de dados e restaure uma cópia válida antes de reiniciar.');
    app.quit();
    return;
  }
  notifier = new DiscordNotifier(() => config.discord);
  lives = new LivesManager({
    getConfig: () => config.lives,
    setConfig: (l) => { config = { ...config, lives: l }; store.saveConfig(config); },
    emit: () => emit(),
    store,
    estados: () => [...runtimes.values()].map((r) => r.estado),
    goals: () => [...runtimes.values()].map((r) => r.redeemGoal()),
    gameAccounts: () => [...runtimes.values()].map((r) => ({ id: r.record.id, label: r.record.label })),
    livesCap: () => clampLivesCap(config.performance.maxLivesPerPlatform),
  });
  registerIpc();
  if (process.env.POKEAUTO_AGENT_DIR) {
    try { stopAgentControl = startAgentControl(process.env.POKEAUTO_AGENT_DIR, dispatchAgentRequest); }
    catch (error) { console.error('Could not enable local agent control:', error); }
  }
  installAssetProtocol(path.join(app.getPath('userData'), 'asset-cache'));
  loadBaseItems(path.join(app.getPath('userData'), 'data', 'items-base.json'));
  void loadCaptureCaps().catch(() => {});
  setInterval(() => { void loadCaptureCaps().catch(() => {}); }, 6 * 3_600_000).unref?.();
  installActivity({
    handle,
    file: path.join(app.getPath('userData'), 'data', 'events.ndjson'),
    log: (type, data) => store.logEvent(type, data),
    levels: () => [...runtimes.values()].map((r) => ({ id: r.record.id, level: playerLevel(r.estado) })),
  });
  createWindow();
  for (const rec of records) {
    addRuntime(rec);
    selectedId ??= rec.id;
  }
  const refreshMetrics = () => {
    const cats = processCategories();
    const s = summarizeAppMetrics(app.getAppMetrics(), Date.now(), (pid) => cats.get(pid)?.category);
    metricsHistory = pushMetricsHistory(metricsHistory, s);
    systemMetrics = {
      ...s,
      processes: s.processes.map((p) => {
        const o = cats.get(p.pid);
        return o ? { ...p, owner: o.owner, ...(o.accountId ? { accountId: o.accountId } : {}) } : p;
      }),
      cpuCores: os.cpus().length,
      systemRamMb: Math.round(os.totalmem() / 1048576),
      history: metricsHistory,
    };
    emit();
  };
  lives.start();
  refreshMetrics();
  setInterval(refreshMetrics, 5000);
  setInterval(() => lives.flush(), 30_000);
  // Medição do custo de IPC e disco (antes/depois): a cada 10 min, no events.ndjson.
  let writerBase = { ...accountsWriter.stats };
  setInterval(() => {
    const ipc = statePusher.takeStats();
    const w = accountsWriter.stats;
    store.logEvent('perf_io', {
      ipcFull: ipc.full, ipcDeltas: ipc.deltas, ipcTicks: ipc.ticks, ipcEncodeMs: Math.round(ipc.encodeMs), ipcKbSent: Math.round(ipc.bytesSent / 1024), ipcKbSaved: Math.round(ipc.bytesSaved / 1024),
      persistRequests: w.requests - writerBase.requests, persistWrites: w.writes - writerBase.writes,
    });
    writerBase = { ...w };
  }, 10 * 60_000).unref?.();
  setInterval(() => insights.attach(), 3_000);
  setInterval(() => {
    updateOnScreen();
    for (const rt of runtimes.values()) rt.tick();
    lives.tick();
    emit();
  }, 1000);
  // Os players de live são janelas ocultas: contar janelas abertas nunca dava zero e o clique no Dock não
  // reabria o PokeAuto depois de fechar a janela. Vale a janela principal.
  app.on('activate', () => { if (!win || win.isDestroyed()) createWindow(); });
  // Depois da partida (não disputa disco com o carregamento das contas) e a cada 6 h.
  setTimeout(() => { void trimPartitionCaches().catch(() => undefined); }, 60_000).unref?.();
  setInterval(() => { void trimPartitionCaches().catch(() => undefined); }, CACHE_CHECK_MS).unref?.();
});

app.on('will-quit', () => { for (const rt of runtimes.values()) rt.flushFarm(); accountsWriter.flush(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', () => { stopAgentControl?.(); quitting = true; for (const rt of runtimes.values()) { rt.stopClient(); rt.flushFarm(); } accountsWriter.flush(); lives?.flush(); lives?.shutdown(); });
