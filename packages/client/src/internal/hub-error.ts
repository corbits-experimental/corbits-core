import {
  failureOf,
  type Failure,
  type Problem,
} from "@corbits-experimental/core-protocol";

// A refusal from the hub: its status, its `error`, and as the message the
// `detail` in the words `@corbits-experimental/core-local` throws for the same mistake.
// `failure` is the Failure a `LocalError` carries for it, so one catch reads
// `failure.code` on either node. Never the token.
export class HubError extends Error {
  readonly failure: Failure;
  constructor(
    readonly status: number,
    readonly error: string,
    readonly detail?: string,
  ) {
    const failure = failureOf(status, {
      error,
      ...(detail === undefined ? {} : { detail }),
    });
    super(failure.message);
    this.failure = failure;
  }
}

// A body that is not a problem (a proxy's error page) keeps only the status.
export async function refusal(response: Response): Promise<HubError> {
  const text = await response.text();
  try {
    const body = JSON.parse(text) as Problem;
    return new HubError(response.status, body.error, body.detail);
  } catch {
    return new HubError(response.status, response.statusText);
  }
}
