# dsh-auto-plan-mode

**Every message starts in plan mode**, automatically — no more clicking the plan chip before each one. The switch lives in the composer toolbar and is saved per conversation.

It also repairs a silent failure in the official plan mode: after a plan is approved and the turn ends there, the plan chip stays lit while the model has already lost plan guidance — the "plan mode randomly stopped working" you see in a long conversation. The plugin flattens those two states with the shipped `/plan` command once per turn, before that request is assembled, and never patches DSH itself, so upgrading DSH cannot undo it.

**Where the boundary is:** plan mode is soft guidance. DSH expresses it with one system-prompt section (`plan:policy`) plus an `exit_plan_mode` tool registered on demand — it does not restrict which tools are available (`dsh-sandbox-policy`'s own docs say plan guidance "remains managed by `dsh-plan-mode`'s system section"). So this plugin guarantees that every message really enters plan mode, not that the model will plan before it acts. For hard restrictions, pair it with the sandbox mode and approval policy.

DSH 0.2 ships plan mode: the model explores and designs first, hands the plan to you through `exit_plan_mode`, and only executes after you approve. Entering it is manual: you click the plan chip or type `/plan`. The one comparable community plugin, `dsh-plan-switch`, is a one-click `/plan` toggle and is no longer maintained. This plugin does the toggle for you: every human message that opens a new turn begins in the official plan mode, no click, no reminder.

![The Auto plan chip in the composer toolbar](docs/composer.png)

## Install

Two ways, either is fine.

**From npm** (published as `dsh-auto-plan-mode`, currently 0.2.1):

- `plugin_manager` → `install_bundle` with `target` set to `dsh-auto-plan-mode`.

**From a local checkout**:

- `plugin_manager` → `install_bundle`, with `target` set to this directory's absolute path, or
- the **Plugins** page → **Add plugin**, selecting this directory.

Reload the page. The **Auto plan** chip appears on the left of the composer toolbar, after the permission and plan chips.

## What it does

When a message that opens a new turn arrives, the plugin writes the official `plan/mode { active: true }` session event before that turn's first request is assembled. This is the event the `/plan` command logs, so the turn starts with the plan guidance in its system prompt and with `exit_plan_mode` available.

Two hooks cover both delivery paths:

- `agent/inbox/inserted`: the message arrived while the agent was idle.
- `agent/inbox/claimed`: the message was queued while the previous turn was still running. The driver drains that queue itself and opens the next turn without a second `inserted`, so this hook is the only one that sees it.

**Triggers:** human prompts (`source.kind === 'user'`) and retries (`source.kind === 'retry'`). A retry is you re-sending your own request, so it arms a turn like any other message.

**Does not trigger:** goal rounds (`kind: 'goal'`), scheduled tasks (`kind: 'schedule'`), messages injected by plugins, and steering sent while a turn is running. Subagent sessions are skipped entirely: a subagent cannot complete a plan approval and would stall.

Approving a plan ends plan mode for that task, not for the conversation. The next message opens a new plan.

## The switch

The chip opens a panel above the composer; the panel holds the switch. Turning it off stops automatic entry and also leaves plan mode for the current conversation, so the plan chip goes out. Other conversations are unaffected.

The switch is per conversation and saved in the profile at `plugin-state/dsh-auto-plan-mode/switch-state.json`, so it survives a restart. A conversation that never chose a value follows the default set in **Settings → Plugins → Auto plan mode**. A new conversation has no toolbar before the first message, so change the default there if you want the very first message to skip plan mode.

Optional: another plugin can stand this switch down for a conversation while its own approval layer is armed, and restoring it afterwards; a switch you turned off by hand is never overridden. See [Interop](#interop) for the endpoint.

## Interop

The plugin serves a small loopback API on `127.0.0.1:28602`, so another plugin can read or control the automatic plan-mode switch of one conversation. The intended use is a remote-approval plugin that steps this switch aside while its own confirmation layer is armed, so the same question is never asked twice.

| Request | Effect |
|---|---|
| `GET /state?session=<id>` | Returns `{"enabled":true}` or `{"enabled":false}` |
| `POST /set` with `{"session":"<id>","enabled":false,"reason":"linked"}` | Change the switch; `reason: "linked"` marks it as written by a partner, omitted means the user |
| `POST /set` with `{"session":"<id>","action":"restore-linked"}` | Undo only a partner-written off state; a switch the user turned off survives |

The reverse notification is started here: set `interopNotifyPort` in the plugin settings, and **any write that turns a conversation's switch on** — a partner's `POST /set` or your own click on the chip — makes the plugin POST `{"session":"s:<id>","enabled":false,"wecom":false}` to that port (`session` carries the internal `s:` prefix used by `switch-state.json`). **Leave it unset and no request is ever made.** A conversation that merely follows the default (on), with no switch written, never triggers it.

## Compatibility

- `engines.dsh: >=0.2.1-alpha.1`. This is the version the plugin was built and tested against; no other DSH release has been verified.
- `react >=18.2.0` as a peer dependency, supplied by the host client.

## The DSH plan-mode state divergence

DSH 0.2's plan mode keeps two states. The UI reads the folded session log; the plan guidance in the system prompt and the `exit_plan_mode` admission read an in-memory verdict that `set()` only commits to the log at the next accepted pre-step.

When a plan is approved and the turn ends immediately afterwards, that commit never happens. The log keeps saying "active", the model gets no plan guidance, and anything that trusts the log concludes nothing is wrong. Toggling the plan chip twice restores it, so the failure looks random.

This plugin works around that instead of patching DSH: it runs the shipped `/plan` command **once per turn**, when the driver claims a message and before that request is assembled, which collapses the stale intent. The command's handler holds the service the plugin cannot reach: `planMode` is composed inside the Agent preset's isolate scope, so none of the contexts this plugin can see expose it, while `commands` is a root service.

Once per turn, not once per message: a later claim in the same turn is skipped by a per-turn ledger. When the folded view also carries an unsettled selection, the plugin appends a `plan/mode` event first and then runs the command.

The cost is that the command layer records a `command/run` before the handler runs and a `command/done` afterwards, so each turn leaves two events in the session log **and one visible `/plan` command card in the conversation**. That card's text is fixed by the shipped command to "Entering plan mode (applies from the next step)", which is not accurate when nothing changed — the plugin cannot reword it. Skipping the call is not an option: it is the only thing that flattens the stale intent.

## Known limitations

- Plan mode is soft guidance, by design of DSH itself: a system-prompt section plus an `exit_plan_mode` tool, with no restriction on which tools are available. This plugin guarantees that every message enters plan mode, not that the model plans before acting. Combine it with the sandbox mode and approval policy for real restrictions.
- A message sent while a turn is running (steering) does not re-enter plan mode. Only messages that open a new turn do, including a follow-up sent right after you approved a plan. Exception: a turn opened by a goal round or a scheduled task is not recorded in the ledger, so a steer inside it does arm plan mode.
- After a plan approval that ends the turn, the plan chip can stay lit while the model receives no plan guidance. The plugin collapses that divergence on its own; if you still see it, type `/plan` in that conversation or toggle the plan chip off and on. Details: [The DSH plan-mode state divergence](#the-dsh-plan-mode-state-divergence).

## Uninstall

`plugin_manager` → `remove_bundle`. The switch entries disappear with the bundle; manual plan mode and `/plan` keep working.

Design notes (the hook choice, the two-state repair, and why a `/plan` command instead of the service) are in [docs/DETAIL.md](docs/DETAIL.md) (Chinese).