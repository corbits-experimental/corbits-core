# Working on Interchange

The working rules and specs for agents are in `.ai/docs/`. Read the rules in
[.ai/docs/AGENTS.md](.ai/docs/AGENTS.md) before you make any change; before
you change an area, run `bun scripts/spec.ts for <path>` and
`bun scripts/spec.ts show <id>` for the rules that bind it, and read
[GUIDE.md](.ai/docs/GUIDE.md) for the concepts.

`bun run check` must pass before you say a change is done, and the
pre-commit hook runs it. No AI attribution lines (`Co-Authored-By` an AI,
"Generated with ...") in commits or PR descriptions.

- [AGENTS.md](.ai/docs/AGENTS.md): the rules for changing this repository:
  layering, public API, code and commits.
- [GUIDE.md](.ai/docs/GUIDE.md): what the system is, in prose. Not normative.
- The spec is the rule records in `packages/protocol/src/conformance/rules/`,
  queried with `bun scripts/spec.ts`; the pages under `.ai/docs/spec/` are
  generated from them.
- [DEV.md](.ai/docs/DEV.md): setup and the scripts.
- [EXPORTS.md](.ai/docs/EXPORTS.md): every name `@corbits-experimental/core-protocol`
  exports, written by `bun run schema`.
- [PLAN.md](.ai/docs/PLAN.md): the implementation plan.
