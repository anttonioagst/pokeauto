import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

const [method, accountId, slug] = process.argv.slice(2);
const directory = process.env.POKEAUTO_AGENT_DIR;
if (!directory || !method) {
  console.error('Usage: POKEAUTO_AGENT_DIR=<path> node scripts/agent.mjs <accounts.list|account.read|route.manual|hunt.select> [accountId] [slug]');
  process.exit(2);
}

const socketPath = path.join(directory, 'pokeauto.sock');
try {
  const parent = fs.lstatSync(directory);
  const socket = fs.lstatSync(socketPath);
  if (!parent.isDirectory() || parent.uid !== process.getuid?.() || (parent.mode & 0o077) !== 0
    || !socket.isSocket() || socket.uid !== parent.uid) throw new Error('Unsafe agent control endpoint');
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
const connection = net.createConnection(socketPath);
connection.setEncoding('utf8');
connection.setTimeout(5000, () => connection.destroy(new Error('PokeAuto agent control timed out')));
connection.on('connect', () => connection.write(JSON.stringify({ method, accountId, slug }) + '\n'));
let response = '';
connection.on('data', chunk => { response += chunk; });
connection.on('end', () => {
  try {
    const result = JSON.parse(response);
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) process.exitCode = 1;
  } catch {
    console.error('Invalid response from PokeAuto');
    process.exitCode = 1;
  }
});
connection.on('error', error => {
  console.error(error.message);
  process.exitCode = 1;
});
