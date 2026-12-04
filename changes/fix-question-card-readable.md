Kind: fix

# CHANGELOG

- The desktop app's question card (an agent that asked you something) now reads like a message: the question and the reason are shown with their markdown (bold, italics, code, no more `**` and backticks in the text) at a normal reading size, a long question scrolls in its own region (about 40 % of the window at most, with a soft fade) so the options are never pushed away, options wrap to three lines with the whole label in their tooltip, and the recommended option's reason shows in full when it is short, else four lines and "Show more". "Waiting on this" is now a quiet block of its own, with an hourglass and its words below, instead of one line of grey text; the same block says "Its work is saved" when nothing waits on the answer. Links in an agent's words are never clickable: you see the words, then the real address. Keys 1 to 5, Return and ⌘Return work as before.
