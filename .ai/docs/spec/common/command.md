# Every role: command

Generated from the rule records. Do not edit. Protocol 0.47.0.

## Contents

- [command.issue](#commandissue)

## command.issue

<a id="command.issue.typed"></a>
**command.issue.typed** · MUST · unchecked — `issue` is typed per port and op, so a misspelt op does not compile, nor a misspelt input field once `decide`'s return type is written `Command[]`.

Why: TypeScript checks an object literal for keys its type lacks only against a declared type, never an inferred return.

<a id="command.issue.input"></a>
**command.issue.input** · MUST · unchecked — `issue.input` is the issued input (`PortIssued`), which the intent records and the executor hydrates.
