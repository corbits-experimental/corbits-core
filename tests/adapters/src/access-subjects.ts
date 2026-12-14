import {
  createAccessCedar,
  type AccessCedarOptions,
} from "@corbits-experimental/core-adapter-access-cedar";
import {
  createAccessGrants,
  type AccessRule as GrantRule,
} from "@corbits-experimental/core-adapter-access-grants";
import { createAccessOpenfga } from "@corbits-experimental/core-adapter-access-openfga";
import {
  createAccessStatic,
  type AccessRule,
} from "@corbits-experimental/core-adapter-access-static";
import type { Access, PortInput } from "@corbits-experimental/core-protocol";
import {
  context,
  portAnswer,
  replayTranscript,
  type SubjectJudge,
  type TranscriptWiring,
} from "@corbits-experimental/core-protocol/conformance";

type AccessRequest = PortInput<"access", "decide">;

// The access adapters' subjects (adapters/access-*.jsonl): a policy as the
// adapter takes it, a request and the run's principal, decided; an OpenFGA
// adapter's checks as a transcript (providers/openfga/*.jsonl).

interface Asked {
  readonly request: AccessRequest;
  readonly principal?: string;
}

async function decided(access: Access, asked: Asked): Promise<unknown> {
  const { principal } = asked;
  const at = {
    ...context(),
    ...(principal === undefined ? {} : { principal }),
  };
  const signal = new AbortController().signal;
  return portAnswer(await access.decide(asked.request, at, signal));
}

const staticDecision = (given: Asked & { rules: AccessRule[] }) =>
  decided(createAccessStatic({ rules: given.rules }), given);

// `now` is the clock a rule's expiry and time window are read against.
const grantsDecision = (given: Asked & { rules: GrantRule[]; now: string }) =>
  decided(
    createAccessGrants({
      rules: given.rules,
      clock: () => new Date(given.now),
    }),
    given,
  );

const cedarDecision = (given: Asked & { cedar: AccessCedarOptions }) =>
  decided(createAccessCedar(given.cedar), given);

const openfga = (wiring: TranscriptWiring): object =>
  createAccessOpenfga({
    ...(wiring.options as object),
    apiUrl: String(wiring.options["apiUrl"]),
    storeId: String(wiring.options["storeId"]),
    fetch: wiring.fetch,
  });

export const ACCESS_SUBJECTS: Readonly<Record<string, SubjectJudge>> = {
  "access.static": staticDecision,
  "access.grants": grantsDecision,
  "access.cedar": cedarDecision,
  "access.openfga": (given: unknown) => replayTranscript(given, openfga),
};
