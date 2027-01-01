<p align="center"><a href="https://raw.githubusercontent.com/MoosaYousaf/orin/main/docs/cover.png"><img src="docs/cover.png" alt="Orchestaff on macOS showing Claude Code and Codex working through the same CLI update" width="920"></a></p>

# Orchestaff

Use your AI subscriptions, API keys, and local models in one macOS app. Start a conversation with one model, switch to another, and keep your work in the same thread.

**[Download Orchestaff for macOS](https://github.com/MoosaYousaf/orin/releases/latest)** · [Install](#install) · [Release notes](https://github.com/MoosaYousaf/orin/releases/tag/v0.9.0) · [Contribute](#contributing)

## What's new in 0.9.0

- **Work side by side.** Press `⌘D` or `⇧⌘D` for a new conversation in the same workspace. Open another thread from the pane header. Terminal splits share space evenly until you resize them.
- **Interact with replies.** Try a slider or chart in chat. Open [Artifacts](#inline-visuals-and-artifacts) to compare revisions or inspect the source.
- **Find skills.** Browse 39 repositories in **Skills → Discover**, including more Anthropic collections. Review permissions and decide where each skill runs.

## Connect your models

| Route | How it connects | Examples |
| --- | --- | --- |
| Subscription | Runs the official CLI with your existing sign-in. Orchestaff does not read, store, or send CLI tokens. | Claude Code (Claude Pro/Max), Codex (ChatGPT), GitHub Copilot, Antigravity (Google AI plans) |
| API key | Calls the provider API. Keys are encrypted with the macOS Keychain. | Anthropic, OpenAI, Google Gemini, OpenRouter, DeepSeek, Mistral, Groq, xAI Grok, GitHub Models, any OpenAI-compatible URL |
| Local | Calls a model server on this Mac. Can run offline once installed. | Ollama, LM Studio |

Orchestaff runs on macOS 12 Monterey and later, including Intel Macs. It pins Electron 43.10.1 to keep macOS 12 support.

## Features

- **Chat** and **Code** views. Code lists the folders you add with **New Workspace**. Chat lists general chats and **Projects**.
- Projects: instructions and documents that every chat in the project gets. API and local models receive the instructions in the system prompt. The document text goes with the first message, marked as reference data, so text in a document does not get system-prompt authority. Orchestaff converts PDF, Word (`.docx`, `.doc`), RTF, OpenDocument, PowerPoint (`.pptx`), and Excel (`.xlsx`) documents to text with macOS tools. Scanned PDFs and images have no text, so the model gets only their names. CLI agents run in the project folder in **Ask first** access (they ask before they change files or run commands), read the instructions from `CLAUDE.md`, `AGENTS.md`, and `GEMINI.md`, and open any document themselves.
- **Agents** (top of the sidebar): the Profiles page saves named profiles with a connection, model, access mode, optional workspace, and instructions. Active profiles are available for routines; activating or saving an active profile may allow scheduled routines to run. With **Reports to**, an agent works for a manager: when the manager's routine runs, it gives tasks to its reports, gets their results, and checks them. The Free edition permits one active profile, so a team needs Pro.
- **Routines** (Agents → Routines): a saved task for an agent in a workspace. It runs every 15 minutes to 7 days, daily, weekly, or only when you press **Run now**. Orchestaff must be open and the Mac awake (**Settings → General** can keep it awake); for a missed time you choose to skip it or to run it once later. Each run is a normal conversation and uses your plan or API credit. Recent runs show the state and the reason, open the conversation, and let you cancel a run or resume a paused one. The Free edition permits one routine that is on.
- Chats use the same model sources as code. Subscription chat apps (claude.ai, ChatGPT, Gemini) have no public API for other apps, so chats with a subscription go through its CLI. A new chat starts in **Ask first** access.
- A model picker for every connected model. You can switch models in the middle of a conversation. A model from the same provider continues with the full native history. A model from a different provider gets a text transcript.
- **Settings → Subscriptions → Update to latest** installs an Orchestaff-managed copy of Codex, Claude Code, or Antigravity. Codex and Claude need Node.js/npm; Antigravity downloads Google's release and verifies its SHA-512 checksum. Your existing sign-in is shared. The new version is selected only after its first-launch check succeeds, which can take up to two minutes on macOS. Running sessions keep their version, and a failed update preserves the working CLI. Terminal installations are separate.
- Codex's model menu refreshes from its CLI when the picker opens and after an update, including every page of the catalog. You can also type a Codex model ID. Model access depends on your account.
- A connection family removed from the model picker can be restored individually in **Settings → Models**.
- A **Model Library** page (open it from **Settings → Models**) has two tabs. **Open models** searches Hugging Face GGUF models. Sort by trending, downloads, likes, newest, or recently updated. Filter by publisher, parameter count, and fit for this Mac's memory, then download a file. **API models** lists public models from models.dev and OpenRouter, with open-weight, provider, and price filters, context, release date, and prices per million tokens. A model with a ready connection can start a new conversation.
- **Monthly spend limit** (optional, per API-key connection, in Settings → Models). Orchestaff estimates cost from the reported tokens and the models.dev prices, and counts cached input at the full price, so the estimate errs high. At the limit, Orchestaff stops new replies on that connection, and the Overseer does not pick it. A reply in progress can go over. Models without a known price and suggested-reply requests are not counted. Your provider's bill is the real figure.
- Streaming Markdown replies, thought summaries, and expandable tool calls.
- MCP connectors over stdio or Streamable HTTP, including OAuth sign-in (for example, Notion and OpenMarket). API and local models ask before each tool call, unless you choose **Allow tools**. Claude Code, Codex, and Antigravity get your enabled connectors too. Claude Code and Codex also get OAuth connectors after you connect them in Orchestaff. Credentials never appear in process arguments: Claude Code reads them from a private temporary config, Codex from its environment, and Antigravity over stdin. Antigravity gets only stdio connectors, because it does not declare support for HTTP connectors. In Auto and Full, the connectors you turned on in Orchestaff run without a prompt in Claude Code, Codex, and Antigravity. Ask first asks, and Read only refuses. Copilot loads its own connectors. For OpenMarket use `https://mcp.openmarket.xyz/`; its `llms.txt` link is documentation.
- Image attachments for API and local models.
- **Overseer** (model menu, code workspaces in git): the model you choose plans and reviews but does not edit files. It can be any Claude Code model, a Codex model, or an API or local model; a strong model plans best. Engineers do each task, in their own git worktree. Engineers can be Codex, Antigravity, Claude Sonnet or Haiku, or Opus and Fable for hard tasks. API and local models have no file tools, so they are not engineers. The Overseer asks for a strength (fast, mid, or top). Orchestaff picks the cheapest model of that strength with plan room (under 90% of every reported window), and prefers a plan other than the Overseer's. A CLI engineer whose plan usage is unknown is skipped, unless you turn on **Allow CLI engineers when plan usage is unknown** in Settings; such engineers rank last, and a plan that was near its limit stays off. Follow-up tasks recheck the same rules. Top tasks need a reason and are limited to 2 per run. The Overseer has a small reading budget, and a run stops at 20% of a weekly plan. The run panel shows the plan, each task and its engineer, and budget use. When the run finishes, **Apply to my branch** merges it (after a checkpoint), or **Discard** deletes it. A Codex Overseer works in a read-only sandbox; it can still read files with its shell, which the reading budget does not count.
- `/compact [focus]` on an API or local model asks the same model to summarize the earlier turns. Later turns send only the summary and the turns after it, so a long conversation can continue in a smaller context. Claude Code runs its own `/compact`. Codex, Copilot, and Antigravity manage their own context.
- Branching: start a new branch from any of your messages, then edit and send it again.
- Export a conversation from its menu in the sidebar, as JSON or Markdown. The JSON export holds text, thinking, tool calls, images, and files up to 50 MB in total. **File → Import Conversation…** turns a JSON export into a new conversation. Its next message sends the transcript to the model, because no provider session exists for it.
- Rewind: return to before any of your messages. Rewind the conversation, the workspace files, or both. Before each turn in a Git workspace, Orchestaff saves a checkpoint of every file that `.gitignore` does not exclude. It uses a private index, so your index, branches, and stash do not change. Git can delete checkpoints older than two weeks.
- Suggested replies as chips above the message box, and inline completion while you type (Tab or → takes it). Up to three fit on a single line when you turn on **Settings → General → Suggested replies** (one short request per reply; Haiku on Claude connections). Copilot and local models skip suggestions.
- Questions: the model can ask you multiple-choice questions during a turn. Claude Code (AskUserQuestion), Codex in **Ask first**, and API and local models (a `orin__ask_user` tool) support them.
- Files in and out of conversations:
  - Attach any file with **+**, drag and drop, or paste. Orchestaff copies it into the conversation. Text from PDF, Word, RTF, OpenDocument, PowerPoint, Excel, CSV, and text files goes to every model. API models get images as images. CLI agents also get each file's path.
  - Named code blocks appear as downloadable file cards, including in existing replies. Click Preview to expand the source. Pine Script downloads use `.pine`; other text scripts and config files keep their own extensions, including extensionless files such as Dockerfile. Models are instructed to return complete files when creating or splitting scripts.
  - Code blocks have their own bar: the language or file name, **Preview** for HTML, SVG, Markdown, and CSV, **Download** as a file with the right extension, and **Copy**.
  - **Run** opens an HTML snippet or HTML file with JavaScript on, in its own window. That window has its own in-memory session, no Node.js, and no access to Orchestaff, your files, or your keys. Permission requests (camera, microphone, location) are denied. It can load from the internet, so CDN libraries work. Inline HTML **Preview** runs in an isolated frame. Uploaded documents keep scripts disabled.
  - API models with the `orin__write_file` tool can create text formats, `.html`, `.docx`, `.rtf`, `.odt`, and `.pdf`.
  - File cards show files you attach, files the model makes, and files a CLI agent writes. Each card has **Preview** (Quick Look), **Copy** (text, image, or the file itself), **Download**, **Open with default app**, and **Show in Finder**.
  - **Download** on a reply saves it as Markdown, Word, or PDF.
- Voice input: click the microphone to start and click again to stop, or hold it to talk and release to stop. **Fn** works the same way, and Esc cancels. The words show in the composer while you speak, so you can check them before you send. Apple speech recognition runs on this Mac (on-device only), so audio never leaves it. Choose the language you speak in **Settings → General**. macOS asks once for microphone access and once for Speech Recognition.
- Screen control (off at first, **Settings → General**): Claude Code, Codex, API, and local models can look at one app’s window, click, scroll, and type in it. Orchestaff asks before the first look at each app and before every set of actions, in every access mode. Press any key to stop a set of actions. It needs the macOS Accessibility and Screen Recording permissions.
- Desktop app:
  - Notifications, a Dock badge, and a Dock bounce when a reply finishes or needs your approval while Orchestaff is in the background. Click a notification to open the conversation.
  - **⌥ Space** shows Orchestaff from any app and hides it again. Change or turn off the shortcut in **Settings → General**.
  - Open at login, one Orchestaff at a time, the window size and place from last time, and a Dock menu with New Conversation and New Window.
  - A free daily check of GitHub Releases for a newer version, which you can turn off. Orchestaff links to the release; it does not install it.
- Git panel: status, diffs, stage, unstage, and commit. Switch or create branches, see commits to push and pull, push, publish a new branch, and pull (fast-forward only).
- GitHub pull requests through the GitHub CLI (`gh`): the pull request of the current branch with its state, review decision, and checks; create one (title, Markdown description, base branch, draft); list open pull requests, open them on GitHub, or check them out. Run `gh auth login` once. Orchestaff stores no GitHub token.
- **Skills → My Skills** manages installed skills and external copies. Add a folder, ZIP or `.skill` archive, public GitHub URL, or marketplace JSON file. Review the files and permissions before installing. New skills default to the current workspace and all compatible models.
  - Choose workspaces and models, pause a skill, keep it on demand, or remove it from the row's Trash button or menu (one dialog moves files to the Trash, handles personal and workspace copies, and offers **Turn off here instead**). **Add to Orchestaff** imports an independent copy of an external skill. Its original stays in place.
  - **Discover** indexes official skills from 39 GitHub repositories, searches community skills on `skills.sh`, and still supports Orchestaff starter skills and public GitHub catalog feeds. Try an instruction-only skill for one turn, then choose whether to keep it. Add installed skills to a message with the composer’s skill picker.
  - **Collections** groups skills without changing their assignments. Link portable and model-specific variants so Orchestaff can select an eligible version.
  - **Community** browses GitHub skill listings and the pinned Anthropic catalog. Submissions show the exact public issue before posting. Installations open a pinned file and permission review.
  - **Diagnostics** explains availability, same-name sources, and catalog limits for the selected workspace and model. Antigravity can still load external copies independently. Automatic discovery is configurable per connection and starts off for local models.
  - **Save as skill** on a reply or in the conversation menu asks before sending recent conversation text to the current model for one turn. Edit the draft and review permissions before installing.
  - **Make a copy for other models** removes Claude-specific settings and flags tool names for editing. **Adapt in a conversation** prepares an unsent message with the skill files attached.
- Local models: find them in Model Library → Open models, see which files fit this Mac's memory, download with resume and a checksum, and chat with them offline. Orchestaff builds the `llama.cpp` engine once on your Mac (needs the Xcode Command Line Tools and CMake), because Ollama and LM Studio do not run on macOS 12.
- A soft theme with frosted menus: Dark (the default), Light, or System.
- A **…** menu on each conversation in the sidebar: Rename, Open in split pane, Pin to top, Move to project or workspace, and Delete.
- **Split panes** support up to four conversations in eight layouts. Press `⌘D` to split right or `⇧⌘D` to split below. New panes start in the current workspace. Click a workspace name in a pane header to open another conversation there. Drag a divider or focus it and use the arrow keys. Double-click to reset the axis.
- **Terminal** uses the same shortcuts and layout picker. New tmux splits share space equally with their neighbors on that axis. Drag a border to resize or choose **Equalize panes** to restore the balance. Option-drag selects text. Each workspace has its own terminal, and it keeps running when you change to another one. Mouse mode applies only to Orchestaff's sessions.
- Drag a conversation in the sidebar to change its place in the list (or press `⌥↑` / `⌥↓` on a selected row). A moved list keeps its order; new conversations appear on top.
- Focus mode (`⇧⌘F`): one conversation edge to edge in full screen, in a terminal layout without left-hand bullets: prompt has `>` and a band, thinking is dim italic, tools are quiet rows, and output is full contrast. `Esc` leaves focus mode and keeps full screen.
- Usage ring next to the model. For Claude Code, Codex, Antigravity, and Copilot it shows your plan's usage: the ring fills with the current session window (5 hours, or the month for Copilot). Hover over it to see every window (session, week, monthly requests), how much is left, when each one resets, and the context size of the last reply. At 80% of any window the ring turns amber, a short "Week: 14% left" note shows next to it, and a message warns you once; at 95% it turns red. These numbers come from the CLIs themselves, at no quota cost: Claude Code's own usage read and the reports it sends during a reply, Codex's account read, Antigravity's usage command, and Copilot's account quota read. The last reading stays visible with its age, also after a restart. Use in other apps shows too: while a conversation is open, Codex is read every minute and Claude Code every two minutes. When your ChatGPT plan has a banked Codex reset, **Settings → Subscriptions → Use reset** uses it after you confirm. Claude offers its limit resets only on its own usage page, and the same place links to it. After a window resets, its row says that no new reading exists; Orchestaff never shows 0% for an unknown reading. For API and local models the ring shows how full the context was after the last reply.
- Message actions on hover: Copy, Edit, Rewind, and Branch. Edit replaces the message and the replies after it.
- Find (⌘F) searches the main view, including drafts. Check **Details** to reveal matching tool output and thinking temporarily. Escape closes Find and restores manually chosen disclosure states.
- Jump between your inputs: click the conversation, then press ↑ or ↓. ⌥⌘↑ and ⌥⌘↓ also work from the message box. The message you land on flashes once. Navigation wraps and keeps your draft.
- **Prompt library** (the bookshelf button after the access control) has your favorites, saved prompts, the last 30 distinct inputs in this conversation, and the community prompts. A chosen prompt goes into the draft; it is not sent. `{{name}}` in a prompt is a blank: Orchestaff asks for its value first. **Save as prompt** on one of your messages adds it to Saved. **Saved → Copy pack** copies one prompt to share. Paste a pack under **Community** to import it. The library is stored on this Mac (`orin-prompts.json`).
- The **Community** tab also lists prompts from GitHub: open issues with the `prompt` label in the Orchestaff repository, most liked first. Moderation is automatic: the `Prompt gate` GitHub Actions workflow (`scripts/prompt-gate.cjs`) checks each new or edited prompt issue. A prompt that passes gets the label. Any other issue is closed and locked, with the reason. The checks: Orchestaff's format, 20 to 50,000 characters, no links or hidden characters, no spam words, no duplicates, a GitHub account at least 14 days old, and at most 3 prompts a day per account. Every six hours the workflow removes prompts that have 3 or more reports (👎) and more reports than likes. **Like** adds your 👍 reaction, **Report** adds a 👎 and hides the prompt, and **Publish** (in Saved) opens a public issue with your prompt. Both use the GitHub CLI (`gh`) with your own sign-in; Orchestaff stores no GitHub token. Reading needs no sign-in (GitHub allows 60 reads an hour; Orchestaff keeps the list for 10 minutes).
- Compare (`+` → **Compare with another model…**): your message goes to this conversation and to a copy of it on the model you choose, side by side. Orchestaff asks first, because the copy costs one more reply. In a git folder the copy edits its own git worktree, which starts from your current files (uncommitted and untracked changes included). **Apply to my folder** in the copy moves its changes into your files after a confirm that lists them. It applies all changes or none: when a change does not fit your current files, nothing changes. Without git, the copy is read only. Deleting the copy deletes its worktree.
- A reply that used tools ends with one closed line: files changed, commands run (and how many failed), and the test result. Orchestaff estimates test scope from the command and reported working directory. A passing `npm test` can clear a failure from `npm test -- a.test.js` in the same directory. A narrower rerun or one in a different directory leaves the failure visible. The summary cannot verify which tests a custom script actually ran. "Result unknown" means the exit status was not the tests' own (a pipe, `||`, `;`, or `&` after the test command) or no result came. "Passed before later edits" means a tool changed a file after the tests passed. "Not run" means files changed but no test command ran. A click lists the files and commands.
- The model menu shows, under each model family, what the next reply gets from this conversation: its resumed session (and how many missed messages it catches up on), a new session with a transcript (and how many messages fit), or the API history.
- Unsent drafts (text and attachments) survive a restart or a crash. Orchestaff saves them 300 ms after the last change and never sends them by itself.
- Sidebar search shows an excerpt from matching message text. Selecting a result scrolls to that message and highlights the match.
- Multiple windows and keyboard shortcuts (`⌘N`, `⌘D`, `⌘K` for sidebar search, `⇧⌘F`, `⌘,`, `⌘\`).
- Every control works from the keyboard. **Tab** moves between controls, and the arrow keys, **Home**, and **End** move in menus and pickers. **Esc** closes the top window, dialog, or menu and returns to the control that opened it. **⌃Tab** and **⌃⇧Tab** move between the sidebar, the main view, and the side panel; use them to leave the terminal, where Tab belongs to the shell. **⌥↑** and **⌥↓** move a selected conversation or group in the sidebar.
- Controls have names for VoiceOver, and Orchestaff announces finished replies, approvals, and questions. Text and field borders meet the WCAG 2.2 AA contrast ratios in both themes. Orchestaff has no outside accessibility audit yet; report a problem as a GitHub issue.

## Inline visuals and Artifacts

Ask for a chart or a small interactive explanation in the reply. Try “Show me how a loan balance changes as I move an interest-rate slider.” Use **Code** to inspect it, **Save PNG** for the visible area, or **Promote to artifact** to keep it alongside the conversation. Links proposed by visuals need a second click. **Add to draft** and **Fix with AI** leave the message for you to review and send.

For a longer project, ask for a standalone artifact and name it. Open **Artifacts** from the thread header or the More menu in a narrow pane. Choose a version, then describe your change. Check the version chip above the composer before sending. Remove it to omit the reference. On small screens, **Use in chat** closes the drawer and keeps the selected revision for your next message. **Restore** creates another version, so later work remains available. **Show message** takes you to the original reply.

For interactive output request self-contained HTML with JavaScript. Chart.js 4.4.9 and D3 7.9.0 need an initial download unless already cached. React and JSX remain available as source. To get a regular file card instead, ask for a named code fence with the exact filename. Provider support varies and a model may still return ordinary Markdown.

## Install

Download the DMG or ZIP from the [latest release](https://github.com/MoosaYousaf/orin/releases/latest). Orchestaff supports macOS 12 Monterey and later.

| About This Mac shows | Download |
| --- | --- |
| Apple M-series chip | File marked `arm64` |
| Intel processor | File without `arm64` |

1. Finish active sessions and quit Orchestaff if it is running.
2. Open the DMG or unzip the archive. Drag **Orchestaff** into **Applications**. To update, replace the previous app. Conversations and settings live separately.
3. Open Orchestaff. The app is ad-hoc signed. If macOS blocks the first launch, verify the download against the release’s `SHA256SUMS.txt` before choosing **Open Anyway** in **Privacy & Security** (**Security & Privacy** on Monterey).

### Build from source

Install Node.js 22 or later and the Xcode Command Line Tools. From the repository root, run

```sh
npm ci
npm run install:mac
```

The installer checks that Orchestaff is closed before replacing it in Applications. For development, `npm start` uses a separate "Orin Dev" profile (Orin is the old name of the app).

## Run

Open **Settings → Models** to choose a connection.

- **Subscriptions:** install a CLI (for example, `claude`). Orchestaff finds it automatically. Settings → Subscriptions shows whether each CLI is signed in, with **Sign in** and **Sign out**. The CLI keeps your sign-in, and Terminal uses the same one. Click the rescan button after you install one.
- **Other CLIs:** in the model menu, click the terminal icon (**Add a CLI**). Choose a known CLI (OpenCode, Grok Build, Muse Code, Kimi, Qwen Code, Cursor, Mistral Vibe, and others), or enter any command that speaks the Agent Client Protocol or prints text. Install it and sign in from Terminal. Each CLI decides itself when it asks for approval, so **Ask first** is only as strict as the CLI.
- **API keys:** click **Add a provider**, choose a provider, and paste a key.
- **Local:** start Ollama or LM Studio, then add it. Orchestaff lists the downloaded models.

GitHub Copilot needs its CLI: run `npm install -g @github/copilot`. Sign in with `copilot login --web-flow`, or use **Sign in** on a signed-out reply. `gh auth login` enables Orchestaff's plan reading. Each turn uses premium requests from your Copilot plan. Copilot loads its own MCP servers from `~/.copilot/mcp-config.json`.

Microsoft Copilot (the consumer app) has no API for other apps, so Orchestaff cannot connect to it. Microsoft 365 Copilot has a preview Chat API, but only for work accounts with a Microsoft 365 Copilot license.

Orchestaff no longer supports Gemini CLI, because Google moved personal Google AI plans to Antigravity. To use a personal Google AI plan, install the Antigravity CLI (`agy`) and sign in once in Terminal; Orchestaff then lists **Antigravity** as a subscription. Orchestaff runs the unmodified `agy acp` server, which Google's Antigravity terms allow. To use Gemini without a plan, add a **Google Gemini API** key. If `agy` is signed out, the reply shows `agy` as a command to copy and run in Terminal.

## Access modes

| Mode | CLI agents | API and local models |
| --- | --- | --- |
| CLI rules | The CLI's saved permission rules. Requests that need an interactive prompt are denied. | n/a |
| Read only | Plan mode or read-only sandbox | n/a |
| Auto edits (default for CLIs) | File edits allowed. Other actions follow the CLI. | n/a |
| Ask first (default for APIs) | Claude Code, Codex, and GitHub Copilot. Orchestaff shows each permission prompt of the CLI, with Allow once, Always allow in this chat, and Deny. Codex runs in the workspace-write sandbox and asks before untrusted commands. Copilot runs as an ACP server (`copilot --acp`) with allow-all off. | Orchestaff asks before each MCP tool call |
| Full access / Allow tools | No approval and no sandbox. Orchestaff asks you to confirm first. | Tools run without asking |

## Privacy and security

- Conversations are stored in `~/Library/Application Support/Orin/orin-data.json` (Orin is the old name of the app) with user-only file permissions.
- API keys, MCP environment values, headers, and OAuth tokens are stored in `orin-secrets.json`. Electron `safeStorage` encrypts them with the macOS Keychain. The renderer never receives these values.
- Orchestaff has no account, no server of its own, and no analytics or crash reports.
- Messages, attached files, and tool results go to the model you choose. If you change the model, the new one can get the earlier conversation. The Overseer also sends tasks to its engineer models. Suggested replies, when on, send the last exchange to the same provider.
- Connectors (MCP servers) that you turn on get the requests that the model makes to them.
- Orchestaff encrypts only keys and sign-ins. Conversations, attached files, and tool output are plain files, and Orchestaff does not remove secrets from saved tool output. Turn on FileVault to protect them.
- If you delete a conversation, Orchestaff deletes its copy and its attached files. CLIs and model providers keep their own history.
- Voice input uses Apple speech recognition on this Mac. Orchestaff does not send or save the audio.
- Screen control, when on, sends a picture of the app window you approve, and the names of its controls, to the provider of the model. Orchestaff does not save the picture. Claude Code and Codex can keep it in their own history. Password managers, Keychain Access, System Settings, and Orchestaff are off limits.
- Plan usage: Orchestaff reads no CLI credential and calls no usage endpoint itself. Claude Code reports usage through its own CLI and in its output stream. Codex and Copilot report it through their own CLIs (`codex app-server`, `copilot --headless --stdio`). Orchestaff does not forward CLI error text.
- A saved API key, connector header, or connector sign-in belongs to its server. When you change the server address, Orchestaff deletes it, and you enter it again for the new address. "Always allow" for a connector tool also ends when the connector's command or address changes.
- Plain `http` is allowed only for this Mac and the local network. A server on the internet needs `https`.
- Notifications say only that a reply is ready, failed, or needs approval. They do not show the reply text.
- `security-events.jsonl` in the data folder records credential, connector, and "Always allow" changes (names only, never values). It is private and stays under 1 MB.
- Local models run in a `llama-server` that needs a new random key on each start, so other programs on this Mac cannot use it.
- The renderer runs sandboxed with context isolation and a strict Content Security Policy. Links open in your browser.

### Connections

Each server that Orchestaff contacts sees your IP address. Orchestaff sends no conversation text in the automatic requests (the "At launch" rows). To stop them, turn off **Settings → General → Privacy → Connect automatically**. A check that already started can finish. Then look for new versions with **Check now**.

| When | Server | What for |
| --- | --- | --- |
| At launch, then once a day | `api.github.com` | New versions of Orchestaff |
| At launch and while Orchestaff is open | `api.github.com`, `raw.githubusercontent.com` | Skill listings (when older than an hour) and updates for installed GitHub skills (each at most every 30 minutes). Orchestaff uses your GitHub CLI sign-in if you have one |
| At launch, then once a day | `models.dev` | Model names, dates, and prices |
| At launch, then once a day | The Codex and Antigravity CLIs, which contact their own services | Their model lists |
| After a reply, or when Orchestaff shows plan usage | The Claude Code, Codex, Antigravity, and Copilot CLIs, which contact their own services | Your plan usage, and a banked Codex reset when you use one |
| You send a message, or a routine runs | The model you chose: a CLI's own service, `api.anthropic.com`, `api.openai.com`, `generativelanguage.googleapis.com`, `openrouter.ai`, `api.deepseek.com`, `api.mistral.ai`, `api.groq.com`, `api.x.ai`, `models.github.ai`, or your own address | The conversation. OpenRouter also gets the app name Orchestaff |
| You send a message with a connector on | The connector's server, for example `mcp.openmarket.xyz` | Tool lists and tool requests |
| You open the Model Library | `openrouter.ai`, `huggingface.co` | Model lists, your search text, and downloads |
| You install the local engine | `api.github.com`, `codeload.github.com` | llama.cpp source code |
| You search or install skills | `skills.sh`, `api.github.com`, `raw.githubusercontent.com`, `codeload.github.com`, and catalog addresses you add | Your search text and the skill files |
| You open or use the prompt and skill communities | `api.github.com`, `github.com` | Listings. What you publish, like, or report is public under your GitHub account |
| You use pull requests or git | `github.com` or your git server | What you ask for |
| You update a CLI | The npm registry, or `antigravity.google` and `antigravity-cli-auto-updater-974169037036.us-central1.run.app` | The new CLI version |
| A preview first uses Chart.js or D3 | `cdn.jsdelivr.net` | One download of each library, then a saved copy |

CLI agents and connector programs can make other connections. Orchestaff does not control or list those.

## Development

```sh
npm test            # unit and end-to-end tests (fake model servers, a real MCP server)
npm run smoke       # starts the real app with throwaway data and drives the UI
npm run icons       # renders build/icon.icns and docs/cover.png from their sources
npm run package:mac # DMG and ZIP in dist/release; ad-hoc signed
npm run package:mac:release # signed and notarized; fails without a certificate
npm run install:mac # build and install in /Applications
```

`SMOKE_SHOTS=<folder> npm run smoke` saves light and dark screenshots. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for how the parts fit together.

To refresh the README image, run `npm run build` and `npx electron scripts/render-cover.cjs`. This captures a local demo conversation in the real app and renders `docs/cover-app.png` and `docs/cover.png` at 3× resolution without using an account or making model calls. The screenshot is demo content, not a live model evaluation. `npm run icons` can also render the cover from its checked-in source image.

See [Releasing Orchestaff](docs/RELEASING.md) for signing, notarization, and publication.

## Contributing

[Report a bug or request a feature](https://github.com/MoosaYousaf/orin/issues/new/choose). Use sample data and redact screenshots. For vulnerabilities, follow the [security policy](SECURITY.md) and report privately.

Read the [contribution guide](CONTRIBUTING.md) and [code of conduct](CODE_OF_CONDUCT.md) before participating.

## Roadmap

1. Live verification of each API provider on real accounts.

## License

[FSL-1.1-MIT](LICENSE): the Functional Source License 1.1 with the MIT Future License. You can use, copy, change, and share Orchestaff for any purpose except a competing commercial product or service. Each version becomes available under the MIT license two years after its release.

Commits up to and including `2443447` were published under the MIT license. Those versions stay available under the MIT license.
