Kind: feature

# CHANGELOG

- Desktop app: Settings › Accounts › Cloud has a **Connect boxd** button in place of "Set Up…" in Terminal. It signs
  you in through the browser, makes a key just for capcomd (named for this Mac, limited to one org) and keeps it in the
  Keychain. If the boxd tool is missing it asks before installing it; with several orgs it asks which one to use. Nothing
  to copy or paste. Needs a capcomd that can connect boxd; with an older one the card keeps its key row.
- Desktop app: clicking Cloud before boxd is connected now lands on that card with Connect boxd focused. When boxd
  connects, Cloud is picked and you are back in the composer. Closing Settings first changes nothing.
- Desktop app: **I have a key** is the fallback (headless Macs, CI, a shared org key): paste a key that starts with
  `bxd_`; capcomd checks it with boxd before keeping it. Once connected the card says who, which org and where the key
  is kept, with **Disconnect** and **Revoke the key in boxd**. A key that comes from capcomd's environment or from a
  boxd machine's own credentials is shown as such and can't be disconnected here.
