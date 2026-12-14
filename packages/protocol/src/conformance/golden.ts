import { readdirSync, readFileSync } from "node:fs";
import { parseLog, type Event } from "../internal/events/schema.ts";

// The golden logs: recorded runs every executor must reproduce
// event for event; states.ts holds the state after each of their events.

const GOLDEN = new URL("golden/", import.meta.url);

// Each non-blank line of a JSON Lines file, parsed.
export function readJsonl(url: URL): unknown[] {
  return readFileSync(url, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => JSON.parse(line) as unknown);
}

function readLog(file: string): readonly Event[] {
  const parsed = parseLog(readFileSync(new URL(file, GOLDEN), "utf8"));
  if (!parsed.ok) throw new Error(`${file} ${parsed.issues.join("; ")}`);
  return parsed.value;
}

const names = readdirSync(GOLDEN)
  .filter((file) => file.endsWith(".jsonl"))
  .map((file) => file.slice(0, -".jsonl".length))
  .toSorted();

// Log name to its events, in seq order.
export const goldenLogs: Readonly<Record<string, readonly Event[]>> =
  Object.fromEntries(names.map((name) => [name, readLog(`${name}.jsonl`)]));
