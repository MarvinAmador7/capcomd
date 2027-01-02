Kind: fix

# CHANGELOG

- With many threads open in the app and nobody working, capcomd no longer keeps a processor busy: it reads a thread again only after that thread changes, and opening one no longer reads all the others.
