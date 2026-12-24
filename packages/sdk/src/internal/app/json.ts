/** A `T` once a log has held it: a `Date` is a string, what JSON cannot say is `null`. */
export type Json<T> = unknown extends T
  ? unknown
  : T extends { toJSON(): infer J }
    ? Json<J>
    : T extends string | number | boolean | null
      ? T
      : T extends
            void | undefined | bigint | symbol | ((...a: never) => unknown)
        ? null
        : { [K in keyof T]: Json<T[K]> };

export const json = <T>(value: T): Json<T> =>
  (value === undefined
    ? null
    : JSON.parse(JSON.stringify(value) ?? "null")) as Json<T>;

/** `"250ms"`, `"30s"`, `"5m"`, `"24h"`, `"7d"`. */
export type Duration = `${number}${"ms" | "s" | "m" | "h" | "d"}`;

const UNIT = { ms: 1, s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
const DURATION = /^(?<count>\d+(?:\.\d+)?)(?<unit>ms|s|m|h|d)$/u;

export function ms(given: Duration): number {
  const { count, unit } = DURATION.exec(given)?.groups ?? {};
  if (count === undefined) {
    throw new TypeError(
      `"${given}" is no duration: write "30s", "5m" or "24h"`,
    );
  }
  return Math.round(Number(count) * UNIT[unit as keyof typeof UNIT]);
}
