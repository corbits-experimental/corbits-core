// What an SDK subject is: a function of a row's `given`, answering what the
// row's `answer` is matched against.
export type Subject = (given: unknown) => unknown;

// A refusal by its code where the SDK coded it, the value otherwise; an
// error with no code is no refusal a row can match, so it is thrown on.
export function refusedOf<T>(
  make: () => T,
): { readonly value: T } | { readonly refused: { readonly code: string } } {
  try {
    return { value: make() };
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code !== "string") throw error;
    return { refused: { code } };
  }
}
