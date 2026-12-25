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

type Sent = Omit<RequestInit, "headers"> & {
  readonly headers?: Record<string, string>;
};

export function byteRoutes(
  options: TransportOptions & { readonly token: string },
): ByteRoutes {
  const { base, fetch: send } = createClientTransportHttp(options);
  const authorization = `Bearer ${checkedToken(options.token)}`;
  const answered = async (
    path: string,
    { headers, ...init }: Sent,
    signal?: AbortSignal,
  ): Promise<Response> => {
    const response = await send(`${base}${path}`, {
      ...init,
      headers: { authorization, ...headers },
      ...(signal ? { signal } : {}),
    });
    if (!response.ok) throw await refusal(response);
    return response;
  };
  return {
    put: (runId) => async (source, mediaType, signal) => {
      const size = sizeOf(source);
      // The size before the bytes when it is known, so a hub refuses a blob
      // too large before it reads any; a stream goes chunked, and the hub
      // counts it.
      const length =
        size === undefined ? {} : { "content-length": String(size) };
      const put: Sent = {
        method: "PUT",
        headers: { "content-type": mediaType, ...length },
        body: source,
        duplex: "half",
      };
      const response = await answered(`${run(runId)}/blobs`, put, signal);
      return (await response.json()) as BlobDescriptor;
    },
    reader: (runId) => ({
      open: async ({ blob }, range, signal) => {
        const { offset, length } = range ?? {};
        const path = `${run(runId)}/blobs/${encodeURIComponent(blob)}${search({ offset, length })}`;
        const response = await answered(path, {}, signal);
        return response.body ?? new Blob([]).stream();
      },
    }),
  };
}
