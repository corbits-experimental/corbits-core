import { use, useId } from "react";
import { useIsClient, useTheme } from "@/lib/theme";

// remarkMdxMermaid turns every ```mermaid fence into <Mermaid chart="..." />.
export function Mermaid({ chart }: { chart: string }): React.ReactNode {
  if (!useIsClient()) return null;
  return <MermaidContent chart={chart} />;
}

const cache = new Map<string, Promise<unknown>>();

function cached<T>(key: string, create: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit) return hit as Promise<T>;
  const promise = create();
  cache.set(key, promise);
  return promise;
}

function MermaidContent({ chart }: { chart: string }): React.ReactNode {
  const id = useId();
  const theme = useTheme();
  const { default: mermaid } = use(cached("mermaid", () => import("mermaid")));
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    fontFamily: "inherit",
    themeCSS: "margin: 1.5rem auto 0;",
    theme: theme === "dark" ? "dark" : "default",
  });
  const { svg } = use(
    cached(`${theme}:${chart}`, () =>
      mermaid.render(id.replaceAll(":", ""), chart.replaceAll("\\n", "\n")),
    ),
  );
  // mermaid sanitises its own output under securityLevel "strict".
  return (
    <div className="rfc-mermaid" dangerouslySetInnerHTML={{ __html: svg }} />
  );
}
