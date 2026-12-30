Kind: feature

# CHANGELOG

- Redesigned the Bot Avatar Builder with Engine v2 (`avatar/2`), adding four deterministic avatar collections — **Pixel**, **Sculpted**, **Geometric**, and **Aura** — rendered across the macOS desktop app, menu bar panel, and `/bots` web studio.
- Added six procedural surface finishes (`flat`, `matte`, `ceramic`, `metallic`, `glass`, `blueprint`), seven size-adaptive textures (`none`, `grain`, `dither`, `scanline`, `brushed`, `grid`, `holo`), four backdrops (`none`, `squircle`, `disc`, `plinth`), ten high-contrast palettes, and nine curated studio presets.
- Added dual-layer avatar preferences: choose a global default collection and surface in **Settings → General → Bot Avatars**, or customize and pin individual profiles in **Team** (stored under `identity.avatar` in profile YAML, with backward-compatible v1 `identity.avatar.seed` support) and during profile proposals.
- Advertised `profiles.avatar.v2` in daemon capabilities and propagated profile avatars (`avatar` and `avatarSeed`) onto spawned run agents so active reels, sidebars, threads, and the menu bar panel display each agent's configured avatar.
