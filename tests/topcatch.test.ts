import { describe, expect, it } from 'vitest';
import { currentTopCatch, recordTopCatch, topCatchMessage, topCatchResetAt, topCatchView, topCatchWeekStart } from '../electron/automation/topcatch';
import type { HuntEntry } from '../electron/automation/pokedex';

const HOUR = 3_600_000;
// Quarta, 2026-12-09 15:00 BRT = 18:00 UTC
const WED = Date.UTC(2026, 11, 9, 18);
const SUNDAY_0H_BRT = Date.UTC(2026, 11, 6, 3); // domingo 06/12 00:00 BRT

const hunts: HuntEntry[] = [
  { slug: 'pidgey', name: 'Pidgey', area: 'kanto', level: 1, species: [{ pokeId: 16, name: 'Pidgey', points: 1 }] },
  { slug: 'rattata', name: 'Rattata', area: 'kanto', level: 3, species: [{ pokeId: 19, name: 'Rattata', points: 1 }] },
  { slug: 'vulpix', name: 'Vulpix', area: 'kanto', level: 20, species: [{ pokeId: 37, name: 'Vulpix', points: 1 }] },
  { slug: 'onix', name: 'Onix', area: 'kanto', level: 90, species: [{ pokeId: 95, name: 'Onix', points: 1 }] },
  { slug: 'out-1', name: 'Out', area: 'outland', level: 1, species: [{ pokeId: 2100, name: 'X', points: 1 }] },
];

describe('Top Catch da semana', () => {
  it('semana de domingo 00:00 a sábado 23:59 em Brasília', () => {
    expect(topCatchWeekStart(WED)).toBe(SUNDAY_0H_BRT);
    expect(topCatchWeekStart(SUNDAY_0H_BRT)).toBe(SUNDAY_0H_BRT);
    expect(topCatchWeekStart(SUNDAY_0H_BRT - 1)).toBe(SUNDAY_0H_BRT - 7 * 24 * HOUR); // sábado 23:59:59 BRT
    expect(topCatchResetAt(WED)).toBe(SUNDAY_0H_BRT + 7 * 24 * HOUR);
  });

  it('mesma espécie na semana conta uma vez; na semana nova conta de novo (Pokédex não zera)', () => {
    let s = recordTopCatch(undefined, 16, WED)!;
    expect(s.caught).toEqual([16]);
    expect(recordTopCatch(s, 16, WED + HOUR)).toBeNull();
    s = recordTopCatch(s, 19, WED + HOUR)!;
    expect(s.caught).toEqual([16, 19]);
    const next = recordTopCatch(s, 16, SUNDAY_0H_BRT + 7 * 24 * HOUR + 5)!;
    expect(next.caught).toEqual([16]);
    expect(currentTopCatch(s, SUNDAY_0H_BRT + 7 * 24 * HOUR).caught).toEqual([]);
  });

  it('fila: hunts liberadas, fora da Outland e das arriscadas, das mais baixas primeiro; projeção até a virada', () => {
    const state = { week: SUNDAY_0H_BRT, since: SUNDAY_0H_BRT, caught: [16] };
    const v = topCatchView(state, hunts, 25, WED, { risky: new Set(['rattata']) });
    expect(v).toMatchObject({ caught: 1, remaining: 1, partial: false });
    expect(v.queue.map((q) => q.slug)).toEqual(['vulpix']);
    // 1 captura em 3,6 dias, faltam ~3,4 dias: projeta 1 (limitado ao que existe: 1 + 1)
    expect(v.projected).toBe(1);
    const msg = topCatchMessage(v, WED);
    expect(msg).toMatch(/^1 espécie\(s\) com bola nesta semana; vira em 3 d 9 h\. Faltam 1: Vulpix \(vulpix\)\./);
    const partial = topCatchView({ ...state, since: WED - HOUR }, hunts, 25, WED);
    expect(partial.partial).toBe(true);
    expect(partial.projected).toBeNull(); // menos de 2 h de amostra
    expect(topCatchMessage(partial, WED)).toMatch(/contando desde que o app abriu/);
  });
});
