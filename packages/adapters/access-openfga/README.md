# @corbits-experimental/core-adapter-access-openfga

The access port over an OpenFGA server's check endpoint (`POST
/stores/{store_id}/check`).

```ts
createAccessOpenfga({ apiUrl, storeId, ... }): Access
```

| option                 | meaning                                                                                |
| ---------------------- | -------------------------------------------------------------------------------------- |
| `apiUrl`, `storeId`    | the server and store; required                                                         |
| `authorizationModelId` | pins every check to one model; default the store's latest                              |
| `token`                | sent only as the bearer header                                                         |
| `relation`             | the relation the default mapping checks; default `can_call`                            |
| `askRelation`          | checked on the same tuple when the first is denied; if it holds, the decision is `ask` |
| `toTuple(request)`     | replaces the mapping; returning undefined denies without a request                     |
| `fetch`                | default the global fetch                                                               |

## Mapping

The SDK's request already speaks OpenFGA's
`<type>:<id>`, so the default mapping asks it as it stands. Core's `agent`,
the agent asking, is OpenFGA's user:

| request  | example        | tuple key  |
| -------- | -------------- | ---------- |
| `agent`  | `agent:writer` | `user`     |
| `action` | `tool:shell`   | `object`   |
| (option) | `can_call`     | `relation` |

The resource (`run:<id>`) is not part of the question, since a grant outlives
a run, and neither is `context`. A request whose agent or action is not
`<type>:<id>` matches no tuple and is denied without a request. A model
that fits it:

```
model
  schema 1.1
type agent
type tool
  relations
    define can_call: [agent]
    define can_call_with_approval: [agent]
```

`allowed: true` is `allow`; `false` is `deny`, or `ask` when `askRelation`
holds. The adapter adds no code: a 400 is `invalid-request`, 401/403
`unauthorized`, 429 `rate-limited`, anything else (and an unreadable answer)
`provider-error`, retryable for a 5xx or a network failure. `decide` never
reports `matched`.
