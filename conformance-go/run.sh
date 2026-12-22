#!/bin/sh
# Runs the Go row runner over the corpus's pure and adapter rows twice:
# against the reference's testee, which asks the adapters' testee for the
# adapter rows (every row), and the reference executor's testee for the
# scenarios, then on its own Go subjects alone (the rest skipped, never
# passed); then plays the stepped rows on the reference's conversation
# testee, the rows of port hub over HTTP from Go itself against the
# TypeScript hub its control channel opens. Skips, and succeeds, where Go
# is absent.
# Usage: bun run conformance:go (from the repository root)
set -e
if ! command -v go >/dev/null 2>&1; then
  echo "conformance:go: skipped, go is not installed"
  exit 0
fi
cd "$(dirname "$0")"
export GOTOOLCHAIN=local GOPROXY=off GOFLAGS=-mod=mod
corpus=../packages/protocol/src/conformance
# Each run prints its summary, or its whole report when a row fails.
for how in "--testee" "--builtin"; do
  if [ "$how" = "--testee" ]; then
    set -- --testee "bun ../packages/protocol/scripts/rows-testee.ts --also 'bun ../tests/adapters/src/testee.ts' --also 'bun ../packages/sdk/scripts/rows-testee.ts' --also 'bun ../examples/16-two-parties/01-a-party-request.testee.ts' --also 'bun ../tests/executor/src/scenario-testee.ts'" \
      --executor "bun ../tests/executor/src/scenario-testee.ts"
  else
    set -- --builtin
  fi
  report=$(go run . --corpus "$corpus" "$@") || {
    echo "$report"
    exit 1
  }
  echo "$report" | tail -n 1
done
report=$(go run . --corpus "$corpus" --stepped "bun ../tests/e2e/src/conversation-testee.ts" \
  --hub "bun ../tests/hub/src/conversations/control.ts") || {
  echo "$report"
  exit 1
}
echo "$report" | tail -n 1
