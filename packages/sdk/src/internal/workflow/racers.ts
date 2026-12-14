import { isId } from "@corbits-experimental/core-protocol";
import { notAnId } from "../ids.ts";
import { addressProblem } from "./address.ts";
import { refuse } from "./refusal.ts";
import { comparison, nested, type Selector } from "./selectors.ts";
import {
  idOrder,
  isItemId,
  kindOf,
  PLACEMENT,
  type RaceStep,
  type Steps,
  type WorkflowStep,
} from "./steps.ts";

// A racer waits for something outside the run (a `Racer`). One that acts
// and is done (a call, a send) cannot be unsent once it lost, one that
// settles as it starts (a compute) always wins, and a map or a race holds
// steps of its own, so none of those races.
const RACERS = ["run", "tool", "receive", "loop", "wait"];

// A race's racers, `<race>-<name>` each, in name order.
export function racerIds(raceId: string, step: WorkflowStep): string[] {
  return "race" in step
    ? idOrder(step.race).map((name) => `${raceId}-${name}`)
    : [];
}

// A racer's log id is no step's, no other racer's, and no map item's
// (`<map>-<n>`).
function checkRacerId(where: string, racerId: string, steps: Steps): void {
  refuse(where, isId(racerId), notAnId(`its id ${racerId}`), "id");
  refuse(
    where,
    !Object.hasOwn(steps, racerId),
    `a step has its id ${racerId}; rename it`,
    "id",
  );
  const twice = Object.entries(steps)
    .flatMap(([id, step]) => racerIds(id, step))
    .filter((other) => other === racerId);
  refuse(
    where,
    twice.length === 1,
    `another racer has its id ${racerId}; rename it`,
    "id",
  );
  const map = Object.keys(steps).find(
    (id) => "map" in (steps[id] ?? {}) && isItemId(id, racerId),
  );
  refuse(
    where,
    map === undefined,
    `it is an item of map ${String(map)}; rename it`,
    "id",
  );
}

export function checkRace(id: string, race: RaceStep, steps: Steps): void {
  const where = `step ${id}`;
  refuse(
    where,
    Object.keys(race.race).length >= 2,
    "a race has two racers at least",
    "racers",
  );
  refuse(
    where,
    !("timeoutMs" in race),
    "a race takes no timeoutMs; race a wait instead, or give a racer its own",
    "placement",
  );
  refuse(
    where,
    !("retry" in race),
    "a race takes no retry; give a racer its own",
    "placement",
  );
  for (const [name, racer] of Object.entries(race.race)) {
    const at = `step ${id}: racer ${name}`;
    const kind = kindOf(racer, at);
    refuse(
      at,
      RACERS.includes(kind),
      `a ${kind} does not race; a racer is one of ${RACERS.join(", ")}`,
      "kind",
    );
    for (const field of PLACEMENT) {
      refuse(
        at,
        racer[field] === undefined,
        `a racer takes no ${field}; it reads the race's input`,
        "placement",
      );
    }
    checkRacerId(at, `${id}-${name}`, steps);
    if ("run" in racer || "loop" in racer) {
      const why = addressProblem(
        "run" in racer ? racer.run : racer.loop,
        racer,
      );
      refuse(at, why === undefined, String(why), "address");
    }
  }
}

// A comparison of a race's winner with a name none of its racers has would
// read false on every run.
export function checkWinners(
  where: string,
  selector: Selector,
  steps: Steps,
): void {
  for (const part of nested(selector)) checkWinners(where, part, steps);
  const [path = "", name] = comparison(selector) ?? [];
  const raceId = /^steps\.(.+)\.output\.winner$/u.exec(path)?.[1] ?? "";
  const race = steps[raceId];
  if (!race || !("race" in race)) return;
  const names = Object.keys(race.race);
  refuse(
    where,
    typeof name === "string" && names.includes(name),
    `steps.${raceId}.output.winner is never ${JSON.stringify(name)}; its racers are ${names.join(", ")}`,
    "winner",
  );
}
