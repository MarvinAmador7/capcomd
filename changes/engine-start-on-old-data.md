Kind: fix

# CHANGELOG
- The daemon starts again on a database with a long history. It could get stuck restarting every 40 seconds, with the
  app showing nothing, because one slow step at startup was cut off after 5 seconds.
