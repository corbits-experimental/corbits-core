// Why a workflow is refused before any run, as a code beside the message
// (rule sdk.stored.refused-code): the message is this SDK's own wording, the
// code is what a stored workflow's rows match in any language.
export type RefusalCode =
  | "not-a-workflow"
  | "field"
  | "unheld"
  | "modules"
  | "kind"
  | "id"
  | "names"
  | "handlers"
  | "cycle"
  | "input"
  | "count"
  | "tool"
  | "placement"
  | "racers"
  | "winner"
  | "path"
  | "error-read"
  | "never-runs"
  | "output-absent"
  | "shape"
  | "address";

// An Error whose `code` says which refusal it is.
export type Refusal = Error & { readonly code: RefusalCode };

export function refusal(
  message: string,
  code: RefusalCode,
  cause?: unknown,
): Refusal {
  const error = new Error(
    message,
    cause === undefined ? undefined : { cause },
  ) as Error & { code: RefusalCode };
  error.code = code;
  return error;
}

// The code `error` carries, if it is a refusal.
export function codeOf(error: unknown): RefusalCode | undefined {
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === "string" ? (code as RefusalCode) : undefined;
}

// `error` said of `where`: its message after `where`, its code kept, or
// `code` when it carries none.
export function within(
  where: string,
  error: unknown,
  code: RefusalCode,
): Refusal {
  const why = (error as Error).message;
  return refusal(`${where}: ${why}`, codeOf(error) ?? code, error);
}

// Refused as `code` unless `ok`, the problem said of `where`.
export function refuse(
  where: string,
  ok: boolean,
  problem: string,
  code: RefusalCode,
): void {
  if (!ok) throw refusal(`${where}: ${problem}`, code);
}
