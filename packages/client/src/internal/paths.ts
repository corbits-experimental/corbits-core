import type { Labels } from "@corbits-experimental/core-protocol";

// The paths and query strings of the hub's operator routes.

interface Query {
  readonly [key: string]: Labels | boolean | number | string | undefined;
  readonly labels?: Labels | undefined;
}

// `?key=value&label.<name>=value`, nothing for an empty query.
export function search({ labels, ...query }: Query): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value as string));
  }
  for (const [name, value] of Object.entries(labels ?? {})) {
    params.set(`label.${name}`, value);
  }
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

export const run = (runId: string): string =>
  `/runs/${encodeURIComponent(runId)}`;
