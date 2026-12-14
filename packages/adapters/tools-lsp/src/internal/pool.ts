import { startServer, type LanguageServer } from "./server.ts";

export interface Pool {
  // undefined when no server is configured for the language.
  serverFor(language: string): Promise<LanguageServer> | undefined;
  dispose(): Promise<void>;
}

// Servers start on first use and restart on the next use after one exits or
// fails to start, so one crash does not disable a language for the run.
export function createPool(
  servers: Readonly<Record<string, { command: readonly string[] }>>,
  root: string,
  timeoutMs: number,
): Pool {
  const running = new Map<string, Promise<LanguageServer>>();
  return {
    serverFor(language) {
      const existing = running.get(language);
      if (existing !== undefined) return existing;
      const config = servers[language];
      if (config === undefined) return;
      const started = startServer(config.command, root, timeoutMs);
      running.set(language, started);
      const forget = (): void => {
        if (running.get(language) === started) running.delete(language);
      };
      started.then((server) => server.exited.then(forget), forget);
      return started;
    },
    async dispose() {
      const pending = [...running.values()];
      running.clear();
      await Promise.all(
        pending.map(async (started) => {
          const server = await started.catch(() => null);
          await server?.shutdown();
        }),
      );
    },
  };
}
