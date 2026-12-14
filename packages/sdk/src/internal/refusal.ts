// A refusal the SDK throws: its English message, and beside it a stable
// `code` that a row in any language can match (a row never matches text).
// `more` is what else a row may match, as data: never the message.
export type Refusal = Error & { readonly code: string };

export function refusal(
  message: string,
  code: string,
  more: { readonly cause?: unknown; readonly [key: string]: unknown } = {},
): Refusal {
  const { cause, ...rest } = more;
  const error =
    cause === undefined ? new Error(message) : new Error(message, { cause });
  return Object.assign(error, rest, { code });
}
