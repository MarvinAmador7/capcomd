Kind: fix

# CHANGELOG

- The daemon no longer fills its log and the CPU when an event stream's client goes away. A stream that was closed while it was still starting, or whose controller the runtime had already closed, kept its heartbeat timer and threw "Controller is already closed" on every tick: on one Mac that was 937,000 errors, a 640 MB `~/.capcomd/engine.log` and the engine at 600% CPU. Streams now end their timers on the first failed write. If your `engine.log` is large, restart the daemon and delete it.
