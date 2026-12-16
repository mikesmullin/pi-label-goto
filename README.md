# pi-label-goto

Bookmark positions in your [Pi](https://pi.dev) chat and jump back to them — dropping everything in between from the model's context.

Pi sessions are append-only trees, and the active context is the path from the root to the current leaf. `/goto` moves that leaf pointer back to a spot you labeled, so the turns after the label fall out of context. Nothing is deleted: the abandoned turns stay in the session file and remain reachable via `/tree`.

## Why

The killer workflow is a **context loop**:

1. Start a fresh session and prime it with everything the model needs (project overview, conventions, goals).
2. `/label start`
3. Do a chunk of work.
4. When the context window fills up: `/goto start`
5. You're back at the primed starting point with a nearly empty context. Repeat from step 3.

No re-priming on every iteration — you get a lot done quickly, even with a small model.

## Install

```bash
pi install git:github.com/mikesmullin/pi-label-goto
```

Then start a new `pi` session, or type `/reload` in a running one.

### Manual install (single file, no package)

Copy [`extensions/label-goto.ts`](extensions/label-goto.ts) into one of Pi's auto-load directories:

```bash
# global (all projects)
curl -o ~/.pi/agent/extensions/label-goto.ts \
  https://raw.githubusercontent.com/mikesmullin/pi-label-goto/main/extensions/label-goto.ts

# or project-local
curl --create-dirs -o .pi/extensions/label-goto.ts \
  https://raw.githubusercontent.com/mikesmullin/pi-label-goto/main/extensions/label-goto.ts
```

### Try it without installing

```bash
pi -e ./extensions/label-goto.ts
```

## Commands

| Command | What it does |
|---|---|
| `/label <name>` | Bookmark the current chat position. Reusing a name moves the label. |
| `/goto <name>` | Jump back to a label; later turns drop out of the active context. Tab-completes label names; with no name, opens a picker. |
| `/goto --summarize <name>` | Same jump, but keeps a short summary of the abandoned turns in context. |
| `/labels` | List labels in this session (marks your current position). |
| `/unlabel <name>` | Remove a label. |

## Tools (model-facing)

The two core operations are exposed to the agent as tool calls, so the model
itself can checkpoint and rewind the conversation (e.g. "label this as
`known-good`, and if the refactor goes sideways, goto back to it"):

| Tool call | What it does |
|---|---|
| `label(label)` | Bookmark the current chat position under `label`. |
| `goto(label, summarize?, note?)` | Rewind to the bookmark; later turns drop out of context. `summarize` keeps a short recap. After the jump, `note` (or a generic continue prompt) is injected as a **user message**, so the agent automatically picks work back up from the checkpoint — that's what makes model-driven context loops possible. |

`goto` terminates the current turn and rewinds the session once the agent has
settled (tools can't call `navigateTree` mid-turn, so the jump is dispatched as
the `/goto` command from an `agent_settled` handler). Listing and removing
bookmarks stays user-facing: `/labels`, `/unlabel`.

## Example

```text
/label before-refactor
... agent goes down a rabbit hole ...
/goto before-refactor
```

Context is rebuilt as root → `before-refactor`. The rabbit hole becomes an abandoned branch — still visible in `/tree`, just no longer in the model's context.

## Notes

- Labels are stored in the session file, so they survive `/reload` and session resume.
- `/goto` rewinds the **conversation only**. File edits, git state, and running processes are not reverted — pair it with a git-checkpoint extension if you want the workspace to rewind too.
- Built-in `/tree` (Escape twice) can do the same jump by hand: **Shift+L** labels a node, **Ctrl+L** filters to labeled nodes, **Enter** jumps.

## License

[MIT](LICENSE) © Mike Smullin
