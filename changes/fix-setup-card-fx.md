Kind: fix

# CHANGELOG

- The app's project setup card now offers fx next to Claude Code and Codex. fx is on when it has a login on this Mac (`capcomd auth login fx`, or an `AI_GATEWAY_API_KEY`), like the other two, and dimmed with "isn't logged in" until then. Choosing it writes an `fx-worker` profile (or, with fx alone, makes fx the project's worker, reviewer, planner and lead); an fx key bills per use, so the spend cap row appears for it. `POST /v1/projects` and `GET /v1/projects/inspect` accept and list `fx` as an agent.
