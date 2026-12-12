/**
 * dsh-auto-plan-mode — Client half.
 *
 * Two layers, mirroring `dsh-chinese-mode-modern`:
 *
 * - `conversation.input.left` renders the trigger chip only. Clicking it opens
 *   or closes the panel; it never writes the configuration.
 * - `conversation.input.overlay` renders the panel (floating above the composer
 *   card) that owns the real switch and the save feedback.
 *
 * The two seats cannot pass props to each other, so the panel's open state and
 * the configuration form live in module scope and both components subscribe to
 * it through `useSyncExternalStore`.
 */
window.__ModuleLoader__.load({
  id: 'dsh-auto-plan-mode',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    /** Locale namespace owned by this plugin. */
    const NS = 'auto-plan-mode'
    /** Attribute carrying this plugin's stylesheet. */
    const STYLE_ATTR = 'data-dsh-auto-plan-style'
    /** Attributes used for scoped styling and for "click outside" detection. */
    const PANEL_ATTR = 'data-dsh-auto-plan-panel'
    const TRIGGER_ATTR = 'data-dsh-auto-plan-trigger'

    const zh = {
      'chip.label': '自动计划',
      'chip.on.title': '本对话会自动计划 — 点击打开设置',
      'chip.off.title': '本对话不自动计划 — 点击打开设置',
      'panel.title': '自动计划',
      'panel.desc': '每条开启新回合的消息都会先进入计划模式；你批准计划后才会执行。',
      'panel.on': '已开启',
      'panel.off': '已关闭',
      'panel.scope': '仅对本对话生效。',
      'panel.failed': '保存失败，请重试',
      'panel.exitFailed': '已关闭自动进入，但退出当前计划模式失败',
      'panel.switch': '启用自动计划',
    }

    const en = {
      'chip.label': 'Auto plan',
      'chip.on.title': 'Auto plan is on for this conversation — click to open settings',
      'chip.off.title': 'Auto plan is off for this conversation — click to open settings',
      'panel.title': 'Auto plan',
      'panel.desc': 'Every message that opens a new turn starts in plan mode; the plan runs after you approve it.',
      'panel.on': 'On',
      'panel.off': 'Off',
      'panel.scope': 'Applies to this conversation only.',
      'panel.failed': 'Could not save, try again',
      'panel.exitFailed': 'Auto-entry is off, but leaving plan mode failed',
      'panel.switch': 'Enable auto plan',
    }

    /**
     * Theme-token styling, scoped to this plugin's attributes.
     *
     * The resting chip is transparent so it reads like the sibling permission
     * and plan triggers; only the enabled state carries the business tint. Every
     * token keeps a literal fallback: a renamed token must degrade the
     * appearance, never drop the text to an inherited colour.
     */
    const CSS = [
      // ---- trigger chip ----
      '[data-dsh-auto-plan]{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 8px;',
      'border:none;border-radius:var(--dsw-radius-sm,6px);font-size:13px;font-weight:500;line-height:20px;',
      'user-select:none;cursor:pointer;white-space:nowrap;background:transparent;',
      'color:var(--dsw-alias-label-secondary,#7f8a99)}',
      '[data-dsh-auto-plan][data-on="true"]{background:var(--dsw-alias-state-business-tertiary,#e8f0ff);',
      'color:var(--dsw-alias-state-business-primary,#2f6fed)}',
      '[data-dsh-auto-plan][data-open="true"]{outline:1px solid var(--dsw-alias-state-business-primary,#2f6fed);',
      'outline-offset:-1px}',
      '@media (hover:hover){',
      '[data-dsh-auto-plan]:hover:not([aria-disabled="true"])[data-on="true"]{',
      'background:color-mix(in srgb,var(--dsw-alias-state-business-tertiary,#e8f0ff),',
      'var(--dsw-alias-state-business-primary,#2f6fed) 6%)}',
      '[data-dsh-auto-plan]:hover:not([aria-disabled="true"])[data-on="false"]{',
      'background:color-mix(in srgb,var(--dsw-alias-label-secondary,#7f8a99) 8%,transparent)}}',
      '[data-dsh-auto-plan]:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid ',
      'var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#2f6fed));outline-offset:2px}',
      '[data-dsh-auto-plan-dot]{width:6px;height:6px;border-radius:50%;flex:0 0 auto}',
      '[data-dsh-auto-plan-dot="true"]{background:currentColor}',
      '[data-dsh-auto-plan-dot="false"]{border:1px solid currentColor}',
      // ---- panel ----
      '[data-dsh-auto-plan-panel]{position:absolute;bottom:calc(100% + 4px);left:0;z-index:100;width:252px;',
      'max-width:calc(100vw - 32px);box-sizing:border-box;display:flex;flex-direction:column;padding:10px 12px 8px;',
      'border-radius:var(--dsw-radius-panel,10px);background:var(--dsw-alias-bg-base,#ffffff);',
      'border:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.18));',
      'box-shadow:var(--dsw-elevation-prominent,0 8px 28px rgba(15,23,42,.18));',
      'color:var(--dsw-alias-text-primary,inherit);font-size:13px;line-height:1.45}',
      '[data-dsh-auto-plan-head]{display:flex;align-items:center;gap:8px;margin-bottom:6px}',
      '[data-dsh-auto-plan-title]{flex:1 1 auto;font-size:12px;font-weight:700;opacity:.72}',
      '[data-dsh-auto-plan-desc]{margin:0 0 8px;font-size:12px;opacity:.72}',
      '[data-dsh-auto-plan-divider]{height:1px;margin:0 0 8px;background:var(--dsw-alias-border-secondary,rgba(127,127,127,.16))}',
      '[data-dsh-auto-plan-status]{display:flex;align-items:center;gap:6px;font-size:12px;opacity:.8}',
      '[data-dsh-auto-plan-foot]{margin-top:8px;font-size:11px;opacity:.5}',
      '[data-dsh-auto-plan-error]{margin-top:6px;font-size:12px;',
      'color:var(--dsw-alias-state-error-primary,#c0392b)}',
      // ---- switch ----
      '[data-dsh-auto-plan-switch]{position:relative;flex:0 0 auto;width:34px;height:20px;padding:0;border:none;',
      'border-radius:999px;cursor:pointer;background:var(--dsw-alias-bg-layer-3,rgba(127,127,127,.28));',
      'transition:background .16s}',
      '[data-dsh-auto-plan-switch][data-on="true"]{background:var(--dsw-alias-state-business-primary,#2f6fed)}',
      '[data-dsh-auto-plan-switch][aria-disabled="true"]{opacity:.5;cursor:default}',
      '[data-dsh-auto-plan-knob]{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;',
      'background:#ffffff;box-shadow:0 1px 2px rgba(20,37,70,.22);transform:translateX(0);transition:transform .16s}',
      '[data-dsh-auto-plan-knob][data-on="true"]{transform:translateX(14px)}',
    ].join('')

    /** The trigger glyph: a short checklist with a check mark. */
    function Glyph() {
      return h('svg', {
        viewBox: '0 0 16 16',
        width: 14,
        height: 14,
        'aria-hidden': true,
        style: { display: 'block', flex: '0 0 auto' },
      },
        h('path', {
          d: 'M3 4h10M3 8h5M3 12h3',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
        }),
        h('path', {
          d: 'M10.2 10.4l1.8 1.8 3-3',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }))
    }

    // ------------------------------------------------------------ shared state
    // The panel's open state is view-only state shared by the two seats.
    let panelOpen = false
    const panelListeners = new Set()

    const panel = {
      getSnapshot: () => panelOpen,
      subscribe(listener) {
        panelListeners.add(listener)
        return () => {
          panelListeners.delete(listener)
        }
      },
      set(next) {
        const value = next === true
        if (value === panelOpen) return
        panelOpen = value
        for (const listener of [...panelListeners]) listener()
      },
      toggle() {
        panel.set(panelOpen !== true)
      },
    }

    // ------------------------------------------- per-Session switch (28602)

    /** The Host's loopback endpoint; the browser cannot write files. */
    const STATE_BASE = 'http://127.0.0.1:28602'
    /** Last known value per Session; the Host stays authoritative. */
    const stateCache = new Map()
    const stateListeners = new Set()

    /**
     * @param sessionId the Session to read.
     * @returns whether automatic plan mode is on for it; an unknown Session
     * defaults to on, which keeps the shipped behaviour for new conversations.
     */
    function isSessionEnabled(sessionId) {
      if (sessionId === undefined || sessionId === null) return true
      const value = stateCache.get(sessionId)
      return value === undefined ? true : value === true
    }

    /** @param listener change callback. @returns the unsubscribe function. */
    function stateSubscribe(listener) {
      stateListeners.add(listener)
      return () => {
        stateListeners.delete(listener)
      }
    }

    function publishState() {
      for (const listener of [...stateListeners]) {
        try {
          listener()
        } catch {
          /* a bad listener must not stop the others */
        }
      }
    }

    /** Bumped per Session on every write, so a late poll cannot undo a click. */
    const writeEpoch = new Map()

    /**
     * A bounded wait for both requests.
     *
     * Without it a Host that accepts the connection but never answers leaves the
     * panel `busy` forever: the row stays disabled until the page is reloaded.
     */
    const timeoutSignal = () => (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(5000)
      : undefined)

    /**
     * Pull one Session's value from the Host.
     * @param sessionId the Session to refresh.
     */
    async function refreshSession(sessionId) {
      if (sessionId === undefined || sessionId === null) return
      const epoch = writeEpoch.get(sessionId) ?? 0
      try {
        const response = await fetch(STATE_BASE + '/state?session=' + encodeURIComponent(String(sessionId)),
          { signal: timeoutSignal() })
        if (!response.ok) return
        const data = await response.json()
        if (data === null || data === undefined || typeof data.enabled !== 'boolean') return
        // A poll that left before a write and came back after it would undo the
        // user's own click; a stale answer is dropped instead.
        if ((writeEpoch.get(sessionId) ?? 0) !== epoch) return
        if (stateCache.get(sessionId) === data.enabled) return
        stateCache.set(sessionId, data.enabled)
        publishState()
      } catch {
        /* the Host may be restarting */
      }
    }

    /**
     * Push one Session's new value to the Host.
     * @param sessionId the Session to write.
     * @param value the wanted value.
     * @returns whether the Host accepted it.
     */
    async function setSessionEnabled(sessionId, value) {
      if (sessionId === undefined || sessionId === null) return false
      writeEpoch.set(sessionId, (writeEpoch.get(sessionId) ?? 0) + 1)
      try {
        const response = await fetch(STATE_BASE + '/set', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          signal: timeoutSignal(),
          body: JSON.stringify({ session: String(sessionId), enabled: value === true, reason: 'manual' }),
        })
        if (!response.ok) return false
        const data = await response.json()
        if (data !== null && data !== undefined && typeof data.enabled === 'boolean'
          && stateCache.get(sessionId) !== data.enabled) {
          stateCache.set(sessionId, data.enabled)
          publishState()
        }
        return true
      } catch {
        return false
      }
    }

    // ------------------------------------------------------- switch polling
    // One timer for every seat and every Session on screen. Two seats read the
    // switch (the chip and the panel), and the panel keeps its hooks alive
    // while it renders null, so a per-component timer would double the traffic
    // for the same value.
    /** Session ids currently rendered, with their subscription counts. */
    const watchedSessions = new Map()
    /** The single poll timer; absent while nothing is watched. */
    let pollHandle

    /** Visit every watched Session once. */
    function pollWatchedSessions() {
      for (const sessionId of watchedSessions.keys()) void refreshSession(sessionId)
    }

    /**
     * Start or stop watching one Session.
     *
     * A poll rather than a one-shot read: an interop partner can stand this
     * switch down on the Host, and the Host has no push channel back to this
     * page.
     *
     * @param sessionId the Session on screen.
     * @param watching true to take a reference, false to release one.
     */
    function watchSession(sessionId, watching) {
      if (sessionId === undefined || sessionId === null) return
      const count = watchedSessions.get(sessionId) ?? 0
      if (watching) {
        watchedSessions.set(sessionId, count + 1)
        // Only the first subscriber pulls immediately; the timer covers the rest.
        if (count === 0) void refreshSession(sessionId)
      } else if (count <= 1) {
        watchedSessions.delete(sessionId)
      } else {
        watchedSessions.set(sessionId, count - 1)
      }
      if (watchedSessions.size === 0) {
        if (pollHandle !== undefined) {
          clearInterval(pollHandle)
          pollHandle = undefined
        }
        return
      }
      if (pollHandle === undefined) pollHandle = setInterval(pollWatchedSessions, 2000)
    }

    /**
     * Subscribe one component to one Session's switch.
     *
     * The snapshot must be a primitive: `useSyncExternalStore` compares it with
     * `Object.is`, so returning a fresh object per read re-renders forever and
     * takes the whole slot entry down with a React #185.
     *
     * @param sessionId the Session on screen.
     * @returns whether automatic plan mode is on for it.
     */
    function useSessionEnabled(sessionId) {
      const enabled = React.useSyncExternalStore(
        stateSubscribe,
        () => isSessionEnabled(sessionId),
      )
      React.useEffect(() => {
        if (sessionId === undefined || sessionId === null) return () => {}
        // Two seats read this switch (the chip and the panel), and the panel
        // renders null while closed but still runs its hooks. One poller serves
        // all of them: the subscription count is what keeps it alive.
        watchSession(sessionId, true)
        return () => {
          watchSession(sessionId, false)
        }
      }, [sessionId])
      return enabled
    }

    /** @returns whether the panel is open. */
    function usePanelOpen() {
      return React.useSyncExternalStore(panel.subscribe, panel.getSnapshot)
    }

    /**
     * The switch itself: a labelled binary control shared by the panel row.
     * @param props value, disabled flag, label, and change callback.
     */
    function Switch(props) {
      const on = props.value === true
      const disabled = props.disabled === true
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': on,
        'aria-label': props.label,
        'aria-disabled': disabled ? 'true' : undefined,
        'data-dsh-auto-plan-switch': '',
        'data-on': on ? 'true' : 'false',
        onClick: () => {
          if (!disabled) props.onChange(on !== true)
        },
      }, h('span', { 'data-dsh-auto-plan-knob': '', 'data-on': on ? 'true' : 'false', 'aria-hidden': true }))
    }

    // ----------------------------------------------------------- seat: trigger
    /**
     * The composer chip: renders this Session's state and opens the panel.
     * @param props slot props (locale, plus the injected sessionId).
     */
    function AutoPlanTrigger(props) {
      const { t, sessionId } = props
      const on = useSessionEnabled(sessionId)
      const open = usePanelOpen()
      const title = t(on ? 'chip.on.title' : 'chip.off.title')
      return h('button', {
        type: 'button',
        'data-dsh-auto-plan': '',
        'data-dsh-auto-plan-trigger': '',
        'data-on': on ? 'true' : 'false',
        'data-open': open === true ? 'true' : 'false',
        'aria-haspopup': 'dialog',
        'aria-expanded': open === true,
        'aria-label': t('chip.label'),
        title,
        onClick: () => panel.toggle(),
      },
        h(Glyph),
        h('span', { 'data-dsh-auto-plan-dot': on ? 'true' : 'false', 'aria-hidden': true }),
        t('chip.label'))
    }

    // ------------------------------------------------------------- seat: panel
    /**
     * The panel: owns the real switch and its save feedback.
     * @param props slot props (locale, plus the injected sessionId and exitPlanMode).
     */
    function AutoPlanPanel(props) {
      const { t, sessionId, exitPlanMode } = props
      const on = useSessionEnabled(sessionId)
      const open = usePanelOpen()
      const [busy, setBusy] = React.useState(false)
      const [failed, setFailed] = React.useState(false)
      const [exitFailed, setExitFailed] = React.useState(false)
      const alive = React.useRef(true)

      React.useEffect(() => {
        alive.current = true
        return () => {
          alive.current = false
        }
      }, [])

      // A closed panel renders nothing: the overlay anchor is a zero-height box
      // inside the composer card, so an absent panel cannot affect layout.
      if (open !== true) return null

      const disabled = busy

      /**
       * Write the opposite value.
       *
       * Turning auto-entry off also leaves plan mode for this Session: the plan
       * mode that is active now was entered on the user's behalf, so leaving it
       * on would keep the shipped plan chip lit after the switch reads "off".
       */
      const commit = async () => {
        const next = on !== true
        const accepted = await setSessionEnabled(sessionId, next)
        if (!alive.current) return
        if (accepted === false) {
          setBusy(false)
          setFailed(true)
          return
        }
        if (!next) {
          const exited = await exitPlanMode()
          if (!alive.current) return
          setExitFailed(exited === false)
        }
        setBusy(false)
      }

      /** Guarded entry: a synchronous throw must not stick the row. */
      const toggle = () => {
        if (disabled) return
        setBusy(true)
        setFailed(false)
        setExitFailed(false)
        void Promise.resolve()
          .then(commit)
          .catch(() => {
            if (!alive.current) return
            setBusy(false)
            setFailed(true)
          })
      }

      const children = [
        h('div', { key: 'head', 'data-dsh-auto-plan-head': '' },
          h('span', { 'data-dsh-auto-plan-title': '' }, t('panel.title')),
          h(Switch, {
            value: on,
            disabled,
            label: t('panel.switch'),
            onChange: toggle,
          })),
        h('p', { key: 'desc', 'data-dsh-auto-plan-desc': '' }, t('panel.desc')),
        h('div', { key: 'divider', 'data-dsh-auto-plan-divider': '' }),
        h('div', { key: 'status', 'data-dsh-auto-plan-status': '' },
          h('span', { 'data-dsh-auto-plan-dot': on ? 'true' : 'false', 'aria-hidden': true }),
          h('span', null, on ? t('panel.on') : t('panel.off'))),
      ]
      if (failed) children.push(h('div', { key: 'error', 'data-dsh-auto-plan-error': '', role: 'status' }, t('panel.failed')))
      if (exitFailed) children.push(h('div', { key: 'exitError', 'data-dsh-auto-plan-error': '', role: 'status' }, t('panel.exitFailed')))
      children.push(h('div', { key: 'foot', 'data-dsh-auto-plan-foot': '' }, t('panel.scope')))

      return h('div', {
        role: 'dialog',
        'aria-label': t('panel.title'),
        'data-dsh-auto-plan-panel': '',
      }, children)
    }

    /**
     * Register both seats, the dictionaries, and the panel's dismissal.
     * @param ctx client root context.
     */
    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-auto-plan-mode: locale')

      const translate = ctx.locale.bind(NS)

      // Own the stylesheet tag this generation inserts and remove only it.
      ctx.effect(() => {
        if (typeof document === 'undefined') return () => {}
        const tag = document.createElement('style')
        tag.setAttribute(STYLE_ATTR, '')
        tag.textContent = CSS
        const reference = document.querySelector('style')
        if (reference !== null && reference !== undefined && reference.nonce) tag.nonce = reference.nonce
        ;(document.head ?? document.documentElement).appendChild(tag)
        return () => {
          tag.remove()
        }
      }, 'dsh-auto-plan-mode: styles')

      // Dismiss on an outside press or Escape. Listening in the capture phase
      // only observes; it never blocks the host's own handlers.
      ctx.effect(() => {
        if (typeof document === 'undefined') return () => {}
        const onPointerDown = (event) => {
          if (panel.getSnapshot() !== true) return
          const target = event.target
          if (target !== null && target !== undefined && typeof target.closest === 'function') {
            const inside = target.closest(`[${PANEL_ATTR}], [${TRIGGER_ATTR}]`)
            if (inside !== null) return
          }
          panel.set(false)
        }
        const onKeyDown = (event) => {
          if (event.key !== 'Escape' || panel.getSnapshot() !== true) return
          panel.set(false)
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onKeyDown, true)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onKeyDown, true)
        }
      }, 'dsh-auto-plan-mode: panel dismissal')

      /**
       * Read a remote command result.
       *
       * A missing command means plan mode is not composed in this installation,
       * which needs no exit — that is a success, not a failure. When the command
       * did run, its own verdict is `value.result.kind`; the envelope's `ok`
       * only says the remote call arrived.
       *
       * @param result the `ctx.remote.commands.execute` envelope, or undefined.
       * @returns whether the conversation is out of plan mode.
       */
      function commandSucceeded(result) {
        if (result === undefined || result === null) return true
        if (result.ok !== true) return false
        const settled = result.value
        if (settled === null || typeof settled !== 'object') return true
        const inner = settled.result
        if (inner === null || typeof inner !== 'object') return true
        return inner.kind !== 'error'
      }

      /**
       * Leave plan mode for one Session through the shipped command, the same
       * path the composer plan chip uses.
       * @param sessionId the Session whose plan mode should end.
       * @returns whether the Session is (or already was) out of plan mode.
       */
      const exitPlanMode = async (sessionId) => {
        if (sessionId === undefined || sessionId === null) return true
        try {
          return commandSucceeded(await ctx.remote.commands.execute(sessionId, '/plan off', []))
        } catch {
          return false
        }
      }

      ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
        name: 'conversation.input.left',
        id: 'dsh-auto-plan-mode',
        // After the permission and plan chips, before the Chinese-mode switch
        // that also sits at order 100 on this seat.
        order: 90,
        locale: NS,
        label: () => translate('chip.label'),
        // The switch is per Session, so the chip has to know which one it is
        // showing; the seat hands it over.
        inject: (sessionId) => ({ sessionId }),
      }, AutoPlanTrigger))

      ctx.slots.inject('conversation.input.overlay', () => ctx.slots.register({
        name: 'conversation.input.overlay',
        id: 'dsh-auto-plan-mode',
        order: 90,
        locale: NS,
        label: () => translate('panel.title'),
        inject: (sessionId) => ({
          sessionId,
          exitPlanMode: () => exitPlanMode(sessionId),
        }),
      }, AutoPlanPanel))
    }

    return { inject: ['slots', 'locale', 'remote', 'remote.commands'], apply }
  },
})
