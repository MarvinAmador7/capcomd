Kind: feature

# CHANGELOG

- Desktop app: the composer's place switch always shows two places, Local and Cloud, in the menu bar panel and on Home.
  Local runs agents on this Mac, in a worktree of the project by default. Click the picked Local to choose how it
  runs: Worktree (Default) or Isolated (Docker for now). Isolated shows a shield on the switch.
- Desktop app: on an Apple project (an Xcode project, workspace or Swift package) Local reads "This Mac" with an Apple
  badge, is picked by default, and Isolated is dimmed ("Linux only: no Xcode or simulator"). Cloud stays pickable.
- Desktop app: Cloud before the boxd key is saved is still clickable. The click opens Settings on Accounts, ringed on
  the boxd card; once the key is saved Cloud is picked and Home comes back. Closing Settings changes nothing.
- Desktop app: Settings › Runs has a "Local runs use" row (Worktree or Isolated; capcomd's `localMode` setting, also changed from the Local menu), and Runs on is Local or
  Cloud. Needs a capcomd that lists the This Mac place; older ones keep the list of places.
- Desktop app: with Isolated picked and Docker stopped, a run is refused with Docker's reason; it is never started on
  another place. The Local menu still opens so you can go back to Worktree.
