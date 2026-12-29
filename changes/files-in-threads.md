Kind: feature

# CHANGELOG

- In the desktop app, drag files, pictures or a folder anywhere over a thread, or over the goal page, to show them to the agent. Each file gets a place in the message box while you hold it, lands there when you let go, and moves into your message when you send. Dropping never sends: add words or take a file out first. Pasting a picture works too, and so does **+**. Hold files over a thread in the sidebar to open it.
- Press a picture to see it large, or the count over the last one to see every file in a gallery. The proof pictures on a task open in the same gallery.
- Claude Code, Codex and fx can all read what you send. Files go to the agent, up to 100 MB each and 50 a message, and are never added to your repository. On This Mac a folder is read where it is; anywhere else the agent gets a copy.
- On the goal page, **+** attaches files once a project is chosen. To choose another folder, press ⌘O.
- For API clients: `POST /v1/files` keeps a file, and `files` on a message or a new run sends it (capability `files`).
