import { readPurchaseGoal } from '../shared/purchase-goal';
import { redact } from './crash-log';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_AUTOPILOT, normalizeObjective } from './autopilot/engine';
import { trimChannelHistory, trimHistory } from '../shared/livesStats';
import { DEFAULT_EXTENSIONS, normalizeMarket, normalizeRoutines, normalizeSniper, type AccountRecord, type AppConfig, type ArchivedAccountRecord, type AlertKind, type DailyChannelStat, type DailyLivesStat, type LiveChannel, type LivePlatform, type LivePlatformConfig, type LiveSlotChoice, type LivesConfig } from '../shared/types';

import { DEFAULT_MIN_GRADE } from './automation/grade';
import { normalizeStoredAutopilot } from './farm/integration/ipc';
import { sanitizeFarmHistory } from './farm/integration/history';

export const DEFAULT_CONFIG: AppConfig = {
  discord: {
    enabled: false,
    webhookUrl: '',
    minGradeAlert: DEFAULT_MIN_GRADE,
    kinds: { shiny: true, shiny_seen: false, drop_raro: true, wipe: true, stalled: true, session_taken: true, sale: false, pm: true, no_items: true, outbid: true, high_grade: true, disconnected: true } satisfies Record<AlertKind, boolean>,
  },
  lives: {
    platforms: {
      twitch: { enabled: false, mode: 'normal', quality160p: false, maxConcurrent: 1, autoClaimBonus: false, followOfficial: false, redeemReward: null },
      kick: { enabled: false, mode: 'normal', quality160p: false, maxConcurrent: 1, autoClaimBonus: false, followOfficial: false, redeemReward: null },
    },
    enabled: false, mode: 'normal', quality160p: false, maxConcurrent: 1, autoClaimBonus: false, preferPlatform: 'any', customChannels: [],
  },
  stalledMinutes: 5,
  onboardingCompleted: false,
  general: { startMinimized: false, confirmClose: true },
  performance: { fpsLimit: 30, ecoAfterMin: 2, lightAfterMin: 5, autoReloadMin: 0, reducedMotionVisual: false, ultraGameMode: false },
  automationPaused: false,
  marketBadges: true,
};

export interface Codec { encrypt(s: string): string; decrypt(s: string): string }
type SecretStorage = Pick<typeof import('electron').safeStorage,
  'isEncryptionAvailable' | 'getSelectedStorageBackend' | 'encryptString' | 'decryptString'>;

export function sessionCodec(storage: SecretStorage): Codec {
  if (!storage.isEncryptionAvailable() ||
      (process.platform === 'linux' && storage.getSelectedStorageBackend() === 'basic_text')) throw new SecretUnavailable();
  return {
    encrypt: value => 'enc:' + storage.encryptString(value).toString('base64'),
    decrypt: value => value.startsWith('enc:') ? storage.decryptString(Buffer.from(value.slice(4), 'base64')) : value,
  };
}

export class SecretUnavailable extends Error {
  constructor() { super('Desbloqueie o chaveiro do sistema e reinicie o PokeAuto com o usuário original.'); }
}

/**
 * Escrita atômica: tmp + fsync + rename. Com `backup`, a versão anterior (a última que deu certo) fica em
 * `<arquivo>.bak` para `readJson` recuperar se o principal aparecer corrompido (queda de energia, disco cheio).
 */
export function writeJsonAtomic(file: string, data: unknown, opts: { backup?: boolean } = {}): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeFileSync(fd, JSON.stringify(data, null, 2));
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
  if (opts.backup) {
    const previous = readExisting(file);
    if (previous !== undefined) writeJsonAtomic(`${file}.bak`, previous);
  }
  fs.renameSync(tmp, file);
}

/**
 * Lê JSON. Arquivo ausente = `fallback`. Arquivo ilegível: guarda uma cópia (`.corrupt-<ts>`, para não ser
 * sobrescrita na próxima gravação) e tenta o `.bak`; sem ele, `fallback`.
 */
export function readJson<T>(file: string, fallback: T): T {
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return fallback; }
  try { return JSON.parse(text) as T; } catch { /* corrompido: segue */ }
  try { fs.copyFileSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* sem espaço: segue */ }
  let restored: T;
  try { restored = JSON.parse(fs.readFileSync(`${file}.bak`, 'utf8')) as T; } catch { return fallback; }
  // Volta o .bak para o lugar: a próxima gravação copia o principal para .bak e não pode levar o corrompido.
  try { fs.copyFileSync(`${file}.bak`, file); } catch { /* segue com o valor lido */ }
  return restored;
}

function readExisting(file: string): unknown {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validRecord(a: unknown): a is AccountRecord {
  return isObject(a) && typeof a.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(a.id)
    && typeof a.label === 'string' && !!a.label.trim()
    && (a.mode === undefined || a.mode === 'visual' || a.mode === 'light')
    && (a.active === undefined || typeof a.active === 'boolean')
    && (a.token === undefined || typeof a.token === 'string')
    && (a.sessionKey === undefined || typeof a.sessionKey === 'string')
    && (a.autopilot === undefined || (isObject(a.autopilot)
      && (a.autopilot.autoRestock === undefined || isObject(a.autopilot.autoRestock))
      && (a.autopilot.auto === undefined || isObject(a.autopilot.auto))));
}

function validArchive(a: unknown): a is ArchivedAccountRecord {
  return validRecord(a) && 'archivedAt' in a && Number.isFinite(a.archivedAt);
}

function validList(value: unknown, archived: boolean): boolean {
  return Array.isArray(value) && value.every(archived ? validArchive : validRecord)
    && new Set(value.map(a => a.id)).size === value.length;
}

// Only two missing files mean a fresh installation. Never rotate a damaged primary.
function readChecked<T>(file: string, fallback: T, valid: (data: unknown) => boolean): T {
  let current: unknown;
  let damaged = false;
  try {
    current = readExisting(file);
    if (valid(current)) return current as T;
    damaged = current !== undefined;
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    damaged = true;
  }
  const backup = readExisting(file + '.bak');
  if (!damaged && backup === undefined) return fallback;
  if (!valid(backup)) throw new Error('Dados inválidos e sem cópia válida');
  if (damaged) fs.copyFileSync(file, file + '.corrupt-' + Date.now(), fs.constants.COPYFILE_EXCL);
  writeJsonAtomic(file, backup);
  return backup as T;
}

const SLUG_RE = /^[a-z0-9_-]{2,40}$/;

const clampConcurrent = (v: unknown, d: LivePlatformConfig['maxConcurrent']): LivePlatformConfig['maxConcurrent'] => {
  const n = Math.round(Number(v));
  return (Number.isFinite(n) ? Math.min(4, Math.max(1, n)) : d) as LivePlatformConfig['maxConcurrent'];
};

/** Valida os ajustes de uma plataforma; `base` dá os valores que faltam. */
export function normalizePlatformConfig(raw: unknown, base: LivePlatformConfig): LivePlatformConfig {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  const reward = r.redeemReward === null ? null : typeof r.redeemReward === 'string' && /^[a-z0-9_-]{1,24}$/.test(r.redeemReward) ? r.redeemReward : base.redeemReward;
  const rawSlots = Array.isArray(r.slotChoices) ? r.slotChoices : r.slotChoices === undefined ? base.slotChoices : undefined;
  const slots = rawSlots?.slice(0, 4).map((x) => normalizeSlot(x) ?? 'auto');
  return {
    enabled: bool(r.enabled, base.enabled),
    mode: r.mode === 'ultra-light' || r.mode === 'normal' ? r.mode : base.mode,
    quality160p: bool(r.quality160p, base.quality160p),
    maxConcurrent: r.maxConcurrent === undefined ? base.maxConcurrent : clampConcurrent(r.maxConcurrent, base.maxConcurrent),
    autoClaimBonus: bool(r.autoClaimBonus, base.autoClaimBonus),
    followOfficial: bool(r.followOfficial, base.followOfficial),
    redeemReward: reward,
    ...(slots ? { slotChoices: slots } : {}),
  };
}

/** Escolha de vaga válida: 'auto', 'off' ou { channel: slug }. */
function normalizeSlot(v: unknown): LiveSlotChoice | null {
  if (v === 'auto' || v === 'off') return v;
  const ch = typeof v === 'object' && v !== null ? (v as { channel?: unknown }).channel : undefined;
  return typeof ch === 'string' && SLUG_RE.test(ch.toLowerCase()) ? { channel: ch.toLowerCase() } : null;
}

/**
 * Normaliza `lives`. Config antiga (sem `platforms`) vira a mesma configuração nas duas plataformas,
 * seguindo os canais oficiais (era o comportamento de antes). Os campos soltos ficam como espelho.
 */
export function normalizeLives(raw: unknown): LivesConfig {
  const d = DEFAULT_CONFIG.lives;
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  const custom: LiveChannel[] = [];
  if (Array.isArray(r.customChannels)) {
    for (const c of r.customChannels as Partial<LiveChannel>[]) {
      if (!c || (c.platform !== 'twitch' && c.platform !== 'kick') || typeof c.slug !== 'string' || !SLUG_RE.test(c.slug)) continue;
      if (custom.some((x) => x.platform === c.platform && x.slug === c.slug)) continue;
      custom.push({ platform: c.platform, slug: c.slug, name: typeof c.name === 'string' && c.name ? c.name : c.slug, source: 'custom' });
    }
  }
  const legacy = !('platforms' in r) && Object.keys(r).length > 0;
  const legacyBase = normalizePlatformConfig(
    { ...r, maxConcurrent: r.maxConcurrent ?? r.maxSessionsPerAccount, followOfficial: true, redeemReward: null },
    d.platforms.twitch,
  );
  const ps = (typeof r.platforms === 'object' && r.platforms !== null ? r.platforms : {}) as Record<string, unknown>;
  const platforms = {
    twitch: legacy ? { ...legacyBase } : normalizePlatformConfig(ps.twitch, d.platforms.twitch),
    kick: legacy ? { ...legacyBase } : normalizePlatformConfig(ps.kick, d.platforms.kick),
  };
  return mirrorLives({ platforms, customChannels: custom, preferPlatform: r.preferPlatform === 'twitch' || r.preferPlatform === 'kick' ? r.preferPlatform : 'any' });
}

/** Recalcula os campos legados a partir de `platforms` (enabled = alguma ligada; demais = Twitch). */
export function mirrorLives(l: Pick<LivesConfig, 'platforms' | 'customChannels' | 'preferPlatform'>): LivesConfig {
  const t = l.platforms.twitch;
  return {
    platforms: l.platforms,
    enabled: l.platforms.twitch.enabled || l.platforms.kick.enabled,
    mode: t.mode,
    quality160p: t.quality160p,
    maxConcurrent: t.maxConcurrent,
    autoClaimBonus: t.autoClaimBonus,
    preferPlatform: l.preferPlatform,
    customChannels: l.customChannels,
  };
}

const MAX_LOG_BYTES = 5 * 1024 * 1024;

export function publicConfig(config: AppConfig): AppConfig {
  const discord = { ...config.discord, webhookUrl: '', webhookConfigured: !!config.discord.webhookUrl };
  return { ...config, discord };
}

function validConfig(data: unknown): boolean {
  return isObject(data) && (data.discord === undefined || (isObject(data.discord)
    && (data.discord.webhookUrl === undefined || typeof data.discord.webhookUrl === 'string')));
}

export class Store {
  private accountsFile: string;
  private archivedFile: string;
  private configFile: string;
  private logFile: string;
  private livesHistoryFile: string;
  private legacyHistoryFile: string;
  private channelHistoryFile: string;
  private officialsFile: string;
  private redeemPausesFile: string;
  private noCreditFile: string;

  private locked = false;

  constructor(private dir: string, private codec?: Codec) {
    fs.mkdirSync(dir, { recursive: true });
    this.accountsFile = path.join(dir, 'accounts.json');
    this.archivedFile = path.join(dir, 'accounts-archived.json');
    this.configFile = path.join(dir, 'config.json');
    this.logFile = path.join(dir, 'events.ndjson');
    this.livesHistoryFile = path.join(dir, 'lives-daily.json');
    this.legacyHistoryFile = path.join(dir, 'lives-history.json');
    this.channelHistoryFile = path.join(dir, 'lives-channels.json');
    this.redeemPausesFile = path.join(dir, 'lives-redeem-pauses.json');
    this.officialsFile = path.join(dir, 'lives-officials.json');
    this.noCreditFile = path.join(dir, 'lives-nocredit.json');
  }

  loadAccounts(): AccountRecord[] {
    const raw = readChecked<AccountRecord[]>(this.accountsFile, [], v => validList(v, false));
    return (Array.isArray(raw) ? raw : []).map((a) => this.hydrate(a));
  }

  private hydrate<T extends AccountRecord>(a: T): T {
    const sniper = normalizeSniper(a.sniper);
    const defaults = structuredClone(DEFAULT_AUTOPILOT);
    // Farm history: whitelisted and capped on load; a damaged one is dropped, never blocks the account.
    const farmHistory = a.farmHistory === undefined ? undefined : sanitizeFarmHistory(a.farmHistory, a.id) ?? undefined;
    const { farmHistory: _stored, purchaseGoal, ...rest } = a;
    return {
      ...(rest as T),
      ...(farmHistory ? { farmHistory } : {}),
      purchaseGoal: readPurchaseGoal(purchaseGoal),
      // Registro antigo sem o campo = ligada.
      active: a.active !== false,
      token: a.token ? this.safeDecrypt(a.token) : undefined,
      // O toggle antigo do Sniper era só prévia: o liga/desliga real é sniper.enabled (nasce desligado).
      extensions: { ...DEFAULT_EXTENSIONS, ...a.extensions, rotomSniper: sniper.enabled },
      market: normalizeMarket(a.market),
      mode: a.mode ?? 'visual',
      // Same validation as autopilot:set: mode enum, objective, shiny species (legacy values included).
      autopilot: normalizeStoredAutopilot({
        ...defaults, ...a.autopilot,
        auto: { ...defaults.auto, ...a.autopilot?.auto },
        autoRestock: { ...defaults.autoRestock, ...a.autopilot?.autoRestock },
        objective: normalizeObjective(a.autopilot?.objective),
      }),
      routines: normalizeRoutines(a.routines),
      sniper,
    };
  }

  saveAccounts(list: AccountRecord[]): void {
    if (this.locked) throw new SecretUnavailable();
    this.saveList(this.accountsFile, list, false);
  }

  private saveList(file: string, list: AccountRecord[], archived: boolean): void {
    const previous = readExisting(file);
    if (!validList(list, archived) || (previous !== undefined ? !validList(previous, archived) : readExisting(file + '.bak') !== undefined)) {
      throw new Error('Verifique os dados das contas antes de salvar');
    }
    const next = list.map(a => this.dehydrate(a));
    if (Array.isArray(previous)) writeJsonAtomic(file + '.bak', this.protectLegacy(previous));
    writeJsonAtomic(file, next);
  }

  private protectLegacy(list: AccountRecord[]): AccountRecord[] {
    return list.map(a => a.token && !a.token.startsWith('enc:') ? this.dehydrate(a) : a);
  }

  private dehydrate<T extends AccountRecord>(a: T): T {
    return { ...a, token: a.token ? this.encrypt(a.token) : undefined };
  }

  loadArchivedAccounts(strict = false): ArchivedAccountRecord[] {
    let raw: ArchivedAccountRecord[];
    try {
      raw = readChecked<ArchivedAccountRecord[]>(this.archivedFile, [], v => validList(v, true));
    } catch (error) {
      if (strict) throw error;
      // Read-only salvage for legacy callers. Saving still requires a valid document.
      const partial = readJson<unknown>(this.archivedFile, []);
      raw = Array.isArray(partial) ? partial.filter(validArchive) : [];
    }
    return raw.map(a => this.hydrate(a));
  }

  saveArchivedAccounts(list: ArchivedAccountRecord[]): void {
    if (this.locked) throw new SecretUnavailable();
    this.saveList(this.archivedFile, list, true);
  }

  async purgeArchived(id: string, clearPartition: () => Promise<void>): Promise<void> {
    await clearPartition();
    // Re-read after the await so concurrent edits to other accounts survive.
    const active = readExisting(this.accountsFile);
    const archived = readExisting(this.archivedFile);
    if (!validList(active, false) || !validList(archived, true)
        || !Array.isArray(active) || active.some(a => a.id === id)
        || !Array.isArray(archived) || !archived.some(a => a.id === id)) {
      throw new Error('Exclusão pendente');
    }
    const remaining = this.protectLegacy(archived.filter(a => a.id !== id));
    // Commit the retryable entry last. Never rotate its old token back into .bak.
    writeJsonAtomic(this.accountsFile + '.bak', this.protectLegacy(active));
    writeJsonAtomic(this.archivedFile + '.bak', remaining);
    writeJsonAtomic(this.archivedFile, remaining);
  }

  loadConfig(): AppConfig {
    const c = readChecked<Partial<AppConfig>>(this.configFile, {}, validConfig);
    const stored = c.discord?.webhookUrl ?? '';
    const webhookUrl = stored.startsWith('enc:') ? this.safeDecrypt(stored) : stored;
    // Migrate legacy URLs, including orphaned plaintext in a previous backup.
    let old: string | undefined;
    try {
      const backup = readExisting(this.configFile + '.bak') as Partial<AppConfig> | undefined;
      old = backup?.discord?.webhookUrl;
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      this.writeConfig(c, webhookUrl);
    }
    if ((stored && !stored.startsWith('enc:')) || (typeof old === 'string' && old && !old.startsWith('enc:'))) {
      this.writeConfig(c, webhookUrl);
    }
    return {
      discord: { ...DEFAULT_CONFIG.discord, ...c.discord, webhookUrl, kinds: { ...DEFAULT_CONFIG.discord.kinds, ...c.discord?.kinds } },
      lives: normalizeLives(c.lives),
      stalledMinutes: c.stalledMinutes ?? DEFAULT_CONFIG.stalledMinutes,
      onboardingCompleted: c.onboardingCompleted ?? DEFAULT_CONFIG.onboardingCompleted,
      general: { ...DEFAULT_CONFIG.general, ...c.general },
      performance: {
        ...DEFAULT_CONFIG.performance,
        ...c.performance,
        reducedMotionVisual: c.performance?.reducedMotionVisual === true,
        ultraGameMode: c.performance?.ultraGameMode === true,
      },
      automationPaused: c.automationPaused === true,
      marketBadges: c.marketBadges !== false,
    };
  }

  saveConfig(cfg: AppConfig): void {
    this.writeConfig(cfg, cfg.discord.webhookUrl);
  }

  private writeConfig(cfg: Partial<AppConfig>, url: string): void {
    if (this.locked) throw new SecretUnavailable();
    const webhookUrl = url ? this.encrypt(url) : '';
    const previous = readExisting(this.configFile) as Partial<AppConfig> | undefined;
    if (previous !== undefined) {
      if (!validConfig(previous)) throw new Error('Configuração inválida');
      // A removed or replaced webhook must not return with a backup.
      writeJsonAtomic(this.configFile + '.bak', { ...previous, discord: { ...previous.discord, webhookUrl } });
    }
    writeJsonAtomic(this.configFile, { ...cfg, discord: { ...cfg.discord, webhookUrl } });
  }

  loadRedeemPauses(): Record<LivePlatform, string | null> {
    const saved = readJson<Partial<Record<LivePlatform, unknown>> | null>(this.redeemPausesFile, null);
    return {
      twitch: typeof saved?.twitch === 'string' ? saved.twitch : null,
      kick: typeof saved?.kick === 'string' ? saved.kick : null,
    };
  }

  saveRedeemPauses(pauses: Record<LivePlatform, string | null>): void {
    writeJsonAtomic(this.redeemPausesFile, pauses);
  }

  /** Histórico diário de lives, só os últimos 90 dias (descarta registros inválidos). */
  loadLivesHistory(): DailyLivesStat[] {
    // O arquivo antigo (lives-history.json) guardava "50 pontos por baú", um número estimado.
    // Na migração ficam o tempo e os baús; os pontos recomeçam do zero, agora medidos pelo saldo.
    const fresh = fs.existsSync(this.livesHistoryFile);
    const raw = readJson<unknown>(fresh ? this.livesHistoryFile : this.legacyHistoryFile, []);
    if (!Array.isArray(raw)) return [];
    const list = raw.filter((x): x is DailyLivesStat => !!x && typeof x === 'object'
      && typeof x.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.date)
      && (x.platform === 'twitch' || x.platform === 'kick')
      && [x.watchedMs, x.points, x.chests].every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0))
      .map((x) => ({ date: x.date, platform: x.platform, watchedMs: x.watchedMs, points: fresh ? x.points : 0, chests: x.chests }));
    return trimHistory(list);
  }

  saveLivesHistory(list: DailyLivesStat[]): void { writeJsonAtomic(this.livesHistoryFile, trimHistory(list)); }

  /** Histórico diário por canal (90 dias), base de "Por canal". */
  loadChannelHistory(): DailyChannelStat[] {
    const raw = readJson<unknown>(this.channelHistoryFile, []);
    if (!Array.isArray(raw)) return [];
    const list = raw.filter((x): x is DailyChannelStat => !!x && typeof x === 'object'
      && typeof x.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x.date)
      && (x.platform === 'twitch' || x.platform === 'kick')
      && typeof x.slug === 'string' && SLUG_RE.test(x.slug)
      && [x.watchedMs, x.points, x.chests].every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0))
      .map((x) => {
        const out: DailyChannelStat = { date: x.date, platform: x.platform, slug: x.slug, watchedMs: x.watchedMs, points: x.points, chests: x.chests };
        const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
        if (ok(x.passive)) out.passive = x.passive;
        if (ok(x.chestPoints)) out.chestPoints = x.chestPoints;
        if (ok(x.bonus)) out.bonus = x.bonus;
        return out;
      });
    return trimChannelHistory(list);
  }

  saveChannelHistory(list: DailyChannelStat[]): void { writeJsonAtomic(this.channelHistoryFile, trimChannelHistory(list)); }

  /**
   * Canais oficiais do PokeIdle como o jogo mandou pela última vez (`estado.*.oficiais`), por plataforma.
   * Usados quando nenhuma conta está em Modo Leve. Entradas inválidas são descartadas.
   */
  loadOfficials(): Record<LivePlatform, { channels: LiveChannel[]; savedAt: number | null }> {
    const raw = readJson<Record<string, unknown>>(this.officialsFile, {});
    const out = { twitch: { channels: [] as LiveChannel[], savedAt: null as number | null }, kick: { channels: [] as LiveChannel[], savedAt: null as number | null } };
    for (const p of ['twitch', 'kick'] as const) {
      const b = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)[p] : null;
      if (!b || typeof b !== 'object') continue;
      const { channels, savedAt } = b as { channels?: unknown; savedAt?: unknown };
      const seen = new Set<string>();
      for (const c of Array.isArray(channels) ? channels : []) {
        const x = c as Partial<LiveChannel> | null;
        if (!x || typeof x.slug !== 'string' || !SLUG_RE.test(x.slug) || seen.has(x.slug)) continue;
        seen.add(x.slug);
        out[p].channels.push({ platform: p, slug: x.slug, name: typeof x.name === 'string' && x.name ? x.name.slice(0, 60) : x.slug, source: 'official', origin: 'jogo' });
      }
      out[p].savedAt = typeof savedAt === 'number' && Number.isFinite(savedAt) ? savedAt : null;
    }
    return out;
  }

  saveOfficials(platform: LivePlatform, channels: LiveChannel[], savedAt: number): void {
    const cur = readJson<Record<string, unknown>>(this.officialsFile, {});
    const next = { ...(cur && typeof cur === 'object' ? cur : {}), [platform]: { savedAt, channels: channels.map((c) => ({ slug: c.slug, name: c.name })) } };
    writeJsonAtomic(this.officialsFile, next);
  }

  /** Canais de live que tocaram sem creditar pontos (fim da fila até `until`). Entradas inválidas caem. */
  loadNoCredit(): { platform: LivePlatform; slug: string; until: number; strikes: number }[] {
    const raw = readJson<unknown>(this.noCreditFile, []);
    return (Array.isArray(raw) ? raw : []).flatMap((x) => {
      const e = x as Record<string, unknown> | null;
      if (!e || (e.platform !== 'twitch' && e.platform !== 'kick') || typeof e.slug !== 'string' || !SLUG_RE.test(e.slug)) return [];
      const until = Number(e.until); const strikes = Math.round(Number(e.strikes));
      if (!Number.isFinite(until) || !Number.isFinite(strikes) || strikes < 1) return [];
      return [{ platform: e.platform as LivePlatform, slug: e.slug, until, strikes: Math.min(strikes, 10) }];
    });
  }

  saveNoCredit(list: { platform: LivePlatform; slug: string; until: number; strikes: number }[]): void { writeJsonAtomic(this.noCreditFile, list); }

  /** Log NDJSON com rotação simples (events.ndjson → events.1.ndjson). */
  logEvent(type: string, data: Record<string, unknown> = {}): void {
    try {
      const st = fs.existsSync(this.logFile) ? fs.statSync(this.logFile) : null;
      if (st && st.size > MAX_LOG_BYTES) fs.renameSync(this.logFile, path.join(this.dir, 'events.1.ndjson'));
      // Reserved fields win over the payload so a payload `type`/`ts` can't relabel the event.
      const { type: payloadType, ts: _payloadTs, ...rest } = data;
      const entry: Record<string, unknown> = { ...rest, ts: Date.now(), type };
      if (payloadType !== undefined && payloadType !== type) entry.payloadType = payloadType;
      fs.appendFileSync(this.logFile, JSON.stringify(entry, (key, value) => {
        if (key === 'message' && data.kind === 'pm') return undefined;
        if (/token$|authorization|cookie|password|secret|webhookUrl|sessionKey/i.test(key)) return '[redacted]';
        return typeof value === 'string' ? redact(value) : value;
      }) + '\n');
    } catch { /* log nunca derruba o app */ }
  }

  private safeDecrypt(s: string): string {
    return this.transform('decrypt', s);
  }

  private encrypt(s: string): string {
    return this.transform('encrypt', s);
  }

  private transform(op: keyof Codec, value: string): string {
    try {
      const result = this.codec?.[op](value);
      if (!result || (op === 'encrypt' && result === value)) throw new SecretUnavailable();
      return result;
    } catch {
      this.locked = true;
      throw new SecretUnavailable();
    }
  }
}
