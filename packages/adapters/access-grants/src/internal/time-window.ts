// A grant active only during a time of day in a named zone:
// `{ after: "09:00", before: "17:00", timezone: "America/Los_Angeles" }`,
// half-open `[after, before)`, crossing midnight when `after > before`.
export interface TimeWindow {
  after: string;
  before: string;
  timezone: string;
}

const HHMM = /^(\d{2}):(\d{2})$/u;

function minutes(value: string, field: string): number {
  const match = HHMM.exec(value);
  const hour = Number(match?.[1]);
  const minute = Number(match?.[2]);
  if (match === null || hour > 23 || minute > 59) {
    throw new Error(`time_window: "${field}" must be HH:MM (24h)`);
  }
  return hour * 60 + minute;
}

export interface CompiledWindow {
  contains(now: Date): boolean;
}

// Validated when the adapter is built, so a malformed grant fails at startup
// instead of turning every later decision into an error.
export function compileTimeWindow(value: unknown): CompiledWindow {
  const window = value as Partial<TimeWindow> | null;
  if (
    typeof window?.after !== "string" ||
    typeof window.before !== "string" ||
    typeof window.timezone !== "string"
  ) {
    throw new TypeError("time_window: expected { after, before, timezone }");
  }
  const after = minutes(window.after, "after");
  const before = minutes(window.before, "before");
  if (after === before) {
    throw new Error("time_window: after and before are equal");
  }
  // Throws a RangeError on an unknown zone, which is also wanted at startup.
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone: window.timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return {
    contains(now) {
      const parts = format.formatToParts(now);
      const part = (type: string): number =>
        Number(parts.find((p) => p.type === type)?.value);
      const current = part("hour") * 60 + part("minute");
      return after < before
        ? current >= after && current < before
        : current >= after || current < before;
    },
  };
}
