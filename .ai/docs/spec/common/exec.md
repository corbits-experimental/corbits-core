# Every role: exec

Generated from the rule records. Do not edit. Protocol 0.48.0.

## Contents

- [exec.commands](#execcommands)

## exec.commands

<a id="exec.commands.check"></a>
**exec.commands.check** · MUST · rows — `checkCommands(commands, director): string | undefined` gives why a list is refused before anything is staged, or `undefined`.

Type: [`checkCommands`](../../EXPORTS.md)

Example `modules/commands.jsonl#none`:

```json
{ "given": { "commands": [] }, "answer": "accepted" }
```
