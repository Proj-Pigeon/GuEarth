import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { test } from 'vite-plus/test'

import { accountPhaseLabel, signedOutAccountState } from '../src/common/pigeonCloudAuth.ts'

const posthogState = {
  identified: false,
  identifies: [],
  resets: 0
}
globalThis.__posthogStub = posthogState

const posthogStubUrl = `data:text/javascript,${encodeURIComponent(`
export function identifyTelemetryUser(id, props) {
  globalThis.__posthogStub.identified = true
  globalThis.__posthogStub.identifies.push({ id, props })
}
export function resetTelemetryIdentity() {
  globalThis.__posthogStub.identified = false
  globalThis.__posthogStub.resets += 1
}
export function isTelemetryUserIdentified() {
  return globalThis.__posthogStub.identified
}
`)}`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '../posthog' || specifier.endsWith('/posthog')) {
      return { url: posthogStubUrl, shortCircuit: true }
    }
    if (specifier.startsWith('@renderer/')) {
      return nextResolve(
        pathToFileURL(resolve('src/renderer/src', `${specifier.slice(10)}.ts`)).href,
        context
      )
    }
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context)
      }
      throw error
    }
  }
})

const ACCOUNT_CENTER_URL = 'https://cloud.project-pigeon.com/account'
const AKARIN_ACCOUNT_URL = 'https://account.akarin.us'

const handlers = {}
const listeners = []
const calls = []

function bridgeResult(handler) {
  return (
    handler?.() ?? Promise.resolve(signedOutAccountState(ACCOUNT_CENTER_URL, AKARIN_ACCOUNT_URL))
  )
}

globalThis.window = {
  guEarth: {
    account: {
      getState: (...args) => {
        calls.push('getState')
        return bridgeResult(handlers.getState, ...args)
      },
      login: () => {
        calls.push('login')
        return bridgeResult(handlers.login)
      },
      cancelLogin: () => {
        calls.push('cancelLogin')
        return bridgeResult(handlers.cancelLogin)
      },
      signOut: () => {
        calls.push('signOut')
        return bridgeResult(handlers.signOut)
      },
      dismissRevocationWarning: () => {
        calls.push('dismissRevocationWarning')
        return bridgeResult(handlers.dismissRevocationWarning)
      },
      openLoginPage: () => {
        calls.push('openLoginPage')
        return bridgeResult(handlers.openLoginPage)
      },
      copyLoginUrl: () => {
        calls.push('copyLoginUrl')
        return bridgeResult(handlers.copyLoginUrl)
      },
      openAccountCenter: () => {
        calls.push('openAccountCenter')
        return bridgeResult(handlers.openAccountCenter)
      },
      openRevocationPage: () => {
        calls.push('openRevocationPage')
        return bridgeResult(handlers.openRevocationPage)
      },
      openAkarinAccount: () => {
        calls.push('openAkarinAccount')
        return bridgeResult(handlers.openAkarinAccount)
      },
      onState: listener => {
        listeners.push(listener)
        return () => listeners.splice(listeners.indexOf(listener), 1)
      }
    }
  }
}

function emit(state) {
  for (const listener of listeners) {
    listener(state)
  }
}

function profileOf(overrides = {}) {
  return {
    sub: 'usr_123',
    username: 'alice',
    name: 'Alice',
    email: 'alice@example.com',
    emailVerified: true,
    picture: 'https://account.akarin.us/avatar.png',
    role: 'user',
    scopes: ['openid', 'profile', 'email', 'offline_access', 'api.access'],
    ...overrides
  }
}

function signedInState(overrides = {}) {
  return {
    ...signedOutAccountState(ACCOUNT_CENTER_URL, AKARIN_ACCOUNT_URL),
    phase: 'signed-in',
    profile: profileOf(),
    signedInAt: 1_760_000_000_000,
    ...overrides
  }
}

function awaitingBrowserState(overrides = {}) {
  return {
    ...signedOutAccountState(ACCOUNT_CENTER_URL, AKARIN_ACCOUNT_URL),
    phase: 'awaiting-browser',
    loginExpiresAt: Date.now() + 300_000,
    ...overrides
  }
}

const { useAccountStore, resetAccountStore } = await import('../src/renderer/src/stores/account.ts')

resetAccountStore()
handlers.getState = () => Promise.resolve(signedInState())
const store = () => useAccountStore.getState()
await store().hydrate()

test('hydrate subscribes once and mirrors the main-process account snapshot', async () => {
  const before = calls.filter(name => name === 'getState').length
  await store().hydrate()
  assert.equal(calls.filter(name => name === 'getState').length, before)
  assert.equal(listeners.length, 1)
  assert.equal(store().hydrated, true)
  assert.equal(store().phase, 'signed-in')
  assert.equal(store().signedIn, true)
  assert.equal(store().displayName, 'Alice')
  assert.deepEqual(store().profile.scopes, [
    'openid',
    'profile',
    'email',
    'offline_access',
    'api.access'
  ])
  assert.equal(store().accountCenterUrl, ACCOUNT_CENTER_URL)
  assert.equal(store().akarinAccountUrl, AKARIN_ACCOUNT_URL)
  assert.equal(store().phaseLabel, accountPhaseLabel('signed-in'))
})

test('pushed account events update awaiting-browser state without another getState round trip', () => {
  const before = calls.filter(name => name === 'getState').length
  emit(awaitingBrowserState())
  assert.equal(calls.filter(name => name === 'getState').length, before)
  assert.equal(store().phase, 'awaiting-browser')
  assert.equal(store().loginInProgress, true)
  assert.ok(store().remainingSeconds > 290 && store().remainingSeconds <= 300)
  emit(signedOutAccountState(ACCOUNT_CENTER_URL, AKARIN_ACCOUNT_URL))
  assert.equal(store().phase, 'signed-out')
  assert.equal(store().loginExpiresAt, 0)
  assert.equal(store().remainingSeconds, 0)
})

test('an expired login timer clamps to zero', () => {
  emit(awaitingBrowserState({ loginExpiresAt: Date.now() - 1000 }))
  assert.equal(store().remainingSeconds, 0)
  emit(signedOutAccountState(ACCOUNT_CENTER_URL, AKARIN_ACCOUNT_URL))
})

test('login resolves through the bridge and serializes concurrent actions', async () => {
  let release
  handlers.login = () =>
    new Promise(resolve => {
      release = resolve
    })
  const loginCallsBefore = calls.filter(name => name === 'login').length
  const signOutCallsBefore = calls.filter(name => name === 'signOut').length
  const first = store().login()
  await store().login()
  await store().signOut()
  assert.equal(calls.filter(name => name === 'login').length - loginCallsBefore, 1)
  assert.equal(calls.filter(name => name === 'signOut').length - signOutCallsBefore, 0)
  assert.equal(store().busy, true)
  release(awaitingBrowserState())
  await first
  assert.equal(store().busy, false)
  emit(signedOutAccountState(ACCOUNT_CENTER_URL, AKARIN_ACCOUNT_URL))
})

test('a rejected login strips the Electron IPC wrapper prefix', async () => {
  handlers.login = () =>
    Promise.reject(
      new Error(
        "Error invoking remote method 'account:login': Error: 登录确认已超时，请重新发起登录"
      )
    )
  await store().login()
  assert.equal(store().error, '登录确认已超时，请重新发起登录')
  store().clearError()
  assert.equal(store().error, '')
})

test('cancelLogin reaches the main process while login is awaiting browser', async () => {
  let release
  handlers.login = () =>
    new Promise(resolve => {
      release = resolve
    })
  handlers.cancelLogin = () =>
    Promise.resolve(signedOutAccountState(ACCOUNT_CENTER_URL, AKARIN_ACCOUNT_URL))
  const cancelCallsBefore = calls.filter(name => name === 'cancelLogin').length
  const pending = store().login()
  await store().cancelLogin()
  assert.equal(calls.filter(name => name === 'cancelLogin').length - cancelCallsBefore, 1)
  assert.equal(store().phase, 'signed-out')
  assert.equal(store().canceling, false)
  release(signedOutAccountState(ACCOUNT_CENTER_URL, AKARIN_ACCOUNT_URL))
  await pending
  assert.equal(store().busy, false)
})

test('signOut applies pendingRemoteRevocation and dismisses cleanly', async () => {
  handlers.signOut = () =>
    Promise.resolve(signedOutAccountState(ACCOUNT_CENTER_URL, AKARIN_ACCOUNT_URL, '', true))
  handlers.dismissRevocationWarning = () =>
    Promise.resolve(signedOutAccountState(ACCOUNT_CENTER_URL, AKARIN_ACCOUNT_URL))
  emit(signedInState())
  await store().signOut()
  assert.equal(store().signedIn, false)
  assert.equal(store().pendingRemoteRevocation, true)
  await store().dismissRevocationWarning()
  assert.equal(store().pendingRemoteRevocation, false)
})

test('external account actions report errors and copyLoginUrl returns boolean status', async () => {
  handlers.copyLoginUrl = () => Promise.resolve(undefined)
  assert.equal(await store().copyLoginUrl(), true)
  handlers.copyLoginUrl = () => Promise.reject(new Error('fail'))
  assert.equal(await store().copyLoginUrl(), false)
  assert.equal(store().error, '无法复制登录链接，请重新发起登录')
  store().clearError()

  handlers.openLoginPage = () => Promise.reject(new Error('fail'))
  await store().openLoginPage()
  assert.equal(store().error, '无法打开登录页面，请重新发起登录')
  store().clearError()

  handlers.openAccountCenter = () => Promise.reject(new Error('fail'))
  await store().openAccountCenter()
  assert.equal(store().error, '无法打开鸽云控制台')
  store().clearError()

  handlers.openRevocationPage = () => Promise.reject(new Error('fail'))
  await store().openRevocationPage()
  assert.equal(store().error, '无法打开授权撤销页面')
  store().clearError()

  handlers.openAkarinAccount = () => Promise.reject(new Error('fail'))
  await store().openAkarinAccount()
  assert.equal(store().error, '无法打开 Akarin ID 账号中心')
  store().clearError()
})

test('displayName falls back from name to username to sub', () => {
  emit(signedInState({ profile: profileOf({ name: '', username: '' }) }))
  assert.equal(store().displayName, 'usr_123')
  emit(signedInState({ profile: profileOf({ name: '' }) }))
  assert.equal(store().displayName, 'alice')
  emit(signedInState({ profile: profileOf() }))
  assert.equal(store().displayName, 'Alice')
  emit(signedOutAccountState(ACCOUNT_CENTER_URL, AKARIN_ACCOUNT_URL))
  assert.equal(store().displayName, '')
})

test('telemetry identity respects telemetryEnabled and resets on sign out', async () => {
  const { applyRendererPrivacySettings } = await import('../src/renderer/src/lib/privacyRuntime.ts')
  posthogState.identifies.length = 0
  posthogState.resets = 0
  posthogState.identified = false

  emit(signedInState())
  assert.equal(posthogState.identifies.length, 0)

  applyRendererPrivacySettings({
    errorReportingEnabled: false,
    telemetryEnabled: true,
    aiTelemetryEnabled: false
  })
  assert.equal(posthogState.identifies.length, 1)
  assert.equal(posthogState.identifies[0].id, 'usr_123')

  applyRendererPrivacySettings({
    errorReportingEnabled: false,
    telemetryEnabled: false,
    aiTelemetryEnabled: false
  })
  assert.equal(posthogState.resets, 1)
  assert.equal(posthogState.identified, false)

  posthogState.identified = true
  applyRendererPrivacySettings({
    errorReportingEnabled: false,
    telemetryEnabled: true,
    aiTelemetryEnabled: false
  })
  emit(signedOutAccountState(ACCOUNT_CENTER_URL, AKARIN_ACCOUNT_URL))
  assert.equal(posthogState.identified, false)
  assert.ok(posthogState.resets >= 2)

  applyRendererPrivacySettings({
    errorReportingEnabled: false,
    telemetryEnabled: false,
    aiTelemetryEnabled: false
  })
})
