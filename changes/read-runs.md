Kind: breaking

# CHANGELOG

- **Breaking:** Use `capcomd run list` to list runs and `capcomd run inbox` to see pending questions and merge decisions. Each read scans 20 runs by default. Pass `nextCursor` back with `--cursor` until it is null, including on empty inbox pages. To start a goal named `list` or `inbox`, use `capcomd run --literal-goal list` or `capcomd run --literal-goal inbox`.
- Read a goal from a text file with `capcomd run --goal-file PATH`. Add `--profile NAME --report` for a report without a goal branch.
- Open questions keep a run active. A failed helper no longer marks a successful root agent's goal as failed.
- Inspect progress and evidence IDs with `capcomd run review RUN --json`. Add `--brief` for counts and the selected verification only. Wait for updates with `--since-seq N --timeout-ms 30000`. Use `--vfy ID --require-verified` for a nonzero exit when a verification lacks proof or its refs have moved. Use `--literal-goal review` for a goal named `review`.
- A worker that returns a blocked hand-back keeps its reason. Inspect the agent to read it. An unanswered question keeps a single-agent or planner run open through the next turn.
