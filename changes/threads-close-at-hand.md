Kind: feature

# CHANGELOG

- **Stop is where Send is.** While agents work and the message box is empty, its button stops them (or press ⌘.). In a helper's thread it stops only that helper. Stopping no longer replaces the thread with a page that asks.
- A stopped thread goes on with your next message, with its team: its work can be reviewed and merged again. Before, reviews were refused after a stop, and a second stop could leave the thread unable to go on.
- **A thread keeps its name.** It names itself once, when it knows what it's about; after that only you rename it. Helpers may still rename themselves.
- Each thread in the sidebar has one mark: working (while anyone in it works, a reviewer too), needs you, failed or new. Its menu, also on right-click, has Pin, Rename, Fork, Mark as unread and Archive, with Undo.
- Point at an answer to copy it, or to start a new thread from the newest one.
- Changing the model says only what is used now, such as "Now on Opus 5.5 · high effort".
- For API clients: `POST /v1/runs/{runId}/agents/{agentId}/cancel` (capability `agent.cancel`) stops one agent and the agents it started.
