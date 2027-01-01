# Roadmap

Plans that Orchestaff cannot build yet: they need a decision, money, a legal entity, outside parties, or hardware that is not here. Work that can start now is in [BACKLOG.md](BACKLOG.md). When a plan here gets its decision, split it into backlog items.

Each plan lists what blocks it, the risks, and the first step that is possible.

## R1. Model Market (live)

A place to compare every model, open and closed, and start using one: through a subscription the user already has, their own API key, or a router.

- **v1 is in the backlog (B1):** catalog data from models.dev and OpenRouter, refreshed every few hours. Both are free and need no key.
- **"Live" prices:** no free source pushes price changes in real time. Polling the two catalogs is the honest version of "live". Provider status (up, slow, down) needs a status source per provider; OpenRouter shows uptime per model on its site, but that is not a documented API (guess, low confidence).
- **Blocked by:** nothing for v1. Live status needs a data source decision.

## R2. Orchestaff API: one endpoint for every model, with a routing fee

Goal: people send requests to an Orchestaff endpoint, Orchestaff routes them to any provider, and Orchestaff earns a margin on API cost plus a routing fee.

What this needs:

- A hosted service: servers, uptime, rate limits, and abuse control. Orchestaff today is a desktop app with no server.
- Billing: prepaid credits (Stripe or similar), refunds, chargebacks, tax. A legal entity and a bank account.
- Provider accounts with enough credit and rate limits to serve many users. Some providers need a business review for resale.
- Security: you hold other people's money and prompts. One leak or abuse case can end the business.

Market and power:

- Incumbents: OpenRouter (about 5% on credit purchases, guess from memory, medium confidence; check before you plan), Requesty, Portkey, and LiteLLM (open source and free to self-host). Margins are thin because the incumbents already compete on fees.
- Providers hold the power. They set prices, can change terms, and can cut off a reseller.
- Orchestaff's possible edge: the desktop client is the distribution, and the Overseer's routing is the product. A user who already lives in Orchestaff can switch to Orchestaff credits with one click. Without users, the API alone has no edge.

Hard limits:

- **Routing other people's consumer subscriptions (Claude Pro, ChatGPT Plus) through an Orchestaff service is not viable.** Consumer plans are for personal use. Automated access or sharing for third parties breaks provider terms, and accounts get banned. Orchestaff can keep using a user's own subscription on their own Mac, as it does now. It cannot resell that access.
- This conflicts with the current rule "no paid services" (memory `free-only`). It needs your explicit decision.

Second-order effects: a hosted service needs on-call work, support, and compliance. These take time from the product.

First steps that are possible now (free):

1. Add OpenRouter as a first-class connection with its catalog (partly exists as a preset).
2. Measure demand: count how many users route through API keys versus subscriptions.
3. Decide only after Orchestaff has real users. Then build a thin gateway (for example on LiteLLM) with prepaid credits.

## R3. Bundle with TradingViewRep (name to change)

Goal: ship Orchestaff and TradingViewRep together, with Orchestaff still usable alone.

- **Best coupling:** an MCP connector. Orchestaff already runs MCP servers, so TradingViewRep can expose its actions as MCP tools. Each app ships and updates on its own, and the bundle is only an installer and a shared sign-in later.
- **Blocked by:** I do not know TradingViewRep's code, platform, or repository. I need its location and the new name.
- **Risk:** a name or features close to TradingView can cause a trademark problem. Pick a name that does not use "TradingView".
- **First step:** you point me to the TradingViewRep repository. I map its actions to an MCP tool list.

## R4. Autopilot: the agent develops Orchestaff, you watch and step in

Goal: the agent picks work, builds it, tests it, and ships it; you monitor and interject when needed.

- **Phase 1 (possible now):** run `/loop work the next item in docs/BACKLOG.md` in an Orchestaff conversation. The loop protocol in BACKLOG.md defines the steps, the tests, and the stop rules. You watch the conversation in Orchestaff and type to interject.
- **Phase 2 (build in Orchestaff):** an Autopilot page: the backlog as a list, Run and Pause, a quota budget per day, a log per item, and approval gates for actions that cost quota, publish, or install. Notifications when it stops or needs a decision.
- **Phase 3:** scheduled cloud runs (Claude Code routines) for work that does not need this Mac.

Risks:

- **Quota cost:** every iteration uses plan quota. Set a daily limit.
- **Quality drift:** tests and smoke catch breakage, not bad design. Read the commits now and then.
- **Self-update:** installing quits Orchestaff and ends the loop. Keep installs manual or behind an approval gate.
- **Pushes to main:** with no review, a bad change ships at once. Option: the loop works on a branch, and you merge.

## R5. Platform and distribution

- Signed and notarized builds need an Apple Developer ID ($99 per year). This conflicts with "free only". Without it, Gatekeeper warns on every download.
- Prebuilt llama.cpp with Metal for Apple Silicon and macOS 13.3+. This cannot be tested on this Mac (Intel, macOS 12).
- Windows and Linux builds. Electron supports them, but the speech helper, Keychain use, and tmux page are macOS-only.

## R6. Plans on hold

- VS Code integration (on hold by the user, 2026-11-10). Advice given: start with "Open in VS Code" and the Claude Code IDE link, not a fork.
- Computer use is built: see Screen control in `ARCHITECTURE.md`. Open: Antigravity, Copilot, and added CLIs; voice as the way to start it; and a shortcut that stops a batch from any app.
- Overseer phase 2 (also B15).
