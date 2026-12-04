Kind: fix

# CHANGELOG

- The desktop app's thread no longer shows "Thinking · 1s" rows that open to "Hidden by the CLI: it doesn't share this reasoning." A thought the agent's CLI doesn't share (or that is empty) is simply left out, and so are the calls' folding around it. While the agent is thinking right now you still see the live "Thinking" line with its seconds; it goes away when the thought closes with nothing to read. A run of thoughts where some can be read keeps its line and shows only those.
