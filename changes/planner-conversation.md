Kind: feature

# CHANGELOG

- Projects are conversations now. The planner answers a greeting or a question itself, in plain words, without starting agents or filing a question with options. When you give it a job, it says what it understood and who it is bringing in, keeps you posted as they finish, and tells you the outcome.
- A planner that only talked with you no longer ends its run as `failed`: its agent ends `done` with `result.talked: true`, and the goal stays `working` for your next message.

# Spec

§16.1 item 3: the run's planner that ends a turn having only replied to the user (no agents spawned, no result declared) ends `done` with `result.talked: true` instead of `failed` (`orchestrate_no_children`), and its goal stays `working`
