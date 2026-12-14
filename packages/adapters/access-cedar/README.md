# @corbits-experimental/core-adapter-access-cedar

The `access` port over Cedar policies, evaluated in process by
`@cedar-policy/cedar-wasm`.

```ts
createAccessCedar({ policies, entities?, schema?, types? }): Access
```

| option     | meaning                                                                                                   |
| ---------- | --------------------------------------------------------------------------------------------------------- |
| `policies` | Cedar policy text; text Cedar cannot parse, a template, or a duplicate `@id` throws at construction       |
| `entities` | Cedar JSON entities (parents, attributes), passed through unchanged; none by default                      |
| `schema`   | a Cedar schema, passed through unchanged; requests are not validated without one                          |
| `types`    | `{ principal?, action?, resource? }`, the entity types the request's strings are ids of, in Cedar's words |

## From a request to Cedar

Each string of an `access.decide` request is the id of an entity, whole and
unparsed; the type is the `types` option's, by default. Core's `agent`, the
agent asking, is Cedar's principal:

| request field | Cedar                       | for the SDK's words                   |
| ------------- | --------------------------- | ------------------------------------- |
| `agent`       | principal, `Principal::"…"` | `Principal::"agent:clerk"`            |
| `action`      | `Action::"…"`               | `Action::"tool:lookup_order"`         |
| `resource`    | `Resource::"…"`             | `Resource::"run:run-1"`               |
| `context`     | the context record          | `context.callId`, `context.arguments` |

Cedar requires an action's type to be `Action`, optionally namespaced
(`App::Action`). An entity id is matched exactly: Cedar's `like` applies to
strings, not to entities, so a rule for every run leaves `resource`
unconstrained.

The decision is Cedar's: `allow` when a `permit` applies and no `forbid`
does, else `deny`. An `allow` that an `@ask` permit took part in is `ask`,
so a second, plain permit cannot lift an approval requirement. `matched`
lists the policies Cedar reports as the reason, each by its `@id("…")`, or
`policy<n>` (its place in the text) without one. What Cedar rejects when
deciding (entities, schema, a request or context that does not fit them)
fails closed with `cedar-error`.

## A policy

An agent `clerk` may look orders up, a refund asks a person, and no agent
may delete an account; anything else is denied:

```cedar
@id("clerk-lookups")
permit(
  principal == Principal::"agent:clerk",
  action == Action::"tool:lookup_order",
  resource
);

@id("refunds-need-approval") @ask
permit(principal, action == Action::"tool:refund_order", resource);

@id("never-close-accounts")
forbid(principal, action == Action::"tool:delete_account", resource);
```

`createAccessCedar({ policies })` then answers `lookup_order` `allow`
(matched `clerk-lookups`), `refund_order` `ask`, `delete_account` `deny`
(matched `never-close-accounts`) and any other tool `deny` with nothing
matched.
