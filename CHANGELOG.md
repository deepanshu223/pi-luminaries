# Changelog

## 0.1.4 — 2026-12-30

Pi Luminaries gives you persistent subagents that find and consult one another. [Pi package page](https://pi.dev/packages/pi-luminaries) · [npm](https://www.npmjs.com/package/pi-luminaries) · [GitHub](https://github.com/deepanshu223/pi-luminaries)

- Start fresh experts on Pi versions that defer creating the session directory until the first write.
- Keep reading a transcript across new messages and unrelated activity. Pages cover Pi's active context at the first read; if compaction or a branch change invalidates it, start a fresh read.
- Show the thinking level Pi confirms. Reject unsupported explicit choices with available alternatives, and distinguish a parked expert's saved preferences from live settings.
- Explain startup failures to the owner while keeping undispatched work queued.
- Keep the dashboard open during background Root tools. Restore fullscreen wheel scrolling, preserve drafts, and keep readers near their place when a conversation reflows.
- Clarify how to return to a constellation, edit queues safely, and investigate uncertain delivery.

For extension authors: check the receipt before treating settings as live. A spawn still starting can return `savedConfiguration`. A parked model or thinking change returns `status: "saved"` and `savedConfiguration`. Use `effectiveConfiguration` for settings confirmed by Pi.

After updating, exit the owning Pi process and resume the same session to load the new runtime.

## 0.1.3 — 2026-10-11

- Keep messages and follow-ups deliverable when a busy expert finishes, is interrupted, or changes extensions. Recover queued input without delivering it twice.
- Notify the sender when a steer misses its intended turn, and resolve failed requests instead of leaving the requester waiting.
- Report Pi input-handler failures instead of leaving an expert stuck on Working, and clear acknowledged uncertainty warnings when work continues.
- Resume constellations when an extension source is missing. Keep affected experts' messages available and resume delivery when their extension selection is corrected.
- Allow `set_extensions` in `serviceGrant` without preventing Root from starting.
- Recover stale owner locks more reliably on Windows and macOS while preserving the single-writer check.
- Preserve complete expert-card values when editing from the dashboard or an attached terminal.
- Handle nested recent-context launches using Pi's own message conversion, and improve large-image conversation handling and terminal-width rendering.
- Replace redundant tests with focused integration checks and real-Pi journeys covering collaboration, controls, extensions, shared views, recovery, and session handoffs.
- Add troubleshooting guidance, clarify extension configuration and saved-state locations, and improve package and skill discovery.
- Raise the minimum supported Pi version to 0.84.4 for native queued-input recovery.

## 0.1.2 — 2026-10-05

- Support Pi 1.0's fullscreen selection and scrolling while keeping regular terminal mode working.
- Use Pi's collapsible tool rendering in expert conversations, respect thinking-display settings, and show thinking and compaction activity.
- Simplify session adoption to an optional name and make pickers easier to distinguish from the dashboard behind them.
- Leave fresh-session context handling to Pi; transfer parent context only when requested.
- Clear obsolete attention notices when the affected expert is closed.
- Keep documentation and package metadata edits from invalidating the loaded runtime build.
- Attribute dashboard and attachment input to Luminaries while preserving Root and expert identities on their tool messages.
- Respect project trust when reading thinking-display settings on older Pi versions.
- Add foundations and a capability reference; expand usage guidance for shared terminals, session handoffs, controls, nesting, and extension access.

## 0.1.1 — 2026-09-19

- Handle large images and multi-image Pi tool results without artificial transport failures.
- Keep late replies addressable while work continues after a request deadline, and preserve valid state when reopening a constellation.
- Clear recovered “Needs you” states correctly and clean up expired requests after recovery.
- Explain how to resend a follow-up when an expert has finished, and make request deadlines and late-reply notifications clearer.
- Show feedback while the command center first opens, make long session-adoption lists scrollable, and keep the Archived shortcut visible.
