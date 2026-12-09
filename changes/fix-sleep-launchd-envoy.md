Kind: fix

# CHANGELOG

- A short pause of the daemon (the laptop sleeping for a few seconds, a very busy machine, a slow start of the engine)
  no longer stops every running agent and reloads everything. The engine used to give up on the daemon after 7
  seconds without a sign of life, and dropped its connection after 15; it now waits 30 seconds for both. The other
  side of that wait: after the daemon is killed and started again, the agents of runs that were open can take up to
  about 30 seconds (before: about 10) to answer again. `CAPCOMD_ENGINE_NODE_LOST_THRESHOLD_MS` (milliseconds, in the
  environment of `capcomd serve`) changes it. A sleep longer than 30 seconds still restarts the engine, as before.
- macOS: the background service (`capcomd service install`) now waits at least 30 seconds between two starts of the
  daemon, so a daemon that exits right after starting (for example while the previous engine still holds its ports)
  is no longer restarted in a tight loop. A daemon that crashes after running for longer is still restarted at once.
  Run `capcomd service install` again to get this in an existing install.
