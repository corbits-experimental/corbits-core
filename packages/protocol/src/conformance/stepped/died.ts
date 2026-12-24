// What a row says of a testee whose process ended before it answered.
export const whyDied = (code: number | string | null): string =>
  `the testee's process ended (${String(code)}) before it answered`;

export class TesteeDied extends Error {}
