import { afterAll, expect, test } from "bun:test";
import postgres from "postgres";
import {
  live,
  logStoreCases,
  logStoreNodeCases,
  logStoreSharedCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createLogStorePostgres } from "./index.ts";

const connect = (url: string): postgres.Sql =>
  postgres(url, { onnotice: () => {} });

const url = process.env["PG_TEST_URL"];

if (url === undefined) {
  test.skip("log-store-postgres: set PG_TEST_URL to run these tests", () => {});
} else {
  const sql = connect(url);
  afterAll(() => sql.end());

  // A second handle is a second client, ended with the case.
  conformance(
    "log-store-postgres",
    () => {
      const clients: postgres.Sql[] = [];
      return Promise.resolve({
        port: createLogStorePostgres({ sql }),
        another: () => {
          const other = connect(url);
          clients.push(other);
          return Promise.resolve(createLogStorePostgres({ sql: other }));
        },
        dispose: async () => {
          await Promise.all(clients.map((other) => other.end()));
        },
      });
    },
    [...logStoreCases, ...logStoreNodeCases, ...logStoreSharedCases],
  );

  test("stores on one database migrate concurrently without colliding [adapter.sql.migrate]", async () => {
    const runId = `run-${crypto.randomUUID()}`;
    const stores = [1, 2, 3].map(() => createLogStorePostgres({ sql }));
    const heads = await Promise.all(
      stores.map((store) => store.head({ runId }, live())),
    );
    expect(heads).toEqual([0, 0, 0]);
  });
}
