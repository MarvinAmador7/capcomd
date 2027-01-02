Kind: feature

# CHANGELOG

- The bot page on the site (`/bots`) is now the Bot Avatar Studio, built on the new Boop avatar engine (`avatar/2`): pick one of 16 shapes, a flat color (12 swatches) or one of 45 skins in 6 families (Luminous Mineral, Glaze, Glass, Hardware, Craft, Organic), one of 3 eye styles (`classic`, `capsule`, `wide`), a 2D or 3D view and one of 36 expressions; keep a crew, share the link, and export the bot as SVG or PNG. Skins are drawn without SVG blur filters, so a bot stays sharp from a 14 px icon to a 512 px export.
- A profile can set its bot's whole look: `identity.avatar` in the profile file takes `shape`, `roundness`, `mode` (`flat` or `skin`), `color`, `skin`, `view`, `eyeStyle`, `eyeTint`, `knockoutEyes`, `crest` and `expression` beside `seed`. A profile with only `identity.avatar.seed` works as before, and an avatar block in the earlier v2 form (`collection`, `palette`, `surface`, `traits`) is read as the closest new look.
- The daemon says it has this with the capability `profiles.avatar.v2`: `GET /v1/profiles` rows, agents and `agent.spawned` carry `avatar` (the look the profile had when the agent was spawned) next to `avatarSeed`, and `PUT /v1/profiles/{name}` and profile proposals take the field `identity.avatar` (the look as JSON; `null` removes it). Changing only `identity.avatar.seed` keeps the rest of the look.
- The macOS app doesn't draw the new look yet: it keeps showing each profile's pixel bot, drawn from the same seed, and its "new face" click changes the seed without touching the look saved in the profile.
