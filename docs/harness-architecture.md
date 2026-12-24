# App and daemon boundary

The Mac app uses the daemon’s **harness.v1** API. The daemon owns execution, stored sessions,
credentials, project configuration and the run board. The app displays state and requests operations
through the contract. A disconnected window can reconnect to the same run.

## Connect

- Find the local socket. The default is `~/.capcomd/harness.sock`. An explicit socket setting can override it.
- Read `GET /v1/health` for the API version, daemon version, capabilities and recovery state.
- Use a scoped client token for protected routes. Keep tokens out of logs and project files.
  Treat agent text, artifacts and links as untrusted input.

```sh
curl --unix-socket "$HOME/.capcomd/harness.sock" http://localhost/v1/health
```

## Read and act

| Client needs | Contract entry point |
| --- | --- |
| Select a known project | `GET /v1/projects/known` |
| Preview setup | `GET /v1/projects/inspect` |
| Save reviewed project settings | `POST /v1/projects` |
| Select an agent or location | `GET /v1/run-options` |
| Inspect the board | `GET /v1/runs/{runId}/board` |

Check each route’s scope, idempotency and error rules in the [generated reference](harness-contract.md).
Reuse an idempotency key only for the same request. On reconnect, read current state and resume
the relevant [event stream](events.md) from its cursor. Keep run IDs, agent IDs and operation IDs
separate. A UI action returning a running operation still needs its final result.

## Maintain the contract

The [source](../src/api/contract.ts) defines routes and schemas. Regenerate the
[OpenAPI document](../openapi/capcomd.json), event payloads and reference with
`bun scripts/gen-harness-contract.ts`. Verify them with `bun scripts/gen-harness-contract.ts --check`.
See [development](../DEVELOPMENT.md) for the isolated desktop harness.
