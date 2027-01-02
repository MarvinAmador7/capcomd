# The vault: keys agents use without seeing them

A person gives capcomd a key once (Resend, Stripe). From then on an agent names the key, capcomd makes the request with
it, and only the answer comes back. Code: `src/vault`; the app: `apps/menubar/rune/src/view/vault.rs`; what agents read:
`src/vault/guide.md.txt` (`capcomd vault guide`).

## How a key is used

| | What happens | Who sees the key |
|---|---|---|
| `capcomd vault call resend https://…` | The daemon checks who asks, adds the key, sends the request, returns the answer | Only the daemon |
| `capcomd vault run cloudflare -- wrangler deploy` | The command gets the key in an environment variable. Only for a key given with that warning | The daemon and that command |

It works the same on This Mac, in Docker and in the Cloud, for Claude Code, Codex and fx: the request reaches the daemon the
way every `capcomd` command does. So it needs the computer running capcomd to be awake.

**Who may use what.** Every agent already has its own short-lived token, dead when it ends. The daemon reads the run and
project from it, never from what the agent says. A key works in the projects it was given for (or all, if the person chose
that), and goes only to the exact sites it was given for, over https. Anything new (a key, a site, a project, letting a
command read it) is a card for the person, and allowing it does what the card says: a request never changes once it is
shown, and a new value changes nothing but the value. An agent can keep a key it created, and a person's key never goes
into one of those, since the agent chose its sites. A run nobody is watching does the rest and leaves the card.

**Limits of a call.** No redirects are followed. A site's address is looked up once and must be a public one. 60 seconds, and
150,000 characters of answer. The key is removed from the answer, also when a service sends it back encoded or escaped
(not when it sends it back reversed or in pieces). One `capcomd vault call` is sent once, also when its answer is lost or
capcomd restarts meanwhile. An agent that runs the command again sends it again: for payments and the like it should add
the service's own `Idempotency-Key`.

**Pages.** A page an agent made (an artifact) can read with a key too: `"needs": {"stripe": "key"}` gives its views
`stripe.get(url)`. A person allows each page for each key, on top of the project having it. The page's process asks the
daemon, which adds the key and sends the request with the checks above, GET and HEAD only; the key never reaches the page. What
was allowed is tied to the project, that saved key and that page. Before the page exists it waits for the agent that asked,
in its thread, under that name; the first page made so takes it, and it stays with that page when it is renamed. It is read
again for every request, so turning the key off for the page, removing the key or taking the project off it counts at once,
and a key saved again under the same name has to be allowed again. An agent of the same project can change what an allowed
page shows, as it can use the key itself. Uses by an open page are written down together, at most once a minute. Code:
`src/artifacts/keys.ts`.

## Where it is

In the state directory (`~/.capcomd`): `vault.json` (names, sites and projects are plain; each key is sealed with AES-256-GCM
together with where it may go, so editing the file can't widen it), `vault.key` (what opens them, `0600`) and
`vault-log.jsonl` (each use: who, when, which site; never a key). `artifact-keys.json` (`0600`) says which pages may read with which key;
it isn't sealed, and it holds no key. The daemon and each run's process write there one at a
time (`vault.lock`).

## What it protects from, and what not

It keeps keys out of threads, logs, artifacts, repositories, and Docker and Cloud machines (except for a command you let
read one). It does **not** keep them from a program that runs as you on this Mac and goes looking, which includes an agent
on This Mac: it could open the same files capcomd does. Nor from misuse at a site you allowed. So give it limited keys
that are easy to replace. "Only in this project" goes by the project's repository address as its `.capcomd/config.json` or
git remote gives it, so don't run agents in a copy of a project you don't trust. Keeping the vault under a macOS account of its own is the planned next step.
