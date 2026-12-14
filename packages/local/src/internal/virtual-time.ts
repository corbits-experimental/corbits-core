import {
  timeoutSchedule,
  type Schedule,
} from "@corbits-experimental/core-adapter-kit";
import type { Clock } from "@corbits-experimental/core-protocol";

// A clock standing at `start` (an ISO time) and a `setTimer` that fires each
// timer at once, moving the clock to when it was due: a day of waits passes
// at once, and the log reads as if it took the day.
export function virtualTime(start: string): {
  clock: Clock;
  setTimer: Schedule;
} {
  let now = Date.parse(start);
  return {
    clock: () => new Date(now),
    setTimer: (fn, ms) => {
      const due = now + ms;
      return timeoutSchedule(() => {
        now = Math.max(now, due);
        fn();
      }, 0);
    },
  };
}
