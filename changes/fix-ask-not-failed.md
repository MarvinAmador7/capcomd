Kind: fix

# CHANGELOG

- A planner (or any orchestrate agent) that asks you a question before it has started any helper is no longer marked failed while it waits. It used to end as failed ("spawned no agents, so nothing it did can land") the moment its turn ended on the question, and the run showed failed until you answered; now it waits for your answer like any agent that asked, with the question open, and carries on when you answer. An orchestrate agent that gives up without asking, or that spawns nothing after its question is answered, still fails as before.

# Spec

§16.1 item 3: an orchestrate agent that ends having spawned no agents still ends `failed` (`orchestrate_no_children`), except one whose turn ended because it asked a question that is still open (ADR-026 §4): it ends as any agent that asked does (`done` with `result.asked`, the question open), with no `agent.failed` or `run.failed`, and the rule applies again to the attempt after the answer.
