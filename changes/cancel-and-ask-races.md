Kind: fix

# CHANGELOG

- An agent cancelled while it is still setting up (its machine destroyed during the clone or its CLI's install) now
  ends as cancelled, with a cancel in its trace, instead of failing with a git or install error.
- An agent that asked a question is no longer cancelled when its parent passes the question up to you and ends before
  the asker's own turn has finished ending: the question stays open for you to answer, and your answer continues it.
