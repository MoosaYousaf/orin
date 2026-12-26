# Ship: finish a long conversation and continue in a new one

2026-12-26. Status: approved and built 2026-12-26. Backlog item B24. It replaces B23.

## Problem

Compaction saves context, but it does not keep the goal. Each summary is made from the summary before it, so a long conversation moves away from the first request. The user also cannot see if an old conversation still holds work that is not saved.

## What the user does

1. The user selects **Ship…** in the conversation menu, or types `/ship`.
2. Orchestaff asks the current model for a handoff. This is one normal turn, and it uses plan quota or API credit.
3. A dialog shows three parts: **Work**, **Handoff**, and **Old conversation**.
4. The user selects what to do and presses **Ship**.
5. Orchestaff does the Git steps, then opens the new conversation with the handoff in the message box. The user reads it and sends it.

## Work

- The dialog lists the changed files. Files that this conversation changed are selected. Other changed files are shown and not selected, because another conversation can own them.
- A file that was changed before the conversation started can hold mixed work. The dialog says so.
- The commit message is in the handoff reply, and the user can edit it.
- **Commit** and **Push** are two separate choices. Push is off by default.
- Files that the user staged before stay as they are: the commit holds only the selected files.
- Orchestaff never forces a push, never pulls, and never makes a pull request here.
- In a folder without Git, and in Chat and Projects, this part is absent.

## Handoff

The app builds the fixed parts from saved data. The model writes only the rest.

| Part | Source |
|---|---|
| First request, word for word | The first user message. This is the anchor against drift. |
| Later changes of the goal | Model, with a quote of the user message for each change |
| Done | Model |
| Open work and next step | Model |
| Decisions and their reasons | Model |
| Drift: work that the first request did not ask for | Model |
| Changed files, branch, commit | Git and the saved tool calls |
| Tests that ran, with pass or fail | The run review (W4) |

The user can edit the text. If the model call fails, the dialog shows the fixed parts and the user writes the rest.

## Safe to delete

The app decides this from facts, not from the model. Each line shows a pass or a reason:

- no reply, background task, or open Overseer run
- no change left in the files of this conversation
- the commits are on the remote
- no unsent draft
- the handoff is saved in the new conversation

"Not pushed" is a warning, because the commit is still on this Mac. A changed file that is not committed makes the result "Not safe yet".
The conversation is not deleted by itself. After the first reply in the new conversation, the old one shows **Shipped** in the sidebar menu with **Delete**. Attached files go with the old conversation, so the dialog lists them.

## Failure

- The steps run in this order: commit, push, new conversation. A failed step stops the rest and shows the Git error.
- A commit that worked stays after a failed push. The dialog then offers only the steps that are left.

## When Orchestaff suggests it

One quiet line above the message box when the context ring passes 70%, or after 40 user messages. The user can dismiss it for that conversation. The numbers are guesses. Tune them after real use.

## Code

| File | Change |
|---|---|
| `electron/ship.mjs` | New: the handoff prompt, the parser, the fixed parts, and the safe-to-delete check. Pure, shared with the renderer. |
| `electron/shipping.js` | New: the changed files, commit and push, and the own `/ship` rule of a workspace |
| `electron/git.js` | Commit only the selected paths, with the existing filter and hook rules |
| `electron/main.js` | `ship:start`, `ship:run`, `ship:check`, `ship:own`, `ship:dismiss` |
| `renderer/components/Ship.jsx` | New: the dialog |
| `renderer/components/Composer.jsx`, `Sidebar.jsx` | `/ship`, the menu item, the suggestion line |

## Proof

- A temporary repository: only the selected files are in the commit, and a file staged before stays staged.
- A rejected push keeps the commit and does not open a new conversation.
- The first request is in the handoff word for word, also after `/compact`.
- An open task, a changed file, and an unsent draft each make the result "Not safe yet".
- Smoke: `/ship`, edit, Ship, and the new conversation has the handoff in the message box.

## Free or Pro

Free. One person does it by hand, and that is the rule for Free. A later Pro version can let a routine ship by itself.

## Not in this version

Automatic deletion, pull requests, and a handoff to more than one new conversation.
