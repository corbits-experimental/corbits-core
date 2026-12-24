/** A mistake of who wrote the workflow. A `catch` in it may hold it up and cannot keep it: the run fails with it at the next step or at the end. */
export class Mistake extends TypeError {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
