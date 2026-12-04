Kind: fix

# CHANGELOG

- Starting a run now says what is happening. The composer shows "Starting your run…" (with a spinner in the Start button, which can't be pressed twice) and, after a few seconds, that it is still starting and then that it is taking longer than usual. The app waits up to 75 seconds for capcomd's answer instead of 30, and when a start still gets no answer it no longer says "Couldn't reach capcomd": it says capcomd is taking longer than expected, that the run may still start, and opens the run if it shows up. A start capcomd itself fails shows capcomd's reason. "Couldn't reach capcomd" is left for when nothing is listening, and your goal text stays in the field in every case.
