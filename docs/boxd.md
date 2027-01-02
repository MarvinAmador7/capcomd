# boxd sandbox provider

Select boxd when you need a cloud VM. The [provider guide](providers.md) compares it with local execution.

## Selecting it

```sh
export CAPCOMD_SANDBOX=boxd
capcomd env build
capcomd auth login claude
capcomd auth status claude
```

Connect a boxd account first. Use the agent login that matches the selected profile.
The [provider implementation](../src/providers/boxd.ts) reads the account settings below.

## Connecting a key

Three ways to get a key capcomd keeps, all ending in the same place (the OS keychain, else a 0600 file
`~/.capcomd/credentials`, with `boxdKey` in `~/.capcomd/config.json` saying which):

- `capcomd setup` in a terminal (it asks first, and also makes boxd the sandbox your CLI uses, `CAPCOMD_SANDBOX`);
- **Connect boxd** in the app, which runs in the daemon (`src/api/boxd-connect.ts`, capability `sandboxes.connect`);
- a key you made yourself, pasted into the app (`PUT /v1/sandboxes/boxd/key`) or exported as `BOXD_API_KEY`.

The first two make the key the same way (`src/providers/boxd-account.ts`): the boxd CLI's own sign-in, then
`boxd auth keys create capcomd-<this Mac's name>` (fenced to one org, revocable on its own; with several orgs and none
active you pick one), checked with boxd before it is kept. The key is never shown, logged or put in a message. Connect
boxd does not change your default place (Local stays the default; a run picks Cloud), and a running daemon uses the key
the moment it is kept: no restart.

The API (every route needs the `configure` scope):

| route | does |
|---|---|
| `GET /v1/sandboxes/boxd/connect` | where it stands: `idle` (with `cli: {installed, loggedIn}`), `needs-install`, `installing`, `waiting-for-signin` (with `signinUrl`), `choose-org` (with `orgs`), `making-key`, `connected` (`user`, `org`, `keyName`, `storedIn`), `failed` (`reason`, `step`). Poll about every 500 ms while a flow runs |
| `POST /v1/sandboxes/boxd/connect` `{installCli?, org?}` | start the flow, or return the one running. A missing boxd tool stops at `needs-install` until a POST says `installCli: true` |
| `POST /v1/sandboxes/boxd/connect/cancel` | kill the installer or sign-in; back to `idle` |
| `DELETE /v1/sandboxes/boxd/connect` `{revoke?}` | forget the key; with `revoke`, also `boxd auth keys rm <keyName>` |
| `PUT /v1/sandboxes/boxd/key` `{key}` | a key you made: checked with boxd, then kept; a rejected key stores nothing (422) |

What it runs, and what it won't:

- **Install**: `curl -fsSL https://boxd.sh/downloads/install.sh | sh`, as the daemon does it (it downloads the script
  itself, so a failed download stops there, and runs it with `sh -s`). The URL is fixed in the daemon; no request
  names another. It runs only after the person agreed (`installCli: true`), for them only, with no terminal to ask on:
  boxd's installer then installs the binary alone (`~/.local/bin/boxd`: no shell rc edits, no `sudo`). It verifies the
  binary's checksum itself, and sends boxd's own anonymous install event unless `BOXD_TELEMETRY=0` or
  `DO_NOT_TRACK=1` is set where capcomd starts.
- **Where the tool is**: a service's PATH (launchd, systemd) doesn't include `~/.local/bin`, so capcomd looks there
  (and in `BOXD_INSTALL_DIR`, Homebrew's bin) after PATH; `CAPCOMD_BOXD_CLI` names it outright.
- **Is anyone signed in** (`idle`'s `cli`): read from the tool's own `credentials.json`, never by running it. `boxd auth
  --json` with no sign-in doesn't just say so: it starts one ("Not logged in. Let's fix that.": the browser opens, a
  device is registered), so a status poll would open windows. The flow runs it only when the file says someone is
  signed in (to read the orgs), and after `boxd auth login`.
- **Sign-in**: `boxd auth login` opens the browser itself and prints the page it opened
  (`https://app.boxd.sh/?session=…`), which `signinUrl` carries for an "Open again" button (only boxd.sh pages over
  https are ever offered). Five minutes at most.
- **Children**: killed on cancel and when the daemon stops. They run without `BOXD_API_KEY` in their environment, so
  the person's sign-in, not an old key, is what they speak for. One flow at a time per daemon.
- **Never touched**: a `BOXD_API_KEY` in the environment the daemon started with (reported as `storedIn:
  "environment"`; Disconnect refuses with a reason), and a boxd machine's own credentials (`storedIn: "machine"`).

## Two capcomds, one boxd account

- **Key**: each `CAPCOMD_HOME` has its own keychain item (`src/config/keychain.ts` `keychainAccount`), so connecting or
  disconnecting one never touches the other's. `~/.capcomd` keeps the item named `capcomd`. A home that saved its key
  before this still reads that item until it saves its own.
- **Agent logins**: these are saved under one name per account (the secret `CLAUDE_CODE_OAUTH_TOKEN`, the image
  `capcomd-auth-<agent>-<env>`). `capcomd auth login` first tries the one that's there and uses it when it answers
  (`shared` in `auths.json`). Logging out of a shared login forgets it here and leaves it on the account. The capcomd that
  made a login does remove it when it logs out, and the others then log in again. `--force`
  makes a new login, or deletes the shared one, for every capcomd on the account.

## Inside a boxd machine: no key needed

An agent that runs capcomd from its own boxd machine (Hermes on boxd, say) needs no `BOXD_API_KEY`. A machine that
isn't isolated has a metadata service (`http://<gateway>:9002/v1/auth/token`) that mints short-lived credentials for
the org that owns it, and the boxd SDK uses them when it has no key. capcomd checks for that token
(`src/providers/boxd-machine.ts`; the `BOXD_VM_*` env vars are only a hint) and then:

- `capcomd setup` skips the key step ("none needed: inside boxd machine X: using its credentials"); in a terminal it
  asks first. `capcomd setup check` and preflight say the same.
- `capcomd setup` records the machine in `~/.capcomd/config.json` (`CAPCOMD_BOXD_MACHINE`, applied by every capcomd
  process at start), because processes that don't inherit the login shell lose the `BOXD_VM_*` hints: the
  `capcomd mcp` that Hermes starts (Hermes passes a stdio server only `PATH`, `HOME` and a few more) and the engine
  as a systemd service. It is a hint like the others: the metadata token is still the test.
- An explicit `BOXD_API_KEY` still wins.
- From a *shared* machine, boxd's credentials can't read secrets or other members' private machines: `capcomd
  secrets sync` and a Claude login kept as a boxd secret need a key there (a login kept in its auth snapshot works).

**Agent VMs never get these credentials.** Isolated machines are refused ("VM is isolated", 403), every VM capcomd
starts for an agent is isolated, a snapshot's isolation is inherited, and `BoxdProvider.ensure` refuses to create
or hand out a VM that isn't (checked live on 2026-10-24: an isolated VM got 403 whatever its egress; one that wasn't
isolated got a token that could list the org's machines). `scripts/boxd-isolation-check.ts` repeats the check
(`scripts/mac-agent-ops-e2e.sh` runs it).

## Idempotent create, crash-safe

The SDK's `machines.create` has **no idempotency-key parameter**. Capcomd gets the same guarantee this way:

1. The VM **name** is derived from the idempotency key: `relay-` + the first 16 hex characters of sha256(idemKey).
   The worker's key already contains run, worker and epoch (`relay-<run>-<worker>-e<epoch>`).
   Machine names are unique, so the name serves as the idempotency key.
2. A SQLite ledger (`boxd_vms`: idem_key → name, vm_id, state) gets an intent row (`creating`)
   **before** `create`. The returned VM id is written (`created`) **before** the VM is used:
   before `setEgressAllow`, exec or anything else.
3. On retry, `ensure` reuses (a) the VM id in the ledger, else (b) the machine found by its
   deterministic name. Case (b) covers a crash after create but before the record. A `ConflictError` on
   create (we lost a race to our own earlier attempt) adopts the machine with that name.
   A recorded VM that is gone or `failed` is recreated.
4. `deleteAfter = ttlSeconds` is set on create. boxd enforces it, so a VM is deleted even if
   capcomd dies and never calls destroy.

## Egress

boxd treats an empty allowlist as **unrestricted**. Capcomd therefore:
- refuses an empty or blank `egressAllow` with `SandboxConfigError`, before any create;
- always calls `setEgressAllow(id, list)` right after create or reuse, before first use. This also matters
  because a VM restored from a snapshot starts unrestricted;
- fails if boxd echoes back an empty list.

`create` takes no allowlist, so the window between create and setEgressAllow has no exec in it.

## Hibernation / keepalive

boxd auto-hibernates idle machines. While capcomd holds a VM, a keepalive timer (default every
30 min, which is well inside the 4h hibernation window; `keepaliveMs`) runs `exec true`. An exec is
inbound, so it resets the idle clock. The timer is unref'd and stops on suspend and destroy. If a VM is
found `hibernated` or `suspended` anyway, `ensure` and `waitReady` wake or resume it.

## Git credentials: never in the VM

No git credential ever reaches a VM (docs/spec/plugin-api.md §11.7). An exec gets exactly the env capcomd passes,
and capcomd runs no network git in a VM: the host fetches the run's repository into its own mirror (with the host's
git credentials) and uploads a bundle the VM reads; to push, the VM bundles the commit, the host downloads it into the
mirror and pushes it to the repository's URL. Before, a git exec got the GitHub token through a per-exec hook
(`gitCredentials`), so anything an agent planted in its VM (a credential helper, `url.*.insteadOf`, a hook, a `git`
on its PATH, a process reading another's environment) could take it; the hook is gone.

### Big repositories

The host's mirror is kept between runs (`<state>/host-git`, one per repository URL), so only its first fetch is big.
That fetch ends only when git has reported no progress for `CAPCOMD_GIT_STALL_SECONDS` (default 300), or at
`CAPCOMD_GIT_FETCH_MAX_SECONDS` (default 3 hours), never at a fixed 10 minutes. A bundle goes to the VM, and a pushed
one comes back, a chunk at a time from disk (`CAPCOMD_TRANSFER_CHUNK_BYTES`, default 8 MiB), never whole in memory.
While a transfer lasts, every 15 seconds (`CAPCOMD_TRANSFER_PROGRESS_SECONDS`) it says how far it is: in the agent's
log (`capcomd logs <run> <agent>`: `[capcomd] git clone: uploading 120.0 MB of 478.0 MB (25%) to the sandbox, 5m 08s
at 0.39 MB/s`), in engine.log, and as `git.progress` events on its `git.clone`/`git.fetch`/`git.push` span, which also
records the bytes moved (`git.bytes`). `capcomd env build` prints the same lines.

## Project templates

Set a project up once, and every agent after that starts on a ready checkout: the counterpart of Docker's warm
workspace (docs/providers.md), and of Conductor's cloud snapshot plus setup script.

```bash
capcomd env build --project        # in the project's checkout, or --repo URL; prints its progress as it goes
capcomd env templates              # each project's template: age, size, commits behind, the delta an agent gets now
capcomd env templates rm --repo URL
```

- **What it is.** A snapshot per project (`capcomd-env-<base>-<project>-<build>`, where `<base>` is the env build of
  the same agent CLI pins without a repository, so the existing `capcomd-env-…` snapshots keep working) whose VM has
  the project's whole history (every branch, as a bundle from the host's mirror: no git credential in the VM or the
  snapshot), the default branch checked out at `/var/tmp/capcomd/template`, the agent CLIs, and the project's setup
  step run in it: `CAPCOMD_SETUP_COMMAND` (put it in the project's `.capcomd/config.json` `env`, like
  `CAPCOMD_TEST_COMMAND`; a run records it), else the lockfile's install. The setup step must leave the tracked tree
  as it was (write dependencies to ignored paths); if it fails, the build fails and the template stays what it was.
  `CAPCOMD_SETUP_EGRESS` (comma-separated) adds hosts it may reach to github.com, registry.npmjs.org and nodejs.org;
  any of them that reaches a domain a host-bound secret is bound to (the domain, a wildcard over it, or `*`) is left
  out, and a build left with no host at all is refused.
- **Agents.** An agent's VM boots from its project's template (unless its profile names an environment, its plan login
  is kept in a snapshot, or `CAPCOMD_ENV_SNAPSHOT`/`CAPCOMD_ENV=image` is set), and the host sends it only what changed
  since the template was built: a bundle of `<template's branch tips>..<their tips now>` plus the ref it needs. It works
  in the template's checkout in place, exactly as a fresh clone would (same branch, tree and commit). Its log says
  `[capcomd] workspace: the project template's warm checkout, in place (… ms, 0.4 MB from the host)`.
- **When an agent clones instead.** Without a template it can boot from (none yet, or one built for other agent CLI
  versions) its VM boots from the base env and clones the whole repository, as before. On a template it can't use in
  place (its lockfile no longer matches, the target's history lost its commit, or a retry in the same VM finds it used
  by the first attempt) the clone borrows the template's objects, so the host still sends only what they lack. Except
  for the retry, the worker then starts a rebuild in the background, unless the branch the template was built from is
  still where it was (a run on another target branch, or an agent's own branch with another lockfile: a rebuild would
  make the same template, so it says so and skips it); the run never waits for it.
- **Refresh.** A template is rebuilt in the background (one build per project at a time, `capcomd env build --project`
  included, none within an hour after one failed) when an agent couldn't use it, when an agent's delta passed `CAPCOMD_TEMPLATE_REBUILD_MB` (default 50),
  and once a day for every template whose repository moved (the daemon's timer, `CAPCOMD_TEMPLATE_REFRESH_HOURS`, 0 to
  turn it off). `CAPCOMD_PROJECT_TEMPLATES=manual` leaves rebuilds to `capcomd env build --project`; `off` stops using
  templates. A rebuild never overwrites a snapshot: it makes a new one, keeps the one it replaced (agents may be booting
  from it), and deletes the one before that. capcomd deletes only snapshots its templates ledger (`templates.json` next
  to `envs.json`) says it made as templates.
- **Size.** What a template adds, its checkout plus the agent home, is at most `CAPCOMD_TEMPLATE_MAX_GB` (default
  10); a bigger one is refused before the snapshot. boxd's snapshot size (what `env templates` shows) also counts the
  base image, about 8 GB.
- **The setup step runs the repository's code.** The build VM is isolated like an agent's, holds no git credential,
  and passes the env build's secret scan before it is snapshotted. An org-scoped host-bound secret (`capcomd secrets
  sync`, a Claude login kept as a boxd secret) still puts its placeholder (`bxds_…`) in every VM of the org, the build
  VM's too. The placeholder isn't the secret: boxd swaps in the value only on a request to the domain the secret is
  bound to, from a VM allowed to reach that domain. So a malicious install script that reads it could, at most, spend
  it against that domain (call the Anthropic API on your key, say), or write it into the snapshot, where agents' VMs
  have it in their environment anyway. capcomd closes the first: the build VM's egress leaves out every host that
  reaches a domain a secret of the place is bound to (the build says which it left out), and the setup step runs with
  those variables unset. As `capcomd env build` does, the build also refuses to snapshot a VM holding the value of an
  agent API key set on your machine. What a repository's install can always do is plant files in the checkout and its dependencies that run later
  in agents' VMs, which the repository's own code can do anyway: agents work on it.

## Typed errors (`src/providers/boxd-errors.ts`)

| class | from |
|---|---|
| `SandboxQuotaError` | `RateLimitError` / gRPC RESOURCE_EXHAUSTED |
| `SandboxTimeoutError` | gRPC DEADLINE_EXCEEDED, or a waitReady timeout |
| `SandboxHibernatedError` | an exec refused while the VM is hibernated/suspended, or a wake that failed |
| `SandboxNotFoundError` | `NotFoundError` / gRPC NOT_FOUND |
| `SandboxConfigError` | a local refusal (empty egress, missing key) |

## Destroy

`destroy` is idempotent (NotFound counts as done) and marks the ledger row `destroyed`.
`executeRun` calls `teardownRun` (worker `drainWorker` → `provider.destroy`) whenever a run ends
`completed`, `failed` or `cancelled`. `capcomd cancel` does the same. `drainWorker` now also resumes a drain
that crashed between DRAIN and VM_DESTROYED.

## Tests

- `tests/providers/boxd.test.ts`: 12 unit tests against a mocked SDK (`bun test tests/providers/boxd.test.ts`).
- `tests/providers/boxd.live.test.ts`: the live test, skipped unless `BOXD_API_KEY` is set. It creates an isolated VM
  with allowlist `["example.com"]`, runs `uname -a && echo ok`, checks that example.com is reachable and
  www.google.com is blocked, destroys the VM and checks it is no longer listed. `afterAll` destroys any VM it
  created even when an assertion fails.
