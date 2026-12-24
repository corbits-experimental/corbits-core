// Thrown at a step asked for by code that runs because its branch was let
// go. Nothing hears it: that code has no one to go on for.
export class LetGo extends Error {
  constructor() {
    super("a branch let go begins no step");
  }
}
