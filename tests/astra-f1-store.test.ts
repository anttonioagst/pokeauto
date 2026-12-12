import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { describeError } from '../electron/crash-log';
import { alertText } from '../electron/alerts/discord';
import { publicConfig, SecretUnavailable, sessionCodec, Store } from '../electron/store';
import type { AccountRecord } from '../shared/types';

let dir: string;
let file: string;
const record = { id: 'one', label: 'One' } as AccountRecord;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astra-f1-'));
  file = path.join(dir, 'accounts.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it('blocks session writes without a codec or after a key failure', () => {
  expect(() => new Store(dir).saveAccounts([{ ...record, token: 'synthetic' }])).toThrow(SecretUnavailable);
  expect(fs.existsSync(file)).toBe(false);
  const data = JSON.stringify([{ ...record, token: 'enc:opaque' }]);
  fs.writeFileSync(file, data);
  for (const store of [new Store(dir), new Store(dir, { encrypt: () => 'enc:new', decrypt: () => { throw Error(); } })]) {
    expect(() => store.loadAccounts()).toThrow(SecretUnavailable);
    expect(() => store.saveAccounts([])).toThrow(SecretUnavailable);
    expect(fs.readFileSync(file, 'utf8')).toBe(data);
  }
});

it.each(['{}', '[null]', '[{"id":"bad"}]', 'missing'])('restores only a validated backup after %s', bad => {
  const store = new Store(dir);
  if (bad !== 'missing') fs.writeFileSync(file, bad);
  fs.writeFileSync(file + '.bak', JSON.stringify([record]));
  expect(store.loadAccounts()[0]).toMatchObject({ id: record.id, mode: 'visual', autopilot: { mode: 'manual', autoRestock: { enabled: false } } });
  store.saveAccounts([]);
  expect(JSON.parse(fs.readFileSync(file + '.bak', 'utf8'))).toEqual([record]);
});

it('refuses destructive saves after schema and IO failures', () => {
  const store = new Store(dir);
  fs.writeFileSync(file, '[null]');
  fs.writeFileSync(file + '.bak', '{}');
  expect(() => store.loadAccounts()).toThrow();
  expect(() => store.saveAccounts([])).toThrow();
  expect(fs.readFileSync(file + '.bak', 'utf8')).toBe('{}');
  fs.renameSync(file, file + '.bad');
  fs.mkdirSync(file);
  expect(() => store.loadAccounts()).toThrow();
  expect(() => store.saveAccounts([])).toThrow();
});

it('keeps failed deletions retryable and purges both recoverable backups on success', async () => {
  const store = new Store(dir);
  const other = { ...record, id: 'other' };
  store.saveAccounts([record, other]);
  store.saveAccounts([other]);
  store.saveArchivedAccounts([{ ...record, archivedAt: 1 }, { ...other, id: 'third', archivedAt: 2 }]);
  await expect(store.purgeArchived(record.id, async () => { throw Error('busy'); })).rejects.toThrow();
  expect(store.loadArchivedAccounts(true)[0].id).toBe(record.id);
  await store.purgeArchived(record.id, async () => {});
  for (const name of ['accounts.json', 'accounts-archived.json']) {
    fs.writeFileSync(path.join(dir, name), 'null');
  }
  expect(store.loadAccounts().map(a => a.id)).toEqual(['other']);
  expect(store.loadArchivedAccounts(true).map(a => a.id)).toEqual(['third']);
});

it('migrates a webhook, masks snapshots and removes it from recovery files', () => {
  const url = 'https://discord.com/api/webhooks/123/synthetic';
  const config = path.join(dir, 'config.json');
  const store = new Store(dir, { encrypt: () => 'enc:opaque', decrypt: () => url });
  fs.writeFileSync(config, JSON.stringify({ discord: { webhookUrl: url } }));
  const saved = store.loadConfig();
  expect(store.loadConfig().discord.webhookUrl).toBe(url);
  expect(publicConfig(saved).discord).toMatchObject({ webhookConfigured: true, webhookUrl: '' });
  expect(JSON.stringify(publicConfig(saved))).not.toContain('synthetic');
  for (const f of [config, config + '.bak']) expect(fs.readFileSync(f, 'utf8')).not.toContain('synthetic');
  store.saveConfig({ ...saved, discord: { ...saved.discord, webhookUrl: '' } });
  fs.writeFileSync(config, 'null');
  expect(store.loadConfig().discord.webhookUrl).toBe('');
});

it('omits private messages and scrubs errors and log data', () => {
  const raw = 'https://discord.com/api/webhooks/123/synthetic token=synthetic Bearer synthetic';
  expect(describeError(new Error(raw))).not.toContain('synthetic');
  expect(describeError({ access_token: 'synthetic' })).not.toContain('synthetic');
  expect(alertText('pm', 'synthetic')).not.toContain('synthetic');
  const store = new Store(dir);
  store.logEvent('alert', { kind: 'pm', message: 'synthetic' });
  store.logEvent('error', { error: raw, nested: { token: 'synthetic' } });
  expect(fs.readFileSync(path.join(dir, 'events.ndjson'), 'utf8')).not.toContain('synthetic');
});

it('rejects unavailable OS encryption before opening the store', () => {
  expect(() => sessionCodec({
    isEncryptionAvailable: () => false,
    getSelectedStorageBackend: () => 'unknown',
    encryptString: () => Buffer.alloc(0),
    decryptString: () => '',
  })).toThrow(SecretUnavailable);
});

it('never copies a legacy plaintext token into a new backup', () => {
  fs.writeFileSync(file, JSON.stringify([{ ...record, token: 'synthetic' }]));
  const store = new Store(dir, { encrypt: () => 'enc:opaque', decrypt: value => value });
  store.saveAccounts(store.loadAccounts());
  for (const f of [file, file + '.bak']) expect(fs.readFileSync(f, 'utf8')).not.toContain('synthetic');
});
