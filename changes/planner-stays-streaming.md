Kind: feature

# CHANGELOG

- On This Mac, the planner's Claude stays running between your messages, so it starts answering a follow-up in about
  1 to 2 seconds. It ends when you archive or cancel the run, when capcomd stops, or after 24 hours without
  a message (at most 10 stay at once). If it is gone, your next message starts it again on the same
  conversation.
- On This Mac, Claude's replies appear as it writes them, in the desktop app and in the run's event stream
  (`?thread=1`: the same `agent.thread_item_changed` item, `status: "open"`, with a growing `text`). Other places and
  other agents still show each message once it is finished.
- The desktop app's thread can show tool calls, as stacked icons that open into rows with their arguments and result,
  thinking with its time, file changes as diffs, and code with its language and a Copy button.
