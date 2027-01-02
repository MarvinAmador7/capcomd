Kind: fix

# CHANGELOG

- Stopping an agent and writing to it right away no longer ends its new work at once: what was left of the stopped
  attempt could be recorded as the end of the new one, which then showed as done.
