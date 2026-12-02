Kind: fix

# CHANGELOG

- The suggested goal branch is named for the topic: `feat/telemetry-arch`, not `feat/want-work-telemetry-arch`, for "I want to work on a telemetry arch for beluna, we need to be able to see what users do". Conversational openers ("I want to", "we need to", "work on", "I'd like to") and everything after the first comma, semicolon, colon, dash or "because"/"but"/"so" are left out, and so is the project's own name when other words remain. The branch a run really gets is the same name the composer shows.
