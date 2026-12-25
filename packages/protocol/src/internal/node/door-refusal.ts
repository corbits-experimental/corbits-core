// How a node refuses an executor at its door.

// `error` names the kind of refusal and `detail` what to change, never a
// secret. A node answers `lease lost` and `sequence conflict` on an append,
// a renew and a release as those ports answer them.
export interface DoorRefusal {
  readonly status: number;
  readonly error: string;
  readonly detail: string;
}

export const refuse = (
  status: number,
  error: string,
  detail: string,
): DoorRefusal => ({
  status,
  error,
  detail,
});
export const forbidden = (detail: string): DoorRefusal =>
  refuse(403, "forbidden", detail);

// An executor calls as the id its credential names, and no other.
export const notThisExecutor = (detail: string): DoorRefusal =>
  refuse(403, "not-this-executor", detail);
