Kind: fix

# CHANGELOG

- An agent's question is never cut short any more. A long question used to be silently trimmed (at 500 characters) before it reached you, so you could be asked to approve a plan whose last part was missing. Now an ask that is over a limit is refused and the agent is told which part is too long and to ask again briefly (a plan or details go in its own reply, which shows in the thread as markdown). The limits are: the question 1,500 characters, an option or the recommended answer 300, the reason (`--why`) 1,200, what waits on it (`--holds`) 400, and 5 options besides the recommended one. The same limits hold for the reason and "what waits on it" of a profile an agent proposes.
