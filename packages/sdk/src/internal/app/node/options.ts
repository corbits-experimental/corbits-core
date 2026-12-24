import type { OnDelta } from "@corbits-experimental/core-adapter-kit";
import type {
  Access,
  CheckedPorts,
  DrivenPortName,
  Inference,
  ModulePorts,
  Ports,
} from "@corbits-experimental/core-protocol";
import type { AnyDirector } from "../typed.ts";

type Given = Exclude<DrivenPortName, "access" | "inference">;
/** The ports by name, and beside them what answers a module's ops, by the module's name. */
export type Adapters = {
  readonly [K in Given]?: Ports[K] | undefined;
} & ModulePorts;
/** `A` as it is written: a misspelt port does not compile, nor one that is an option of its own (`stores`, `access`, `inference`). */
export type Checked<A> = {
  readonly [K in keyof A]: string extends K
    ? unknown
    : K extends Exclude<keyof Ports, Given>
      ? never
      : CheckedPorts<A>[K];
};
/** What a node of this package takes, here and at a hub alike. */
export interface NodeOptions<A extends Adapters = Adapters> {
  /** What runs may be of that this process did not start: agents and workflows, with all they start and their `previous`. */
  readonly uses?: readonly AnyDirector[];
  /** Any other port (`tools`, `messaging`, `secrets`, `isolation`), and what answers a module's ops by the module's name: `payments.adapter({ .. })`. */
  readonly adapters?: A & Checked<A>;
  /** Asked of every call beside the tools' own `approve`; the stricter of the two stands. */
  readonly access?: Access;
  /** Answers every agent in place of its own model: the port, or what makes one that streams. */
  readonly inference?: Inference | ((onDelta: OnDelta) => Inference);
  /** Told what looks wrong and stops nothing: a rule that names a tool nobody carries, a wait that lasts and what for. `console.warn` unless given. */
  readonly onWarning?: (message: string) => void;
}
