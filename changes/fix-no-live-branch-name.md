Kind: fix

# CHANGELOG

- The desktop app no longer invents a branch name while you type your goal (it showed "feat/i-need-to" for "I need to"). The composer's branch row now reads "named when you start": capcomd names the goal branch from your whole goal when the run starts, in your repository's own convention, and the run then shows the real name. You can still click it to type a name of your own, which is checked and used as typed. The app also stops asking capcomd about the branch on every keystroke.
