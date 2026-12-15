Kind: fix

# CHANGELOG

- A context consolidator no longer fails in a project whose `.gitignore` ignores capcomd's folder (`.capcomd/`): git
  refused to add its memory changes and the helper ended failed with a raw `git add` error. It now ends done, with no
  branch, and its result says that nothing was committed, which rule ignores `.capcomd/context/` (and where it is), and
  how to un-ignore it (replace `.capcomd/` with `.capcomd/*` and add `!.capcomd/context/` below it). The changes it
  proposed are listed in its result (`context.unstaged`), so consolidating again after the change commits them.
  capcomd never force-adds files past the project's own `.gitignore`.
