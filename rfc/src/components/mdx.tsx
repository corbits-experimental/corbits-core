import { Accordion, Accordions } from "fumadocs-ui/components/accordion";
import { Step, Steps } from "fumadocs-ui/components/steps";
import defaultMdxComponents from "fumadocs-ui/mdx";
import type { MDXComponents } from "mdx/types";
import { Flow } from "./flow";
import { LogDiagram } from "./log-diagram";
import { Mermaid } from "./mermaid";

const rfcComponents = {
  ...defaultMdxComponents,
  Mermaid,
  Flow,
  LogDiagram,
  Accordion,
  Accordions,
  Step,
  Steps,
};

// Every MDX page gets these without importing them.
export function getMDXComponents(components?: MDXComponents): MDXComponents {
  return { ...rfcComponents, ...components };
}

export const useMDXComponents = getMDXComponents;

declare global {
  type MDXProvidedComponents = typeof rfcComponents;
}
