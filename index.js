/**
 * dsh-auto-plan-mode — Host half.
 *
 * Goal: every human prompt starts its turn in plan mode, and the user can turn
 * that automatic behaviour off globally from the composer toolbar.
 *
 * Why this writes the `plan/mode` session event instead of calling
 * `ctx.planMode.set()`: `dsh-plan-mode` is mounted by the Agent preset
 * (`dsh-web-app/presets/standard.patch.yml`), so the service lives in a
 * descendant scope. It is invisible from the root context, from this plugin's
 * context, from `agent.ctx`, and from `agent.loopCtx` (verified against the
 * running installation). `plan/mode` itself is an ordinary declared session
 * event (`KNOWN_SESSION_EVENT_TYPES`), the `plan` projection folds it into the
 * committed state, and the `plan:policy` prompt section plus the
 * `exit_plan_mode` admission both read that projection — so logging the event
 * is exactly what the `/plan` command does through the service.
 *
 * When the switch runs. Two hooks, one rule each:
 *
 * - `agent/inbox/inserted` fires after a prompt append returns and before
 *   `turn/start`, so it reaches the turn's first request while the agent is
 *   idle. That is also where `dsh-plan-mode` commits a between-turns selection.
 * - `agent/inbox/claimed` fires inside the driver's pre-step, BEFORE it
 *   resolves tools and assembles the system prompt
 *   (packages/core/agent-loop/src/agent.ts:289-323), so it reaches that turn's
 *   first request as well. It is the only hook that sees a prompt queued while
 *   the previous turn was still running: the driver drains that queue itself
 *   and opens the next turn without another `inserted`.
 *
 * A selection made later than that — a mid-turn steer, or anything appended
 * after `agent/pre-step` ran — can only reach a following step, which is why
 * both hooks read the folded state and skip an already-active Session.
 *
 * Only messages with `source.kind === 'user'` or `'retry'` count as human
 * prompts: a retry is the user re-sending their own request, so it arms a turn
 * like any other message. Goal rounds (`kind: 'goal'`), scheduled tasks
 * (`kind: 'schedule'`), plan-mode narration (`kind: 'plan-mode'`), subagent
 * traffic, and injected context must never arm plan mode on their own.
 */

import { createRequire } from 'node:module'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'

/**
 * Loopback endpoint the composer switch talks to.
 *
 * `DSH_AUTO_PLAN_STATE_PORT` exists so a self-test can drive a throwaway
 * instance without fighting the running one for the fixed port; deployments
 * never set it and keep 28602.
 */
const STATE_PORT = Number.parseInt(process.env.DSH_AUTO_PLAN_STATE_PORT ?? '', 10) || 28602
const STATE_HOST = '127.0.0.1'

/**
 * Per-conversation switch state. Replaces the old single global flag.
 *
 * It lives under the profile now: a workspace path made a profile forget its
 * switches whenever that workspace moved or was cleaned, and it put this
 * plugin's private state outside the directory that owns the profile. The old
 * workspace copy is migrated once so an existing user keeps their switches.
 */
const PACKAGE_DIR = fileURLToPath(new URL('.', import.meta.url))
const LEGACY_STATE_DIR = PACKAGE_DIR
const LEGACY_STATE_FILE = join(LEGACY_STATE_DIR, 'switch-state.json')

/**
 * Resolve the directory holding this plugin's per-Session switches.
 *
 * The launcher publishes the profile as the `profileContext` service. The
 * `DSH_PROFILE_DIR` environment variable is injected into shell tools spawned
 * for the model, not into this process, so reading the environment first
 * silently fell back to the workspace path and wrote the state outside the
 * profile it belongs to.
 *
 * @param ctx the plugin context, used to reach the profile service.
 * @returns the profile's state directory, or the legacy workspace one when no
 * profile can be resolved at all.
 */
function resolveStateDir(ctx) {
  let profileDir = ''
  try {
    const profile = ctx?.get?.('profileContext')
    if (profile !== undefined && profile !== null && typeof profile.dir === 'string') {
      profileDir = profile.dir.trim()
    }
  } catch {
    /* the service is optional */
  }
  if (profileDir === '' && typeof process.env.DSH_PROFILE_DIR === 'string') {
    profileDir = process.env.DSH_PROFILE_DIR.trim()
  }
  if (profileDir === '') return LEGACY_STATE_DIR
  return join(profileDir, 'plugin-state', 'dsh-auto-plan-mode')
}

/**
 * Resolve schemastery without a static import.
 *
 * A workspace-installed bundle is linked into the profile as a symlink, so
 * Node's realpath-based lookup starts from this package directory and cannot
 * see the Harness installation's `node_modules`. Probe the known anchors in
 * order; a total miss must not throw, because a module-load failure would take
 * the whole plugin (hooks included) down.
 *
 * @returns the schemastery Schema constructor, or undefined when unavailable.
 */
function resolveSchemastery() {
  const sources = [import.meta.url]
  for (const name of ['DSH_PROFILE_DIR', 'DSH_INSTALL_DIR']) {
    const value = process.env[name]
    if (typeof value === 'string' && value.trim() !== '') sources.push(join(value.trim(), 'package.json'))
  }
  if (typeof process.argv[1] === 'string' && process.argv[1] !== '') sources.push(process.argv[1])
  for (const base of sources) {
    try {
      const mod = createRequire(base)('@deepseek-ai/schemastery')
      const candidate = mod?.default ?? mod
      if (typeof candidate === 'function' && typeof candidate.object === 'function') return candidate
    } catch (error) {
      void error
    }
  }
  return undefined
}

const z = resolveSchemastery()

/** Plugin name used by the Loader. */
export const name = 'dsh-auto-plan-mode'

/**
 * Plugin config. Every field is volatile: the settings page only shows and
 * writes volatile fields, and the Loader then injects a frozen `{ get() }`
 * reference whose value changes in place, so no remount is needed per toggle.
 * Falling back to `undefined` keeps the plugin loadable without schemastery.
 *
 * `enabled` is the default for a Session that never chose a value of its own;
 * the composer switch writes the per-Session override.
 */
export const Config = z === undefined ? undefined : z.object({
  enabled: z.boolean().default(true).volatile()
    .description('新对话的默认值：每条用户消息都自动进入计划模式。单个对话可用输入框的「自动计划」开关单独覆盖。'),
  interopNotifyPort: z.number().default(0).volatile()
    .description('可选：某个对话开启自动计划时，向本机这个端口发送一次退出通知，供外部审批类插件联动，避免两套确认叠在一起。0 表示不通知。'),
})

/**
 * Whether a value is a Loader-injected volatile reference.
 * @param value field value from the injected config.
 * @returns true for a frozen `{ get() }` reference.
 */
function isVolatileRef(value) {
  return typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
    && Object.isFrozen(value)
    && typeof value.get === 'function'
}

/**
 * Install the automatic plan-mode hooks.
 * @param ctx plugin context.
 * @param config Loader-injected config.
 */
export function apply(ctx, config) {
  /** Where this plugin keeps its switches; resolved once, per plugin load. */
  const STATE_DIR = resolveStateDir(ctx)
  const STATE_FILE = join(STATE_DIR, 'switch-state.json')

  const warned = new Set()

  /**
   * Report one diagnostic per key, so a broken path cannot flood the log on
   * every message.
   * @param key deduplication key.
   * @param detail the failure or a short explanation.
   */
  const warnOnce = (key, detail) => {
    if (warned.has(key)) return
    warned.add(key)
    const message = detail instanceof Error ? `${detail.name}: ${detail.message}` : String(detail ?? '')
    try {
      ctx.logger?.warn?.(`[dsh-auto-plan-mode] ${key}: ${message}`)
    } catch (loggingError) {
      void loggingError
    }
  }

  /**
   * Record one automatic-plan-mode decision.
   *
   * The host writes no log file of its own, so a silent skip is otherwise
   * invisible: this trail is what tells a user (or a later debugging session)
   * which check stopped an arming attempt. Best-effort by construction — a
   * diagnostic must never break the feature — and the file is trimmed to its
   * last 20 lines once it grows past 64 KB.
   *
   * @param record short JSON-serializable facts about the decision.
   */
  const trace = (record) => {
    try {
      const file = join(STATE_DIR, 'plan-trace.jsonl')
      mkdirSync(STATE_DIR, { recursive: true })
      let size = 0
      try {
        size = statSync(file).size
      } catch {
        size = 0
      }
      if (size > 64000) {
        const kept = readFileSync(file, 'utf8').split('\n').filter(line => line !== '').slice(-20)
        writeFileSync(file, kept.join('\n') + '\n', 'utf8')
      }
      appendFileSync(file, JSON.stringify({ at: new Date().toISOString(), ...record }) + '\n', 'utf8')
    } catch {
      /* diagnostics are optional */
    }
  }

  /**
   * Per-Session switches.
   *
   * This used to be one global Config flag. A conversation that arms remote
   * approval has to be able to stand down alone, so the state is keyed by
   * Session now. An absent key falls back to the plugin-wide default, so a
   * fresh conversation still enters plan mode automatically.
   *
   * Each entry also records who wrote it. An interop partner — a remote-approval
   * plugin, say — stands this switch down while its own layer is armed, and that
   * linkage has to be reversible without ever overriding a choice the user made
   * by hand.
   */
  const enabledByKey = new Map()

  /** Modification time of the state file this process last read or wrote. */
  let lastStateMtimeMs = 0

  /** Last time the state file was examined, so a hot path does not stat per step. */
  let lastStateSyncMs = 0

  /**
   * Read one config field, unwrapping the Loader's volatile reference.
   * @param fieldName the exported config key.
   * @returns the current value, or undefined when the field is absent.
   */
  const readConfig = (fieldName) => {
    const raw = config === undefined || config === null ? undefined : config[fieldName]
    return isVolatileRef(raw) ? raw.get() : raw
  }

  /**
   * @returns the plugin-wide default for a Session that never chose a value.
   */
  const defaultEnabled = () => readConfig('enabled') !== false

  /**
   * @returns the loopback port an interop partner listens on, or 0 for none.
   */
  const interopPort = () => {
    const raw = readConfig('interopNotifyPort')
    const port = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10)
    return Number.isFinite(port) && port > 0 && port < 65536 ? port : 0
  }

  const sessionKeyOf = (agent) => {
    const id = agent?.session?.id
    return typeof id === 'string' && id !== '' ? 's:' + id : undefined
  }

  const normalizeKey = (raw) => {
    const text = typeof raw === 'string' ? raw.trim() : ''
    if (text === '') return undefined
    return text.startsWith('s:') || text.startsWith('a:') ? text : 's:' + text
  }

  /**
   * Copy the legacy workspace state file into the profile once.
   *
   * The legacy file is never deleted: it is the user's data, and a partially
   * migrated profile has to stay recoverable. The copy only runs while the
   * profile has no file of its own.
   */
  const migrateLegacyState = () => {
    try {
      if (existsSync(STATE_FILE) || !existsSync(LEGACY_STATE_FILE)) return
      mkdirSync(STATE_DIR, { recursive: true })
      copyFileSync(LEGACY_STATE_FILE, STATE_FILE)
      try {
        ctx.logger?.info?.('[dsh-auto-plan-mode] migrated switch state into the profile')
      } catch {
        /* logging is optional */
      }
    } catch (error) {
      warnOnce('migrate switch state', error)
    }
  }

  /**
   * Fold one parsed state document into the live map.
   * @param data parsed state; unknown shapes are ignored field by field.
   */
  const adoptState = (data) => {
    if (data === null || typeof data !== 'object') return
    const reasons = data.reasons !== null && typeof data.reasons === 'object' ? data.reasons : {}
    // `linked` marks provenance written by an interop partner; `wecom` is the
    // pre-1.0 spelling of the same thing and stays readable.
    const reasonOf = (key) => (reasons[key] === 'linked' || reasons[key] === 'wecom' ? 'linked' : 'manual')
    if (Array.isArray(data.off)) {
      for (const key of data.off) {
        if (typeof key === 'string' && key !== '') enabledByKey.set(key, { value: false, reason: reasonOf(key) })
      }
    }
    if (Array.isArray(data.on)) {
      for (const key of data.on) {
        if (typeof key === 'string' && key !== '') enabledByKey.set(key, { value: true, reason: reasonOf(key) })
      }
    }
  }

  /**
   * Parse the state file without touching the live map.
   *
   * Kept separate so a caller can decide what a damaged document means. A
   * half-written file (two Desktop instances share one profile) must not be
   * read as "no switches": that would silently re-enable every conversation the
   * user had turned off.
   *
   * @returns the parsed document, or undefined when it is absent or unreadable.
   */
  const parseStateFile = () => {
    try {
      const parsed = JSON.parse(readFileSync(STATE_FILE, 'utf8'))
      return parsed !== null && typeof parsed === 'object' ? parsed : undefined
    } catch {
      return undefined
    }
  }

  /** @returns the file's mtime, or 0 when it is missing. */
  const statStateFile = () => {
    try {
      return statSync(STATE_FILE).mtimeMs
    } catch {
      return 0
    }
  }

  /** Read the state file, tolerating a first run and a malformed document. */
  const readStateFile = () => {
    const parsed = parseStateFile()
    // Only adopt a readable document: an empty map is the right answer for a
    // first run, not for a file that exists and failed to parse.
    if (parsed !== undefined) adoptState(parsed)
    lastStateMtimeMs = statStateFile()
  }

  const loadState = () => {
    migrateLegacyState()
    readStateFile()
  }

  /**
   * Pick up a write made by another process.
   *
   * Two Desktop instances can share one profile while only one of them owns the
   * loopback port, so the loser would otherwise serve a stale switch forever.
   * The throttle keeps the per-step claim hook from stat-ing on every message.
   */
  const syncFromDisk = () => {
    const now = Date.now()
    if (now - lastStateSyncMs < 1000) return
    lastStateSyncMs = now
    try {
      if (statSync(STATE_FILE).mtimeMs === lastStateMtimeMs) return
    } catch {
      /* the file is gone; the in-memory map stays authoritative */
      return
    }
    const parsed = parseStateFile()
    if (parsed === undefined) {
      // Half-written or damaged: keep serving what this instance already knows,
      // and remember the mtime so a broken file is not re-parsed on every read.
      lastStateMtimeMs = statStateFile()
      return
    }
    enabledByKey.clear()
    adoptState(parsed)
    lastStateMtimeMs = statStateFile()
  }

  /**
   * Persist the switches.
   *
   * `reasons` only records entries an interop partner wrote; everything absent
   * from it is a user choice, which keeps the older on/off-only readers working.
   */
  const saveState = () => {
    try {
      const on = []
      const off = []
      const reasons = {}
      for (const [key, entry] of enabledByKey) {
        ;(entry.value === true ? on : off).push(key)
        if (entry.reason === 'linked') reasons[key] = 'linked'
      }
      mkdirSync(STATE_DIR, { recursive: true })
      // Write beside the target and rename over it. A direct write truncates
      // first, so another instance reading at that instant sees a short file;
      // the rename is atomic, so a reader sees either the old or the new copy.
      const temporary = STATE_FILE + '.tmp'
      writeFileSync(
        temporary,
        JSON.stringify({ on, off, reasons, updatedAt: new Date().toISOString() }, null, 2),
        'utf8',
      )
      renameSync(temporary, STATE_FILE)
      lastStateMtimeMs = statStateFile()
    } catch (error) {
      warnOnce('save switch state', error)
    }
  }

  /** @param key the Session key, or undefined when there is no Session. */
  const isEnabled = (key) => {
    if (key === undefined) return false
    syncFromDisk()
    const entry = enabledByKey.get(key)
    return entry === undefined ? defaultEnabled() : entry.value === true
  }

  /**
   * Tell an interop partner that this Session no longer needs its approval.
   *
   * Arming automatic plan mode makes a second approval layer redundant — both
   * would ask the same question twice — so the plugin notifies the configured
   * partner port once, in the enable direction only, so the two cannot
   * ping-pong. The port is opt-in: with no port configured this does nothing,
   * which is why an installation without a partner pays no cost and cannot
   * knock on some unrelated local service.
   *
   * Fire-and-forget: a missing partner must not break this plugin.
   *
   * @param key the Session key, already prefixed.
   */
  const notifyLinkedPlugin = (key) => {
    const port = interopPort()
    if (port === 0) return
    try {
      // `enabled: false` is the documented field; `wecom: false` is kept so an
      // older partner that keys on it keeps working.
      void fetch('http://127.0.0.1:' + port + '/set', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ session: key, enabled: false, wecom: false }),
      }).catch(() => {})
    } catch (error) {
      void error
    }
  }

  loadState()

  // The composer switch is per Session now, so it cannot ride on the plugin's
  // global settings form: that form only ever held one value for the whole app.
  const stateServer = createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', 'content-type')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
    })
    req.on('end', () => {
      try {
        const url = new URL(req.url || '/', 'http://' + STATE_HOST)
        if (url.pathname === '/state' && req.method === 'GET') {
          const key = normalizeKey(url.searchParams.get('session'))
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ enabled: isEnabled(key) }))
          return
        }
        if (url.pathname === '/set' && req.method === 'POST') {
          const payload = JSON.parse(body === '' ? '{}' : body)
          const key = normalizeKey(payload.session)
          if (key !== undefined && payload.action === 'restore-linked') {
            // An interop partner calls this when its own layer is turned off.
            // Only the state that linkage wrote itself is restored: a switch
            // the user turned off by hand survives the round trip.
            const entry = enabledByKey.get(key)
            if (entry !== undefined && entry.reason === 'linked') {
              enabledByKey.delete(key)
              saveState()
            }
          } else if (key !== undefined && (payload.enabled === true || payload.enabled === false)) {
            const next = payload.enabled === true
            const reason = payload.reason === 'linked' || payload.reason === 'wecom' ? 'linked' : 'manual'
            enabledByKey.set(key, { value: next, reason })
            saveState()
            // Arming automatic plan mode stands a redundant approval layer down
            // for this conversation; the opposite direction belongs to that
            // partner, which drives it through `restore-linked`.
            if (next) notifyLinkedPlugin(key)
          }
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ enabled: isEnabled(key) }))
          return
        }
        res.writeHead(404, { 'content-type': 'text/plain' })
        res.end('not found')
      } catch (error) {
        warnOnce('state server request', error)
        res.writeHead(500, { 'content-type': 'text/plain' })
        res.end('error')
      }
    })
  })
  stateServer.on('error', (error) => warnOnce('state server', error))
  try {
    stateServer.listen(STATE_PORT, STATE_HOST)
  } catch (error) {
    warnOnce('state server listen', error)
  }
  ctx.effect(() => {
    return () => {
      try {
        stateServer.close()
      } catch {
        /* already closed */
      }
    }
  }, 'auto-plan-mode: state server')

  /**
   * @param agent the agent owning the session.
   * @returns whether this Session was created as a subagent child.
   */
  const isSubagent = (agent) => agent?.session?.header?.origin === 'subagent'

  /**
   * @param message a candidate message.
   * @returns whether it is a human prompt.
   */
  const isHumanPrompt = (message) => {
    const kind = message?.source?.kind
    return kind === 'user' || kind === 'retry'
  }

  /**
   * Read the folded plan-mode view of one Session: `{ active, pending }`.
   * @param agent the agent owning the session.
   * @returns the view, or undefined when the projection is unavailable.
   */
  const planViewOf = (agent) => {
    const registry = ctx.get('sessionProjections')
    if (registry === undefined || registry === null || typeof registry.snapshot !== 'function') return undefined
    try {
      // Only the `plan` unit is folded. A bare snapshot folds every
      // client-visible unit, so one unrelated unit that throws while folding an
      // old or damaged entry would take automatic plan mode down for good.
      const snapshot = registry.snapshot(agent.session, ['plan'])
      const view = snapshot?.values?.plan
      return view !== undefined && view !== null && typeof view === 'object' ? view : undefined
    } catch (error) {
      warnOnce('plan projection read failed', error)
      return undefined
    }
  }

  /**
   * @param agent the agent owning the session.
   * @returns the open turn's start seq (null between turns), or undefined when unknowable.
   */
  const openTurnStartOf = (agent) => {
    const agents = ctx.get('agents')
    if (agents === undefined || agents === null || typeof agents.turnBoundaryOf !== 'function') return undefined
    try {
      const boundary = agents.turnBoundaryOf(agent.session)
      if (boundary === undefined || boundary === null) return undefined
      return boundary.openTurnStartSeq
    } catch (error) {
      warnOnce('turn boundary read failed', error)
      return undefined
    }
  }

  /**
   * Collapse a divergent model-side verdict through the shipped `/plan` command.
   *
   * Why this exists: the chip and the model read different sources. The chip
   * reads the folded log, while `plan:policy` and the `exit_plan_mode` admission
   * follow `dsh-plan-mode`'s in-memory `selectedActive`, which a `set(false)`
   * only commits to the log on the next accepted pre-step. A turn that ends
   * right after `exit_plan_mode` is approved therefore leaves the log saying
   * "active" while the model receives no guidance — and every later prompt
   * reads the log, concludes "already active", and retries nothing.
   *
   * Why a command rather than the service: `planMode` is composed inside the
   * Agent preset's isolate realm, so `ctx.root`, `agent.scope.ctx`, this
   * plugin's own ctx and `agent.ctx` all miss it (probed on every prompt until
   * this replaced the probe, every entry `unavailable`). `commands`, however, is
   * a ROOT service, and the `/plan` handler closes over `this.set(agent, true)`,
   * so executing the shipped command reaches the exact state no ctx can see.
   *
   * Why running it on every prompt is safe: `set()` returns `'noop'` when the
   * in-memory state already agrees with the argument, and a no-op writes no
   * `plan/mode` event and injects no narration. Only a divergent state commits,
   * and committing is precisely the repair. This is also what the switch
   * promises: every human prompt starts a fresh plan; approving a plan ends that
   * task's plan, it does not opt the conversation out of the next one.
   *
   * Fire-and-forget by construction: the hook calling this is synchronous and
   * must never throw. A missing service or a rejected command is recorded once
   * in the trace and changes nothing else.
   *
   * @param agent the agent whose selected state should read "active".
   * @param key the Session key, for the trace.
   */
  const reselectPlanOn = (agent, key) => {
    const commands = ctx.get('commands')
    if (commands === undefined || commands === null || typeof commands.execute !== 'function') {
      trace({ session: key, outcome: 'command-unavailable' })
      return
    }
    let pending
    try {
      pending = commands.execute(agent, '/plan', [], AbortSignal.timeout(5000))
    } catch (error) {
      trace({ session: key, outcome: 'command-error', detail: String(error) })
      return
    }
    Promise.resolve(pending).then(
      (value) => {
        // Every success verdict settles with the same wording, so the text
        // cannot tell `noop` from `queued`; the recorded line is a record of the
        // repair, not a claim that the state changed.
        trace({ session: key, outcome: 'command-ok', value: describeCommandResult(value) })
      },
      (error) => {
        trace({ session: key, outcome: 'command-rejected', detail: describeCommandResult(error) })
      },
    )
  }

  /**
   * Shorten a command result for the trace.
   * @param value a string verdict, an envelope, or a rejection reason.
   * @returns a bounded single-line description.
   */
  const describeCommandResult = (value) => {
    let subject = value
    // `commands.execute` settles as `{ commandId, result: { kind, text } }`, so
    // the verdict is `result.text`. An older envelope put it in `value`.
    if (subject !== null && typeof subject === 'object') {
      const settled = subject.result
      if (settled !== null && typeof settled === 'object' && typeof settled.text === 'string') {
        subject = settled.text
      } else if (subject.ok !== false && 'value' in subject) {
        subject = subject.value
      }
    }
    let text
    if (typeof subject === 'string') text = subject
    else if (subject instanceof Error) text = `${subject.name}: ${subject.message}`
    else {
      try {
        text = JSON.stringify(subject)
      } catch {
        text = String(subject)
      }
    }
    const line = String(text ?? '')
    return line.length > 200 ? line.slice(0, 200) + '…' : line
  }

  /**
   * Drop a stale "switched back to the default mode" narration.
   *
   * Turning automatic plan mode off makes the client run `/plan off`, which
   * injects a user message saying the session returned to the default mode.
   * Turning it back on arms plan mode again, but that message is already
   * queued: the model then sees the policy section asking for a plan and a
   * user message claiming plan mode is off, and follows the message. Removing
   * it leaves one consistent story, so the armed state actually takes effect.
   *
   * Only plan-mode narration is touched; a user prompt is never dropped.
   *
   * @param agent the agent whose pending narration should be dropped.
   * @param key the Session key, for the trace.
   */
  const dropStaleNarration = (agent, key) => {
    try {
      const inbox = agent?.inbox
      if (inbox === undefined || inbox === null || typeof inbox.remove !== 'function') return
      const pending = []
      if (Array.isArray(inbox.nextStep)) pending.push(...inbox.nextStep)
      if (Array.isArray(inbox.nextTurn)) pending.push(...inbox.nextTurn)
      let removed = 0
      for (const message of pending) {
        if (message?.source?.kind !== 'plan-mode') continue
        try {
          if (inbox.remove(message.id) === true) removed += 1
        } catch (error) {
          trace({ session: key, outcome: 'narration-remove-error', detail: String(error) })
        }
      }
      if (removed > 0) trace({ session: key, outcome: 'stale-narration-removed', count: removed })
    } catch (error) {
      trace({ session: key, outcome: 'narration-scan-error', detail: String(error) })
    }
  }

  /**
   * Select plan mode on for one agent by logging the declared event.
   *
   * Skips when the projection is unreadable (so the current state cannot be
   * confirmed) or when plan mode is already active.
   *
   * The open-turn guard applies only to the idle path: the `claimed` hook runs
   * inside the driver's pre-step, where a turn is already open by definition
   * and the event still reaches that turn's first request (it is logged before
   * tools are resolved and the prompt is assembled). The guard exists because a
   * selection appended any later can only reach a following step.
   *
   * A pending selection deliberately does NOT skip. The log can carry a
   * `wanted` that never committed (the process restarted between /plan and its
   * next accepted pre-step, or this plugin was reloaded), and the folded
   * `pending` flag then stays true forever while `active` stays false. Reading
   * that as "the user is about to switch" would silence automatic plan mode for
   * that conversation permanently — and logging `plan/mode` is precisely what
   * clears it, because the fold resets `wanted` on that event.
   *
   * @param agent the agent to switch.
   * @param through which hook asked for the switch.
   * @param allowOpenTurn whether an already-open turn may arm (the claim hook).
   */
  const enablePlanMode = (agent, through, allowOpenTurn) => {
    const session = agent?.session
    const key = sessionKeyOf(agent)
    if (session === undefined || session === null || typeof session.append !== 'function') return
    const view = planViewOf(agent)
    if (view === undefined) {
      warnOnce('plan projection unavailable',
        'the plan-mode projection is not registered, so automatic plan mode cannot confirm the current state')
      return
    }
    // A narration queued by a `/plan off` claims the opposite of what this
    // message is about to do, so it is dropped before the turn reads it.
    //
    // It has to happen here, ahead of every early return. The claim hook runs
    // after `inbox.claim()` has already spliced the message out of the queue,
    // and `remove()` cannot reach it there — so a prompt queued behind a running
    // turn would otherwise keep the "switched back to the default mode" notice
    // and the model would follow it.
    dropStaleNarration(agent, key)
    if (view.active === true) {
      // The log says active, so no event has to be appended. The model-side
      // verdict is a different reader though: `planMode` keeps an in-memory
      // intent that only its own `set()` moves, and a turn that ended right
      // after an approved plan leaves a stale "off" there while the log still
      // says on. Running `/plan` collapses that intent, so this is the repair
      // that keeps automatic plan mode working across a long conversation.
      //
      // Exactly once per turn: only the claim hook asks for it (the ledger in
      // `onClaimed` already collapses the repeated claims of one turn), and the
      // earlier code that also fired from `inserted` and between turns is what
      // turned one repair per turn into five command pairs per message.
      if (view.pending === true) {
        // A selection that never settled: collapsing the fold first keeps the
        // log and the intent from disagreeing a second time.
        try {
          session.append('plan/mode', { active: true })
          trace({ session: key, through, outcome: 'stale-pending-cleared' })
        } catch (error) {
          trace({ session: key, through, outcome: 'stale-pending-error', detail: String(error) })
          return
        }
        reselectPlanOn(agent, key)
        return
      }
      if (allowOpenTurn === true) reselectPlanOn(agent, key)
      return
    }
    if (allowOpenTurn !== true) {
      const openTurnStart = openTurnStartOf(agent)
      if (openTurnStart === undefined) {
        warnOnce('turn boundary unavailable',
          'the turn boundary projection is not registered, so automatic plan mode cannot tell whether a turn is open')
        return
      }
      // A turn is already open: the selection could not reach this request.
      if (openTurnStart !== null) return
    }
    try {
      session.append('plan/mode', { active: true })
      trace({ session: key, through, outcome: 'armed' })
      // Only the claim hook repairs the intent here, and only when it is the one
      // arming. The idle hook is followed by that claim, which runs the repair
      // once for the turn; asking here as well would double it.
      if (allowOpenTurn === true) reselectPlanOn(agent, key)
    } catch (error) {
      trace({ session: key, through, outcome: 'append-error', detail: String(error) })
      // Keyed per Session: one stuck conversation must not hide the failure for
      // every other one the way a single global key would.
      warnOnce(`could not log plan/mode for ${sessionKeyOf(agent) ?? 'unknown session'} from ${through}`, error)
    }
  }

  /**
   * Highest turn this process already armed per Session.
   *
   * `agent/inbox/claimed` fires once per claimed message and again at every
   * later step boundary of the same turn, so arming must happen only on that
   * turn's first human batch. It also stops a mid-turn steer from re-arming
   * plan mode right after the user approved a plan in the same turn.
   */
  const armedTurn = new Map()

  /**
   * Keep the armed-turn ledger bounded.
   *
   * Nothing removes an entry on its own, so a long-lived process that serves
   * many conversations would grow this map forever. Oldest insertions go first;
   * a conversation whose entry was dropped simply arms its next turn again,
   * which is exactly what it would do after a restart.
   */
  const pruneArmedTurns = () => {
    if (armedTurn.size <= 500) return
    let excess = armedTurn.size - 250
    for (const oldest of armedTurn.keys()) {
      if (excess <= 0) break
      armedTurn.delete(oldest)
      excess -= 1
    }
  }

  ctx.effect(() => {
    /**
     * A human prompt entered the inbox, before the turn opens.
     * @param payload the insertion payload.
     */
    const onInserted = (payload) => {
      try {
        const agent = payload?.agent
        if (agent === undefined || agent === null) {
          trace({ hook: 'inserted', outcome: 'no-agent' })
          return
        }
        if (isSubagent(agent)) return
        // Per Session now: another conversation may have opted out.
        if (!isEnabled(sessionKeyOf(agent))) return
        if (!isHumanPrompt(payload.message)) return
        enablePlanMode(agent, 'agent/inbox/inserted')
      } catch (error) {
        warnOnce('agent/inbox/inserted listener failed', error)
      }
    }

    /**
     * A prompt was claimed to open or continue a turn.
     *
     * This is the hook that sees input queued while the previous turn was still
     * running: `inserted` fired then, with a turn already open, and the driver
     * opens the following turn without a second `inserted`.
     *
     * @param payload the claim payload: the claimed message and its turn.
     */
    const onClaimed = (payload) => {
      try {
        const agent = payload?.agent
        if (agent === undefined || agent === null) {
          trace({ hook: 'claimed', outcome: 'no-agent' })
          return
        }
        if (isSubagent(agent)) return
        const key = sessionKeyOf(agent)
        if (!isEnabled(key)) return
        // A non-human batch leaves the turn unmarked, so the human prompt that
        // follows in the same turn can still arm it.
        if (!isHumanPrompt(payload.message)) return
        const turn = payload?.turn
        if (typeof turn !== 'number' || !Number.isFinite(turn)) {
          trace({ hook: 'claimed', session: key, outcome: 'bad-turn', turn: payload?.turn })
          return
        }
        if (armedTurn.get(key) === turn) return
        pruneArmedTurns()
        // Re-insert rather than overwrite: `set` on an existing key keeps the old
        // insertion order, so a long-lived conversation would look like the
        // oldest entry and be pruned first — and re-arming mid-turn is exactly
        // what this ledger exists to prevent.
        armedTurn.delete(key)
        armedTurn.set(key, turn)
        enablePlanMode(agent, 'agent/inbox/claimed', true)
      } catch (error) {
        warnOnce('agent/inbox/claimed listener failed', error)
      }
    }

    const disposeInserted = ctx.on('agent/inbox/inserted', onInserted)
    const disposeClaimed = ctx.on('agent/inbox/claimed', onClaimed)
    return () => {
      if (typeof disposeInserted === 'function') disposeInserted()
      if (typeof disposeClaimed === 'function') disposeClaimed()
    }
  }, 'dsh-auto-plan-mode: automatic plan-mode hook')
}
