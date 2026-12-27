# Subscriptions: live usage, resets, and several accounts

2026-12-26. The user approved the manual switch, and parts 1 and 2 first. Parts 1 and 2 are built (B25). Part 3 is open (B26).

## Goal

The user sees the real plan usage at all times, uses a reset without a visit to the provider, and later moves a conversation between accounts.

## 1. Live usage

Claude Code answers a `get_usage` request with no model turn. Orchestaff asks it every 2 minutes while a conversation is visible, and after each reply. The events of a running reply still count. An old CLI version falls back to the events.

## 2. Resets

- **Codex:** Settings → Subscriptions shows the banked resets, the first expiry, and **Use reset**. A question comes first, because a used reset does not come back. Codex decides if the plan can take a reset.
- **Claude:** Anthropic offers resets only on its usage page and in its own apps. Orchestaff links to the page. The CLI has the text of a `/limit-reset` command, but the help page says that it is not available there. Check it again later.

## 3. Several accounts (not built)

- Each account is its own connection with its own config folder: `CLAUDE_CONFIG_DIR` or `CODEX_HOME`. The CLI signs in there. Orchestaff reads no credential.
- A conversation that changes account uses the switch that exists between providers: a transcript goes to the new account, and the old session stays parked.
- `Limits`, the planner, and the routines keep one reading per CLI today. They need one per account.
- Skills, hooks, and settings of the main folder do not apply in a second folder. Decide how to share them.
- Not checked: Antigravity and Copilot.

### Approaches

| Approach | Trade-off |
|---|---|
| Manual switch (chosen) | At a limit, the user sees the free room of the other account and presses **Continue with**. One step for the user. |
| Automatic switch | No step, but it looks like evasion. OpenAI's terms forbid users to circumvent rate limits, so user accounts are at risk. |
| Sign out and in again | Works today, but it also changes Terminal and other apps. |

The Overseer and the routines must not move work to a second account by themselves.
