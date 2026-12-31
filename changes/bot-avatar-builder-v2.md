Kind: feature

# CHANGELOG

- Redesigned the Bot Avatar Builder with the unified Boop Avatar Engine (`avatar/2`), giving every bot a tactile sculpted silhouette (16 shapes), 3 eye styles (`classic`, `capsule`, `wide`), 36 canonical expressions mapped to live agent states, and 2D/3D presentation rendered identically across the macOS desktop app, menu bar panel, and `/bots` web studio.
- Added 12 flat color swatches (`mode: "flat"`) and 45 curated pure-SVG skins (`mode: "skin"`) across 6 families — **Luminous Mineral** (10 translucent glass-stone skins with analytic Gaussian caustics, concentric Fresnel rims, and chromatic ground halos), **Glaze**, **Glass**, **Hardware**, **Craft**, and **Organic** — all rendered without SVG blur filters for crisp scaling from `14px` favicons to `512px` exports.
- Added dual-layer avatar preferences: choose a global default mode, view, and eye style in **Settings → General → Bot Avatars**, or customize and pin individual profiles in **Team** (stored under `identity.avatar` in profile YAML, with backward-compatible v1 `identity.avatar.seed` and legacy v2 migration support) and during profile proposals.
- Advertised `profiles.avatar.v2` in daemon capabilities and propagated profile avatars (`avatar` and `avatarSeed`) onto spawned run agents so active reels, sidebars, threads, and the menu bar panel display each agent's configured avatar.
