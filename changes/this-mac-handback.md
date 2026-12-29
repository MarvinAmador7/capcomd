Kind: fix

# CHANGELOG

- On This Mac, helpers running Claude Code can hand back their full report again: what they changed, what they checked,
  the risks and what is left for you to decide. Claude Code's sandbox was refusing capcomd's own request folder, so only
  a plain summary came back. Only that agent's request folder is opened; if you set `CAPCOMD_HOST_CLAUDE_SETTINGS`
  yourself, your settings are used as they are.
- Those helpers now report with the `capcomd` command. Claude Code refused the matching capcomd tools, because nobody
  can approve a prompt in a helper's session.
