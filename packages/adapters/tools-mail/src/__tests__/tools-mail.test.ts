import { expect, test } from "bun:test";
import {
  aborted,
  type Failure,
  type OutboundMessage,
  type ToolCall,
  type ToolResult,
  type Messaging,
} from "@corbits-experimental/core-protocol";
import {
  context,
  live,
  toolsCases,
} from "@corbits-experimental/core-protocol/conformance";
import { conformance } from "@corbits-experimental/core-protocol/conformance/bun";
import { createToolsMail } from "../index.ts";

// The shape of messaging-memory, re-made here: adapters import only the
// protocol, so another adapter cannot be the test double.
function recordingMessaging(failure?: Failure): {
  messaging: Messaging;
  sent: OutboundMessage[];
} {
  const sent: OutboundMessage[] = [];
  const messaging: Messaging = {
    send({ message }, _context, signal) {
      if (signal.aborted) return Promise.resolve(aborted());
      if (failure !== undefined)
        return Promise.resolve({ ok: false, error: failure });
      sent.push(structuredClone(message));
      const receipt = {
        messageId: `m-${String(sent.length)}`,
        status: "delivered",
      } as const;
      return Promise.resolve({ ok: true, output: { receipt } });
    },
  };
  return { messaging, sent };
}

const ok = (content: ToolResult["content"]): ToolResult => ({
  callId: "c1",
  content,
});
const err = (content: string): ToolResult => ({
  callId: "c1",
  content,
  isError: true,
});

function fixture(failure?: Failure) {
  const { messaging, sent } = recordingMessaging(failure);
  const tools = createToolsMail({ messaging });
  return {
    tools,
    sent,
    async call(
      name: string,
      args: Record<string, unknown> = {},
    ): Promise<ToolResult> {
      const call: ToolCall = { id: "c1", name, arguments: args };
      const result = await tools.run({ call, grants: [] }, context(), live());
      if (!result.ok)
        throw new Error(`unexpected Failure: ${result.error.code}`);
      return result.output.result;
    },
  };
}

conformance(
  "tools-mail",
  () =>
    Promise.resolve({
      port: createToolsMail({ messaging: recordingMessaging().messaging }),
    }),
  toolsCases,
  {
    known: {
      call: {
        id: "c1",
        name: "send_mail",
        arguments: { to: "a@example.invalid" },
      },
      grants: [],
    },
  },
);

test("tools-mail lists `send_mail` alone, with an object input schema [adapter.tools.mail]", async () => {
  const result = await fixture().tools.list({}, context(), live());
  if (!result.ok) throw new Error("list failed");
  expect(result.output.tools.map((t) => t.name)).toEqual(["send_mail"]);
  expect(result.output.tools[0]?.inputSchema["type"]).toBe("object");
});

test("tools-mail's `send_mail` sends the message through the `Messaging` it is given and answers the receipt [adapter.tools.mail]", async () => {
  const f = fixture();
  const message = {
    to: ["bob@example.invalid"],
    replyTo: "team@example.invalid",
    subject: "Re: Build broke",
    inReplyTo: "corr-1",
    attachments: [
      {
        name: "log.txt",
        blob: `sha256-${"a".repeat(64)}`,
        mediaType: "text/plain",
        size: 2,
      },
    ],
  };
  expect(await f.call("send_mail", message)).toEqual(
    ok({ messageId: "m-1", status: "delivered" }),
  );
  expect(f.sent).toEqual([message]);
});

test("tools-mail's `send_mail` refuses arguments that do not fit an `OutboundMessage`, an `isError` result naming the field, and sends nothing [adapter.tools.bad-argument]", async () => {
  const f = fixture();
  const missing = await f.call("send_mail", { subject: "no recipient" });
  expect(missing.isError).toBe(true);
  expect(missing.content).toContain("to");
  expect(
    await f.call("send_mail", { to: "a@example.invalid", bcc: "x" }),
  ).toEqual(err("arguments for send_mail: bcc must be removed"));
  expect(f.sent).toEqual([]);
});

test("tools-mail's `send_mail` answers a messaging Failure as an `isError` result coded with the Failure's code, or `send-failed` when it has none, the Failure in `detail` [adapter.tools.mail.failure]", async () => {
  const failure = {
    message: "relay refused",
    code: "rejected",
    retryable: false,
  };
  expect(
    await fixture(failure).call("send_mail", { to: "a@example.invalid" }),
  ).toEqual({
    callId: "c1",
    content: "send failed: relay refused",
    isError: true,
    error: { code: "rejected", message: "send failed: relay refused" },
    detail: failure,
  });
  const codeless = { message: "relay down" };
  const uncoded = await fixture(codeless).call("send_mail", {
    to: "a@example.invalid",
  });
  expect(uncoded.error?.code).toBe("send-failed");
  expect(uncoded.detail).toEqual(codeless);
});

test("send_mail aborted while the messaging port sends is an aborted Failure", async () => {
  const controller = new AbortController();
  const messaging: Messaging = {
    send: () => {
      controller.abort();
      return Promise.resolve(aborted());
    },
  };
  const call: ToolCall = {
    id: "c1",
    name: "send_mail",
    arguments: { to: "a@example.invalid" },
  };
  expect(
    await createToolsMail({ messaging }).run(
      { call, grants: [] },
      context(),
      controller.signal,
    ),
  ).toEqual(aborted());
});
