# Change notes

Each pull request that users would notice, or that changes the plugin spec, adds one file here instead of editing
`CHANGELOG.md` or the spec's §18 table. Parallel pull requests then never conflict over those lines.

Name the file after the change, in lowercase (`plugin-api-routes.md`). It starts with its kind, then has one or both
sections:

```markdown
Kind: breaking

# CHANGELOG

- Plugins can serve their own API routes at `/v1/x/<plugin>/<path>`.
- **Breaking:** `capcomd plugins list` no longer prints … ; use … instead.

# Spec

With plugin API routes: what changed in the spec, as one §18 row (no `|`).
```

The kind is one of:

- `feature`: something new or changed that users can use (a command, a flag, an option, a screen, new output);
- `fix`: something that didn't work as it should and now does, with nothing new to learn;
- `breaking`: something users must change on their side. Its bullet starts with **Breaking:** and says what to do
  instead, and a note with a **Breaking:** bullet is `breaking`.

A note that mixes kinds, like the example, takes the strongest (breaking, then feature), or becomes two notes. The kind decides which
release can ship it: an rc or a patch takes only fixes (`bun scripts/release-stage.ts`, the commits-and-releases skill
→ Release channels), so don't call a feature a fix to get it into one.

The `# CHANGELOG` bullets are written for users, as AGENTS.md says. The `# Spec` text becomes a §18 row; its number
and date are given when the notes are folded, so refer to the change by what it does, not by a row number.

`bun scripts/changes.ts` lists the pending notes and `--check` validates them (CI runs it). At a release,
`bun scripts/changes.ts fold` moves every note into `CHANGELOG.md` under `## Unreleased` and into §18, and deletes the
files (AGENTS.md → Releases, step 2). It keeps the kinds in one `<!-- kinds: <note>=<kind> … -->` line under the
heading, where `scripts/release-stage.ts` reads them later; leave that line in its section when you edit the notes.
