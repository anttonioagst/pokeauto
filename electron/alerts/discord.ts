import type { AlertEntry, AlertKind, AppConfig } from '../../shared/types';

const COLORS: Record<AlertKind, number> = {
  no_items: 0xe67e22, outbid: 0xe67e22, high_grade: 0xf5c518, disconnected: 0xc0392b,
  shiny: 0xf5c518, shiny_seen: 0xf5c518, drop_raro: 0x9b59ff, wipe: 0xe74c3c, stalled: 0xe67e22,
  session_taken: 0xc0392b, sale: 0x2ecc71, pm: 0x3498db,
};
const TITLES: Record<AlertKind, string> = {
  no_items: 'Auto-hunt sem itens', outbid: 'Lance superado', high_grade: 'Captura de nota alta', disconnected: 'Conta desconectada',
  shiny: '✨ Shiny capturado', shiny_seen: 'Shiny avistado', drop_raro: '💎 Drop raro', wipe: '💀 Wipe', stalled: '⏸️ Conta parada',
  session_taken: '🔒 Sessão tomada / conta bloqueada', sale: '💰 Venda', pm: '✉️ Mensagem privada',
};

export const WEBHOOK_RE = /^https:\/\/(?:(?:ptb|canary)\.)?discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]+/;

export function alertText(kind: AlertKind, message: string): string {
  return kind === 'pm' ? 'Nova mensagem privada no jogo.' : message;
}

export function buildEmbed(kind: AlertKind, label: string, message: string, ts = Date.now()) {
  return {
    title: TITLES[kind],
    description: message.slice(0, 1800),
    color: COLORS[kind],
    footer: { text: `PokeAuto · ${label}` },
    timestamp: new Date(ts).toISOString(),
  };
}

export class DiscordNotifier {
  private lastSent = new Map<string, number>();
  constructor(private getConfig: () => AppConfig['discord'], private fetchImpl: typeof fetch = fetch) {}

  /** Anti-spam: no máximo 1 alerta do mesmo tipo/conta a cada `cooldownMs`. */
  async send(kind: AlertKind, accountId: string, label: string, message: string, cooldownMs = 5000): Promise<boolean | null> {
    const cfg = this.getConfig();
    if (!cfg.enabled || !cfg.kinds[kind]) return null;
    const key = `${kind}:${accountId}`;
    const now = Date.now();
    if (now - (this.lastSent.get(key) ?? 0) < cooldownMs) return null;
    this.lastSent.set(key, now);
    return (await this.post(cfg.webhookUrl, buildEmbed(kind, label, alertText(kind, message)))).ok;
  }

  async test(): Promise<{ ok: boolean; error?: string }> {
    const cfg = this.getConfig();
    if (!WEBHOOK_RE.test(cfg.webhookUrl)) return { ok: false, error: 'URL de webhook inválida' };
    return this.post(cfg.webhookUrl, buildEmbed('pm', 'teste', 'Webhook do PokeAuto funcionando ✅'));
  }

  private async post(url: string, embed: ReturnType<typeof buildEmbed>, retry = true): Promise<{ ok: boolean; error?: string }> {
    if (!WEBHOOK_RE.test(url)) return { ok: false, error: 'URL de webhook inválida' };
    try {
      const res = await this.fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'PokeAuto', embeds: [embed] }),
      });
      if (res.status === 429 && retry) {
        const body = (await res.json().catch(() => ({}))) as { retry_after?: number };
        await new Promise((r) => setTimeout(r, Math.min(10_000, (body.retry_after ?? 1) * 1000)));
        return this.post(url, embed, false);
      }
      return res.ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}` };
    } catch {
      return { ok: false, error: 'Falha ao conectar ao Discord' };
    }
  }
}

export type { AlertEntry };
