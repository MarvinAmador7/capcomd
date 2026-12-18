Kind: breaking

# CHANGELOG

- **Breaking:** Ready agents and checks start without waiting for a memory slot on This Mac or Docker. Legacy agent memory and host cap settings no longer limit concurrency. Use explicit profile limits to control child delegation. Desktop tests no longer check machine load before running.
