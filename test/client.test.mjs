import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const source = readFileSync(path.join(here, '..', 'lib', 'client.js'), 'utf8')

let contribution
globalThis.window = {
  __ModuleLoader__: {
    load(value) { contribution = value },
  },
}

const React = {
  Fragment: Symbol('Fragment'),
  createElement: (type, props, ...children) => ({ type, props, children }),
  useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}],
  useEffect: () => {},
}

globalThis.document = {
  createElement: () => ({ dataset: {}, textContent: '', remove() {} }),
  head: { append() {} },
  visibilityState: 'visible',
  addEventListener() {},
  removeEventListener() {},
}

// Evaluate the browser bundle in this Node realm.
new Function('window', source)(globalThis.window)
assert.equal(contribution.id, 'dsh-pause-button')
const client = contribution.factory((request) => {
  if (request === 'react') return React
  throw new Error(`unexpected module request: ${request}`)
})
assert.deepEqual(client.inject, ['slots'])

const effects = []
const registrations = []
const ctx = {
  effect(fn) { effects.push(fn()) },
  slots: {
    inject(key, callback) {
      assert.equal(typeof key, 'string')
      callback()
    },
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
  },
}

client.apply(ctx)
assert.equal(effects.length, 1)
assert.equal(registrations.length, 2)
const button = registrations.find((entry) => entry.options.name === 'conversation.input.right')
const settings = registrations.find((entry) => entry.options.name === 'settings.general.item')
assert(button, 'button registration missing')
assert(settings, 'settings registration missing')
assert.equal(button.options.id, 'dsh-pause-button')
assert.equal(settings.options.id, 'dsh-pause-button')
assert.equal(typeof button.component, 'function')
assert.equal(typeof settings.component, 'function')

const face = button.options.inject('session-test')
assert.equal(typeof face.hooks.pauseState.getSnapshot, 'function')
assert.equal(typeof face.hooks.pauseState.subscribe, 'function')
assert.equal(face.hooks.pauseState.getSnapshot().phase, 'idle')
assert.equal(typeof face.pause, 'function')
assert.equal(typeof face.resume, 'function')

const unsubscribe = face.hooks.pauseState.subscribe(() => {})
unsubscribe()

console.log('client tests passed')
