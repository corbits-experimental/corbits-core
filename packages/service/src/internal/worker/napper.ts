// Parks the claim loop until a backoff passes, a run finishes, or the
// worker stops, whichever comes first.
export class Napper {
  private wake: (() => void) | undefined;

  constructor(private readonly stopping: AbortSignal) {
    stopping.addEventListener("abort", () => this.poke());
  }

  poke(): void {
    this.wake?.();
  }

  // `Infinity` parks it until a poke. The stop pokes once, so nothing is
  // waited for after it.
  nap(ms: number): Promise<void> {
    if (this.stopping.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const timer =
        ms === Infinity ? undefined : setTimeout(() => this.poke(), ms);
      this.wake = (): void => {
        clearTimeout(timer);
        this.wake = undefined;
        resolve();
      };
    });
  }
}
