// A language server just big enough for the adapter's tests, spoken over
// stdio with the adapter's own framing. argv[2] picks a behaviour:
//   ok      every line containing ERROR is a diagnostic; hover names the
//           word under the cursor; definition is the word's first occurrence
//   silent  never publishes diagnostics
//   stall   never answers hover or definition
//   crash   exits before answering initialize
import { createRpc } from "../internal/rpc.ts";

const mode = process.argv[2] ?? "ok";
if (mode === "crash") process.exit(1);

const rpc = createRpc(Bun.stdin.stream(), Bun.stdout.writer());
const documents = new Map<string, string>();

interface Params {
  textDocument: { uri: string; version?: number; text?: string };
  position?: { line: number; character: number };
}

function wordAt(text: string, line: number, character: number): string {
  const row = text.split("\n")[line] ?? "";
  const before = /\w*$/u.exec(row.slice(0, character))?.[0] ?? "";
  const after = /^\w*/u.exec(row.slice(character))?.[0] ?? "";
  return before + after;
}

rpc.onRequest("initialize", () => ({
  capabilities: {
    textDocumentSync: 1,
    hoverProvider: true,
    definitionProvider: true,
  },
}));
rpc.onRequest("shutdown", () => null);
rpc.onNotification("exit", () => process.exit(0));

rpc.onNotification("textDocument/didOpen", (raw) => {
  const { uri, version, text = "" } = (raw as Params).textDocument;
  documents.set(uri, text);
  if (mode === "silent") return;
  const diagnostics = text.split("\n").flatMap((row, line) => {
    const character = row.indexOf("ERROR");
    if (character < 0) return [];
    const at = { line, character };
    return [
      { range: { start: at, end: at }, severity: 1, message: "found ERROR" },
    ];
  });
  setTimeout(() => {
    rpc.notify("textDocument/publishDiagnostics", {
      uri,
      version,
      diagnostics,
    });
  }, 10);
});
rpc.onNotification("textDocument/didClose", (raw) => {
  documents.delete((raw as Params).textDocument.uri);
});

const never = new Promise<never>(() => {
  // Never settles: the stall mode's whole point.
});

rpc.onRequest("textDocument/hover", (raw) => {
  if (mode === "stall") return never;
  const { textDocument, position = { line: 0, character: 0 } } = raw as Params;
  const word = wordAt(
    documents.get(textDocument.uri) ?? "",
    position.line,
    position.character,
  );
  return word === ""
    ? null
    : { contents: { kind: "markdown", value: `word ${word}` } };
});

rpc.onRequest("textDocument/definition", (raw) => {
  if (mode === "stall") return never;
  const { textDocument, position = { line: 0, character: 0 } } = raw as Params;
  const text = documents.get(textDocument.uri) ?? "";
  const word = wordAt(text, position.line, position.character);
  const line = text.split("\n").findIndex((row) => row.includes(word));
  if (word === "" || line < 0) return [];
  const character = (text.split("\n")[line] ?? "").indexOf(word);
  const at = { line, character };
  return [{ uri: textDocument.uri, range: { start: at, end: at } }];
});
