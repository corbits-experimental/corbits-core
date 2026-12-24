/** Says each thing once: `key` is what makes it the same thing. */
export function once(
  warn: (message: string) => void,
): (key: string, message: string) => void {
  const said = new Set<string>();
  return (key, message) => {
    if (said.has(key)) return;
    said.add(key);
    warn(message);
  };
}
export const toConsole = (message: string): void => {
  console.warn(message);
};
