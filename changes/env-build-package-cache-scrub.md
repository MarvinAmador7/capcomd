Kind: fix

# CHANGELOG

- `capcomd env build` no longer refuses to snapshot a project whose dependencies include `bun-types`: the package manager caches (`~/.bun/install/cache`, pnpm, yarn) hold public packages' docs with placeholder tokens that tripped the credential check, so they are now removed before it runs, as warm templates already did. Credential-shaped data anywhere else is still refused.
