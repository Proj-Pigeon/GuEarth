import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { get as httpGet } from 'node:http'
import { createRequire } from 'node:module'
import { compileFunction } from 'node:vm'

import { ModuleKind, ScriptTarget, transpileModule } from '@typescript/typescript6'
import { test } from 'vite-plus/test'

import * as pigeonCloudAuth from '../src/common/pigeonCloudAuth.ts'
import { serialQueue } from '../src/main/jsonStore.ts'

const source = readFileSync(new URL('../src/main/account.ts', import.meta.url), 'utf8')
const { outputText } = transpileModule(source, {
  compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 }
})
const nodeRequire = createRequire(import.meta.url)
const json = (payload, status = 200, headers) => Response.json(payload, { status, headers })

function syntheticSecret(prefix) {
  return `${prefix}-${randomBytes(8).toString('hex')}`
}

function requestLoopbackCallback(redirectUri, query) {
  const target = new URL(redirectUri)
  assert.equal(target.protocol, 'http:')
  assert.equal(target.hostname, pigeonCloudAuth.PIGEONCLOUD_LOOPBACK_HOST)
  const port = Number.parseInt(target.port, 10)
  assert.ok(Number.isInteger(port) && port > 0 && port <= 65_535)
  const path = `${target.pathname}?${new URLSearchParams(query).toString()}`
  return new Promise((resolve, reject) => {
    const req = httpGet({ host: '127.0.0.1', port, path }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          text: () => Promise.resolve(Buffer.concat(chunks).toString('utf8'))
        })
      })
    })
    req.on('error', reject)
  })
}

function fixture(options = {}) {
  const { respond, initialSecrets = {}, initialAccount = null, onOpenExternal } = options
  const secrets = new Map(Object.entries(initialSecrets))
  const requests = []
  const openedUrls = []
  const emitted = []
  const ipcHandlers = new Map()
  let savedAccount = initialAccount
  let copiedText = ''

  const dependencies = new Map([
    [
      'electron',
      {
        app: { getPath: () => '/tmp/guearth-test' },
        ipcMain: {
          handle: (channel, handler) => ipcHandlers.set(channel, handler)
        },
        clipboard: {
          writeText: text => {
            copiedText = text
          }
        },
        net: {
          fetch: async (url, init) => {
            requests.push({ url, ...init })
            return respond(url, init)
          }
        },
        BrowserWindow: {
          getAllWindows: () => [
            {
              isDestroyed: () => false,
              isMinimized: () => false,
              restore() {},
              show() {},
              focus() {},
              webContents: {
                send: (_channel, payload) => emitted.push(payload)
              }
            }
          ]
        },
        shell: {
          openExternal: async url => {
            openedUrls.push(url)
            if (onOpenExternal) {
              await onOpenExternal(url)
            }
          }
        }
      }
    ],
    ['../common/logger', { logger: { info() {}, warn() {}, error() {} } }],
    ['../common/pigeonCloudAuth', pigeonCloudAuth],
    [
      './keyVault',
      {
        readProviderKey: id => secrets.get(id),
        writeProviderKey: (id, value) => secrets.set(id, value),
        clearProviderKey: id => secrets.delete(id)
      }
    ],
    [
      './jsonStore',
      {
        serialQueue,
        readJson: async () => savedAccount,
        writeJson: async (_path, payload) => {
          savedAccount = payload
        }
      }
    ],
    ['node:crypto', nodeRequire('node:crypto')],
    ['node:http', nodeRequire('node:http')],
    ['node:path', nodeRequire('node:path')]
  ])

  const loadAccountModule = compileFunction(
    `${outputText}
    return {
      initAccount,
      shutdownAccount,
      resolveEndpoints,
      startLogin,
      cancelLogin,
      signOut,
      getAccountAccessToken,
      getAccountState,
      loadAndMigrateAccountState,
      copyLoginUrl,
      openLoginPage
    }
  `,
    ['require', 'exports']
  )

  const api = loadAccountModule(id => {
    const dependency = dependencies.get(id)
    if (!dependency) {
      throw new Error(`Unexpected module dependency: ${id}`)
    }
    return dependency
  }, {})

  return {
    ...api,
    secrets,
    requests,
    openedUrls,
    emitted,
    ipcHandlers,
    getSavedAccount: () => savedAccount,
    getCopiedText: () => copiedText
  }
}

function discoveryPayload(issuer = pigeonCloudAuth.PIGEONCLOUD_DEFAULT_ISSUER) {
  return {
    issuer,
    authorization_endpoint: `${issuer}/oauth2/authorize`,
    token_endpoint: `${issuer}/oauth2/token`,
    userinfo_endpoint: `${issuer}/oauth2/userinfo`,
    revocation_endpoint: `${issuer}/oauth2/revoke`
  }
}

async function waitForUrl(account) {
  for (let i = 0; i < 100; i += 1) {
    if (account.openedUrls.length > 0) {
      return new URL(account.openedUrls[0])
    }
    await new Promise(resolve => {
      setTimeout(resolve, 10)
    })
  }
  assert.fail('Timed out waiting for browser authorization URL')
}

test('resolveEndpoints tries OIDC discovery, falls back to RFC 8414, then standard paths', async () => {
  const issuer = pigeonCloudAuth.PIGEONCLOUD_DEFAULT_ISSUER
  const rfcAccount = fixture({
    respond: url => {
      if (url.endsWith('/.well-known/openid-configuration')) {
        return json({}, 404)
      }
      if (url.includes('/.well-known/oauth-authorization-server/api/auth')) {
        return json(discoveryPayload(issuer))
      }
      assert.fail(`Unexpected URL: ${url}`)
    }
  })
  const endpoints = await rfcAccount.resolveEndpoints()
  assert.equal(endpoints.authorizationEndpoint, `${issuer}/oauth2/authorize`)
  assert.equal(rfcAccount.requests.length, 2)

  const fallbackAccount = fixture({ respond: () => json({}, 500) })
  const fallback = await fallbackAccount.resolveEndpoints()
  assert.equal(fallback.tokenEndpoint, `${issuer}/oauth2/token`)
  assert.equal(fallbackAccount.requests.length, 2)
})

test('full loopback OAuth 2.1 + PKCE login ignores mismatched state and exchanges valid code', async () => {
  const issuer = pigeonCloudAuth.PIGEONCLOUD_DEFAULT_ISSUER
  let tokenForm = null
  const account = fixture({
    respond: (url, init) => {
      if (url.endsWith('/.well-known/openid-configuration')) {
        return json(discoveryPayload(issuer))
      }
      if (url.endsWith('/oauth2/token')) {
        tokenForm = new URLSearchParams(init.body)
        return json({
          access_token: 'jwt_access_1',
          refresh_token: 'rt_1',
          token_type: 'Bearer',
          expires_in: 900,
          scope: 'openid profile email offline_access api.access'
        })
      }
      if (url.endsWith('/oauth2/userinfo')) {
        return json({
          sub: 'usr_akarin_1',
          preferred_username: 'akari',
          name: 'Akari',
          email: 'akari@example.com',
          email_verified: true,
          picture: 'https://account.akarin.us/avatar.png',
          role: 'user'
        })
      }
      assert.fail(`Unexpected request: ${url}`)
    }
  })

  const loginPromise = account.startLogin()
  const authUrl = await waitForUrl(account)
  const redirectUri = authUrl.searchParams.get('redirect_uri')
  const state = authUrl.searchParams.get('state')
  const challenge = authUrl.searchParams.get('code_challenge')

  await account.copyLoginUrl()
  assert.equal(account.getCopiedText(), authUrl.toString())
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(
    authUrl.searchParams.get('resource'),
    pigeonCloudAuth.PIGEONCLOUD_DEFAULT_API_AUDIENCE
  )

  const wrongState = await requestLoopbackCallback(redirectUri, {
    code: 'wrong',
    state: 'invalid-state',
    iss: issuer
  })
  assert.equal(wrongState.status, 400)

  const okCallback = await requestLoopbackCallback(redirectUri, {
    code: 'good_code',
    state,
    iss: issuer
  })
  assert.equal(okCallback.status, 200)
  const html = await okCallback.text()
  assert.ok(html.includes('已收到登录回调'))
  assert.ok(!html.includes('登录成功'))
  assert.equal(okCallback.headers['cache-control'], 'no-store')

  const result = await loginPromise
  assert.equal(result.phase, 'signed-in')
  assert.equal(result.profile.sub, 'usr_akarin_1')
  assert.equal(result.profile.username, 'akari')
  assert.equal(result.profile.picture, 'https://account.akarin.us/avatar.png')
  assert.equal(account.secrets.get('pigeoncloud-refresh-token'), 'rt_1')
  assert.equal(account.secrets.get('pigeoncloud-refresh-issuer'), issuer)

  const verifier = tokenForm.get('code_verifier')
  const computedChallenge = pigeonCloudAuth.encodeBase64Url(
    createHash('sha256').update(verifier).digest()
  )
  assert.equal(computedChallenge, challenge)
  assert.equal(tokenForm.get('grant_type'), 'authorization_code')
  assert.equal(tokenForm.get('code'), 'good_code')
  assert.equal(tokenForm.get('redirect_uri'), redirectUri)
  assert.equal(tokenForm.get('resource'), pigeonCloudAuth.PIGEONCLOUD_DEFAULT_API_AUDIENCE)
  assert.equal(account.getSavedAccount().schemaVersion, 2)
  assert.equal(account.getSavedAccount().issuer, issuer)
})

test('callback with mismatched issuer is rejected only when state matches', async () => {
  const issuer = pigeonCloudAuth.PIGEONCLOUD_DEFAULT_ISSUER
  const account = fixture({
    respond: url =>
      url.endsWith('/.well-known/openid-configuration')
        ? json(discoveryPayload(issuer))
        : json({}, 404)
  })
  const loginPromise = account.startLogin()
  const authUrl = await waitForUrl(account)
  const redirectUri = authUrl.searchParams.get('redirect_uri')
  const state = authUrl.searchParams.get('state')

  const spoofedRes = await requestLoopbackCallback(redirectUri, {
    code: 'abc',
    state: 'wrong-state',
    iss: 'https://evil.example/api/auth'
  })
  assert.equal(spoofedRes.status, 400)
  assert.equal(account.getAccountState().phase, 'awaiting-browser')

  const res = await requestLoopbackCallback(redirectUri, {
    code: 'abc',
    state,
    iss: 'https://evil.example/api/auth'
  })
  assert.equal(res.status, 400)
  const result = await loginPromise
  assert.equal(result.phase, 'signed-out')
  assert.ok(result.error.includes('来源校验失败'))
})

test('authorization_code response without refresh_token does not commit or inherit stale credentials', async () => {
  const issuer = pigeonCloudAuth.PIGEONCLOUD_DEFAULT_ISSUER
  const account = fixture({
    initialSecrets: {
      'pigeoncloud-refresh-token': 'rt_account_a',
      'pigeoncloud-refresh-issuer': issuer
    },
    respond: (url, init) => {
      if (url.endsWith('/.well-known/openid-configuration')) {
        return json(discoveryPayload(issuer))
      }
      if (url.endsWith('/oauth2/token')) {
        const form = new URLSearchParams(init.body)
        if (form.get('grant_type') === 'refresh_token') {
          throw new TypeError('offline')
        }
        return json({
          access_token: 'jwt_account_b',
          token_type: 'Bearer',
          expires_in: 900
        })
      }
      assert.fail(`Unexpected request: ${url}`)
    }
  })

  const loginPromise = account.startLogin()
  const authUrl = await waitForUrl(account)
  const redirectUri = authUrl.searchParams.get('redirect_uri')
  const state = authUrl.searchParams.get('state')
  const callbackRes = await requestLoopbackCallback(redirectUri, {
    code: 'code_b',
    state,
    iss: issuer
  })
  assert.equal(callbackRes.status, 200)
  const result = await loginPromise
  assert.equal(result.phase, 'signed-out')
  assert.equal(result.profile, null)
  assert.ok(result.error.includes('刷新令牌'))
})

test('missing or mismatched credential issuer binding blocks refresh even without account.json', async () => {
  const issuer = pigeonCloudAuth.PIGEONCLOUD_DEFAULT_ISSUER
  const missingIssuerAccount = fixture({
    initialSecrets: { 'pigeoncloud-refresh-token': 'rt_unbound' },
    initialAccount: null,
    respond: () => assert.fail('must not send unbound refresh token')
  })
  await assert.rejects(missingIssuerAccount.getAccountAccessToken())
  assert.equal(missingIssuerAccount.secrets.get('pigeoncloud-refresh-token'), undefined)
  assert.equal(missingIssuerAccount.requests.length, 0)

  const wrongIssuerAccount = fixture({
    initialSecrets: {
      'pigeoncloud-refresh-token': 'rt_other_issuer',
      'pigeoncloud-refresh-issuer': 'https://other.example/api/auth'
    },
    initialAccount: null,
    respond: () => assert.fail('must not send cross-issuer refresh token')
  })
  await assert.rejects(wrongIssuerAccount.getAccountAccessToken())
  assert.equal(wrongIssuerAccount.secrets.get('pigeoncloud-refresh-token'), undefined)
  assert.equal(wrongIssuerAccount.secrets.get('pigeoncloud-refresh-issuer'), undefined)
  assert.equal(wrongIssuerAccount.requests.length, 0)
  assert.equal(issuer, pigeonCloudAuth.PIGEONCLOUD_DEFAULT_ISSUER)
})

test('access_denied callback and cancelLogin both close cleanly to signed-out', async () => {
  const issuer = pigeonCloudAuth.PIGEONCLOUD_DEFAULT_ISSUER
  const deniedAccount = fixture({
    respond: () => json(discoveryPayload(issuer))
  })
  const deniedPromise = deniedAccount.startLogin()
  const deniedUrl = await waitForUrl(deniedAccount)
  const deniedRes = await requestLoopbackCallback(deniedUrl.searchParams.get('redirect_uri'), {
    error: 'access_denied',
    state: deniedUrl.searchParams.get('state')
  })
  assert.equal(deniedRes.status, 400)
  const deniedState = await deniedPromise
  assert.equal(deniedState.phase, 'signed-out')
  assert.ok(deniedState.error.includes('Akarin ID'))

  const cancelAccount = fixture({
    respond: () => json(discoveryPayload(issuer))
  })
  const cancelPromise = cancelAccount.startLogin()
  await waitForUrl(cancelAccount)
  cancelAccount.cancelLogin()
  const cancelledState = await cancelPromise
  assert.equal(cancelledState.phase, 'signed-out')
  assert.equal(cancelledState.error, '')
})

test('getAccountAccessToken deduplicates refreshes, rotates refresh_token, and handles invalid_grant vs network error', async () => {
  const issuer = pigeonCloudAuth.PIGEONCLOUD_DEFAULT_ISSUER
  let tokenCalls = 0
  const initialRefresh = syntheticSecret('rt_old')
  const issuedAccess = []
  const issuedRefresh = []
  const account = fixture({
    initialSecrets: {
      'pigeoncloud-refresh-token': initialRefresh,
      'pigeoncloud-refresh-issuer': issuer
    },
    respond: url => {
      if (url.endsWith('/.well-known/openid-configuration')) {
        return json(discoveryPayload(issuer))
      }
      if (url.endsWith('/oauth2/token')) {
        tokenCalls += 1
        const nextAccess = syntheticSecret(`at_${tokenCalls}`)
        const nextRefresh = syntheticSecret(`rt_new_${tokenCalls}`)
        issuedAccess.push(nextAccess)
        issuedRefresh.push(nextRefresh)
        return json({
          access_token: nextAccess,
          refresh_token: nextRefresh,
          expires_in: 900
        })
      }
      assert.fail(`Unexpected URL: ${url}`)
    }
  })

  const [t1, t2] = await Promise.all([
    account.getAccountAccessToken(),
    account.getAccountAccessToken()
  ])
  assert.equal(t1, issuedAccess[0])
  assert.equal(t2, issuedAccess[0])
  assert.equal(tokenCalls, 1)
  assert.equal(account.secrets.get('pigeoncloud-refresh-token'), issuedRefresh[0])

  assert.equal(await account.getAccountAccessToken(), issuedAccess[0])
  assert.equal(tokenCalls, 1)

  const keepRefresh = syntheticSecret('rt_keep')
  const noRotateAccess = syntheticSecret('at_no_rotate')
  const noRotateAccount = fixture({
    initialSecrets: {
      'pigeoncloud-refresh-token': keepRefresh,
      'pigeoncloud-refresh-issuer': issuer
    },
    respond: url => {
      if (url.endsWith('/.well-known/openid-configuration')) {
        return json(discoveryPayload(issuer))
      }
      if (url.endsWith('/oauth2/token')) {
        return json({ access_token: noRotateAccess, expires_in: 900 })
      }
      assert.fail(`Unexpected URL: ${url}`)
    }
  })
  assert.equal(await noRotateAccount.getAccountAccessToken(), noRotateAccess)
  assert.equal(noRotateAccount.secrets.get('pigeoncloud-refresh-token'), keepRefresh)
  assert.equal(noRotateAccount.secrets.get('pigeoncloud-refresh-issuer'), issuer)

  const netAccount = fixture({
    initialSecrets: {
      'pigeoncloud-refresh-token': 'rt_keep',
      'pigeoncloud-refresh-issuer': issuer
    },
    respond: url => {
      if (url.endsWith('/.well-known/openid-configuration')) {
        return json(discoveryPayload(issuer))
      }
      throw new TypeError('offline')
    }
  })
  await assert.rejects(netAccount.getAccountAccessToken(), TypeError)
  assert.equal(netAccount.secrets.get('pigeoncloud-refresh-token'), 'rt_keep')

  const invalidAccount = fixture({
    initialSecrets: {
      'pigeoncloud-refresh-token': 'rt_bad',
      'pigeoncloud-refresh-issuer': issuer
    },
    respond: url => {
      if (url.endsWith('/.well-known/openid-configuration')) {
        return json(discoveryPayload(issuer))
      }
      return json({ error: 'invalid_grant' }, 400)
    }
  })
  await assert.rejects(invalidAccount.getAccountAccessToken())
  assert.equal(invalidAccount.secrets.get('pigeoncloud-refresh-token'), undefined)
  assert.equal(invalidAccount.secrets.get('pigeoncloud-refresh-issuer'), undefined)
  assert.equal(invalidAccount.getAccountState().phase, 'signed-out')
})

test('signOut revokes the refresh token remotely and clears local state', async () => {
  const issuer = pigeonCloudAuth.PIGEONCLOUD_DEFAULT_ISSUER
  let revokedBody = null
  const account = fixture({
    initialSecrets: {
      'pigeoncloud-refresh-token': 'rt_active',
      'pigeoncloud-refresh-issuer': issuer
    },
    respond: (url, init) => {
      if (url.endsWith('/.well-known/openid-configuration')) {
        return json(discoveryPayload(issuer))
      }
      if (url.endsWith('/oauth2/revoke')) {
        revokedBody = new URLSearchParams(init.body)
        return json({})
      }
      assert.fail(`Unexpected URL: ${url}`)
    }
  })
  const state = await account.signOut()
  assert.equal(state.phase, 'signed-out')
  assert.equal(state.pendingRemoteRevocation, false)
  assert.equal(account.secrets.get('pigeoncloud-refresh-token'), undefined)
  assert.equal(account.secrets.get('pigeoncloud-refresh-issuer'), undefined)
  assert.equal(revokedBody.get('token'), 'rt_active')
  assert.equal(revokedBody.get('token_type_hint'), 'refresh_token')
  assert.equal(revokedBody.get('client_id'), pigeonCloudAuth.PIGEONCLOUD_DEFAULT_CLIENT_ID)
})

test('legacy Passport migration attempts revocation and preserves reminder targeting legacy service on failure', async () => {
  let legacyRevoked = false
  const failedAccount = fixture({
    initialSecrets: {
      'passport-refresh-token': 'legacy-rt',
      'passport-installation': 'legacy-install',
      'pigeoncloud-refresh-token': 'should-be-cleared-on-mismatch',
      'pigeoncloud-refresh-issuer': pigeonCloudAuth.PIGEONCLOUD_DEFAULT_ISSUER
    },
    initialAccount: {
      profile: {
        sub: 'old_usr',
        username: 'old',
        name: 'Old',
        email: '',
        emailVerified: false,
        scopes: []
      },
      signedInAt: 12_345,
      pendingRemoteRevocation: false
    },
    respond: url => {
      if (url === 'https://passport.project-pigeon.com/oauth2/revoke') {
        legacyRevoked = true
        return json({}, 503)
      }
      return json({}, 404)
    }
  })
  await failedAccount.loadAndMigrateAccountState()
  assert.equal(legacyRevoked, true)
  assert.equal(failedAccount.secrets.get('passport-refresh-token'), undefined)
  assert.equal(failedAccount.secrets.get('passport-installation'), undefined)
  assert.equal(failedAccount.secrets.get('pigeoncloud-refresh-token'), undefined)
  assert.equal(failedAccount.secrets.get('pigeoncloud-refresh-issuer'), undefined)
  assert.equal(failedAccount.getSavedAccount().schemaVersion, 2)
  assert.equal(failedAccount.getSavedAccount().issuer, pigeonCloudAuth.PIGEONCLOUD_DEFAULT_ISSUER)
  assert.equal(failedAccount.getSavedAccount().profile, null)
  assert.equal(failedAccount.getSavedAccount().pendingRemoteRevocation, true)
  assert.equal(
    failedAccount.getSavedAccount().pendingRevocationUrl,
    'https://account.project-pigeon.com/account/security'
  )

  const okAccount = fixture({
    initialSecrets: {
      'passport-refresh-token': 'legacy-rt-ok',
      'passport-installation': 'legacy-install'
    },
    initialAccount: {
      profile: null,
      signedInAt: 0,
      pendingRemoteRevocation: false
    },
    respond: url =>
      url === 'https://passport.project-pigeon.com/oauth2/revoke' ? json({}) : json({}, 404)
  })
  await okAccount.loadAndMigrateAccountState()
  assert.equal(okAccount.secrets.get('passport-refresh-token'), undefined)
  assert.equal(okAccount.getSavedAccount().pendingRemoteRevocation, false)
  assert.equal(okAccount.getSavedAccount().pendingRevocationUrl, '')
})
