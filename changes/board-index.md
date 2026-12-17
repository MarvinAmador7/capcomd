Kind: feature

# CHANGELOG

- `task work --next ACTION` now jumps directly to matching assignments, so an idle queue can return in one call. Keep using the returned page cursor. Existing boards build the index automatically during filtered reads. Follow `more` even when a page is empty.
