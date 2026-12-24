# Context eval evidence

What `scripts/eval-context.ts` measured, per model, and the context router budgets. Re-run it on every
model release and commit the results here (see [Context eval](../../../DEVELOPMENT.md#context-eval)).

```
<model>/<date>.json   one live run: every step's verdict and metrics, the per-arm summary, the prompts, the seed
<model>/limits.json   the router's budgets for that model
```

Treat these files as inputs to tests and generation. Regenerate them with the eval’s
`--evidence docs/evidence/context` option. Keep the seed, model, prompts and per-step results
together so the measurements can be interpreted. A `measured: false` limit is a fallback.

## Check the current budgets

```sh
bun test tests/unit/eval-context.test.ts
bun scripts/gen-context-limits.ts --check
```

The first command checks the evidence. The second compares the generated router limits with
the model files. Read [project memory](../../agents.md#project-memory-the-context-block) for
what a worker actually receives. Experimental arms in the data may use other delivery methods.
