// The faults of durable-faults.ts in how a function ends and what it did is
// undone.

import { inFile, type Fault } from "./durable-faults.ts";

export const UNDO_FAULTS: readonly Fault[] = [
  ...inFile("end", {
    "undo first begun first, begins any": [
      "for (const id of owed(book.state, book.d))",
      "for (const id of owed(book.state, book.d).toReversed())",
    ],
    "undo failed stops": [
      "if (!book.state.steps[undo] || book.isOpen(undo)) return;",
      'if (!book.state.steps[undo] || book.isOpen(undo)) return;\n    if (book.state.steps[undo].phase !== "completed") break;',
    ],
    "not-undone hidden": [
      'left.length > 0 ? { code: "not-undone", message } : error',
      "error",
    ],
    "an undo that failed is one of a step known to be owed it": [
      "const left = notUndone(book);",
      "const still = owed(book.state, book.d); const left = notUndone(book).filter((id) => still.includes(id));",
    ],
    "an undo at work is let go": [
      "if (isOwn(step) || isUnread(book, step)) letGo(",
      "letGo(",
    ],
    "an undo that cannot be read is left at work": [
      "if (isOwn(step) || isUnread(book, step)) letGo(",
      "if (isOwn(step)) letGo(",
    ],
    "what cannot be read is waited for after the end": [
      "  letGoUnread(book, error);\n",
      "",
    ],
    "an unread step lost to nobody": [
      "stopped ? STOP : lastSettled(book)",
      "stopped ? STOP : undefined",
    ],
    "the step that settled first ended it": [
      "b.settledSeq! - a.settledSeq!",
      "a.settledSeq! - b.settledSeq!",
    ],
    "a child let go later is told the code": [
      'typeof reason === "string" ? reason : error.code',
      "error.code",
    ],
    "a stopped child is not waited for": ["stopping(book).size > 0 || ", ""],
    "a stopped child is waited for without end": [
      "if (timeoutMs !== undefined) book.setTimer(`quiet-${step}`, timeoutMs);",
      "",
    ],
    "a child past its time is not cancelled": [
      'book.append("child.cancelRequested", { childRunId });',
      "",
    ],
    "a stopped child's timer is left": [
      "if (event.data.childRunId === childRunId) book.clearTimer(timerId);",
      "",
    ],
    "any child that ends clears the timer": [
      "if (event.data.childRunId === childRunId) book",
      "book",
    ],
    "a child is told the engine's words": [
      "reason = error.code",
      "reason = error.message",
    ],
  }),
  ...inFile("undo", {
    "key never set": ["outputAs === undefined || output === undefined", "true"],
    "outputAs kept in the undo's record": [
      "const { outputAs, ...asked } = undo;",
      "const { outputAs } = undo; const asked = undo;",
    ],
    "late not looked at": [
      "const gave = late.map((l) => l.output);",
      "const gave: unknown[] = [];",
    ],
    "another step's late answer": [
      "d.late.filter((l) => l.step === id)",
      "d.late",
    ],
    "completed not looked at": [
      "gave.push(refValue(view.output) ?? null);",
      "",
    ],
    "differ: the first given": [".size !== 1", ".size === 0"],
    "alike by text": ["jcs(one)", "JSON.stringify(one)"],
    "null is unknown": [
      "output === undefined) return asked",
      "output === undefined || output.value === null) return asked",
    ],
    "late recorded for every undo": [
      "undoOf(record)?.outputAs !== undefined",
      "undoOf(record) !== undefined",
    ],
    "late only of the last attempt": [
      "callId(id, i + 1)",
      "callId(id, attempts)",
    ],
    "late child not kept": ["(c) => c.childRunId === runId", "() => false"],
    "an op's undo not given": [
      'if ("op" in asked) return { ...asked, op: { ...asked.op, with: given } };',
      "",
    ],
    "a child's undo not given": [
      "child: { ...asked.child, with: given }",
      "child: asked.child",
    ],
    "an output too deep is sent": [
      "if (isDeeper(given, DEEPEST)) return asked;",
      "",
    ],
  }),
  ...inFile("steps", {
    "undo waits for ever": ["if (timer?.fired) return true;", ""],
    "undo waits not": ["if (!unanswered(book.state)(step)) {", "if (true) {"],
    "quiet timer left": [
      "    book.clearTimer(timerId);\n    return true;",
      "    return true;",
    ],
    "an awaited undo is not begun": [
      "if (undone === undefined ? isWaiting : awaitUndo(book, undone)) return;",
      "if (isWaiting || undone !== undefined) return;",
    ],
    "an awaited undo not owed is made": [
      "if (!isUndoOwed(book, step)) return false;",
      "",
    ],
    "one that awaits an undo is told alone": [
      "if (step === `undo-${undoneBy(book.record(id))!}`) settle(book, id, gave);",
      "if (step === `undo-${undoneBy(book.record(id))!}`) return settle(book, id, gave);",
    ],
    "an awaited undo gives nothing": [
      "if (step === `undo-${undoneBy(book.record(id))!}`) settle(book, id, gave);",
      "if (step === `undo-${undoneBy(book.record(id))!}`) settle(book, id, give(null));",
    ],
    "an undo settled gives nothing": [
      "book.answer(undo) ?? give(null)",
      "give(null)",
    ],
    "an undo's output erased is an empty text": [
      "view === undefined || !isErased(view)",
      "true",
    ],
    "an awaited undo is begun only while known to be owed": [
      "if (!book.state.steps[`undo-${step}`]) beginUndo(book, step);",
      "if (!book.state.steps[`undo-${step}`] && isUndoOwed(book, step)) beginUndo(book, step);",
    ],
  }),
  ...inFile("hear", {
    "an awaited undo not begun later": ["  beginAwaited(book);\n}", "}"],
  }),
  ...inFile("release", {
    "an undo nobody awaits keeps its timer": [
      "book.clearTimer(`quiet-${undone}`);",
      "",
    ],
    "an undo another awaits loses its timer": [
      "book.awaiting(undone).every((other) => other === step)",
      "true",
    ],
  }),
];
