import {
  checkedToken,
  createClientTransportHttp,
  sizeOf,
  type BlobDescriptor,
  type BytesReader,
  type PutBytes,
  type TransportOptions,
} from "@corbits-experimental/core-protocol";
import { refusal } from "./hub-error.ts";
import { run, search } from "./paths.ts";

// What a client puts a run's bytes with, and reads them with, raw: `PUT
// /runs/:id/blobs` and `GET /runs/:id/blobs/:blob`.
export interface ByteRoutes {
  readonly put: (runId: string) => PutBytes;
  readonly reader: (runId: string) => BytesReader;
}

export function byteRoutes(
  options: TransportOptions & { readonly token: string },
): ByteRoutes {
  const { base, fetch: send } = createClientTransportHttp(options);
  const authorization = `Bearer ${checkedToken(options.token)}`;
  return {
    put: (runId) => async (source, mediaType, signal) => {
      const size = sizeOf(source);
      // The size before the bytes when it is known, so a hub refuses a blob
      // too large before it reads any; a stream goes chunked, and the hub
      // counts it.
      const length =
        size === undefined ? {} : { "content-length": String(size) };
      const init = {
        method: "PUT",
        headers: { authorization, "content-type": mediaType, ...length },
        body: source,
        duplex: "half",
        ...(signal ? { signal } : {}),
      };
      const url = `${base}${run(runId)}/blobs`;
      const response = await send(url, init as RequestInit);
      if (!response.ok) throw await refusal(response);
      return (await response.json()) as BlobDescriptor;
    },
    reader: (runId) => ({
      open: async ({ blob }, range, signal) => {
        const { offset, length } = range ?? {};
        const path = `${run(runId)}/blobs/${encodeURIComponent(blob)}${search({ offset, length })}`;
        const response = await send(`${base}${path}`, {
          headers: { authorization },
          ...(signal ? { signal } : {}),
        });
        if (!response.ok) throw await refusal(response);
        return response.body ?? new Blob([]).stream();
      },
    }),
  };
}
