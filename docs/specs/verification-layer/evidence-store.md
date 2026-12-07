# Evidence store

Status: proposed. Read [model.md](model.md) §4 for the `Evidence` record.

## 1. Why a store

Observed:

- A check's output survives as its last 4,000 characters `[repo src/merge/verify.ts:28]`; a reused pass keeps
  1,000 `[repo src/merge/verify.ts:69]`. To learn why checks failed the owner rebuilt the environment by hand
  from the source `[friction]`.
- A worker's red output went to `/tmp/w1-evidence/`, outside the repository, the checkout and the run; the
  reviewer could not be pointed at it `[friction]`.
- The hand-back has an 8 KB limit and a worker dropped two caveats to fit `[friction]`.
- capcomd has lost disks to leaked temp folders and build output `[memory agent-disk-cleanup]`.

So: evidence lives with the run, is addressed by content, is bounded, and is cheap to read a little of.

## 2. Layout

Under the daemon's state directory `[repo src/utils/home.ts:30]`:

```
<state>/evidence/
  blobs/sha256/<first 2 hex>/<64 hex>        # artifact bytes, written once, never modified
  runs/<runId>/records.ndjson                # one Evidence record per line, append-only
  runs/<runId>/index.json                    # derived: ids by claim, by verification; safe to delete
  key                                        # 32 random bytes, mode 0600; the seal key (§5)
```

The `evidence.recorded` event carries nine of the record's fields
([verifier-interface.md](verifier-interface.md) §6), not the record. The event log stays the
source of truth for *that it happened* (ADR-002); `records.ndjson` holds the full record so a reader needs one
file. `[assumption]` a lifecycle event's data should stay small; this is why the excerpt is not in the event.

Blobs are shared across runs: the same output stored twice costs once.

## 3. Bounds

All numbers are proposed defaults, settable under `evidence.*` in the user config; see
[open-questions.md](open-questions.md) Q6.

| Bound | Default | On reaching it |
|---|---|---|
| one text artifact | 8 MiB | keep the first 1 MiB and the last 3 MiB, insert one line `… <n> bytes elided …`, mark `kept: "head_tail"`, record the original size |
| one binary artifact (screenshot, tree dump) | 8 MiB | refuse; the verifier records `inconclusive/verifier_error` with the size |
| artifacts per record | 16 | refuse the 17th |
| one verification | 64 MiB | further artifacts are refused; records are still written |
| one run | 256 MiB | same |
| the store | 2 GiB | at daemon start and daily: delete blobs referenced only by runs that ended more than 14 days ago, oldest first, until under the bound |

Records are never truncated or deleted before their run is. A record without its `excerpt` is at most 4 KB
(the kernel rejects a larger one with `invalid_result`); the excerpt is at most 8 KB (40 lines of 200
characters) and is stored on the same line.

Every stored thing has a cleanup rule and appears in a storage report (`capcomd doctor` prints one line:
`evidence: 412 MB in 1,930 blobs, 38 runs; oldest 2026-11-21`). This is pine's bounded-disk rule, copied
`[src:pine]`.

## 4. Excerpts: cheap to read

Agents and planners read the excerpt, not the artifact. It is computed once, when the record is written.

For a text artifact the excerpt is at most 40 lines of at most 200 characters:

1. the first line matching the verifier's failure pattern, with 5 lines before and 14 after. The built-in
   pattern is `/(^|\s)(error|Error|FAIL|failed|✗|not ok|panic|Traceback)\b/`; a verifier may pass its own;
2. then `…`;
3. then the last 15 lines.

When nothing matches: the last 30 lines. ANSI escapes are stripped. Secrets are redacted with the existing
redaction (`ctx.auth.redact` `[repo docs/spec/plugin-api.md:1375]`) before the artifact is stored, not only in
the excerpt.

Today's "last N characters" keeps the summary of a passing run and often cuts the first failure, which is the
line a reader needs. `[believed]` Anthropic's guidance for tools that agents read asks for the same:
high-signal results, truncation with a pointer to more `[src:anthropic-tools]`.

## 5. Integrity: what the seal is and is not

`seal` = HMAC-SHA256 over the canonical JSON of the record (keys sorted, without `seal`), with `<state>/evidence/key`.

It protects against: a record edited after the fact; a blob swapped (the digest is in the sealed record); an
agent in a VM or container fabricating a `runner` record (it cannot read the key or write the store; it reaches
capcomd only through the in-VM CLI, which can add exhibits only, §7).

It does not protect against an agent running as the owner on This Mac with Full access. That agent can read the
key file. The owner chose Full access for their own machine `[memory host-full-access-default]`. On such a place
the seal detects accidents and lazy forgery, not an adversary. [independence-and-threats.md](independence-and-threats.md)
§2 lists this as a residual risk and says how a required claim can demand a place with a real boundary.

The seal is not a signature and makes no claim outside this daemon. Exporting attestations in in-toto form
`[src:intoto]` is a later option ([open-questions.md](open-questions.md) Q11), not part of v1.

## 6. Fingerprints and reuse

`fingerprint` = sha256 of: `subject.tree`, the recipe's `command`, `cwd`, `overlay`, `verifier.name`,
`verifier.version`, `environment.envId`.

A new attempt may be skipped, and the earlier record cited, only when all hold:

- the verifier is `hermetic`;
- an earlier record with the same fingerprint has outcome `pass`;
- the policy does not ask for `fresh` evidence for that claim.

A cited record is linked, not copied: the new verification's index points at the old `evidenceId`. Only passes
are reused, as today `[repo src/merge/verify.ts:30]`. Today's key is (tree, command) `[repo src/merge/verify.ts:60]`;
adding `envId` fixes reuse across places (a pass in a VM is not a pass on This Mac). `artifact`, `judge`,
`person` and `service` verifiers are non-hermetic by definition.

## 7. Surface

### Daemon API (proposed, harness.v1, additive)

| Route | Scope | Returns |
|---|---|---|
| `GET /v1/runs/{runId}/evidence?vfyId=&claimId=&outcome=&fields=&limit=&cursor=` | read | records without `excerpt` unless `fields` asks; newest first |
| `GET /v1/runs/{runId}/evidence/{evidenceId}` | read | one record with `excerpt` |
| `GET /v1/runs/{runId}/evidence/{evidenceId}/artifacts/{name}?from=&lines=&grep=` | read | text slice (at most 400 lines) or the bytes for a binary |
| `POST /v1/runs/{runId}/evidence` | steer | adds an **exhibit**: body `{ claimIds?, name, mediaType, data (base64) | text, summary }`; the record's `origin` is always `agent`, `verifier` is `{ name: "exhibit" }` |

No route writes a `runner`, `judge`, `person` or `service` record. Those are written only by the kernel from
inside a verification.

### CLI (works in a checkout and inside an agent's machine)

```
capcomd evidence list <run> [--vfy <id>] [--claim <id|kind>] [--failed] [--limit 20] [--json]
capcomd evidence show <evidenceId>             # record, verdict line, excerpt
capcomd evidence cat <evidenceId> [<artifact>] [--lines 120:180 | --grep <re> | --tail 60]
capcomd evidence add <file|-> [--claim <id>] [--name <n>] --summary <text>     # exhibit
```

Default output of `list`, one line per record (at most 20 lines, then a footer):

```
evd-3f9a12c0b7e411aa  fail          red-green  fails_without_change  1.9s  passes without the change: the test does not test it
evd-77b0e1d2c3a4f596  pass  R       command    checks_pass:unit      71s   1,412 pass, 0 fail
evd-0c1d2e3f4a5b6c7d  incon env     command    checks_pass:unit      8s    bun: not found on PATH
3 of 3. Narrow with --failed, --claim, --vfy. Full record: capcomd evidence show <id>
```

Column 3 is the strengths as letters (`R` reproduced, `D` discriminating, `I` independent) or the cause for a
non-pass. Sizes obey the output budget ([agent-tooling-and-tokens.md](agent-tooling-and-tokens.md) §2).

### MCP

One tool, `capcomd_evidence`, with `action: "list" | "show" | "cat" | "add"` and the same parameters. One tool
instead of four keeps the declaration small; pine reports that declaring tools as families roughly halved their
prompt cost `[src:pine]`.

## 8. How a reviewer and a planner use it

- The planner's wake message for a finished verification carries the decision line and at most three non-pass
  claim lines with their `evidenceId`. It never carries output.
- The reviewer's brief lists claim lines with evidence ids. Opening one is a `show` or `cat` call; each call is
  logged as an **examination receipt** on the reviewer's verdict
  ([independence-and-threats.md](independence-and-threats.md) §4).
- `capcomd verify --replay <evidenceId>` re-runs a record's recipe in the same place with the same checkout
  and prints the whole output: the built-in for "run a verify's checks by hand" `[friction]`.

## 9. Not in scope

- Video. Screenshots and accessibility-tree dumps only, until a claim needs motion.
- Remote blob storage. The cloud product may add it behind the same digest addressing.
- Cross-run search. `list` is per run; cross-run questions go through evals
  ([replay-and-evals.md](replay-and-evals.md) §5).
