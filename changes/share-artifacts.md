Kind: feature

# CHANGELOG
- **Share an artifact by typing an email.** The page goes up in your own Cloudflare account; connect it once with a key, and capcomd opens the form to make one, filled in. The people you add sign in with a code sent to their email and see the page, and nothing else of yours. Or choose **Anyone with the link**, who can only look.
- **It stays fresh while this Mac is awake.** Your Mac draws the page and sends it: its numbers about once a minute while somebody has it open, and every half hour otherwise. When the Mac is asleep or offline, the page says from when it is. Your sign-ins, keys and the page's code never leave your Mac, and visitors can't use the page's actions.
- **Changes show right away, or when you say so.** A new version goes out once it is made, unless you choose to send each one yourself. A version that reads a service those people haven't seen waits until you say yes.
- **People can write on a part of the page.** It becomes a conversation there, which everybody you named sees by name, without addresses. Press the faces beside the part to open it. Reply, or press **Ask** to hand all of it to the page's agent: no agent sees what they wrote until you do.
- **The agent can ask in the conversation.** You or the visitor can press one of its answers. If they write something else, press **Use Ana's answer** to pass it on, or write your own. With the page closed, its question waits in **Artifacts**.
- **Done, and a history.** Anybody in a conversation can press **Done**, and **Open again**. The button at the top of the page lists them all with what came of each, and **See how it was** shows the page before that change. The thread of the agent that made the page shows a line for each one it was asked about; press it to open the conversation.
- **Agents can ask to share a page, and only you can do it.** Their request shows in the thread with who it is for and why.
- **Stop sharing** closes the page at once and removes it from your Cloudflare. Deleting an artifact stops sharing it too, and putting it back doesn't share it again. Disconnect Cloudflare in **Settings → Keys**.
- For agents: `capcomd artifact share <id> --with ana@example.com --why "…"` (or `--anyone`). For apps: `shares`, `talks`, `shareAsks` and `hosts` in `GET /v1/artifacts`, and the routes beside it.
