Kind: feature

# CHANGELOG
- **A finished thread ends with what it made.** One card under the last answer says which files changed, who reviewed it, what nobody checked and what isn't in it. Pictures show themselves. Its main button is the next step: **Open pull request**, or **Bring it up to date** when the base branch changed the same files. Once the pull request is open, the same card links to it.
- **Review the changes beside the thread,** file by file, with who made each one and why. Press a line to ask about it: your question goes to whoever wrote it.
- `GET /v1/runs/{runId}/goal/patch?path=` gives one file's changes on the goal branch, and `compare.conflicts` in `GET /v1/runs/{runId}/goal` names the files that would conflict with the base as it is now.
- A pull request capcomd opens no longer says "checks passed" for work in a project that has no checks: it says none were recorded.
