import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { net, protocol } from 'electron';
import { AssetUsage, pruneAssetCache } from './asset-cache';
import { ASSET_SCHEME, GAME_ORIGIN, MAX_ASSET_BYTES, resolveAsset, ttlFor } from './asset-path';

// Imagens e catálogos do jogo sob demanda, com cache em disco: o renderer não fala direto com o pokeidle.io
// (os JSON não mandam CORS) e o app segue mostrando ícones já vistos se o site cair.

/** Precisa rodar antes do `app.whenReady()`. */
export function registerAssetScheme(): void {
  protocol.registerSchemesAsPrivileged([
    { scheme: ASSET_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
  ]);
}

interface Meta { type: string; at: number }
type Hit = { body: Buffer; type: string };

let cacheDir: string | null = null;
const inflight = new Map<string, Promise<Hit | null>>();
const usage = new AssetUsage();
/** Gravações desde a última limpeza: a cada PRUNE_EVERY_WRITES, confere o teto do cache (LRU). */
let writesSincePrune = 0;
const PRUNE_EVERY_WRITES = 50;

const prune = (): void => {
  writesSincePrune = 0;
  if (cacheDir) { try { pruneAssetCache(cacheDir, usage); } catch { /* cache é opcional */ } }
};

const files = (dir: string, key: string) => ({ body: path.join(dir, `${key}.bin`), meta: path.join(dir, `${key}.json`) });

const readCache = (key: string): { body: Buffer; meta: Meta } | null => {
  if (!cacheDir) return null;
  try {
    const f = files(cacheDir, key);
    const meta = JSON.parse(fs.readFileSync(f.meta, 'utf8')) as Meta;
    const body = fs.readFileSync(f.body);
    // Primeiro uso na sessão: toca o mtime, que é a "última vez usada" do LRU entre sessões.
    if (usage.touch(key)) { const t = new Date(); fs.utimes(f.body, t, t, () => undefined); }
    return { body, meta };
  } catch { return null; }
};

const writeCache = (key: string, body: Buffer, type: string): void => {
  if (!cacheDir) return;
  try {
    const f = files(cacheDir, key);
    fs.writeFileSync(`${f.body}.tmp`, body);
    fs.renameSync(`${f.body}.tmp`, f.body);
    fs.writeFileSync(f.meta, JSON.stringify({ type, at: Date.now() } satisfies Meta));
    usage.touch(key);
    if (++writesSincePrune >= PRUNE_EVERY_WRITES) setImmediate(prune);
  } catch { /* cache é opcional */ }
};

const download = async (upstream: string, fallbackType: string): Promise<Hit | null> => {
  const res = await net.fetch(upstream, {
    headers: { Referer: `${GAME_ORIGIN}/app`, Accept: fallbackType === 'application/json' ? 'application/json' : 'image/*' },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) return null;
  const type = (res.headers.get('content-type') ?? '').split(';')[0].trim();
  if (!(type.startsWith('image/') || type === 'application/json')) return null;
  const body = Buffer.from(await res.arrayBuffer());
  if (body.length === 0 || body.length > MAX_ASSET_BYTES) return null;
  return { body, type };
};

/** Arquivo público do jogo pelo cache em disco (baixa se venceu; sem rede, serve a cópia velha). */
async function getAsset(url: string): Promise<Hit | null> {
  const target = resolveAsset(url);
  if (!target) return null;
  const key = crypto.createHash('sha1').update(target.path).digest('hex');
  const cached = readCache(key);
  if (cached && Date.now() - cached.meta.at < ttlFor(target.ext)) return { body: cached.body, type: cached.meta.type };
  let job = inflight.get(key);
  if (!job) {
    job = download(target.upstream, target.type)
      .then((r) => { if (r) writeCache(key, r.body, r.type); return r; })
      .catch(() => null)
      .finally(() => inflight.delete(key));
    inflight.set(key, job);
  }
  // Sem rede ou erro no site: serve a cópia velha antes de devolver erro.
  return (await job) ?? (cached ? { body: cached.body, type: cached.meta.type } : null);
}

/** JSON público do jogo (ex.: /assets/creatures.json) para o processo principal; null se não deu. */
export async function fetchGameJson(sitePath: string): Promise<unknown> {
  const hit = await getAsset(`${ASSET_SCHEME}://game${sitePath}`);
  if (!hit || hit.type !== 'application/json') return null;
  try { return JSON.parse(hit.body.toString('utf8')) as unknown; } catch { return null; }
}

export function installAssetProtocol(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  cacheDir = dir;
  // Limpeza inicial fora da partida (não disputa disco com o carregamento das contas).
  setTimeout(prune, 30_000).unref?.();
  protocol.handle(ASSET_SCHEME, async (req) => {
    if (req.method !== 'GET') return new Response(null, { status: 404 });
    if (!resolveAsset(req.url)) return new Response(null, { status: 404 });
    const hit = await getAsset(req.url);
    if (!hit) return new Response(null, { status: 502 });
    return new Response(new Uint8Array(hit.body), {
      status: 200,
      headers: { 'content-type': hit.type, 'access-control-allow-origin': '*', 'cache-control': 'max-age=3600' },
    });
  });
}
