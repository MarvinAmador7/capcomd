Kind: feature

# CHANGELOG

- `task work` and `task show` now tell agents which fields each outcome needs. Start with `submit.data`, check its input IDs and fill the missing fields in `submit.required`. Owners get matching `accept.data` and `accept.required` for review.
- `task schema VERB` now separates the JSON payload (`dataSchema`) from routing and lease fields (`outsideData`). Repeating the action, task ID or epoch in a payload is safe when the values match.
