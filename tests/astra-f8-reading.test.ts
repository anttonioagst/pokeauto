import fs from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { readActivity } from '../electron/activity-log';
import { buildAccountInsights, emptyTally } from '../electron/insights';
import { Coverage, ReadingStatus } from '../src/components/AppStates';
import { currentInsights } from '../src/lib/insights';

it('distinguishes missing and malformed logs from an empty history', async () => {
  await expect(readActivity('tests/astra-f8-absent.ndjson')).resolves.toEqual([]);
  await expect(readActivity('tests')).rejects.toThrow('histórico');
  let content = 'bad';
  const close = vi.fn(async () => {});
  const open = vi.spyOn(fs.promises, 'open').mockResolvedValue({
    stat: async () => ({ size: content.length }),
    read: async (buf: Buffer) => ({ bytesRead: buf.write(content) }),
    close,
  } as unknown as fs.promises.FileHandle);
  try {
    await expect(readActivity('mock')).rejects.toThrow('histórico');
    content = '';
    await expect(readActivity('mock')).resolves.toEqual([]);
    content = '{"ts":1,"type":"alert"}\n'.repeat(900);
    expect(await readActivity('mock', 2)).toHaveLength(800);
    expect(close).toHaveBeenCalledTimes(3);
  } finally { open.mockRestore(); }
});

it('renders loading, retry and last successful time independently', () => {
  const render = (failed: boolean, at: number | null) => renderToStaticMarkup(createElement(ReadingStatus, {
    label: 'o histórico', reading: { failed, at, retry: vi.fn() },
  }));
  expect(render(false, null)).toContain('Carregando');
  expect(render(true, null)).toContain('Repetir');
  expect(render(true, 1)).toContain('Última leitura');
  expect(render(false, 1)).toBe('');
});

it('gates missing and stale daily totals and discloses observation start', () => {
  const now = new Date(2026, 10, 1, 16, 32).getTime();
  const a = buildAccountInsights('a', null, new Map(), 0, emptyTally(now));
  const view = { accounts: { a }, assetBase: '' };
  expect(currentInsights(view, [a], now)).toBe(view);
  expect(currentInsights(view, [a, { id: 'b' }], now)).toBeNull();
  expect(currentInsights(view, [a], now + 86400000)).toBeNull();
  expect(renderToStaticMarkup(createElement(Coverage, { accounts: [{ id: 'a', label: 'A' }], view }))).toContain('desde 16:32');
});
