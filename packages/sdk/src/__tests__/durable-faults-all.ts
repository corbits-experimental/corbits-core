import { AGREED_FAULTS } from "./durable-faults-agreed.ts";
import { CARRIED_FAULTS } from "./durable-faults-carried.ts";
import { NOTED_FAULTS } from "./durable-faults-noted.ts";
import { READ_FAULTS } from "./durable-faults-read.ts";
import { UNDO_FAULTS } from "./durable-faults-undo.ts";
import { FAULTS, type Fault } from "./durable-faults.ts";

export const ALL_FAULTS: readonly Fault[] = [
  ...FAULTS,
  ...READ_FAULTS,
  ...UNDO_FAULTS,
  ...AGREED_FAULTS,
  ...CARRIED_FAULTS,
  ...NOTED_FAULTS,
];
