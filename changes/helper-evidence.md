Kind: feature

# CHANGELOG

- Agents can attach files that prove their work: `capcomd evidence add shot.png --summary "The page with a refused card"`, or the `evidence` tool. Helpers are told to attach a picture when they change something a person can see. The record says which agent attached it (`agentId` in the API). An attached file never counts as a passed check. At most 4 MB each.
- `capcomd evidence add` records a PNG, JPEG, GIF or WebP file as an image instead of as unknown bytes.
