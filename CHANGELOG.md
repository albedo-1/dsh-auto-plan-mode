# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] - 2026-12-09

### Fixed

- Automatic plan mode stopped working after a long conversation. Turning the switch off and on again made the client run `/plan off`, which queues a "switched back to the default mode" narration; arming right after that left the armed state and the queued message contradicting each other, and the model followed the narration. Arming now drops that pending narration before the turn reads it.
- Messages sent while a turn was running never armed plan mode. The driver drains that queue itself and opens the next turn without another `agent/inbox/inserted`, so no hook saw it. Added an `agent/inbox/claimed` hook, which fires inside the pre-step before tools are resolved and the prompt is assembled.
- A retry is now treated as a human message (`source.kind === 'retry'`): re-sending your own request arms a turn like a first send.
- The plan chip could be lit while the model had no plan guidance. The two official states diverge after a plan approval that ends the turn, and the plugin used to skip the conversation because the log already said "active". Instead of reaching for the `planMode` service, which lives in the Agent preset's isolate scope and is invisible from every context entry, the plugin now runs the shipped `/plan` command when it arms a turn and again between turns to flatten the dangling intent. It is a no-op when the states already agree.

### Changed

- Per-conversation switch state moved into the profile at `plugin-state/dsh-auto-plan-mode/switch-state.json`. The old file next to the plugin is migrated once, on first load.
- The diagnostic trace is quieter: a `/plan` run that reports `noop` is no longer recorded, so the repairs the trace exists for stay visible.
- The `armedTurn` ledger is bounded at 500 entries, pruned to 250. A conversation whose entry was dropped simply arms its next turn again.

## [0.1.0] - 2026-12-09

### Added

- First usable release: every human message that opens a new turn enters the official plan mode before its first request, with a per-conversation switch in the composer toolbar.