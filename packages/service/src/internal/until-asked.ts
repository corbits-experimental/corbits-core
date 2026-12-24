export interface Asked {
  /** SIGTERM and SIGINT close it, unless `false`. It does not end the process: a program that has more to do listens for them itself, and gives `false` where it closes this too. */
  readonly signals?: boolean;
}

/** Closes once, when the process is asked to end or when it is disposed; `dispose` closes and stops listening. */
export function untilAsked(
  { signals = true }: Asked,
  close: () => Promise<void>,
): {
  readonly dispose: () => Promise<void>;
} {
  let closing: Promise<void> | undefined;
  const once = (): Promise<void> => (closing ??= close());
  const asked = (): void => void once();
  if (signals) {
    process.once("SIGTERM", asked);
    process.once("SIGINT", asked);
  }
  return {
    dispose: async () => {
      process.off("SIGTERM", asked);
      process.off("SIGINT", asked);
      await once();
    },
  };
}
