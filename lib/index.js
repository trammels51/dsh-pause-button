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

const DEFAULT_MODE = 'force'
const CONTINUE_TEXT = '暂停前的输出和工具结果都保留在对话里。请从被中断的地方继续，不要重做已经完成的步骤；如果需要接着写刚才的内容，从中断处继续，而不是重新开始。'

const DSH_HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
const CONFIG_FILE = path.join(DSH_HOME, 'dsh-pause.json')

function normalizeMode(value) {
  if (value == null) return undefined
  const mode = String(value).trim().toLowerCase()
  if (mode === '') return undefined
  if (mode === 'safe' || mode === 'wait') return 'safe'
  if (mode === 'force' || mode === 'stop' || mode === 'instant') return 'force'
  return null
}

function loadConfig() {
  try {
    if (!existsSync(CONFIG_FILE)) return { mode: DEFAULT_MODE }
    const parsed = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'))
    const mode = normalizeMode(parsed?.mode)
    return { mode: mode === 'safe' || mode === 'force' ? mode : DEFAULT_MODE }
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
  /** @type {Map<string, {id:string, rootId:string|null, phase:'idle'|'pausing'|'paused'|'resuming', mode:'safe'|'force', pausedAt:number|null, pauseRequested:boolean, resumeNeeded:boolean, notice:string|null, error:string|null, hold:{promise:Promise<void>, release:()=>void}|null}>} */
  const states = new Map()

  function stateOf(agent) {
    const id = String(agent.session.id)
    let state = states.get(id)
    if (state === undefined) {
      state = {
        id,
        rootId: null,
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

  function isSubagentChild(candidate, parent) {
    try {
      if (typeof ctx.agents.isOwnedBy === 'function'
        && ctx.agents.isOwnedBy(String(candidate.session.id), parent)) return true
    } catch {
      // Older/newer registries may not expose ownership for this entry.
    }
    // DSH 0.3 removed the registry's runtime-ownership query. A live child
    // still carries its durable subagent lineage in the Session header.
    const header = candidate.session?.header
    return header?.origin === 'subagent'
      && header.parentSession !== undefined
      && String(header.parentSession) === String(parent.session.id)
  }

  function descendantsOf(root) {
    const all = ctx.agents.list()
    const result = []
    const seen = new Set([String(root.session.id)])
    const queue = [root]
    while (queue.length > 0) {
      const parent = queue.shift()
      for (const candidate of all) {
        const id = String(candidate.session.id)
        if (seen.has(id)) continue
        if (isSubagentChild(candidate, parent)) {
          seen.add(id)
          result.push(candidate)
          queue.push(candidate)
        }
      }
    }
    return result
  }

  function targetsFor(root) {
    return [root, ...descendantsOf(root)]
  }

  function pauseOne(agent, mode, rootId) {
    const state = stateOf(agent)
    if (state.phase === 'paused' || state.phase === 'pausing') {
      if (mode === 'force' && (state.phase === 'pausing' || state.hold !== null)) {
        state.mode = 'force'
        state.rootId = rootId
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
          return { status: 'error' }
        }
        return { status: 'escalated' }
      }
      return { status: 'already' }
    }
    if (state.phase === 'resuming') return { status: 'skipped' }
    if (agent.status !== 'running') return { status: 'idle' }
    state.mode = mode
    state.rootId = rootId
    state.pausedAt = Date.now()
    state.notice = null
    state.error = null
    state.resumeNeeded = mode === 'force'
    if (mode === 'force') {
      state.phase = 'paused'
      state.pauseRequested = false
      releaseHold(state)
      try {
        agent.cancel({ kind: 'user' }, { keepInbox: true })
      } catch (error) {
        state.error = `强制停止失败：${error?.message || error}`
        state.phase = 'idle'
        state.resumeNeeded = false
        return { status: 'error' }
      }
      return { status: 'paused' }
    }
    state.phase = 'pausing'
    state.pauseRequested = true
    return { status: 'pausing' }
  }

  function pauseBySession(sessionId, modeInput) {
    const root = ctx.agents.get(sessionId)
    if (root === undefined) {
      return { ok: false, code: 'session-not-found', message: '会话不存在或已经关闭。' }
    }
    const mode = normalizeMode(modeInput)
    if (mode === null) {
      return { ok: false, code: 'invalid-mode', message: '暂停方式只能是 safe、wait、force、stop 或 instant。' }
    }
    const effective = mode ?? config.mode
    // Instant pause cancels the addressed turn; the runtime aborts its child tool
    // calls. Safe pause can hold live in-process descendants at their own
    // boundaries without disposing them, so include them only there.
    const targets = effective === 'safe' ? targetsFor(root) : [root]
    const results = []
    for (const target of targets) {
      results.push({ agent: target, result: pauseOne(target, effective, String(root.session.id)) })
    }
    const active = results.filter((entry) => (
      entry.result.status === 'paused'
      || entry.result.status === 'pausing'
      || entry.result.status === 'escalated'
      || entry.result.status === 'already'
    ))
    if (active.length === 0) {
      const rootState = stateOf(root)
      if (rootState.phase === 'paused' || rootState.phase === 'pausing') {
        return { ok: true, already: true, state: viewOf(rootState, root), message: '任务已经处于暂停状态。' }
      }
      return { ok: false, code: 'no-running-task', message: '当前没有运行中的任务。', state: viewOf(rootState, root) }
    }
    const rootState = stateOf(root)
    if (rootState.phase === 'idle') {
      // The parent itself may be idle while a descendant is still working.
      rootState.phase = 'paused'
      rootState.mode = effective
      rootState.rootId = String(root.session.id)
      rootState.pausedAt = Date.now()
      rootState.resumeNeeded = false
      rootState.notice = '已暂停子代理；当前会话本身没有运行中的步骤。'
    }
    const count = active.filter((entry) => entry.result.status !== 'already').length
    const already = active.length - count
    const scope = targets.length > 1 ? `（含 ${targets.length - 1} 个子代理）` : ''
    return {
      ok: true,
      state: viewOf(rootState, root),
      paused: count,
      already,
      message: effective === 'force'
        ? `已立即暂停${scope}。`
        : `已请求安全暂停${scope}；当前步骤跑完后停在下一个边界。`,
    }
  }

  function resumeOne(agent, state) {
    if (state.phase === 'pausing') {
      state.pauseRequested = false
      state.phase = 'idle'
      state.pausedAt = null
      state.rootId = null
      state.notice = '已取消尚未生效的暂停请求。'
      return true
    }
    if (state.phase !== 'paused') return false
    state.error = null
    state.notice = null
    if (state.hold !== null) {
      state.phase = 'idle'
      state.pausedAt = null
      state.rootId = null
      state.resumeNeeded = false
      releaseHold(state)
      return true
    }
    if (state.resumeNeeded) {
      state.pausedAt = null
      try {
        agent.followup(makeContinueMessage())
      } catch (error) {
        state.phase = 'paused'
        state.error = `恢复失败：${error?.message || error}`
        return false
      }
      state.phase = 'idle'
      state.resumeNeeded = false
      state.rootId = null
      return true
    }
    state.phase = 'idle'
    state.pausedAt = null
    state.rootId = null
    return true
  }

  function resumeBySession(sessionId) {
    const root = ctx.agents.get(sessionId)
    const rootState = states.get(sessionId)
    if (root === undefined && rootState === undefined) {
      return { ok: false, code: 'not-paused', message: '当前没有可恢复的暂停任务。' }
    }
    const candidates = new Map()
    if (root !== undefined) {
      for (const target of targetsFor(root)) {
        const id = String(target.session.id)
        const state = states.get(id)
        if (state !== undefined) candidates.set(id, { agent: target, state })
      }
    }
    if (rootState !== undefined) candidates.set(sessionId, { agent: root, state: rootState })
    for (const [id, state] of states) {
      if (state.rootId === sessionId && !candidates.has(id)) {
        candidates.set(id, { agent: ctx.agents.get(id), state })
      }
    }
    let resumed = 0
    for (const entry of candidates.values()) {
      if (entry.state.phase !== 'paused' && entry.state.phase !== 'pausing') continue
      if (entry.agent === undefined) {
        releaseHold(entry.state)
        entry.state.phase = 'idle'
        entry.state.pauseRequested = false
        entry.state.resumeNeeded = false
        entry.state.rootId = null
        resumed += 1
        continue
      }
      if (resumeOne(entry.agent, entry.state)) resumed += 1
    }
    if (resumed === 0) {
      return { ok: false, code: 'not-paused', message: '当前没有可恢复的暂停任务。', state: rootState === undefined ? undefined : viewOf(rootState, root) }
    }
    const shown = rootState ?? stateOf(root)
    return {
      ok: true,
      state: viewOf(shown, root),
      resumed,
      message: resumed > 1 ? `已恢复 ${resumed} 个暂停点（含子代理）。` : '已从暂停点继续。',
    }
  }

  // Hold at the very start of the next pre-step, before compaction, context
  // snapshots, or any other downstream listener can issue a model request.
  // Resuming calls `next()` from here, so pre-step preparation runs once, at
  // resume time, and the paused state cannot burn tokens in the background.
  ctx.on('agent/pre-step', async (payload, next) => {
    const state = states.get(String(payload.agent.session.id))
    if (state === undefined || (state.phase !== 'pausing' && state.phase !== 'paused')) return next()
    if (state.phase === 'pausing') {
      state.phase = 'paused'
      state.pauseRequested = false
      state.pausedAt = Date.now()
    }
    if (state.hold !== null) {
      await state.hold.promise
      return next()
    }
    const hold = createHold(payload.signal)
    state.hold = hold
    try {
      await hold.promise
    } finally {
      if (state.hold === hold) state.hold = null
      if (state.phase === 'paused') state.phase = 'idle'
    }
    return next()
  }, { prepend: true })

  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle') return
    const state = states.get(String(agent.session.id))
    if (state === undefined) return
    if (state.phase === 'pausing') {
      state.phase = 'paused'
      state.pauseRequested = false
      state.pausedAt = Date.now()
      state.resumeNeeded = false
      state.notice = '任务已经结束，没有进入暂停点；已保持暂停，新的自动回合也会被挡住。'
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
            sendJson(res, 400, { ok: false, code: 'invalid-mode', message: 'mode must be safe, wait, force, stop, or instant.' })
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
      description: 'Pause the running task (instant stop by default; safe boundary pause is available)',
      input: { hint: '[safe|wait|force|stop|instant|status]' },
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
        if (input !== '' && !['safe', 'wait', 'force', 'stop', 'instant'].includes(input)) {
          return { kind: 'error', text: '用法：/pause [safe|wait|force|stop|instant|status]' }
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
