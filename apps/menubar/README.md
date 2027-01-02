# capcomd desktop for macOS

The desktop is a standalone Rust program built with [Rune](https://github.com/anomalyco/rune). Cargo.lock pins the framework and its dependencies. The executable talks to the capcomd daemon over its Unix socket. The bundle contains the Rust binary and app icon.

- `rune/src/main.rs` owns the windows, menu bar item and keyboard commands.
- `rune/src/view.rs` draws the interface with Rune. `avatar.rs` uses the shared bot catalog, and `mood.rs` turns what an agent is doing into its expression (render them all with `--scene moods`). `pace.rs` lets words flow in as they arrive and opens long blocks at once; `REPLAY=file cargo test replay -- --ignored --nocapture` measures how far a recorded answer makes the thread jump.
- `rune/src/model.rs` manages selection, drafts, settings and daemon responses.
- `rune/src/client.rs` performs pairing, authenticated requests and approval subscriptions.
- `scripts/` builds the icon and signed app bundle.
- `app/` and `client/` preserve the previous implementation for comparison. The app build does not compile or link either.

The [desktop design](design/desktop/SPEC.md) and [menu bar spec](SPEC.md) are the parity reference. This rewrite is in development. To dictate a goal, use your Mac's Dictation shortcut. Exact visual parity and large-team scrolling performance still need comparison with the original app. The background desktop suite uses fake agents with a real daemon. It does not verify the foreground accent, a live cloud account or upgrades.

## Install

`brew install --cask MarvinAmador7/tap/capcomd-app`, or the `capcomd-app-X.Y.Z.zip` on each
[release](https://github.com/MarvinAmador7/capcomd/releases). The cask installs the app only: it runs the `capcomd` CLI
you already have (install.sh, Homebrew, Bun or npm), and a second CLI could split the app from the daemon the first one
runs. Without one, install it first (`brew install MarvinAmador7/tap/capcomd`, as the cask's caveats and the app's
first run say). It isn't notarized by Apple yet (it's signed ad hoc), so the first open is blocked: click **Done**,
then **System Settings › Privacy & Security › Open Anyway** next to "capcomd", and confirm.

## First run

Choose **Get started** to check the connection, choose a crew and set up your first project. You can skip the project and come back through **Settings → About → Introduction**.

Start the daemon and pair this Mac from the connection screen if needed. Pairing runs `capcomd clients pair --app mac-app --json`. It replaces any previous pairing for that client. The app reads `CAPCOMD_TOKEN` or the private file `$CAPCOMD_HOME/app-token`. The default home is `~/.capcomd`. Rune preferences live in `desktop.json` beside the token. The previous app's UI preferences are separate.

With no project chosen, what you type starts a new one in its own folder; pick another from the project menu under the box, or press ⌘O for a folder. **+** attaches files. The project and its branches appear above the goal once one is selected. Press the base branch to search the project's branches on GitHub; Return or a click chooses one. Press ⌘O to open the Project folder page, where you can browse for a folder, enter an absolute checkout path or select a known project. A new project gets the daemon's suggested settings. To change them first, choose **Review setup options** on that page. It lets you review branches, delivery, agents, checks and the API-key spend cap before saving. Suggested settings include a $5 cap when needed. The setup options also open if the suggestions can't be applied.

A project with profiles of its own starts with its own planner; press the name in the goal box to choose who leads the team, or one member to work alone. Type `@` in the goal or a message to tag a teammate. A message that opens with a tag goes straight to them, and their answer comes back under their own name; a tag further on is for whoever leads to arrange. Profiles you add or change show up in a few seconds, in open threads too. In a thread led by someone with a name, each speaker's name is above their words in the color of their face, and a teammate named in a message can be pressed to open their thread. The thread shows the team's messages and one line for who is at work; press **Show work** under a message for the commands and files behind it. Enter a goal and press Return to start. Shift+Return and Option+Return insert line breaks. With tabs, scroll horizontally to read the crew’s threads side by side. The sidebar lists Home, Agents, Run history and Settings, then your projects. A project is a folder with its own icon and color; its threads sit under it, the five most recent finished ones first. Press a project to open or close it, or **+** on its row to start a thread there. Turn on **Reduce transparency** in macOS Accessibility settings for a solid window. The controls at the top right of the page split it right (⌘D) or down (⇧⌘D) and expand the focused pane. A split opens a new tab: start a new planner there, fork the current thread (a new planner that starts with the conversation so far, while the original stays as it is), or open another thread. ⌘-click an agent to place it beside the focused thread. Use ⌃← and ⌃→ to move between panes, ⇧⌘Return to expand a pane, Escape to collapse it and ⌘W to close a split. Each project keeps its own layout while the app runs.

**Agents** shows every agent in every project. **Needs you** comes first, with the question that holds up the most agents open: why it's asked, the files behind it (press one to read it), where each answer leads and who is waiting. Press an answer to send it, or write your own. An agent that gave no reason says so, with **Ask why**. **Working** has a line per thread, **Since you were away** has what came back (what isn't proven or didn't finish first, with **Review** and **Send back**), and **Free** has everyone else; press a face to open that agent's page. Choose projects beside the title to see only those; one you've hidden still says when it needs you. The number beside **Agents** in the sidebar counts everything that waits for you.

Use ⌘J to move to the next request. When an agent suggests someone new for the team, you see who they are and why they're needed. Read their soul, change anything in place, choose the project or **All projects**, then **Add to the team** or **Not now**. When an agent asks several questions at once, answer each one, then press **Answer**.

The project pane on the right follows the focused thread and shows its work, sorted for you: **Blocked** (a question to answer, or something that failed), **In progress**, **Up next** with what each task waits for, and **Done**, which stays folded while there is work to follow. The top line says how much is done and whether anyone needs you. A card has the task's name, what was asked, how it stands, and one line for what it is doing, what proves it or why it stopped. Answer a question right on its card. With more than eight tasks, those that are fine shrink to a line each. When the work is over, its outcome, what wasn't proven, **Open PR** and **Changes** come first. A plain chat has no pane. Press ⌘I to hide or show it; in a narrow window it slides over the page. A profile's **Title** and **Bot** (on its own page: press its face in **Agents**) are its name and face everywhere; a profile you made goes by its own name without a title, and agents in a swarm (more than three of a profile) go by their parts.

Press a card for the task's own page: the full brief, anything to look at (a test removed, a file changed outside the task), what it had to do with a tick and the proof for each requirement, its proof (each check with its output, what the reviewer judged and found, where it was merged, attached evidence), the files it changed and the agent's report. Pictures an agent attached show there and, small, on the card and in its report; press one to see it large (pinch, double-click or +/− to zoom, ←/→ for the next, Esc to close). **Open thread** goes to its conversation; Esc or the back arrow returns to the tasks. The **•••** menu has pause, stop, the changed files, the thread's timeline (**Activity**, ⌘T), the run board, following whoever is working, keeping the branch and archiving. In the sidebar a thread shows a count instead of its helpers: how many need you (in amber), are working, or are done.

The board shows tasks, decisions and evidence. A split starts another thread in the same project: write in its box, press **Fresh start** to make it **Knows this thread**, or press ↑ to open a thread that exists. Panes that don't fit beside each other scroll sideways. **Run history** searches by title and ID. **Settings → Interface** controls tab placement and thread layout. Use ⌘1–9 to switch projects, ⌘0 to return Home, ⌘L to message the planner and ⌘K to search.

**Threads in the sidebar** show one mark each: a ring while anyone in them works, a colored dot when they need you, failed or have something new, and otherwise how long ago they last moved. Right-click a thread, or press **···** on it, to stop, pin, rename, fork, mark as unread or archive it; archiving shows **Undo** for a few seconds. Double-click a name to rename it. A thread names itself once; after that only you rename it.

When a thread has made something, a card under the last answer says what (`rune/src/view/result.rs`): the files, who reviewed it, what nobody checked and what is missing, with the next step as its main button: **Open pull request**, or **Bring it up to date** when the base branch changed the same files. **Review** opens the changes beside the thread. Press a line there to ask whoever wrote it.

Ask for a page, a dashboard or a small tool and the agent makes an **artifact** (`rune/src/view/artifact.rs`, `src/artifacts`). Its card opens it beside the thread, and the last three you opened stay above the project's threads in the sidebar. **Artifacts** (`rune/src/view/library.rs`) lists those of every project, what waits on you first, and opens one over the whole window. **Change** lets you press a part of it. Beside its thread, the part goes into the thread's message box. Over the whole window, you say there what should be different, one part after another; each gets a quick helper of its own (`src/artifacts/quick.ts`), shown on the page (`rune/web/src/work.js`). The time beside its name lists its versions as pictures. **···** opens it in the browser, saves it as a file and shows what it can use. One that needs a service asks you to connect it first; today that is Zoho CRM, read-only. **Share** (`rune/src/view/share.rs`, `src/share`) gives a page to people by email, from your own Cloudflare: its panel asks for a Cloudflare key the first time. What they write on a part of the page shows on that part and first in **Artifacts**; you reply there, or hand it to the agent. Their words are only ever drawn as text, in the overlay the page can't read, and reach no agent until you press that. An agent can ask to share a page, or to let one read a service with a saved key; both are cards in its thread. To try Zoho without an account, run `bun tests/artifacts/fake-zoho.ts`, start the daemon with `CAPCOMD_CONNECTION_LOCAL=1`, and paste the address it prints. The page itself is a web view in `rune/web`, the only crate here that talks to WebKit. What people write on a shared page is one conversation per part, drawn by the same script on both sides (`src/share/worker/talks.js.txt`).

When an agent needs a key, it asks with a card (`rune/src/view/vault.rs`, [docs/vault.md](../../docs/vault.md)). **Settings → Keys** has them all, and a key typed into a message is held until you save it or send it anyway.

While anyone works and the message box is empty, its button is **Stop** (⌘.). It stops the whole thread, or only the helper whose thread you opened. Send a message to go on from there. Point at an answer to copy it; on the newest one you can also start a thread that knows the conversation.

**Search (⌘K)** finds threads, agents, projects, skills, actions and settings. Tab keeps it to one kind. The foot of the box says what Return and ⌘Return do with the selected row. Settings turn on and off in place, and whatever you type can be sent as a new thread. To add something to it, see `rune/src/view/search.rs`: a kind of thing is a function that returns `Item`s and a line in `sources::ALL`; something to do is one `Action` in `actions::ALL`, which also gives it its shortcut, its menu bar item and its line in **Settings → Shortcuts**.

Open the model dropdown beside the send button to pick a planner. Type part of a model's or agent's name to narrow the list, use ↑ and ↓ to move and press Return or click to choose. With nothing typed, ← and → change the effort. Esc closes the menu. In a thread, your choice applies from the next message on, and picking what it runs with already takes it back. The provider icon and bars show the current selection.

A thread is a conversation. Your messages are on the right. The work between an agent’s messages is one line, such as “Read 3 files, ran a command”; press it to see each step. Helpers appear with their name and what they’re doing; press one to open its thread. When an agent asks you something, press an answer or write your own in the message box.

Drag files, pictures or a folder anywhere over a thread, or over the goal page, to show them to the agent. Each gets its place in the message box; add words if you like, take one out with **×**, and send. Pasting a picture or a copied file works too. Hold files over a thread in the sidebar to open it. A file can be up to 100 MB, with 50 in a message. The agent reads its own copy, outside your repository; on This Mac a folder is read where it is. Press a picture to see it large, or the count over the last one to see them all.

In a thread, use **+** beside the message field to attach files, and type `/` to pick up to eight skills: the project's, yours and your plugins'. Press a skill to read it beside the thread, or turn it off for the project in the list. An agent's page lists the ones they always use. Use the model dropdown next to Send to set the model and effort for the next message, or to hand the thread to another agent: it takes over from that message with the conversation so far. If sending fails, your draft and choices stay in that thread.

In **Agents**, select **Details** to open a member's page: give them a task, press their face to build another one part by part (`rune/src/view/face.rs`), change their name, and see their recent work. The text on the page is their soul (`SOUL.md`): who they are and how they work. What you write there is saved when you leave it and applies to new threads. If the file changes outside the app, the page shows the difference: new threads keep the version you approved until you choose **Approve**, and **Undo** puts it back. A member that uses another's soul says whose; **Make a copy** gives it one of its own. **What … reads** lists everything the agent is given before its task, in order. **Settings** opens the rest. In a thread, press an agent's face to see whether its soul was edited since it started.

When a project keeps its agents' words inside their profiles, **Agents** offers to move them into `SOUL.md` files. **See the move** shows each file before and after; nothing changes until you choose **Move all**.

Changes save as you make them, in the profile's own file; press its name to find it in Finder. 
**Settings** has a page for each thing you'd look for, and its search finds any one setting. **New Threads** picks the agent, model and place threads start with. **This Mac**, **Docker** and **Cloud** each say whether agents can work there, what they may do, which machines are in use and how to clean up; **Cloud** is also where you connect or disconnect boxd, which bills you for the machines. **Accounts** shows who is signed in where: choose **Sign In…** to finish in Terminal. The app checks for up to ten minutes; with an overridden connection, copy the command and run it in the right shell. The row at the top says whether capcomd is running, and starts or updates it.

Settings are declared once, in `rune/src/view/preferences/pages.rs`: a row there shows on its page, in the Settings search and in ⌘K.

capcomd tells you when an agent needs you, a thread finishes or a usage limit is close. macOS asks for permission when you start your first thread. Choose what to hear about in **Settings → Notifications**, mute it all or hide the Dock count. A thread shows what people say, and one line on what the agent is doing. Turn on **Show tool calls** in the thread's **···** menu or in **Settings → Interface** to also see the commands, files and skills behind each message, as one line of stacked icons; press it to see each step, its output and changes. Use **Preview image**, **Preview audio** or **Preview video** to load a file from the daemon on demand. The app accepts PNG and JPEG images and local MP4, MOV, M4A, MP3, WAV and FLAC recordings up to 5 MiB. Playback requires a separate click. External media links stay unloaded.

## Development

Run these from the repo root after `bun run setup`.

```sh
cargo test --locked --manifest-path apps/menubar/rune/Cargo.toml
apps/menubar/scripts/build-app.sh --debug
bun run e2e:desktop up
bun run e2e:desktop run --shots
bun run e2e:desktop down
```

The [desktop harness](../../e2e/README.md) uses a separate bundle identifier, fixture projects and daemon. It passes both `-capcomd.socketPath` and `-capcomd.tokenPath`. Supplying just one of these launch arguments is an error. Test launches cannot pair, install a service, sign in to boxd or post notifications. For a normal launch, the socket defaults to `$CAPCOMD_HOME/harness.sock` and can be overridden with `CAPCOMD_HARNESS_SOCKET`. Set `CAPCOMD_CLI` to select a specific CLI.

### Interactive preview

For a hands-on walkthrough, launch a separate copy with fixture projects and a temporary daemon. Run these commands from the repository root after building the debug app. Use a free port block and keep this session separate from automated tests.

```sh
export E2E_SESSION_DIR=/private/tmp/capcomd-desktop-preview
export E2E_ENGINE_PORT=28580
bun run e2e:desktop up
open -n "$E2E_SESSION_DIR/app/capcomd-e2e.app" --args \
  -capcomd.socketPath "$E2E_SESSION_DIR/h.sock" \
  -capcomd.tokenPath "$E2E_SESSION_DIR/token" \
  -capcomd.onboarding.finished YES
```

Open the test copy with both path arguments every time. To try the guide, choose **Settings → About → Introduction**. When you finish, quit the preview and run `bun run e2e:desktop down` in the same shell to stop the daemon and remove the temporary data.

## Build the app

Prerequisites: macOS 26 or later and Xcode 27 (what releases and CI build with; the app links the macOS 27 SDK and runs on macOS 26 and later) with `codesign`, `iconutil`, `lipo` and `ditto`,
[Bun](https://bun.sh) for the icon and [Rust](https://rustup.rs/) with Cargo (CI uses 1.101.0).
For universal builds install both Rust targets with `rustup target add aarch64-apple-darwin x86_64-apple-darwin`.

```sh
apps/menubar/scripts/build-app.sh                     # release build for this Mac
apps/menubar/scripts/build-app.sh --debug             # debug build (a debugger can attach)
apps/menubar/scripts/build-app.sh --universal --zip   # what a release ships (the release workflow runs this)
```

The app lands in `apps/menubar/build/capcomd.app` (gitignored), replacing the previous build; `--zip` adds
`build/capcomd-app-<version>.zip` (made with `ditto -c -k --keepParent`) and its `.sha256`. Its version is the
repository's (`package.json`) and its build number the commit count. `--universal` builds arm64 and x86_64 and joins
them with `lipo`.

The icon is drawn at build time by `scripts/gen-icon.ts`: the menu bar mark from `packages/bot-avatar` in white on a
rounded square in the brand orange, whole pixels per cell at every size, packed with `iconutil`.

### Signing

The script signs the app (without the hardened runtime or entitlements: it isn't notarized or sandboxed). By default
it signs ad hoc, and macOS sees every build as a different app (the token is a file, so the Keychain isn't involved).
Gatekeeper (`spctl`) rejects an ad hoc app; one you built yourself isn't quarantined, so it opens, while a downloaded one needs
Open Anyway once.

To keep one identity across rebuilds, sign with a stable identity:

```sh
CAPCOMD_SIGN_IDENTITY="Apple Development" apps/menubar/scripts/build-app.sh
```

Any code-signing identity in your login keychain works (`security find-identity -v -p codesigning` lists them): an
Apple Development certificate, or a self-signed one made in Keychain Access › Certificate Assistant › Create a
Certificate… with the type Code Signing. The value is whatever `codesign --sign` accepts (a unique part of the name
is enough); the script doesn't print it.

Notarization (a Developer ID, the hardened runtime, `notarytool` and stapling) isn't set up yet. The script has the
place for it, switched on by `CAPCOMD_NOTARIZE` (it refuses for now), with the steps in a comment there.

Render a screen without opening a window, then check the image and the element tree:

```sh
target/debug/CapcomdApp --list-scenes
target/debug/CapcomdApp --scene home --settle --size 1280x800 --scale 2 --snap home.png --tree home.json
```

Run these from `apps/menubar/rune` after `cargo build --features scenes`; the app's own builds leave these tools out. A scene that keeps moving, such as `tasks`, never settles: use `--script`, `--start` and `--strip` for timed frames instead. Scenes live in `src/scenes.rs`. A headless render draws a solid stand-in for the window material, so check translucency in the real app.
