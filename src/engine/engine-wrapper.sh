#!/bin/sh
# rivet-engine launcher, selected via RIVET_ENGINE_BINARY (resolved first by @rivetkit/engine-cli).
# rivetkit's native runtime spawns the engine with its own RIVET__* env, including (rivetkit 3.x, the depot storage)
# RIVET__STORAGE__LOG_DIRECTORY and RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH under
# <storage root>/.rivetkit/var/engine/depot, which override ours. Re-point them here,
# right before exec, to capcomd's own data dir (`capcomd serve` always sets CAPCOMD_ENGINE_DATA:
# <capcomd home>/engine/<port>, src/engine/data.ts), so each engine (per serve port, per test engine) has its
# own: two engines on one dir fight over the storage and the second never becomes healthy.
# Also records the engine pid (exec keeps it), because rivet-engine runs in its own process
# group and outlives the serve process that started it unless serve kills it explicitly.
DATA="${CAPCOMD_ENGINE_DATA:-$CAPCOMD_TEST_ENGINE_DATA}"
if [ -n "$DATA" ]; then
  mkdir -p "$DATA/db/log" "$DATA/db/objects"
  export RIVET__STORAGE__LOG_DIRECTORY="$DATA/db/log"
  export RIVET__OBJECT_STORAGE__PRIMARY__FILE_SYSTEM__PATH="$DATA/db/objects"
fi
[ -n "$CAPCOMD_ENGINE_PIDFILE" ] && echo $$ > "$CAPCOMD_ENGINE_PIDFILE"
# How long the engine puts up with a `capcomd serve` that says nothing (a busy machine, a brief sleep, a slow first
# init after an engine start). Two engine settings, both too short for that as rivetkit starts it:
# - RIVET__PEGBOARD__NODE_LOST_THRESHOLD, which rivetkit sets to 7000 (it overrides serve's own environment, so only
#   this script can change it). The engine tells the envoy inside serve that value, and an envoy that went longer
#   without a ping stops ALL its actors when it reconnects ("reconnected after the envoy lost threshold without a
#   ping; stopping all actors"): agents' databases close mid-turn and everything reloads.
# - RIVET__PEGBOARD__NODE_PING_TIMEOUT (the engine's default: 15000). Past it the engine closes the envoy's connection
#   ("closing envoy connection with no pong within the ping timeout"); a SQLite commit an agent makes before the
#   envoy has reconnected then has no known result, and rivetkit closes that agent's database and restarts its actor
#   ("attempt 1 failed (push_failed): Database is closed").
# 30 s for both by default; CAPCOMD_ENGINE_NODE_LOST_THRESHOLD_MS (milliseconds, in serve's environment) overrides it.
# Why not more: the engine also keeps a dead serve's actors for the lost threshold, so after a serve that was killed
# and started again its existing actors are unreachable for about that long (measured: a call after a restart took
# ~10 s at 7000, ~25 s at 30000, over 60 s at 60000). And the engine exits by itself once the whole machine slept past
# its own 30 s lease, so more than 30 s would only help when serve alone is paused.
# Set before the launch record below, so an engine that serve restarts in place keeps them.
export RIVET__PEGBOARD__NODE_LOST_THRESHOLD="${CAPCOMD_ENGINE_NODE_LOST_THRESHOLD_MS:-30000}"
export RIVET__PEGBOARD__NODE_PING_TIMEOUT="$RIVET__PEGBOARD__NODE_LOST_THRESHOLD"
# - RIVET__STORAGE__COMMAND_TIMEOUT_MS: how long one storage command may take. By default it is cut off at about 5 s, and on an
#   engine with some weeks of history the first one of a start (registering serve's envoy) took longer: it was refused
#   ("request_deadline_exceeded"), rivetkit gave up after 30 s and stopped the engine, and every start after it did the
#   same, so the daemon never came up again (seen 2026-12-28 on 3.1.1; with 60 s the same data was up in 21 s).
#   CAPCOMD_ENGINE_COMMAND_TIMEOUT_MS (milliseconds) overrides it.
export RIVET__STORAGE__COMMAND_TIMEOUT_MS="${CAPCOMD_ENGINE_COMMAND_TIMEOUT_MS:-60000}"
# And how rivetkit launched it, so `capcomd serve` can start it again in place when it exits under rivetkit (rivet-engine
# 3.x fences itself and exits when the machine slept past its topology lease; rivetkit doesn't restart it): this
# script's argv, and only the RIVET__* settings rivetkit gave it (the rest of the environment, API keys included, is
# serve's own and never written). NUL-separated, owner-only.
if [ -n "$DATA" ]; then
  (
    umask 077
    printf '%s\0' "$0" "$@" > "$DATA/engine-launch.argv"
    for v in $(env | sed -n 's/^\(RIVET__[A-Za-z0-9_]*\)=.*/\1/p' | sort -u); do
      eval "printf '%s=%s\\0' \"\$v\" \"\${$v}\""
    done > "$DATA/engine-launch.env"
  ) 2>/dev/null
fi
exec "${CAPCOMD_REAL_ENGINE:-$CAPCOMD_TEST_REAL_ENGINE}" "$@"
