Kind: feature

# CHANGELOG

- In the desktop app, press an agent's face on its page, or on the card that suggests someone new, to build it part by part: colour, head, eyes, mouth, what's on top, ears and visor. Every tile shows that agent wearing the part, and you can see how the face looks resting, working, asking and done. Each press is saved; **Undo** goes back one at a time and **Shuffle** draws a new face unlike the rest of the team. It says when a face is easy to mix up with a teammate's.
- A profile can name the parts of its face: `identity: { avatar: { parts: { eyes: happy, accessory: cap } } }`. Parts it doesn't name are drawn from `seed`, as before, and agents nobody edited keep the face they have.
- Fixed: a change made on an agent's page while the one before it was still being saved could be lost.

# Spec

`identity.avatar` takes `parts` (additive): a map of the bot's slots (`palette`, `head`, `ears`, `screen`, `eyes`, `mouth`, `blush`, `antenna`, `accessory`) to part ids, beside or instead of `seed`. Served as `avatarParts` wherever `avatarSeed` is; written as the field `identity.avatar.parts` (capability `profiles.avatar.parts`)
