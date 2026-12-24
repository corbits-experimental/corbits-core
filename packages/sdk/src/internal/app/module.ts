import {
  defineModule as define,
  hasBytes,
  type NewInput,
} from "@corbits-experimental/core-protocol";
import { fitted, type Shape } from "./shape.ts";

type Build = ((data: unknown, options: never) => NewInput) & {
  readonly schema: Shape;
  readonly kind: string;
};

/** A module, whose inputs are held against their shapes as they are made: what comes from outside is wrong before anybody is told that it was heard. */
export const defineModule: typeof define = (spec) => {
  const module = define(spec);
  for (const [name, handle] of Object.entries<Build>(module.inputs as never)) {
    const { schema, kind: what } = handle;
    const made: Build = Object.defineProperties(
      ((data, options) => {
        // Bytes get their name only as they are written, and are looked at then.
        if (!hasBytes(data)) {
          fitted(schema, data, { code: "invalid-input", what });
        }
        return handle(data, options);
      }) as Build,
      Object.getOwnPropertyDescriptors(handle),
    );
    Object.assign(module.inputs, { [name]: made });
  }
  return module;
};
