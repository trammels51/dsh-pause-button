import { EventEmitter } from 'node:events'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
process.env.DSH_HOME = path.join(here, '.dsh-home')
rmSync(process.env.DSH_HOME, { recursive: true, force: true })
const { apply } = await import('../lib/index.js')

const routes = new Map()
const listeners = new Map()
const commands = new Map()
const effects = []
const prepend = new Map()

function makeAgent(id) {
  const target = {
    session: { id },
    status: 'running',
    cancelled: 0,
    followups: [],
    cancel(cause, options) {
      this.cancelled += 1
      this.cancelCause = cause
      this.cancelOptions = options
      this.status = 'idle'
      for (const listener of listeners.get('agent/status') ?? []) listener({ agent: target, status: 'idle' })
    },
    followup(message) {
      this.followups.push(message)
      this.status = 'running'
      for (const listener of listeners.get('agent/status') ?? []) listener({ agent: target, status: 'running' })
    },
  }
  return target
}

const agent = makeAgent('s1')
const agents = new Map([[agent.session.id, agent]])

const ctx = {
  webServer: {
    port: 3080,
    getOrigin: () => 'http://127.0.0.1:3080',
    register(route) {
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    },
  },
  agents: {
    get: (id) => agents.get(id),
    list: () => [...agents.values()],
    isOwnedBy: (id, owner) => agents.get(id)?.parentId === owner.session.id,
  },
  effect(fn) {
    effects.push(fn())
  },
  on(name, fn, options) {
    const list = listeners.get(name) ?? []
    list.push(fn)
    listeners.set(name, list)
    if (options === true || options?.prepend === true) prepend.set(name, true)
  },
  inject(_deps, fn) {
    const child = {
      commands: {
        register(definition) {
          commands.set(definition.name, definition)
          return () => commands.delete(definition.name)
        },
      },
      effect(fn) {
        effects.push(fn())
      },
    }
    fn(child)
  },
}

apply(ctx)
assert.equal(prepend.get('agent/pre-step'), true)

function callRoute(path, method, { query = '', body, origin } = {}) {
  const route = routes.get(path)
  assert(route, `missing route ${path}`)
  const req = new EventEmitter()
  req.method = method
  req.url = path + query
  req.headers = origin ? { origin } : {}
  const res = {
    status: 0,
    headers: {},
    body: '',
    setHeader(name, value) { this.headers[name] = value },
    writeHead(status, headers) {
      this.status = status
      this.headers = { ...this.headers, ...headers }
    },
    end(chunk) { this.body += chunk ?? '' },
  }
  route.handler(req, res)
  if (body !== undefined) {
    req.emit('data', Buffer.from(JSON.stringify(body)))
    req.emit('end')
  } else {
    req.emit('end')
  }
  return new Promise((resolve) => setTimeout(() => resolve({ status: res.status, body: JSON.parse(res.body || '{}') }), 20))
}

function command(name, rawInput, target = agent) {
  const definition = commands.get(name)
  assert(definition, `missing command ${name}`)
  return definition.handler({ agent: target, rawInput })
}

// Config defaults to instant (force).
let response = await callRoute('/dsh-pause/config', 'GET')
assert.equal(response.status, 200)
assert.equal(response.body.config.mode, 'force')

// Bare /pause uses instant mode: cancel now, then resume with one continuation.
response = command('pause', '')
assert.equal(response.kind, 'success')
assert.match(response.text, /立即暂停/)
assert.equal(agent.cancelled, 1)
assert.equal(agent.cancelCause.kind, 'user')
assert.equal(agent.cancelOptions.keepInbox, true)
response = await callRoute('/dsh-pause/state', 'GET', { query: '?sessionId=s1' })
assert.equal(response.body.state.phase, 'paused')
assert.equal(response.body.state.resumeNeeded, true)
response = command('resume', '')
assert.equal(response.kind, 'success')
assert.equal(agent.followups.length, 1)
assert.match(agent.followups[0].content[0].text, /暂停前的输出/)
assert.equal(agent.followups[0].role, 'user')

// Safe pause holds at the very start of the next pre-step, before `next()`.
agent.status = 'running'
response = command('pause', 'safe')
assert.equal(response.kind, 'success')
assert.match(response.text, /安全暂停|步骤边界/)
response = await callRoute('/dsh-pause/state', 'GET', { query: '?sessionId=s1' })
assert.equal(response.body.state.phase, 'pausing')

let released = null
const decision = { kind: 'enter', messages: [] }
let nextCalls = 0
const preStepPromise = (async () => {
  for (const listener of listeners.get('agent/pre-step') ?? []) {
    return await listener(
      { agent, messages: [], turn: 1, step: 2, signal: new AbortController().signal, modelSelection: {} },
      async () => { nextCalls += 1; return decision },
    )
  }
})()
await new Promise((resolve) => setTimeout(resolve, 30))
assert.equal(nextCalls, 0)
response = await callRoute('/dsh-pause/state', 'GET', { query: '?sessionId=s1' })
assert.equal(response.body.state.phase, 'paused')

response = command('resume', '')
assert.equal(response.kind, 'success')
released = await preStepPromise
assert.equal(released, decision)
assert.equal(nextCalls, 1)
response = await callRoute('/dsh-pause/state', 'GET', { query: '?sessionId=s1' })
assert.notEqual(response.body.state.phase, 'paused')

// Explicit force pause cancels immediately; resume sends exactly one more prompt.
agent.status = 'running'
const cancelledBefore = agent.cancelled
response = command('pause', 'force')
assert.equal(response.kind, 'success')
assert.equal(agent.cancelled, cancelledBefore + 1)
response = await callRoute('/dsh-pause/state', 'GET', { query: '?sessionId=s1' })
assert.equal(response.body.state.phase, 'paused')
assert.equal(response.body.state.resumeNeeded, true)
response = command('resume', '')
assert.equal(response.kind, 'success')
assert.equal(agent.followups.length, 2)

// Aliases and settings.
response = command('pause', 'stop')
assert.equal(response.kind, 'success')
await command('resume', '')
response = command('pause', 'wait')
assert.equal(response.kind, 'success')
response = command('pause', 'status')
assert.match(response.text, /暂停状态/)
await command('resume', '')

response = await callRoute('/dsh-pause/config', 'POST', { body: { mode: 'stop' } })
assert.equal(response.status, 200)
assert.equal(response.body.config.mode, 'force')
response = await callRoute('/dsh-pause/config', 'POST', { body: { mode: 'bogus' } })
assert.equal(response.status, 400)

// Origin fence.
response = await callRoute('/dsh-pause/config', 'GET', { origin: 'http://evil.example:3080' })
assert.equal(response.status, 403)

// `/pause force` escalates a pending safe pause instead of no-op.
const escalator = makeAgent('s2')
agents.set('s2', escalator)
response = command('pause', 'safe', escalator)
assert.equal(response.kind, 'success')
response = await callRoute('/dsh-pause/state', 'GET', { query: '?sessionId=s2' })
assert.equal(response.body.state.phase, 'pausing')
response = command('pause', 'force', escalator)
assert.equal(response.kind, 'success')
assert.match(response.text, /立即暂停|升级/)
assert.equal(escalator.cancelled, 1)
response = await callRoute('/dsh-pause/state', 'GET', { query: '?sessionId=s2' })
assert.equal(response.body.state.phase, 'paused')
assert.equal(response.body.state.resumeNeeded, true)
response = command('resume', '', escalator)
assert.equal(response.kind, 'success')
assert.equal(escalator.followups.length, 1)

// Pausing a parent also pauses its live descendants.
const parent = makeAgent('p-root')
const child = makeAgent('p-child')
child.parentId = 'p-root'
agents.set(parent.session.id, parent)
agents.set(child.session.id, child)
response = command('pause', 'safe', parent)
assert.equal(response.kind, 'success')
assert.match(response.text, /子代理/)
for (const id of ['p-root', 'p-child']) {
  const state = await callRoute('/dsh-pause/state', 'GET', { query: `?sessionId=${id}` })
  assert.equal(state.body.state.phase, 'pausing')
}
response = command('resume', '', parent)
assert.equal(response.kind, 'success')
for (const id of ['p-root', 'p-child']) {
  const state = await callRoute('/dsh-pause/state', 'GET', { query: `?sessionId=${id}` })
  assert.equal(state.body.state.phase, 'idle')
}

// A paused agent also gates a brand-new turn (for example a goal round).
const gated = makeAgent('gated')
agents.set(gated.session.id, gated)
response = command('pause', 'force', gated)
assert.equal(response.kind, 'success')
let gatedNext = 0
const gatedDecision = { kind: 'enter', messages: [] }
const gatedPromise = (async () => {
  for (const listener of listeners.get('agent/pre-step') ?? []) {
    return await listener(
      { agent: gated, messages: [], turn: 2, step: 1, signal: new AbortController().signal, modelSelection: {} },
      async () => { gatedNext += 1; return gatedDecision },
    )
  }
})()
await new Promise((resolve) => setTimeout(resolve, 30))
assert.equal(gatedNext, 0)
response = command('resume', '', gated)
assert.equal(response.kind, 'success')
assert.equal(await gatedPromise, gatedDecision)
assert.equal(gatedNext, 1)

// Idle sessions reject pause without changing state.
agent.status = 'idle'
response = command('pause', '')
assert.equal(response.kind, 'error')
assert.match(response.text, /没有运行中/)

rmSync(process.env.DSH_HOME, { recursive: true, force: true })
console.log('host tests passed')
