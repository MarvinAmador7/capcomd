Kind: fix

# CHANGELOG

- `capcomd await --wake` now keeps waiting when an unread answer starts another attempt as a child finishes its turn. This prevents the parent from treating the child as finished and cancelling its remaining work.
