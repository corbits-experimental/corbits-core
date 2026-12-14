# Every role: exec

Generated from the rule records. Do not edit. Protocol 0.47.0.

## Contents

- [exec.commands](#execcommands)
- [exec.decide](#execdecide)

## exec.commands

<a id="exec.commands.check"></a>
**exec.commands.check** · MUST · types — `checkCommands(commands, director): string | undefined` gives why a list is refused before anything is staged, or `undefined`.

Type: [`checkCommands`](../../EXPORTS.md)

## exec.decide

<a id="exec.decide.thrown-message"></a>
**exec.decide.thrown-message** · MUST · ts — What was thrown is `thrownMessage(thrown)`: an `Error`'s message, else its string form, else `a thrown <type>` when even that throws.
