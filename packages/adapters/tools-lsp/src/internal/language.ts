import { extname } from "node:path";

// LSP language identifiers and their extensions; a `servers` key names one.
const EXTENSIONS: Record<string, string> = {
  typescript: ".ts .mts .cts",
  typescriptreact: ".tsx",
  javascript: ".js .mjs .cjs",
  javascriptreact: ".jsx",
  json: ".json",
  css: ".css",
  html: ".html",
  markdown: ".md",
  yaml: ".yaml .yml",
  python: ".py",
  ruby: ".rb",
  go: ".go",
  rust: ".rs",
  java: ".java",
  c: ".c .h",
  cpp: ".cpp .hpp .cc",
  csharp: ".cs",
  shellscript: ".sh .bash",
};

const BY_EXTENSION = new Map(
  Object.entries(EXTENSIONS).flatMap(([language, extensions]) =>
    extensions.split(" ").map((extension) => [extension, language] as const),
  ),
);

export function languageOf(path: string): string {
  return BY_EXTENSION.get(extname(path)) ?? "plaintext";
}
