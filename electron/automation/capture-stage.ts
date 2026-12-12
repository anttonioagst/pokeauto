// Degrau de captura de cada espécie (tetoCaptura), igual ao cliente oficial: shared/teto-captura.mjs
// (montarEstagiosEvolutivos + tetoDeCaptura). A chance de captura numa hunt usa o fator do degrau
// (welcome.captura.porDegrau: 20 → 2,87, 40 → 3,57, 100 → 4,47), então o primeiro estágio de uma linhagem de três
// (Charmander, teto 20) é bem mais fácil de capturar que o último (Charizard, teto 100).
// Fonte: /assets/creatures.json e /assets/creatures-novos.json (catálogo público do jogo, sem login).
// Evoluções ramificadas (shared/evolucoes-ramificadas.mjs, ex.: Eevee): os destinos extras vêm de
// ancestry.ts BRANCH_DESTINATIONS e só valem se a espécie estiver no catálogo.
// Puro: sem Electron, testável em Node.

import { buildEvolutionIndex, setEvolutionIndex } from './ancestry';

export const CAPTURE_CAP_MAX = 100;

/** Escada do teto por tamanho da linhagem (ESCADA_TETO_CAPTURA). */
export const CAPTURE_CAP_LADDER: Record<number, number[]> = {
  1: [100],
  2: [40, 100],
  3: [20, 40, 100],
  4: [20, 40, 70, 100],
};

const PASSES_MAX = 8;

/**
 * pokeId → tetoCaptura (20/40/70/100). Espécie fora do mapa: CAPTURE_CAP_MAX (o pior caso). Também registra o índice
 * de evolução (ancestry.ts) que a nota usa para o piso ancestral: é aqui que o catálogo de espécies chega.
 */
export function captureCaps(...sources: unknown[]): Map<number, number> {
  const index = buildEvolutionIndex(...sources);
  setEvolutionIndex(index);
  const out = new Map<number, number>();
  const forward = index.next;
  const backward = index.prev;
  // Altura pelas arestas: quantos elos antes (estágio) e quantos depois, como o cliente (até 8 passagens).
  const heights = (edges: Map<number, Set<number>>) => {
    const h = new Map<number, number>();
    for (const id of forward.keys()) h.set(id, 0);
    for (let pass = 0; pass < PASSES_MAX; pass++) {
      let changed = false;
      for (const [id, next] of edges) {
        const base = h.get(id) ?? 0;
        for (const v of next) if (base + 1 > (h.get(v) ?? 0)) { h.set(v, base + 1); changed = true; }
      }
      if (!changed) break;
    }
    return h;
  };
  const before = heights(forward);
  const after = heights(backward);
  for (const id of forward.keys()) {
    const stage = before.get(id) ?? 0;
    const links = Math.min(Math.max(stage + (after.get(id) ?? 0) + 1, 1), 4);
    const ladder = CAPTURE_CAP_LADDER[links] ?? CAPTURE_CAP_LADDER[4];
    out.set(id, ladder[Math.min(stage, ladder.length - 1)]);
  }
  return out;
}
