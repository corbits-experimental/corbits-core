import type { GateAnswer, OpenGate } from "@corbits-experimental/core-protocol";
import type { AnyDirector } from "../typed.ts";
import { isStuck, stuckReason } from "../changed.ts";
import { Content } from "../content.ts";
import { json } from "../json.ts";
import { isBlocks } from "../old-answer.ts";
import { wrapped } from "../wrapped.ts";
import type { Answers } from "./answers.ts";
import { rootOf, type Door } from "./door.ts";
import type { Gate } from "./types.ts";

/** What a gate is asked for by: the name its step was given, or the tool whose call it holds. Two may have one name; the id is one's own. */
export const nameOf = ({
  stepId,
  call,
  gateId,
}: Pick<OpenGate, "stepId" | "call" | "gateId">): string =>
  stepId ?? call?.name ?? gateId;

type Kept = NonNullable<GateAnswer["content"]>;
// Kept as what a tool gives is kept: data, unless it says that it is blocks.
function contentOf(given: unknown, name: string, warn: Door["warn"]): Kept {
  if (given instanceof Content) return given.blocks as Kept;
  if (isBlocks(given)) {
    warn(
      `the answer to ${name} is a list of content blocks, and is kept as data: answer with content([..]) for the model to see them`,
    );
  }
  return wrapped(json(given)) as Kept;
}

/** A gate as its reader has it; `d` is the definition that the run was opened with. */
export function gateOf(
  door: Door,
  answers: Answers,
  d?: AnyDirector,
): (g: OpenGate) => Gate {
  return (g) => {
    const give = async (a: GateAnswer): Promise<void> => {
      let root: string | undefined;
      await answers.give(g, async () => {
        root = rootOf(await door.state(g.runId));
        await door.answer(g, a);
        return root;
      });
      door.drive(root ?? g.runId, d);
    };
    const name = nameOf(g);
    const why = isStuck(g) ? stuckReason(g.directorRef, g) : g.reason;
    return {
      name,
      id: g.gateId,
      runId: g.runId,
      from: g.directorRef,
      type: isStuck(g) ? "changed" : (g.type as Gate["type"]),
      request: g.request,
      ...(why ? { reason: why } : {}),
      ...(g.call
        ? { call: { tool: g.call.name, input: g.call.arguments } }
        : {}),
      approve: (by = {}) => give({ decision: "approved", ...by }),
      deny: (reason, by = {}) => give({ decision: "denied", reason, ...by }),
      answer: async (given, by = {}) => {
        await give({ content: contentOf(given, name, door.warn), ...by });
      },
    };
  };
}
