import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const MAX_REQUEST_BYTES = 4096;

export function privateControlDirectory(directory: string): string {
  const resolved = path.resolve(directory);
  const info = fs.lstatSync(resolved);
  if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0) {
    throw new Error('Agent control requires an owner-only directory (0700).');
  }
  return resolved;
}

/** One newline-delimited JSON request per connection. No network listener. */
export function startAgentControl(directory: string, dispatch: (request: unknown) => unknown) {
  const socketPath = path.join(privateControlDirectory(directory), 'pokeauto.sock');
  const connections = new Set<net.Socket>();
  let listening = false;
  const server = net.createServer(connection => {
    if (connections.size >= 16) {
      connection.destroy();
      return;
    }
    connections.add(connection);
    connection.on('close', () => connections.delete(connection));
    connection.on('error', () => connection.destroy());
    connection.setTimeout(3000, () => connection.destroy());
    let pending = Buffer.alloc(0);
    connection.on('data', (chunk: Buffer) => {
      if (pending.length + chunk.length > MAX_REQUEST_BYTES) {
        connection.end('{"ok":false,"error":"request-too-large"}\n');
        connection.pause();
        return;
      }
      pending = Buffer.concat([pending, chunk]);
      const end = pending.indexOf(10);
      if (end === -1) return;
      connection.pause();
      try {
        const request: unknown = JSON.parse(pending.toString('utf8', 0, end));
        connection.end(JSON.stringify(dispatch(request)) + '\n');
      } catch {
        connection.end('{"ok":false,"error":"invalid-request"}\n');
      }
    });
  });
  server.once('listening', () => { listening = true; });
  server.on('error', error => console.error('Agent control unavailable:', error.message));
  server.listen(socketPath);
  return () => {
    for (const connection of connections) connection.destroy();
    if (listening) server.close();
  };
}
