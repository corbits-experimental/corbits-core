import { afterAll, test } from "bun:test";
import postgres from "postgres";
import type { Clock } from "@corbits-experimental/core-protocol";
import {
  inboxCases,
  inboxClockCases,
  inboxNodeCases,
  inboxSharedCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createInboxPostgres } from "./index.ts";

const connect = (url: string): postgres.Sql =>
  postgres(url, { onnotice: () => {} });

const url = process.env["PG_TEST_URL"];

if (url === undefined) {
  test.skip("inbox-postgres: set PG_TEST_URL to run these tests", () => {});
} else {
  const sql = connect(url);
  afterAll(() => sql.end());

  // A second handle is a second client, ended with the case.
  conformance(
    "inbox-postgres",
    () => {
      const clients: postgres.Sql[] = [];
      return Promise.resolve({
        port: createInboxPostgres({ sql }),
        another: () => {
          const other = connect(url);
          clients.push(other);
          return Promise.resolve(createInboxPostgres({ sql: other }));
        },
        dispose: async () => {
          await Promise.all(clients.map((other) => other.end()));
        },
      });
    },
    [...inboxCases, ...inboxNodeCases, ...inboxSharedCases],
  );

  // When a delayed input falls due, by the clock the inbox is given.
  conformance(
    "inbox-postgres at a clock",
    () =>
      Promise.resolve({
        port: (clock: Clock) => createInboxPostgres({ sql, clock }),
      }),
    inboxClockCases,
  );
}
