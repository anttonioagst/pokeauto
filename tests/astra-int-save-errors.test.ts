import { expect, it, vi } from 'vitest';
import { saveAlertConfig } from '../src/components/SettingsView';

it('warns when toggling an alert kind fails to save', async () => {
  const notify = vi.fn();
  const ok = await saveAlertConfig({ kinds: { stalled: false } as never }, 'Não deu para desligar o alerta “Conta parada”',
    { save: () => Promise.reject(new Error('disk full')), notify });
  expect(ok).toBe(false);
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: 'Não deu para desligar o alerta “Conta parada”', tone: 'danger' }));
});

it('stays quiet when the alert config saves', async () => {
  const notify = vi.fn();
  expect(await saveAlertConfig({ enabled: true }, 'x', { save: () => Promise.resolve(), notify })).toBe(true);
  expect(notify).not.toHaveBeenCalled();
});
