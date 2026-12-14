import { expect, test } from "bun:test";
import { answer } from "./control.ts";
import { HubSession } from "./session.ts";
import { typescriptHub } from "./target.ts";

// The control channel another language's runner drives beside the hub's
// HTTP API (conformance-go/hub.go): a fresh hub answers its base and the
// tokens of its credentials, a configured one its own, and the stores are
// reachable past the door.

test("the control channel opens a hub at a base, configures it, reaches its stores and closes it", async () => {
  const session = new HubSession(typescriptHub(true));
  const at = (op: string, rest: object = {}) =>
    answer(session, { id: 1, op, ...rest });
  const opened = (await at("open")) as { base: string; tokens: object };
  expect(opened.base).toStartWith("http://");
  expect(opened.tokens).toMatchObject({ operator: expect.any(String) });
  const configured = await at("configure", {
    with: { credentials: { bob: { role: "operator", id: "bob" } } },
  });
  expect(configured).toMatchObject({ tokens: { bob: expect.any(String) } });
  const runs = await fetch(`${session.open.base}/runs`, {
    headers: {
      authorization: `Bearer ${session.config.credentials["bob"]?.token}`,
    },
  });
  expect(runs.status).toBe(200);
  expect(
    await at("store", { call: "inbox-pull", with: { runId: "r", max: 1 } }),
  ).toEqual([]);
  expect(await at("advance", { ms: 5 })).toBeNull();
  await expect(at("nothing")).rejects.toThrow("no control op nothing");
  expect(await at("close")).toBeNull();
});
