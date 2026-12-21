# pi-label-goto

Bookmark positions in your [Pi](https://pi.dev) chat and jump back to them — dropping everything in between from the model's context.

Pi sessions are append-only trees, and the active context is the path from the root to the current leaf. `/goto` moves that leaf pointer back to a spot you labeled, so the turns after the label fall out of context. Nothing is deleted: the abandoned turns stay in the session file and remain reachable via `/tree`.

Watch 📺 [video demonstration](https://www.youtube.com/watch?v=JE4z3ADDFyI) (5min)

<img src="assets/context-loop.svg" width="100%" alt="Pi labels a reply as start. After two turns of work, the user's “goto start” jumps back to that reply.">

## Why

When you have a list of work to be processed serially,

the killer workflow is a **context loop**:

1. Show or describe one example of the work. (one loop iteration).
2. Say something like: "Use your label tool to mark the beginning of our loop. Finish one item, then use your goto tool to suggest the next item."

With this strategy, even a small model can complete an infinite list of work.

> 💫 **PRO TIPS**: For best results 
> 1. Structure the HOWTO BEFORE the label, to avoid restating it 
>    - or AFTER (prefix to work item, if each has a unique process)
> 2. Encourage agent to pass notes via goto, like:
>    - lessons learned, challenges overcome (kind of like RSI)
>    - outcome of item processed (can lead to retries/resiliency)
>    - recommended next item to process (saves time on reorientation)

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

## Tools

If you vaguely mention to use `label...goto` strategy, 
the agent is often smart enough to construct its own checkpoint,
and rewind the conversation. (e.g. "`label` this as "known-good", and if the refactor goes sideways, `goto` back to it"):

| Tool call | What it does |
|---|---|
| `label(label)` | Bookmark the current chat position under `label`. |
| `goto(label, summarize?, note?)` | Rewind to the bookmark; later turns drop out of context. `summarize` keeps a short recap. After the jump, `note` (or a generic continue prompt) is injected as a **user message**, so the agent automatically picks work back up from the checkpoint — that's what makes model-driven context loops possible. |

`goto` terminates the current turn and rewinds the session once the agent has
settled (tools can't call `navigateTree` mid-turn, so the jump is dispatched as
the `/goto` command from an `agent_settled` handler). Listing and removing
bookmarks stays user-facing: `/labels`, `/unlabel`.

## Commands

Slash commands are also available for manual control.

| Command | What it does |
|---|---|
| `/label <name>` | Bookmark the current chat position. Reusing a name moves the label. |
| `/goto <name>` | Jump back to a label; later turns drop out of the active context. Tab-completes label names; with no name, opens a picker. |
| `/goto --summarize <name>` | Same jump, but keeps a short summary of the abandoned turns in context. |
| `/labels` | List labels in this session (marks your current position). |
| `/unlabel <name>` | Remove a label. |

## Notes

- Labels are stored in the session file, so they survive `/reload` and session resume.
- `/goto` rewinds the **conversation only**. File edits, git state, and running processes are not reverted — pair it with a git-checkpoint extension if you want the workspace to rewind too.
- We're reusing the harness' built-in `/tree` feature (ESC twice in Pi) to do the jump.
