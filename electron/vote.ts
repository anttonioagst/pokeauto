// Voto no IdleHub numa janela do app com sessão salva (partição persistente): o login é feito uma vez e fica.
// O PokeAuto só abre a página. Não clica no voto, não resolve captcha nem preenche nada.
import { BrowserWindow, session, shell } from 'electron';
import { cleanUserAgent, userAgentFor } from './lives/auth';
import { guardUserAgent, originalUserAgent } from './lives/manager';
import { VOTE_PARTITION, VOTE_URL, isAllowedVoteUrl, looksLikeVoteSubmit } from './vote-rules';

export interface VoteHooks {
  getParent: () => BrowserWindow | null;
  /** Chamado quando a janela detecta que o voto foi enviado. */
  onVoted: (info: { ts: number; via: string }) => void;
}

let voteWin: BrowserWindow | null = null;
let hookedSession: Electron.Session | null = null;

function prepare(ses: Electron.Session, hooks: VoteHooks): void {
  if (hookedSession === ses) return;
  hookedSession = ses;
  const ua = originalUserAgent();
  ses.setUserAgent(cleanUserAgent(ua));
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    const headers = details.requestHeaders;
    const key = Object.keys(headers).find((k) => k.toLowerCase() === 'user-agent') ?? 'User-Agent';
    headers[key] = userAgentFor(details.url, ua);
    cb({ requestHeaders: headers });
  });
  ses.webRequest.onCompleted({ urls: ['https://idlehub.io/*', 'https://*.idlehub.io/*'] }, (d) => {
    if (looksLikeVoteSubmit(d)) hooks.onVoted({ ts: Date.now(), via: `POST ${new URL(d.url).pathname}` });
  });
}

function guard(wc: Electron.WebContents, prefs: Electron.WebPreferences, parent: BrowserWindow): void {
  guardUserAgent(wc);
  wc.on('will-navigate', (e) => { if (!isAllowedVoteUrl(e.url)) { e.preventDefault(); if (e.url.startsWith('https://')) void shell.openExternal(e.url).catch(() => undefined); } });
  wc.setWindowOpenHandler(({ url }) => {
    if (isAllowedVoteUrl(url)) return { action: 'allow', overrideBrowserWindowOptions: { width: 500, height: 680, parent, autoHideMenuBar: true, webPreferences: prefs } };
    if (url.startsWith('https://')) void shell.openExternal(url).catch(() => undefined);
    return { action: 'deny' };
  });
  wc.on('did-create-window', (child) => guard(child.webContents, prefs, child));
}

/** Abre (ou traz para frente) a janela do voto. */
export function openVoteWindow(hooks: VoteHooks): { ok: boolean; error?: string } {
  if (voteWin && !voteWin.isDestroyed()) {
    if (voteWin.isMinimized()) voteWin.restore();
    voteWin.show();
    voteWin.focus();
    return { ok: true };
  }
  const ses = session.fromPartition(VOTE_PARTITION);
  prepare(ses, hooks);
  const prefs: Electron.WebPreferences = { partition: VOTE_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false };
  const parent = hooks.getParent();
  const w = new BrowserWindow({
    width: 1000, height: 760, title: 'Votar no IdleHub · o PokeAuto só abre a página, o voto é seu', backgroundColor: '#181818',
    autoHideMenuBar: true, fullscreenable: false, webPreferences: prefs, ...(parent && !parent.isDestroyed() ? { parent } : {}),
  });
  voteWin = w;
  w.on('page-title-updated', (e) => e.preventDefault());
  guard(w.webContents, prefs, w);
  w.on('closed', () => {
    if (voteWin === w) voteWin = null;
    void ses.cookies.flushStore().catch(() => undefined);
  });
  void w.loadURL(VOTE_URL).catch(() => { if (!w.isDestroyed()) w.close(); });
  return { ok: true };
}

export function closeVoteWindow(): void { if (voteWin && !voteWin.isDestroyed()) voteWin.close(); }
