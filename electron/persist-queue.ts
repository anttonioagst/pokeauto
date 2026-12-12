/**
 * Agrupa gravações: vários pedidos dentro de `delayMs` viram uma só escrita no fim da janela.
 * `flush()` grava na hora o que estiver pendente (sair do app); `now()` grava na hora mesmo sem pendência
 * (token renovado não pode ficar na memória à espera do timer).
 */
export class DebouncedWriter {
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Pedidos recebidos e gravações feitas (para medir o ganho). */
  readonly stats = { requests: 0, writes: 0 };

  constructor(
    private write: () => void,
    private delayMs = 1_000,
    private timers: { set: typeof setTimeout; clear: typeof clearTimeout } = { set: setTimeout, clear: clearTimeout },
  ) {}

  get pending(): boolean { return this.timer !== null; }

  schedule(): void {
    this.stats.requests++;
    if (this.timer) return;
    this.timer = this.timers.set(() => { this.timer = null; this.run(); }, this.delayMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  flush(): void { if (this.timer) this.writeNow(); }

  now(): void {
    this.stats.requests++;
    this.writeNow();
  }

  private writeNow(): void {
    if (this.timer) { this.timers.clear(this.timer); this.timer = null; }
    this.run();
  }

  private run(): void {
    this.stats.writes++;
    this.write();
  }
}
