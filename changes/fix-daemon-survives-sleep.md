Kind: fix

# CHANGELOG

- The daemon (`capcomd serve`) no longer dies while a laptop's lid is closed. A Mac wakes for a few seconds every few minutes while it sleeps, and the engine exits on each of those wakes; `serve` restarted it but gave up after five restarts in ten minutes ("the engine on :N exited 6 times in 10 minutes; exiting"), so the daemon could be gone when you opened the lid. An engine exit that follows a sleep is now restarted without counting toward that limit, and the limit, like the waits for an engine to answer, counts only the time the machine was awake. An engine that keeps exiting on its own still stops the daemon after five restarts in ten minutes, as before.
- A daemon that is started again while the engine of its previous start is still shutting down no longer exits with "ports … already in use": it stops that leftover engine first. Under launchd this could repeat several times before the daemon came back.
- The daemon's event stream now says when the machine slept and what was done about it: `daemon.slept`, `daemon.resumed` ("resumed after sleep (slept 12 min)"), `engine.restarted` and `engine.ready`.
- `capcomd serve`'s own log lines ("capcomd serve: …") now start with the time (UTC), so they can be set beside the engine's log.
