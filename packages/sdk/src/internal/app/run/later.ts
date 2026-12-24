const MOST_MS = 15_000;

/** Looks again and again, and less and less often, until `look` says that it is done. A program with nothing else to do may end. */
export function later(look: () => Promise<boolean>, wait = 20): void {
  const again = async (): Promise<void> => {
    if (!(await look())) later(look, Math.min(wait * 2, MOST_MS));
  };
  setTimeout(() => void again(), wait).unref();
}
