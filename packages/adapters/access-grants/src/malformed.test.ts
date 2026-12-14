import { expect, test } from "bun:test";
import { createAccessGrants } from "./index.ts";

const malformed: [string, Record<string, unknown>][] = [
  [
    "a `time_window` condition without a timezone throws at construction of access-grants [adapter.access.grants.malformed-condition]",
    { time_window: { after: "09:00", before: "17:00" } },
  ],
  [
    "a `time_window` condition with an unknown timezone throws at construction of access-grants [adapter.access.grants.malformed-condition]",
    {
      time_window: {
        after: "09:00",
        before: "17:00",
        timezone: "Mars/Olympus",
      },
    },
  ],
  [
    "a `time_window` condition with a time that is not `HH:MM` throws at construction of access-grants [adapter.access.grants.malformed-condition]",
    { time_window: { after: "9am", before: "17:00", timezone: "UTC" } },
  ],
  [
    "a zero-length `time_window` condition throws at construction of access-grants [adapter.access.grants.malformed-condition]",
    { time_window: { after: "09:00", before: "09:00", timezone: "UTC" } },
  ],
  [
    "a condition whose value is not a scalar throws at construction of access-grants [adapter.access.grants.malformed-condition]",
    { tool: { nested: true } },
  ],
];

test.each(malformed)("%s", (_name, conditions) => {
  expect(() =>
    createAccessGrants({
      rules: [
        {
          id: "a",
          resource: "*",
          action: "*",
          decision: "allow",
          conditions,
        },
      ],
    }),
  ).toThrow();
});

test("access-grants throws at construction on a pattern that is no access word pattern [adapter.access.rule.bad-pattern]", () => {
  expect(() =>
    createAccessGrants({
      rules: [
        {
          id: "a",
          agent: "agent:plugin/*/review",
          resource: "*",
          action: "*",
          decision: "allow",
        },
      ],
    }),
  ).toThrow(
    'access-grants: rule 0 agent: "agent:plugin/*/review" is not a word pattern: only the last segment may be *',
  );
});
