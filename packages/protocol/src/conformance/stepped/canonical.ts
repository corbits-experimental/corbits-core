import { DeleteShapeError } from "../../internal/blobs/deleting.ts";
import { BlobSizeError, readAll } from "../../internal/blobs/stored.ts";
import { RunClosedError } from "../../internal/ports/run-closed.ts";
import { RUN_CLOSED } from "../../internal/transport/call.ts";
import { encode } from "./bytes.ts";
import type { Json, Outcome } from "./row.ts";

// How an in-process port's answers and refusals are written as a
// conversation reads them: the idioms the description leaves
// to the language, mapped one way. An absent value is null, a key holding
// undefined is no key, bytes are `{ "base64" }` (a stream read whole).

const isStream = (value: unknown): value is ReadableStream<Uint8Array> =>
  value instanceof ReadableStream;

export async function canonical(value: unknown): Promise<Json> {
  if (value === undefined || value === null) return null;
  if (value instanceof Uint8Array) return encode(value);
  if (isStream(value)) return encode(await readAll(value));
  if (Array.isArray(value)) {
    return Promise.all(value.map((item: unknown) => canonical(item)));
  }
  if (typeof value !== "object") return value as Json;
  const entries = await Promise.all(
    Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .map(async ([key, item]): Promise<[string, Json]> => [
        key,
        await canonical(item),
      ]),
  );
  return Object.fromEntries(entries);
}

// The codes a rejection may stand for. A thrown `AbortError` is `aborted`,
// the blob size errors theirs, a `DeleteShapeError` or `RunClosedError`
// its failure's code; a `RemoteError` by its status, where 400 is
// `invalid-request` or `blob-size`, which the binding does not tell apart,
// and 409 `run closed` is `run-closed`; any other `Error` is
// `invalid-request`. A rejection with no `Error` matches no code.
export function refusalOf(error: unknown): string[] {
  if (!(error instanceof Error)) return ["not-an-error"];
  if (error.name === "AbortError") return ["aborted"];
  if (error instanceof BlobSizeError) return ["blob-size"];
  if (error.name === "BlobTooLargeError") return ["too-large"];
  if (error instanceof DeleteShapeError || error instanceof RunClosedError) {
    return [error.failure.code ?? "invalid-request"];
  }
  if (error.name === "RemoteError" && "status" in error) {
    const { problem } = error as { problem?: { error?: string } };
    return codesOfStatus(Number(error.status), problem?.error);
  }
  return ["invalid-request"];
}

// The codes the HTTP status of a refusal may stand for, given the problem its
// body names.
function codesOfStatus(status: number, problem: string | undefined): string[] {
  if (status === 400) return ["invalid-request", "blob-size"];
  if (status === 413) return ["too-large"];
  if (status === 499) return ["aborted"];
  if (status === 409 && problem === RUN_CLOSED) return ["run-closed"];
  return [`status-${String(status)}`];
}

// What a call came to: its answer, or the codes its refusal may stand for.
export async function outcomeOf(
  running: () => Promise<unknown>,
  codesOf: (error: unknown) => string[] = refusalOf,
): Promise<Outcome> {
  try {
    return { answer: await canonical(await running()) };
  } catch (error) {
    return { refused: codesOf(error) };
  }
}
