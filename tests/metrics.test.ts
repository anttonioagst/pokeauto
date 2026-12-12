import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { summarizeAppMetrics } from '../electron/metrics';
import { DEFAULT_CONFIG, Store } from '../electron/store';

const pm = (pid: number, type: string, cpu: number, kb: number, name?: string) =>
  ({ pid, type, name, cpu: { percentCPUUsage: cpu, idleWakeupsPerSecond: 0 }, memory: { workingSetSize: kb, peakWorkingSetSize: kb } }) as unknown as Electron.ProcessMetric;

describe('summarizeAppMetrics', () => {
  it('soma CPU/RAM, converte KB para MB e ordena por RAM', () => {
    const r = summarizeAppMetrics([pm(1, 'Browser', 1.5, 102_400), pm(2, 'Tab', 3.25, 307_200, 'game'), pm(3, 'GPU', 0.5, 51_200)], 42);
    expect(r.updatedAt).toBe(42);
    expect(r.processes.map((p) => p.pid)).toEqual([2, 1, 3]);
    expect(r.processes[0]).toMatchObject({ ramMb: 300, name: 'game' });
    expect(r.totalRamMb).toBe(450);
    expect(r.totalCpuPercent).toBe(5.3);
  });
  it('aceita entrada vazia', () => {
    expect(summarizeAppMetrics([], 7)).toEqual({ updatedAt: 7, totalCpuPercent: 0, totalRamMb: 0, processes: [] });
  });
});

describe('Store: retrocompatibilidade', () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pokeauto-'));
  it('config antigo ganha defaults dos campos novos', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ stalledMinutes: 9, lives: { enabled: true } }));
    const c = new Store(dir).loadConfig();
    expect(c.stalledMinutes).toBe(9);
    expect(c.lives.enabled).toBe(true);
    expect(c.onboardingCompleted).toBe(false);
    expect(c.general).toEqual(DEFAULT_CONFIG.general);
    expect(c.performance).toEqual(DEFAULT_CONFIG.performance);
  });
  it('config parcial preserva o que já existe', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ onboardingCompleted: true, performance: { fpsLimit: 60 } }));
    const c = new Store(dir).loadConfig();
    expect(c.onboardingCompleted).toBe(true);
    expect(c.performance).toEqual({ ...DEFAULT_CONFIG.performance, fpsLimit: 60 });
  });
  it('contas antigas ganham extensions default', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'accounts.json'), JSON.stringify([{ id: 'a', label: 'A', mode: 'visual', active: true, createdAt: 1 }, { id: 'b', label: 'B', extensions: { huntBar: true } }]));
    const [a, b] = new Store(dir).loadAccounts();
    expect(a.extensions).toEqual({ huntBar: false, rotomSniper: false });
    expect(b.extensions).toEqual({ huntBar: true, rotomSniper: false });
  });
});
