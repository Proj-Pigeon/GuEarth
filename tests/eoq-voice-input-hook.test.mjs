import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { resolve } from 'node:path'

import { test } from 'vite-plus/test'

const STUB_SOURCES = new Map([
  [
    'stub://react',
    `
let slots = []
let cursor = 0
let pendingEffects = []

export function useState(initial) {
  const index = cursor++
  if (!(index in slots)) {
    slots[index] = typeof initial === 'function' ? initial() : initial
  }
  const setState = next => {
    slots[index] = typeof next === 'function' ? next(slots[index]) : next
  }
  return [slots[index], setState]
}

export function useRef(initial) {
  const index = cursor++
  if (!(index in slots)) {
    slots[index] = { current: initial }
  }
  return slots[index]
}

export function useCallback(fn, deps) {
  const index = cursor++
  const previous = slots[index]
  if (
    previous !== undefined &&
    previous.deps !== undefined &&
    deps !== undefined &&
    deps.length === previous.deps.length &&
    deps.every((dep, position) => Object.is(dep, previous.deps[position]))
  ) {
    return previous.fn
  }
  slots[index] = { fn, deps }
  return fn
}

export function useEffect(effect, deps) {
  const index = cursor++
  const previous = slots[index]
  const changed =
    previous === undefined ||
    deps === undefined ||
    previous.deps === undefined ||
    deps.length !== previous.deps.length ||
    deps.some((dep, position) => !Object.is(dep, previous.deps[position]))
  if (changed) {
    pendingEffects.push({ index, effect, deps })
  }
}

export function __beginRender() {
  cursor = 0
  pendingEffects = []
}

export function __commitEffects() {
  const queued = pendingEffects
  pendingEffects = []
  for (const item of queued) {
    const previous = slots[item.index]
    if (previous && typeof previous.cleanup === 'function') {
      previous.cleanup()
    }
    const cleanup = item.effect()
    slots[item.index] = {
      deps: item.deps,
      cleanup: typeof cleanup === 'function' ? cleanup : undefined
    }
  }
}

export function __unmount() {
  for (const slot of slots) {
    if (slot && typeof slot.cleanup === 'function') {
      slot.cleanup()
    }
  }
}

export function __reset() {
  slots = []
  cursor = 0
  pendingEffects = []
}
`
  ],
  [
    'stub://voice-capture',
    `
export async function startVoiceCapture(onFrame, selection) {
  return globalThis.__voiceCaptureHarness.start(onFrame, selection)
}

export function resolveMicrophoneDeviceId() {
  return ''
}
`
  ],
  [
    'stub://ui',
    `
export function useToast() {
  return globalThis.__voiceToast
}
`
  ],
  [
    'stub://store-ai',
    `
export const useAiStore = {
  getState: () => ({ settings: { asr: { microphoneDeviceId: '', microphoneLabel: '' } } })
}
`
  ],
  [
    'stub://store-settings-window',
    `
export function useSettingsWindowStore() {
  return () => {}
}
`
  ],
  [
    'stub://ipc-error',
    `
export function ipcErrorMessage(_error, fallback) {
  return fallback
}
`
  ]
])

const STUB_SPECIFIERS = new Map([
  ['react', 'stub://react'],
  ['@renderer/lib/voiceCapture', 'stub://voice-capture'],
  ['@renderer/components/ui', 'stub://ui'],
  ['@renderer/stores/ai', 'stub://store-ai'],
  ['@renderer/stores/settingsWindow', 'stub://store-settings-window'],
  ['@renderer/lib/ipcError', 'stub://ipc-error']
])

registerHooks({
  resolve(specifier, context, nextResolve) {
    const stubUrl = STUB_SPECIFIERS.get(specifier)
    if (stubUrl) {
      return { url: stubUrl, shortCircuit: true }
    }
    if (specifier.startsWith('@renderer/')) {
      const target = resolve('src/renderer/src', specifier.slice(10))
      return nextResolve(`file:///${target.replaceAll('\\', '/')}.ts`, context)
    }
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context)
      }
      throw error
    }
  },
  load(url, context, nextLoad) {
    const source = STUB_SOURCES.get(url)
    if (source !== undefined) {
      return { format: 'module', source, shortCircuit: true }
    }
    return nextLoad(url, context)
  }
})

const reactRuntime = await import('react')
const { useVoiceInput } = await import('../src/renderer/src/composables/useVoiceInput.ts')

function createHarness() {
  const listeners = new Set()
  const pendingStops = new Map()
  const sessionIds = []
  const cancelled = []
  const writtenTexts = []
  const toasts = { info: [], warning: [], error: [], success: [] }
  const controllers = []

  const asr = {
    startSession: async () => {
      const sessionId = `s${sessionIds.length + 1}`
      sessionIds.push(sessionId)
      return { sessionId, streaming: false }
    },
    pushAudio: () => {},
    commitSegment: async () => {},
    stopSession: sessionId =>
      new Promise(resolveStop => {
        pendingStops.set(sessionId, resolveStop)
      }),
    cancelSession: async sessionId => {
      cancelled.push(sessionId)
    },
    onEvent: listener => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }

  globalThis.window = { guEarth: { ai: { asr } } }
  globalThis.__voiceToast = {
    info: message => toasts.info.push(message),
    warning: message => toasts.warning.push(message),
    error: message => toasts.error.push(message),
    success: message => toasts.success.push(message)
  }
  globalThis.__voiceCaptureHarness = {
    start: async () => {
      const controller = {
        stopped: 0,
        hasVoiceDetected: () => true,
        stop() {
          controller.stopped += 1
        }
      }
      controllers.push(controller)
      return controller
    }
  }

  const state = { text: '', selection: null }
  const options = {
    getText: () => state.text,
    setText: next => {
      state.text = next
      writtenTexts.push(next)
    },
    getSelection: () => state.selection,
    focusInput: () => {},
    disabled: false
  }

  reactRuntime.__reset()
  let result
  const RenderVoiceInput = () => {
    reactRuntime.__beginRender()
    result = useVoiceInput(options)
    reactRuntime.__commitEffects()
  }
  const emit = event => {
    for (const listener of listeners) {
      listener(event)
    }
  }
  const dispose = () => {
    reactRuntime.__unmount()
    delete globalThis.window
    delete globalThis.__voiceToast
    delete globalThis.__voiceCaptureHarness
  }

  return {
    state,
    toasts,
    cancelled,
    writtenTexts,
    controllers,
    pendingStops,
    render: RenderVoiceInput,
    emit,
    dispose,
    get result() {
      return result
    }
  }
}

test('a stale stop result from the previous session leaves the new recording untouched', async () => {
  const harness = createHarness()
  try {
    harness.render()
    assert.equal(harness.result.phase, 'idle')

    await harness.result.start()
    harness.render()
    assert.equal(harness.result.phase, 'recording')
    const firstController = harness.controllers[0]
    assert.equal(firstController.stopped, 0)

    const staleStop = harness.result.stop()
    harness.render()
    assert.equal(harness.result.phase, 'finalizing')
    assert.equal(firstController.stopped, 1)
    assert.ok(harness.pendingStops.has('s1'))

    harness.emit({ sessionId: 's1', type: 'error', message: '语音识别失败' })
    assert.deepEqual(harness.cancelled, ['s1'])
    assert.deepEqual(harness.toasts.error, ['语音识别失败'])
    harness.render()
    assert.equal(harness.result.phase, 'idle')

    await harness.result.start()
    harness.render()
    assert.equal(harness.result.phase, 'recording')
    const secondController = harness.controllers[1]
    assert.equal(secondController.stopped, 0)

    harness.pendingStops.get('s1')('迟到的会话A文字')
    await staleStop
    harness.render()
    assert.equal(harness.result.phase, 'recording')
    assert.equal(secondController.stopped, 0)
    assert.deepEqual(harness.writtenTexts, [])
    assert.equal(harness.state.text, '')
    assert.deepEqual(harness.toasts.error, ['语音识别失败'])
  } finally {
    harness.dispose()
  }
})

test('an empty transcript snapshot before any speech text keeps the selected text', async () => {
  const harness = createHarness()
  try {
    harness.state.text = '飞到黄山看日出'
    harness.state.selection = { start: 2, end: 4 }
    harness.render()

    await harness.result.start()
    harness.render()
    assert.equal(harness.result.phase, 'recording')

    harness.emit({ sessionId: 's1', type: 'transcript', committedText: '', partialText: '' })
    assert.equal(harness.state.text, '飞到黄山看日出')
    assert.deepEqual(harness.writtenTexts, [])

    harness.emit({ sessionId: 's1', type: 'transcript', committedText: '泰山', partialText: '' })
    assert.equal(harness.state.text, '飞到泰山看日出')
  } finally {
    harness.dispose()
  }
})
