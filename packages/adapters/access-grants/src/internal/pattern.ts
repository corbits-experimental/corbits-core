// How specific an access word pattern is: its characters but `*` count, and
// one with no `*` gets a bonus so an exact word always outranks a pattern
// of similar length.
export function patternSpecificity(pattern: string): number {
  if (pattern === "*") return 0;
  const literal = pattern.replaceAll("*", "").length;
  return pattern.includes("*") ? literal : literal + 1000;
}
