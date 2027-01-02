Kind: feature

# CHANGELOG
- **Start with only an idea.** With no project chosen, just say what you want. capcomd makes a new project in
  `~/Projects`, named from your words, and puts the finished files there. Press **New project** to give it another
  name, or to pick one of your projects.
- **Any folder is a project.** Press **⌘O**, or drop a folder on Home. It needs no git and no GitHub. Agents work on
  a copy, and the result waits until you press **Add to …**; **Undo** takes it back. A file you changed meanwhile is
  never overwritten: **Keep both** puts the new one beside it.
- Agents don't see files that look like passwords or keys, such as `.env`. **Allow…** lets them.
- A finished page shows on its card, with **Open the page** and **Show in Finder**.
- On a new project, type `@` to bring somebody from any of your projects. Their project comes along.
- **Put this project on GitHub…** in ⌘K publishes a folder later, and its threads stay.
- New projects have no spending limit unless you set one. The app used to fill in $5 when an agent billed an API key.
- API: `POST /v1/projects/folder` opens or makes a folder project, and `POST /v1/runs/{runId}/folder` adds a result to
  it or takes it back.
