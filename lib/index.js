/**
 * dsh-pause-button — Host half.
 *
 * The browser half renders a minimal control beside the composer. This half
 * owns the real work:
 *
 *   safe  (default)  let the current step finish, then hold the next
 *                    `agent/pre-step` waterfall. Releasing the hold continues
 *                    the same turn at the exact step boundary, so no completed
 *                    work is repeated.
 *   force            cancel the active turn immediately, keep its durable
 *                    history, and resume with one continuation prompt.
 *
 * Bare `/pause` follows the configured default. `/pause force`, `/pause safe`,
 * `/pause wait`, `/pause stop`, `/pause status`, and `/resume` are explicit.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const name = 'dsh-pause-button'
export const inject = ['webServer', 'agents']

const DEFAULT_MODE = 'safe'
const CONTINUE_TEXT = '继续，从暂停处接着做。已完成的部分不要重做；先检查当前状态，再继续下一步。'

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const CONFIG_FILE = path.join(DSH_HOME, 'dsh-pause.json')

function normalizeMode(value) {
  if (value == null) return undefined
  const mode = String(value).trim().toLowerCase()
  if (mode === '') return undefined
  if (mode === 'safe' || mode === 'wait') return 'safe'
  if (mode === 'force' || mode === 'stop') return 'force'
  return null
}

function loadConfig() {
  try {
    if (!existsSync(CONFIG_FILE)) return { mode: DEFAULT_MODE }
    const parsed = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'))
    const mode = normalizeMode(parsed?.mode)
    return { mode: mode === 'force' ? 'force' : DEFAULT_MODE }
  } catch (error) {
    console.warn('[dsh-pause] could not read settings; using safe mode:', error?.message || error)
    return { mode: DEFAULT_MODE }
  }
}

function storeConfig(config) {
  const payload = JSON.stringify({ mode: config.mode }, null, 2) + '\n'
  mkdirSync(path.dirname(CONFIG_FILE), { recursive: true })
  const temporary = `${CONFIG_FILE}.${process.pid}.tmp`
  writeFileSync(temporary, payload, 'utf8')
  try {
    renameSync(temporary, CONFIG_FILE)
  } catch {
    writeFileSync(CONFIG_FILE, payload, 'utf8')
  }
}

function sendJson(res, status, value) {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > 64 * 1024) {
        reject(new Error('request body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (error) {
        reject(new Error(`invalid JSON: ${error?.message || error}`))
      }
    })
    req.on('error', reject)
  })
}

function sameOrigin(ctx, req) {
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    const parsed = new URL(origin)
    const port = ctx.webServer.port
    if (parsed.port !== '' && Number(parsed.port) !== port) return false
    if (parsed.port === '' && port !== 80) return false
    return parsed.hostname === '127.0.0.1'
      || parsed.hostname === 'localhost'
      || parsed.hostname === '[::1]'
      || parsed.hostname === '::1'
  } catch {
    return false
  }
}

function makeContinueMessage() {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: CONTINUE_TEXT }],
    source: { kind: 'user' },
  }
}

export function apply(ctx) {
  const config = loadConfig()
  /** @type {Map<string, {id:string, phase:'idle'|'pausing'|'paused'|'resuming', mode:'safe'|'force', pausedAt:number|null, pauseRequested:boolean, resumeNeeded:boolean, notice:string|null, error:string|null, hold:{promise:Promise<void>, release:()=>void}|null}>} */
  const states = new Map()

  function stateOf(agent) {
    const id = String(agent.session.id)
    let state = states.get(id)
    if (state === undefined) {
      state = {
        id,
        phase: 'idle',
        mode: config.mode,
        pausedAt: null,
        pauseRequested: false,
        resumeNeeded: false,
        notice: null,
        error: null,
        hold: null,
      }
      states.set(id, state)
    }
    return state
  }

  function viewOf(state, agent) {
    return {
      sessionId: state.id,
      phase: state.phase,
      running: agent?.status === 'running',
      mode: state.mode,
      defaultMode: config.mode,
      pausedAt: state.pausedAt,
      resumeNeeded: state.resumeNeeded,
      notice: state.notice,
      error: state.error,
    }
  }

  function releaseHold(state) {
    const hold = state.hold
    state.hold = null
    if (hold !== null) hold.release()
  }

  function createHold(signal) {
    let release
    const promise = new Promise((resolve) => { release = resolve })
    let released = false
    const finish = () => {
      if (released) return
      released = true
      signal.removeEventListener('abort', finish)
      release()
    }
    signal.addEventListener('abort', finish, { once: true })
    return { promise, release: finish }
  }

  function pauseBySession(sessionId, modeInput) {
    const agent = ctx.agents.get(sessionId)
    if (agent === undefined) {
      return { ok: false, code: 'session-not-found', message: '会话不存在或已经关闭。' }
    }
    const state = stateOf(agent)
    const mode = normalizeMode(modeInput)
    if (mode === null) {
      return { ok: false, code: 'invalid-mode', message: '暂停方式只能是 safe、wait、force 或 stop。' }
    }
    const effective = mode ?? config.mode
    if (state.phase === 'paused' || state.phase === 'pausing') {
      // `/pause force` escalates a pending safe pause instead of being a no-op.
      if (effective === 'force' && (state.phase === 'pausing' || state.hold !== null)) {
        state.mode = 'force'
        state.phase = 'paused'
        state.pauseRequested = false
        state.resumeNeeded = true
        state.notice = null
        state.error = null
        releaseHold(state)
        try {
          agent.cancel({ kind: 'user' }, { keepInbox: true })
        } catch (error) {
          state.error = `强制停止失败：${error?.message || error}`
          return { ok: false, code: 'cancel-failed', message: state.error, state: viewOf(state, agent) }
        }
        return { ok: true, state: viewOf(state, agent), message: '已升级为强制暂停。' }
      }
      return { ok: true, already: true, state: viewOf(state, agent), message: '任务已经处于暂停状态。' }
    }
    if (state.phase === 'resuming') {
      return { ok: false, code: 'resuming', message: '任务正在恢复中，请稍候。', state: viewOf(state, agent) }
    }
    if (agent.status !== 'running') {
      return { ok: false, code: 'no-running-task', message: '当前没有运行中的任务。', state: viewOf(state, agent) }
    }
    state.mode = effective
    state.pausedAt = Date.now()
    state.notice = null
    state.error = null
    state.resumeNeeded = effective === 'force'
    if (effective === 'force') {
      state.phase = 'paused'
      state.pauseRequested = false
      releaseHold(state)
      try {
        agent.cancel({ kind: 'user' }, { keepInbox: true })
      } catch (error) {
        state.error = `强制停止失败：${error?.message || error}`
        state.phase = 'idle'
        state.resumeNeeded = false
        return { ok: false, code: 'cancel-failed', message: state.error, state: viewOf(state, agent) }
      }
    } else {
      state.phase = 'pausing'
      state.pauseRequested = true
    }
    return { ok: true, state: viewOf(state, agent), message: effective === 'force' ? '已强制暂停。' : '已请求安全暂停。' }
  }

  function resumeBySession(sessionId) {
    const agent = ctx.agents.get(sessionId)
    const state = states.get(sessionId)
    if (agent === undefined || state === undefined) {
      return { ok: false, code: 'not-paused', message: '当前没有可恢复的暂停任务。' }
    }
    if (state.phase === 'pausing') {
      state.pauseRequested = false
      state.phase = 'idle'
      state.pausedAt = null
      state.notice = '已取消尚未生效的暂停请求。'
      return { ok: true, state: viewOf(state, agent), message: state.notice }
    }
    if (state.phase !== 'paused') {
      return { ok: false, code: 'not-paused', message: '当前没有可恢复的暂停任务。', state: viewOf(state, agent) }
    }
    state.error = null
    state.notice = null
    if (state.hold !== null) {
      state.phase = 'idle'
      state.pausedAt = null
      releaseHold(state)
      return { ok: true, state: viewOf(state, agent), message: '已从暂停点继续。' }
    }
    if (state.resumeNeeded) {
      state.pausedAt = null
      try {
        agent.followup(makeContinueMessage())
      } catch (error) {
        state.phase = 'paused'
        state.error = `恢复失败：${error?.message || error}`
        return { ok: false, code: 'resume-failed', message: state.error, state: viewOf(state, agent) }
      }
      state.phase = 'idle'
      state.resumeNeeded = false
      return { ok: true, state: viewOf(state, agent), message: '已从断点继续任务。' }
    }
    state.phase = 'idle'
    state.pausedAt = null
    return { ok: true, state: viewOf(state, agent), message: '任务此前已经跑到边界，无需续跑；已取消暂停标记。' }
  }

  // Safe pause: let the next proposed step finish assembly, then hold it before
  // the model request. `next()` runs first so every other pre-step listener has
  // already contributed its messages; resuming returns that exact decision.
  ctx.on('agent/pre-step', async (payload, next) => {
    const state = states.get(String(payload.agent.session.id))
    if (state === undefined || state.phase !== 'pausing' || !state.pauseRequested) return next()
    const decision = await next()
    if (decision.kind !== 'enter') {
      state.phase = 'idle'
      state.pauseRequested = false
      state.pausedAt = null
      state.notice = '任务已经结束，没有进入暂停点。'
      return decision
    }
    if (!state.pauseRequested || state.phase !== 'pausing') return decision
    state.phase = 'paused'
    state.pauseRequested = false
    state.pausedAt = Date.now()
    const hold = createHold(payload.signal)
    state.hold = hold
    try {
      await hold.promise
    } finally {
      if (state.hold === hold) state.hold = null
      if (state.phase === 'paused') state.phase = 'idle'
      if (state.phase === 'pausing') state.phase = 'idle'
    }
    return decision
  })

  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle') return
    const state = states.get(String(agent.session.id))
    if (state === undefined) return
    if (state.phase === 'pausing') {
      state.phase = 'idle'
      state.pauseRequested = false
      state.pausedAt = null
      state.notice = '任务已经结束，没有进入暂停点。'
      return
    }
    if (state.phase === 'resuming') state.phase = 'idle'
  })

  ctx.on('agent/disposed', ({ agent }) => {
    const state = states.get(String(agent.session.id))
    if (state !== undefined) {
      releaseHold(state)
      states.delete(String(agent.session.id))
    }
  })

  ctx.effect(() => () => {
    for (const state of states.values()) releaseHold(state)
    states.clear()
  })

  function route(method, handler) {
    return (req, res) => {
      if (!sameOrigin(ctx, req)) {
        sendJson(res, 403, { ok: false, code: 'forbidden', message: 'Origin not allowed.' })
        return
      }
      if (req.method !== method) {
        res.setHeader('allow', method)
        sendJson(res, 405, { ok: false, code: 'method-not-allowed', message: `Use ${method}.` })
        return
      }
      Promise.resolve().then(() => handler(req, res)).catch((error) => {
        sendJson(res, 500, { ok: false, code: 'internal', message: String(error?.message || error) })
      })
    }
  }

  function sessionIdOf(req) {
    return new URL(req.url || '/', 'http://localhost').searchParams.get('sessionId') || ''
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-pause/state',
    handler: route('GET', (req, res) => {
      const sessionId = sessionIdOf(req)
      if (sessionId === '') {
        sendJson(res, 400, { ok: false, code: 'missing-session', message: 'sessionId is required.' })
        return
      }
      const agent = ctx.agents.get(sessionId)
      if (agent === undefined) {
        sendJson(res, 404, { ok: false, code: 'session-not-found', message: 'Session not found.' })
        return
      }
      const state = stateOf(agent)
      sendJson(res, 200, { ok: true, state: viewOf(state, agent), config: { mode: config.mode } })
    }),
  }))

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-pause/pause',
    handler: route('POST', async (req, res) => {
      if (req.method !== 'POST') return
      const body = await readJsonBody(req)
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
      if (sessionId === '') {
        sendJson(res, 400, { ok: false, code: 'missing-session', message: 'sessionId is required.' })
        return
      }
      const result = pauseBySession(sessionId, body.mode)
      sendJson(res, 200, result)
    }),
  }))

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-pause/resume',
    handler: route('POST', async (req, res) => {
      if (req.method !== 'POST') return
      const body = await readJsonBody(req)
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
      if (sessionId === '') {
        sendJson(res, 400, { ok: false, code: 'missing-session', message: 'sessionId is required.' })
        return
      }
      sendJson(res, 200, resumeBySession(sessionId))
    }),
  }))

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-pause/config',
    handler: (req, res) => {
      if (!sameOrigin(ctx, req)) {
        sendJson(res, 403, { ok: false, code: 'forbidden', message: 'Origin not allowed.' })
        return
      }
      if (req.method !== 'GET' && req.method !== 'POST') {
        res.setHeader('allow', 'GET, POST')
        sendJson(res, 405, { ok: false, code: 'method-not-allowed', message: 'Use GET or POST.' })
        return
      }
      const handle = async () => {
        if (req.method === 'POST') {
          const body = await readJsonBody(req)
          const mode = normalizeMode(body.mode)
          if (mode === null || mode === undefined) {
            sendJson(res, 400, { ok: false, code: 'invalid-mode', message: 'mode must be safe, wait, force, or stop.' })
            return
          }
          config.mode = mode
          try {
            storeConfig(config)
          } catch (error) {
            sendJson(res, 500, { ok: false, code: 'settings-write-failed', message: String(error?.message || error) })
            return
          }
          sendJson(res, 200, { ok: true, config: { mode: config.mode } })
          return
        }
        sendJson(res, 200, { ok: true, config: { mode: config.mode } })
      }
      Promise.resolve(handle()).catch((error) => {
        sendJson(res, 500, { ok: false, code: 'internal', message: String(error?.message || error) })
      })
    },
  }))

  ctx.inject(['commands'], (child) => {
    child.effect(() => child.commands.register({
      name: 'pause',
      description: 'Pause the running task (safe step-boundary pause by default)',
      input: { hint: '[safe|wait|force|stop|status]' },
      handler: ({ agent, rawInput }) => {
        const input = String(rawInput || '').trim().toLowerCase()
        if (input === 'status') {
          const state = stateOf(agent)
          return {
            kind: 'success',
            text: [
              `暂停状态：${state.phase}`,
              `当前方式：${state.mode}`,
              `默认方式：${config.mode}`,
              `恢复：${state.phase === 'paused' ? '使用 /resume 或按钮' : '当前没有挂起的暂停点'}`,
            ].join('\n'),
          }
        }
        if (input === 'resume') {
          const result = resumeBySession(String(agent.session.id))
          return result.ok
            ? { kind: 'success', text: result.message }
            : { kind: 'error', text: result.message }
        }
        if (input !== '' && !['safe', 'wait', 'force', 'stop'].includes(input)) {
          return { kind: 'error', text: '用法：/pause [safe|wait|force|stop|status]' }
        }
        const result = pauseBySession(String(agent.session.id), input === '' ? undefined : input)
        if (!result.ok) return { kind: 'error', text: result.message }
        if (result.already) return { kind: 'success', text: `${result.message} 使用 /resume 继续。` }
        return { kind: 'success', text: result.message + (result.state?.mode === 'force' ? ' /resume 会从断点继续，不会重跑已完成的部分。' : ' 当前步骤跑完后会停在下一个步骤边界，/resume 会原地继续。') }
      },
    }))

    child.effect(() => child.commands.register({
      name: 'resume',
      description: 'Resume the task paused by /pause or the composer button',
      handler: ({ agent }) => {
        const result = resumeBySession(String(agent.session.id))
        return result.ok
          ? { kind: 'success', text: result.message }
          : { kind: 'error', text: result.message }
      },
    }))
  })
}
