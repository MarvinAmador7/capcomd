Kind: feature

# CHANGELOG

- Hand off board decisions to another agent with `capcomd task transfer RUN wrk-ID --data '{"to":"agt-ID","reason":"Continue review"}' --json`. Review the linked tasks, follow `next.data` and submit `confirm.data` with a key. The driver can recover work from a finished planner. Worker leases, submissions and verification evidence carry over.
- A replacement planner can finish an inherited review without spawning a new worker. Planner guidance now leaves the choice of a single worker, flat swarm, leads or a mix to the goal and available capacity.

# Spec

§16.1 item 3 lets an orchestrate agent finish without children after a committed decision on transferred work during the current attempt. Receiving a transfer or replaying a decision does not qualify.
