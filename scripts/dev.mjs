import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { pathToFileURL } from 'node:url';

const HOST = '127.0.0.1';

/** Tries to bind `port` on `host`; resolves with the bound port, or null if unavailable. */
const tryListen = (port, host) =>
  new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(null));
    srv.listen({ port, host, exclusive: true }, () => {
      const bound = srv.address().port;
      srv.close(() => resolve(bound));
    });
  });

/** Returns a free port: first free in [startPort, startPort + 50], else an OS-assigned one. */
export async function findFreePort(startPort = 5173, host = HOST) {
  for (let p = startPort; p <= startPort + 50 && p <= 65535; p++) {
    const got = await tryListen(p, host);
    if (got !== null) return got;
  }
  const fallback = await tryListen(0, host);
  if (fallback === null) throw new Error('No free port available');
  return fallback;
}

const ping = (url) =>
  new Promise((res) => {
    http.get(url, (r) => { r.resume(); res(true); }).on('error', () => res(false));
  });

async function main() {
  const port = await findFreePort(5173, HOST);
  const url = `http://${HOST}:${port}`;
  console.log(`[dev] using port ${port}`);

  const children = new Set();
  let shuttingDown = false;
  const killAll = () => {
    for (const c of children) if (c.exitCode === null && !c.killed) c.kill('SIGTERM');
  };
  const shutdown = (code = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    process.exitCode = code;
    killAll();
    setTimeout(() => process.exit(code), 500).unref();
  };
  const run = (cmd, args, env = {}) => {
    const child = spawn(cmd, args, { stdio: 'inherit', env: { ...process.env, ...env } });
    children.add(child);
    child.on('exit', () => children.delete(child));
    return child;
  };

  process.on('SIGINT', () => shutdown(130));
  process.on('SIGTERM', () => shutdown(143));
  process.on('exit', killAll);

  const vite = run('npx', ['vite', '--port', String(port), '--strictPort', '--host', HOST]);
  let viteDead = false;
  vite.on('exit', (code) => {
    viteDead = true;
    if (!shuttingDown) shutdown(code ?? 1); // vite died early: stop everything
  });

  let ready = false;
  for (let i = 0; i < 100 && !viteDead; i++) {
    if (await ping(url)) { ready = true; break; }
    await new Promise((r) => setTimeout(r, 300));
  }
  if (viteDead || shuttingDown) return;
  if (!ready) {
    console.error(`[dev] vite did not respond at ${url}`);
    return shutdown(1);
  }

  const build = run('node', ['scripts/build-electron.mjs']);
  const buildCode = await new Promise((res) => build.on('exit', (c) => res(c)));
  if (shuttingDown) return;
  if (buildCode !== 0) {
    console.error(`[dev] electron build failed (exit ${buildCode})`);
    return shutdown(1);
  }

  const electron = run('npx', ['electron', '.'], { VITE_DEV_SERVER_URL: url });
  electron.on('exit', (code) => shutdown(code ?? 0));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
