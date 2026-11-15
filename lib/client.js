window.__ModuleLoader__.load({
  id: "dsh-pause-button",
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" })

    const React = require("react")

    const ZH = (() => {
      try {
        return String(navigator.language || "").toLowerCase().startsWith("zh")
      } catch {
        return false
      }
    })()

    const copy = ZH
      ? {
          pause: "暂停",
          resume: "恢复",
          pausing: "正在安全暂停",
          resuming: "正在恢复",
          cancelPause: "取消暂停",
          noTask: "当前没有运行中的任务",
          paused: "已暂停 · 不再请求模型",
          clickResume: "点击继续，不会重跑已完成的部分",
          safeHint: "安全模式：等当前步骤跑完再停，暂停后不再请求模型",
          forceHint: "立即模式：马上停止当前思考和工具；恢复会重发一次上下文，但不会重跑已完成步骤",
          commandHint: "也可用 /pause force 强制暂停",
          failed: "操作失败",
          settingsTitle: "暂停粒度",
          settingsDesc: "输入框旁的按钮和裸 /pause 使用的默认方式。默认是立即暂停；/pause safe 可临时改成安全暂停。",
          safe: "安全（wait）",
          safeDesc: "等当前步骤跑完再停；暂停后不再消耗模型 token，恢复原地继续",
          force: "立即（stop）",
          forceDesc: "马上停止当前思考和工具；恢复从断点继续，会重发一次上下文但不重跑已完成步骤",
          saveFailed: "设置保存失败",
        }
      : {
          pause: "Pause",
          resume: "Resume",
          pausing: "Pausing safely",
          resuming: "Resuming",
          cancelPause: "Cancel pause",
          noTask: "No running task",
          paused: "Paused · no model requests",
          clickResume: "Click to continue without repeating completed work",
          safeHint: "Safe: finish the current step, then stop with no further model requests while paused",
          forceHint: "Instant: stop thinking and tools now; resume resends the context once but does not rerun completed steps",
          commandHint: "Use /pause force to override",
          failed: "Action failed",
          settingsTitle: "Pause granularity",
          settingsDesc: "Default for the composer button and bare /pause. Instant is the default; /pause safe overrides it once.",
          safe: "Safe (wait)",
          safeDesc: "Finish the current step, then stop; no model requests while paused, resume in place",
          force: "Instant (stop)",
          forceDesc: "Stop thinking and tools now; resume from the breakpoint with one context resend",
          saveFailed: "Could not save settings",
        }

    const CSS = `
.dsh-pause-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  margin: 0 2px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: inherit;
  font: inherit;
  opacity: .68;
  cursor: pointer;
  transition: background-color .15s ease, opacity .15s ease, color .15s ease, box-shadow .15s ease;
  -webkit-tap-highlight-color: transparent;
}
.dsh-pause-button svg { display: block; }
.dsh-pause-button:hover:not(:disabled) {
  opacity: 1;
  background: color-mix(in srgb, currentColor 9%, transparent);
}
.dsh-pause-button:active:not(:disabled) {
  transform: translateY(.5px);
}
.dsh-pause-button:focus-visible {
  outline: 2px solid color-mix(in srgb, currentColor 52%, transparent);
  outline-offset: 1px;
}
.dsh-pause-button:disabled {
  opacity: .26;
  cursor: default;
}
.dsh-pause-button[data-paused="true"] {
  opacity: 1;
  color: #2f7cf6;
}
.dsh-pause-button[data-pausing="true"] svg,
.dsh-pause-button[data-resuming="true"] svg {
  animation: dsh-pause-pulse 1.1s ease-in-out infinite;
}
.dsh-pause-button[data-error="true"] {
  box-shadow: inset 0 0 0 1px #d9534f;
}
@keyframes dsh-pause-pulse {
  50% { opacity: .34; }
}
@media (prefers-reduced-motion: reduce) {
  .dsh-pause-button[data-pausing="true"] svg,
  .dsh-pause-button[data-resuming="true"] svg {
    animation: none;
  }
}
.dsh-pause-settings {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 24px;
  padding: 14px 0;
}
.dsh-pause-settings-copy {
  min-width: 0;
}
.dsh-pause-settings-title {
  font-size: 14px;
  font-weight: 500;
  line-height: 1.4;
}
.dsh-pause-settings-desc {
  margin-top: 4px;
  font-size: 12px;
  line-height: 1.55;
  opacity: .6;
}
.dsh-pause-segmented {
  display: inline-flex;
  flex: none;
  gap: 2px;
  padding: 2px;
  border-radius: 9px;
  background: color-mix(in srgb, currentColor 7%, transparent);
}
.dsh-pause-segmented button {
  min-width: 92px;
  padding: 5px 10px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 12px;
  line-height: 1.4;
  opacity: .62;
  cursor: pointer;
  transition: background-color .15s ease, opacity .15s ease, box-shadow .15s ease;
}
.dsh-pause-segmented button:hover {
  opacity: .9;
}
.dsh-pause-segmented button[aria-checked="true"] {
  opacity: 1;
  background: color-mix(in srgb, currentColor 13%, transparent);
  box-shadow: 0 1px 2px rgba(0, 0, 0, .08);
}
.dsh-pause-segmented button:focus-visible {
  outline: 2px solid color-mix(in srgb, currentColor 52%, transparent);
  outline-offset: 1px;
}
.dsh-pause-settings-error {
  margin-top: 6px;
  font-size: 12px;
  color: #d9534f;
}
@media (max-width: 720px) {
  .dsh-pause-settings {
    flex-direction: column;
    align-items: flex-start;
    gap: 10px;
  }
}
`

    function sameSnapshot(left, right) {
      if (left === right) return true
      if (left === undefined || right === undefined) return false
      const keys = Object.keys(left)
      if (keys.length !== Object.keys(right).length) return false
      for (const key of keys) if (left[key] !== right[key]) return false
      return true
    }

    function normalizeState(payload) {
      const state = payload && typeof payload.state === "object" && payload.state !== null ? payload.state : {}
      const config = payload && typeof payload.config === "object" && payload.config !== null ? payload.config : {}
      return {
        loading: false,
        phase: typeof state.phase === "string" ? state.phase : "idle",
        running: state.running === true,
        mode: state.mode === "force" ? "force" : "safe",
        defaultMode: config.mode === "force" || state.defaultMode === "force" ? "force" : "safe",
        pausedAt: typeof state.pausedAt === "number" ? state.pausedAt : null,
        resumeNeeded: state.resumeNeeded === true,
        notice: typeof state.notice === "string" ? state.notice : null,
        error: typeof state.error === "string" ? state.error : null,
      }
    }

    function createPauseSource(sessionId) {
      let snapshot = {
        loading: true,
        phase: "idle",
        running: false,
        mode: "safe",
        defaultMode: "safe",
        pausedAt: null,
        resumeNeeded: false,
        notice: null,
        error: null,
      }
      const listeners = new Set()
      let timer = null
      let inflight = false
      let disposed = false
      let sawDocument = false

      const publish = (next) => {
        if (sameSnapshot(snapshot, next)) return
        snapshot = next
        for (const listener of listeners) listener()
      }

      const refresh = async () => {
        if (inflight || disposed) return
        inflight = true
        try {
          const response = await fetch(
            "/dsh-pause/state?sessionId=" + encodeURIComponent(sessionId),
            { headers: { accept: "application/json" }, cache: "no-store" },
          )
          if (!response.ok) throw new Error("HTTP " + response.status)
          const payload = await response.json()
          if (!disposed) publish(normalizeState(payload))
        } catch (error) {
          if (!disposed) {
            publish({
              ...snapshot,
              loading: false,
              error: error instanceof Error ? error.message : String(error),
            })
          }
        } finally {
          inflight = false
        }
      }

      const stopTimer = () => {
        if (timer !== null) {
          clearInterval(timer)
          timer = null
        }
      }

      const startTimer = () => {
        if (timer !== null || disposed) return
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return
        timer = setInterval(() => { void refresh() }, 900)
      }

      const onVisibility = () => {
        if (document.visibilityState === "hidden") {
          stopTimer()
        } else {
          void refresh()
          startTimer()
        }
      }

      const start = () => {
        disposed = false
        void refresh()
        startTimer()
        if (!sawDocument && typeof document !== "undefined") {
          sawDocument = true
          document.addEventListener("visibilitychange", onVisibility)
        }
      }

      const stop = () => {
        stopTimer()
        if (sawDocument && typeof document !== "undefined") {
          document.removeEventListener("visibilitychange", onVisibility)
          sawDocument = false
        }
      }

      return {
        getSnapshot: () => snapshot,
        subscribe: (listener) => {
          listeners.add(listener)
          if (listeners.size === 1) start()
          return () => {
            listeners.delete(listener)
            if (listeners.size === 0) stop()
          }
        },
        refresh,
        dispose: () => {
          disposed = true
          stop()
          listeners.clear()
        },
      }
    }

    async function postJson(path, body) {
      const response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
      })
      const payload = await response.json().catch(() => ({}))
      if (!response.ok || payload.ok === false) {
        throw new Error(payload.message || "HTTP " + response.status)
      }
      return payload
    }

    function PauseButton(props) {
      const { sessionId, usePauseState, pause, resume } = props
      const state = usePauseState((value) => value)
      const [busy, setBusy] = React.useState(false)
      const [ErrorText, setErrorText] = React.useState(null)

      const phase = state?.phase || "idle"
      const paused = phase === "paused"
      const pausing = phase === "pausing"
      const resuming = phase === "resuming"
      const running = state?.running === true
      const mode = state?.defaultMode === "force" ? "force" : "safe"
      const modeHint = mode === "force" ? copy.forceHint : copy.safeHint
      const disabled = busy || state?.loading === true || (!running && !paused && !pausing && !resuming)

      let label = copy.pause
      if (paused) label = copy.resume
      else if (pausing) label = copy.cancelPause
      else if (resuming) label = copy.resuming
      else if (!running) label = copy.noTask

      let title = label
      if (paused) title = copy.paused + " · " + copy.clickResume
      else if (pausing) title = copy.pausing + "… " + copy.safeHint
      else if (resuming) title = copy.resuming + "…"
      else if (running) title = copy.pause + " · " + modeHint + " · " + copy.commandHint
      if (state?.error) title = copy.failed + ": " + state.error
      if (ErrorText) title = copy.failed + ": " + ErrorText

      const onClick = async (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (disabled) return
        setBusy(true)
        setErrorText(null)
        try {
          if (paused || pausing) await resume()
          else await pause()
        } catch (error) {
          setErrorText(error instanceof Error ? error.message : String(error))
        } finally {
          setBusy(false)
        }
      }

      const icon = paused || resuming
        ? React.createElement("path", {
            d: "M5 3.2v9.6l7.6-4.8z",
            fill: "currentColor",
          })
        : React.createElement(React.Fragment, null,
            React.createElement("rect", {
              x: "4.1", y: "3.1", width: "3.1", height: "9.8", rx: "1.1", fill: "currentColor",
            }),
            React.createElement("rect", {
              x: "8.8", y: "3.1", width: "3.1", height: "9.8", rx: "1.1", fill: "currentColor",
            }),
          )

      return React.createElement("button", {
        type: "button",
        className: "dsh-pause-button",
        "data-paused": paused ? "true" : undefined,
        "data-pausing": pausing ? "true" : undefined,
        "data-resuming": resuming ? "true" : undefined,
        "data-error": (ErrorText || state?.error) ? "true" : undefined,
        "aria-label": title,
        "aria-pressed": paused ? "true" : "false",
        title,
        disabled,
        onClick,
      }, React.createElement("svg", {
        width: 14,
        height: 14,
        viewBox: "0 0 16 16",
        "aria-hidden": "true",
        focusable: "false",
      }, icon))
    }

    function PauseSettings() {
      const [mode, setMode] = React.useState(null)
      const [saving, setSaving] = React.useState(false)
      const [ErrorText, setErrorText] = React.useState(null)

      React.useEffect(() => {
        let live = true
        fetch("/dsh-pause/config", { headers: { accept: "application/json" }, cache: "no-store" })
          .then((response) => response.json())
          .then((payload) => {
            if (!live) return
            setMode(payload && payload.config && payload.config.mode === "force" ? "force" : "safe")
          })
          .catch((error) => {
            if (live) setErrorText(error instanceof Error ? error.message : String(error))
          })
        return () => { live = false }
      }, [])

      const choose = async (next) => {
        if (saving || mode === next) return
        const previous = mode
        setMode(next)
        setSaving(true)
        setErrorText(null)
        try {
          const payload = await postJson("/dsh-pause/config", { mode: next })
          setMode(payload.config && payload.config.mode === "force" ? "force" : "safe")
        } catch (error) {
          setMode(previous)
          setErrorText(error instanceof Error ? error.message : String(error))
        } finally {
          setSaving(false)
        }
      }

      const options = [
        { id: "force", label: copy.force, description: copy.forceDesc },
        { id: "safe", label: copy.safe, description: copy.safeDesc },
      ]

      return React.createElement("div", { className: "dsh-pause-settings" },
        React.createElement("div", { className: "dsh-pause-settings-copy" },
          React.createElement("div", { className: "dsh-pause-settings-title" }, copy.settingsTitle),
          React.createElement("div", { className: "dsh-pause-settings-desc" }, copy.settingsDesc),
          ErrorText
            ? React.createElement("div", { className: "dsh-pause-settings-error" }, copy.saveFailed + ": " + ErrorText)
            : null,
        ),
        React.createElement("div", {
          className: "dsh-pause-segmented",
          role: "radiogroup",
          "aria-label": copy.settingsTitle,
        }, options.map((option) => React.createElement("button", {
          key: option.id,
          type: "button",
          role: "radio",
          "aria-checked": mode === option.id ? "true" : "false",
          title: option.description,
          disabled: saving || mode === null,
          onClick: () => void choose(option.id),
        }, option.label))),
      )
    }

    function apply(ctx) {
      ctx.effect(() => {
        const style = document.createElement("style")
        style.dataset.dshPause = ""
        style.textContent = CSS
        document.head.append(style)
        return () => style.remove()
      }, "dsh-pause: styles")

      ctx.slots.inject("conversation.input.right", () => ctx.slots.register({
        name: "conversation.input.right",
        id: "dsh-pause-button",
        order: 40,
        inject: (sessionId) => {
          const source = createPauseSource(sessionId)
          return {
            hooks: { pauseState: source },
            pause: async (mode) => {
              try {
                return await postJson(
                  "/dsh-pause/pause",
                  mode === "force" || mode === "safe"
                    ? { sessionId, mode }
                    : { sessionId },
                )
              } finally {
                await source.refresh()
              }
            },
            resume: async () => {
              try {
                return await postJson("/dsh-pause/resume", { sessionId })
              } finally {
                await source.refresh()
              }
            },
          }
        },
      }, PauseButton))

      ctx.slots.inject("settings.general.item", () => ctx.slots.register({
        name: "settings.general.item",
        id: "dsh-pause-button",
        order: 80,
      }, PauseSettings))
    }

    exports.inject = ["slots"]
    exports.apply = apply
    return module.exports
  },
})
