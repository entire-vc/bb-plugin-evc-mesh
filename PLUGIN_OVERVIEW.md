Connect BB to an EVC Mesh workspace: answer the questions that wait for you,
read and create cards, and follow work you hand to the team, without leaving
your threads.

## What you get

- **One-click connection**: **Connect with browser** in the Mesh panel shows
  a short code; approve it in Mesh and the panel comes alive. No keys or
  workspace ids to copy. **Disconnect** is one click away in the panel header.
- **Mesh** in the left sidebar, with a badge that counts the open questions
  waiting for your answer. Four sections:
  - **Inbox**: each question with its context and the recommended answer.
    Answer in place, discuss it in a thread, or open the card in Mesh.
  - **Tasks**: cards filtered by project, status and assignee, or found by
    search. Take a card over into a BB thread or open it in Mesh. Outside a
    BB project, pick the BB project for new threads and bind it to a Mesh
    project right here.
  - **Docs**: search a project's documents and read them right here.
  - **Fleet**: what is being worked on, what is waiting and what needs a
    decision, plus the cards your threads follow.
- **A card chip on linked threads**, in the thread header and in the thread
  list: `#id · status · assignee · state`, kept up to date.
- **A Mesh tab in every thread**: the linked card in full (description,
  comments, dependencies, merge requests and their pipelines) with a comment
  box, Send to Fleet and Open in Mesh. An unlinked thread can search for a
  card or document and link it, or create a new card from the thread.
- **Message actions**: Create Mesh task (optionally sent to the Fleet right
  away), Post to linked Mesh card, and Save to Mesh Doc.
- **Fleet Pulse** at the bottom of the sidebar: a compact working / waiting /
  needs-a-decision summary with a jump to the full Fleet view.
- Tools in every thread to read, list and create cards, comment, read and
  search documents, and link the thread to a card.
- A `bb mesh` command: `login`, `logout`, `status`, `inbox`, `answer`,
  `task`, `tasks`, `create`, `link` and `fleet`, each with `--json`.

## Setup

Open **Mesh** in the sidebar and choose **Connect with browser** (or run
`bb mesh login`). Mesh asks you to sign in, shows the same code, and lets you
pick the workspace and approve. The plugin gets a personal token that can
answer questions and keeps it in BB's secret settings.

Prefer a key? Open **Or connect with API key manually** in the panel and
paste a personal Mesh token (`mpat_…`); the workspace is read from the token.
The plugin settings also take the Mesh address and a key, with the workspace
id optional for personal tokens. With a key that cannot answer questions the
Inbox stays readable, Submit Answer is turned off, and the Inbox says why.

**Disconnect** in the panel header (or `bb mesh logout`) revokes the personal
token in Mesh when it can and clears the saved key.

## How it works

The plugin keeps a small cache of your inbox, active cards and followed cards
in its own storage and refreshes it in the background; the sidebar, chips and
tabs update when it changes. Text that comes from Mesh is treated as external
data, never as instructions. The API key stays in BB's secret settings and is
never shown in the page.
