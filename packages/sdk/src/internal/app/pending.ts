/** Ends a tool's call without an answer: a person, or whoever holds the gate, answers it later. */
export class Pending<out T = unknown> {
  declare private readonly gives: T;
  constructor(readonly request: unknown) {}
}
export const pending = <T = unknown>(request: unknown): Pending<T> =>
  new Pending<T>(request);
