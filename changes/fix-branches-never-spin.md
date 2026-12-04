Kind: fix

# CHANGELOG

- The desktop composer's base-branch chip no longer gets stuck on "Pick a branch" with a spinner. Removing the project folder and choosing the same one again now reads its branches again, a capcomd that was still starting (or busy) when the app opened is asked again and the branches show once it answers, and a branch read that can't finish ends in words: "Couldn't read the branches. Try again." with a Try again item in the chip's menu (or "Update capcomd to use goal branches." for a capcomd that has none). The branch you picked and your goal text are kept, and Start is never held up by a read that failed.
