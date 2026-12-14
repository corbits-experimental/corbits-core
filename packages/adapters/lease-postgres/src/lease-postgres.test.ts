import { afterAll, test } from "bun:test";
import postgres from "postgres";
import type { Clock } from "@corbits-experimental/core-protocol";
import {
  leaseCases,
  leaseNodeCases,
  leaseClockCases,
  leaseSharedCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createLeasePostgres } from "./index.ts";

const connect = (url: string): postgres.Sql =>
  postgres(url, { onnotice: () => {} });

const url = process.env["PG_TEST_URL"];

if (url === undefined) {
  test.skip("lease-postgres: set PG_TEST_URL to run these tests", () => {});
} else {
  const sql = connect(url);
  afterAll(() => sql.end());

  // A second handle is a second client, ended with the case.
  conformance(
    "lease-postgres",
    () => {
      const clients: postgres.Sql[] = [];
      return Promise.resolve({
        port: createLeasePostgres({ sql }),
        another: () => {
          const other = connect(url);
          clients.push(other);
          return Promise.resolve(createLeasePostgres({ sql: other }));
        },
        dispose: async () => {
          await Promise.all(clients.map((other) => other.end()));
        },
      });
    },
    [...leaseCases, ...leaseNodeCases, ...leaseSharedCases],
  );

  conformance(
    "lease-postgres at a clock",
    () =>
      Promise.resolve({
        port: (clock: Clock) => createLeasePostgres({ sql, clock }),
      }),
    leaseClockCases,
  );
}
