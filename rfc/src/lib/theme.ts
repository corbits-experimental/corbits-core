import { useSyncExternalStore } from "react";

export type Theme = "light" | "dark";

const noop = (): void => {};

// False on the server and during hydration, so client-only renderers
// (mermaid, React Flow) never produce markup that differs from the SSR pass.
export function useIsClient(): boolean {
  return useSyncExternalStore(
    () => noop,
    () => true,
    () => false,
  );
}

function subscribe(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributeFilter: ["class"] });
  return () => {
    observer.disconnect();
  };
}

// Fumadocs toggles the `dark` class on <html>.
export function useTheme(): Theme {
  return useSyncExternalStore(
    subscribe,
    () =>
      document.documentElement.classList.contains("dark") ? "dark" : "light",
    () => "light",
  );
}
