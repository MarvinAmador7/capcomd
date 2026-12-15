Kind: feature

# CHANGELOG

- `capcomd status <runId>` now lists the questions the run's agents asked that are still waiting for an answer, under
  **Open questions**. Each one shows its id (`qst-…`), the agent that asked it (with its title), whether it was asked of
  you or of another agent, how long ago it was asked, the question itself, the recommended answer and the other
  options, and the command that answers it. Once a question is answered it is no longer listed. With `--json`, the same
  list is `run.openQuestions`.
- New command: `capcomd answer <runId> <qst-…> "<your answer>"` answers a question by its id. Add `--note "…"` to say
  why. `capcomd answer <runId> <qst-…> --recommended` takes the answer the agent recommended. You can also give the
  agent's id (`agt-…`) instead of the question's id. The agent picks up again with your answer as its next turn, in
  the same conversation. Your answer wins over another agent's: if the agent's parent already answered, your answer
  replaces it. Answering a question that someone already answered says who answered it.
- In the MCP tools, `capcomd_runs` lists each run's `openQuestions`, and so does `capcomd_tree` for one run.
