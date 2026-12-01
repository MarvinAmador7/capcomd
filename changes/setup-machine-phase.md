Kind: fix

# CHANGELOG

- An agent's activity now reads "Starting the machine" while its machine is actually being made or woken. Before, that
  phase was reported only once the machine was already up, so it flashed by and the agent showed no activity at all
  while its machine started.
