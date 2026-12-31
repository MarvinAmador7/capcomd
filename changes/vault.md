Kind: feature

# CHANGELOG
- **Give an agent a key without putting it in a message.** When an agent needs one (Resend, Stripe…), it asks with a card in the thread: paste the key and press **Save**. The agent uses it by name and capcomd adds it to the request, only for the sites on the card and only in that project, unless you choose every project. You are asked once; scheduled work can use it without you.
- **A key typed into a message is caught before it goes.** capcomd holds the message and offers **Save it**, which puts the key in the vault and its name in the message, or **Send anyway**. If you already have a key for that service, it offers **Replace it**. It knows the keys of common services, not every key.
- **Settings → Keys** lists your keys and connections: where each is used, in which projects, and when it was last used, with **Replace…** and **Remove…**. A saved key is never shown again.
- Some command-line tools must read the key themselves. The card says so in amber before you save it.
- **For agents:** `capcomd vault list`, `call`, `ask`, `run` and `save`, on This Mac, Docker and Cloud (`capcomd vault guide`).
- Keys are encrypted on this Mac, but another program running as you could still read them if it went looking. Save limited keys that are easy to replace.
