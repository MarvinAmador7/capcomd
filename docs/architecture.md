# Runtime architecture

A local daemon hosts the Rivet engine and the client API. A project supplies profiles, checks and
delivery settings. A run records decisions and operations. Individual model turns can come and go.

```text
Host CLI or MCP driver                 Mac app
         │                                │
         │ primitives                     │ harness.v1 over a Unix socket
         └───────────────┬────────────────┘
                  capcomd serve
                         │
                 run scope and events
                /          │          \
          task board    workers     verification and merge
                           │
                  This Mac / Docker / boxd
```

## Where state lives

| Responsibility | Implementation |
| --- | --- |
| Agent identities, scope events, budgets, operations, shared values and board state | [Scope actor](../src/actors/scope.ts) |
| Agent execution, sessions, machine lifecycle and wake alarms | [Worker actor](../src/actors/worker.ts) and [agent workflow](../src/actors/agent-workflow.ts) |
| Delegation, check selection, verification and landing | [Primitives](../src/primitives/) |
| Project and profile defaults | [Project setup](../src/config/project-setup.ts) and [profiles](agents.md) |
| Client access to the daemon | [Client boundary](harness-architecture.md) and [contract](harness-contract.md) |

## Follow one assignment

1. The driver creates a run or starts a [planner](driver.md). The run records its operating constraints.
2. The planner selects a profile for a new agent or consults the current roster. A lead can delegate again
   within its authority. Team shape is a planning decision.
3. For shared work the owner specifies outcomes and their dependencies. The worker claims a lease.
   Its epoch identifies which holder can still update the assignment.
4. The worker produces an artifact. The owner reviews the current submission and required evidence.
   A revision can invalidate dependent work without reopening unrelated outcomes.
5. For code, a verification records checks and configured review against the integrated candidate.
   A merge references passing proof and observes target protection. The driver checks both the board
   and the landing result.

The actor [registry](../src/registry.ts) also contains the built-in recipe’s planner, task board,
verifier and judge. A planner profile in a live agent run is a delegating agent.
Use `--planner` for a real planner and `--profile` for a single agent. The built-in recipe uses a placeholder model.

[Team patterns](patterns.md) · [Recovery](durability.md) · [Development](../DEVELOPMENT.md)
