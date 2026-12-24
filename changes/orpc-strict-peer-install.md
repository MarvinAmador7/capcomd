Kind: fix

# CHANGELOG

- Installing capcomd with `npm install --strict-peer-deps` no longer fails with ERESOLVE on the `@orpc` peer
  dependencies: capcomd now pins all its `@orpc` packages to one exact version, the one it is tested against.
