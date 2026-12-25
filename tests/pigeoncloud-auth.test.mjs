import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'

import { test } from 'vite-plus/test'

import {
  accountCenterUrl,
  accountPhaseLabel,
  buildAuthorizationUrl,
  describeOAuthFailure,
  discoveryUrls,
  encodeBase64Url,
  normalizeExternalAccountUrl,
  normalizeIssuer,
  parseCallbackQuery,
  parseDiscovery,
  parseHttpsUrl,
  parseTokenResponse,
  parseUserInfo,
  PIGEONCLOUD_DEFAULT_ACCESS_TOKEN_TTL_SECONDS,
  PIGEONCLOUD_DEFAULT_AKARIN_ACCOUNT_URL,
  PIGEONCLOUD_DEFAULT_API_AUDIENCE,
  PIGEONCLOUD_DEFAULT_CLIENT_ID,
  PIGEONCLOUD_DEFAULT_ISSUER,
  PIGEONCLOUD_SCOPES,
  retryAfterSeconds,
  scopeParameter,
  signedOutAccountState,
  truncateToUtf8Bytes,
  utf8ByteLength
} from '../src/common/pigeonCloudAuth.ts'

const ISSUER = 'https://cloud.project-pigeon.com/api/auth'
const ACCOUNT_CENTER = 'https://cloud.project-pigeon.com/account'
const AKARIN_ACCOUNT = 'https://account.akarin.us'

test('encodeBase64Url emits URL-safe unpadded tokens', () => {
  const sample = encodeBase64Url(new Uint8Array([0xfb, 0xff, 0xfe, 0x00, 0x10]))
  assert.ok(!sample.includes('='))
  assert.ok(!sample.includes('+'))
  assert.ok(!sample.includes('/'))
  const random = encodeBase64Url(randomBytes(32))
  assert.equal(random.length, 43)
  assert.match(random, /^[A-Za-z0-9_-]{43}$/)
})

test('utf8ByteLength and truncateToUtf8Bytes count UTF-8 bytes by code point', () => {
  assert.equal(utf8ByteLength('abc'), 3)
  assert.equal(utf8ByteLength('鸽云'), 6)
  assert.equal(utf8ByteLength('𝄞'), 4)
  assert.equal(truncateToUtf8Bytes('鸽云', 5), '鸽')
  assert.equal(truncateToUtf8Bytes('𝄞ab', 5), '𝄞a')
  assert.equal(truncateToUtf8Bytes('abc', 10), 'abc')
})

test('scopeParameter deduplicates and strips invalid scopes', () => {
  assert.equal(scopeParameter(PIGEONCLOUD_SCOPES), 'openid profile email offline_access api.access')
  assert.equal(scopeParameter(['openid', 'openid', 'bad scope', '']), 'openid')
  assert.equal(scopeParameter([]), '')
})

test('normalizeIssuer allows HTTPS and loopback HTTP only', () => {
  assert.equal(normalizeIssuer(`${ISSUER}/`), ISSUER)
  assert.equal(normalizeIssuer(`${ISSUER}//?x=1#y`), ISSUER)
  assert.equal(normalizeIssuer('http://localhost:3001/api/auth/'), 'http://localhost:3001/api/auth')
  assert.equal(normalizeIssuer('http://127.0.0.1:3001/api/auth'), 'http://127.0.0.1:3001/api/auth')
  assert.equal(normalizeIssuer('http://cloud.example.com/api/auth'), '')
  assert.equal(normalizeIssuer('ftp://cloud.example.com/api/auth'), '')
  assert.equal(normalizeIssuer('not a url'), '')
})

test('discoveryUrls prioritizes OIDC discovery and falls back to RFC 8414 path insertion', () => {
  assert.deepEqual(discoveryUrls(ISSUER), [
    'https://cloud.project-pigeon.com/api/auth/.well-known/openid-configuration',
    'https://cloud.project-pigeon.com/.well-known/oauth-authorization-server/api/auth'
  ])
  assert.deepEqual(discoveryUrls('http://localhost:3001/api/auth'), [
    'http://localhost:3001/api/auth/.well-known/openid-configuration',
    'http://localhost:3001/.well-known/oauth-authorization-server/api/auth'
  ])
  assert.deepEqual(discoveryUrls('invalid'), [])
})

test('accountCenterUrl and normalizeExternalAccountUrl derive safe URLs', () => {
  assert.equal(accountCenterUrl(ISSUER), ACCOUNT_CENTER)
  assert.equal(accountCenterUrl('http://localhost:3001/api/auth'), 'http://localhost:3001/account')
  assert.equal(accountCenterUrl('invalid'), '')
  assert.equal(
    normalizeExternalAccountUrl('https://account.akarin.us/', AKARIN_ACCOUNT),
    AKARIN_ACCOUNT
  )
  assert.equal(normalizeExternalAccountUrl('javascript:alert(1)', AKARIN_ACCOUNT), AKARIN_ACCOUNT)
  assert.equal(parseHttpsUrl('https://cdn.akarin.us/a.png'), 'https://cdn.akarin.us/a.png')
  assert.equal(parseHttpsUrl('http://cdn.akarin.us/a.png'), '')
  assert.equal(parseHttpsUrl('javascript:alert(1)'), '')
})

test('parseDiscovery accepts same-origin OAuth 2.1 endpoints and rejects foreign origins', () => {
  const valid = {
    issuer: `${ISSUER}/`,
    authorization_endpoint: `${ISSUER}/oauth2/authorize`,
    token_endpoint: `${ISSUER}/oauth2/token`,
    userinfo_endpoint: `${ISSUER}/oauth2/userinfo`,
    revocation_endpoint: `${ISSUER}/oauth2/revoke`
  }
  assert.deepEqual(parseDiscovery(valid, ISSUER), {
    issuer: ISSUER,
    authorizationEndpoint: `${ISSUER}/oauth2/authorize`,
    tokenEndpoint: `${ISSUER}/oauth2/token`,
    userinfoEndpoint: `${ISSUER}/oauth2/userinfo`,
    revocationEndpoint: `${ISSUER}/oauth2/revoke`
  })
  assert.equal(parseDiscovery(valid, 'https://evil.example/api/auth'), null)
  assert.equal(
    parseDiscovery({ ...valid, token_endpoint: 'https://evil.example/oauth2/token' }, ISSUER),
    null
  )
  assert.equal(parseDiscovery({ ...valid, authorization_endpoint: undefined }, ISSUER), null)
  assert.equal(parseDiscovery(null, ISSUER), null)
})

test('buildAuthorizationUrl encodes PKCE S256 and RFC 8707 resource parameters', () => {
  const built = new URL(
    buildAuthorizationUrl({
      authorizationEndpoint: `${ISSUER}/oauth2/authorize`,
      clientId: PIGEONCLOUD_DEFAULT_CLIENT_ID,
      redirectUri: 'http://127.0.0.1:43210/callback',
      scope: scopeParameter(PIGEONCLOUD_SCOPES),
      state: 'state_value',
      codeChallenge: 'challenge_value',
      resource: PIGEONCLOUD_DEFAULT_API_AUDIENCE
    })
  )
  assert.equal(built.origin + built.pathname, `${ISSUER}/oauth2/authorize`)
  assert.equal(built.searchParams.get('response_type'), 'code')
  assert.equal(built.searchParams.get('client_id'), 'guearth-desktop')
  assert.equal(built.searchParams.get('redirect_uri'), 'http://127.0.0.1:43210/callback')
  assert.equal(built.searchParams.get('scope'), 'openid profile email offline_access api.access')
  assert.equal(built.searchParams.get('state'), 'state_value')
  assert.equal(built.searchParams.get('code_challenge'), 'challenge_value')
  assert.equal(built.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(built.searchParams.get('resource'), PIGEONCLOUD_DEFAULT_API_AUDIENCE)
})

test('parseCallbackQuery enforces RFC 9207 issuer validation and handles error callbacks', () => {
  assert.deepEqual(
    parseCallbackQuery(
      new URLSearchParams({ code: 'abc', state: 'st', iss: `${ISSUER}/` }),
      ISSUER
    ),
    { ok: true, code: 'abc', state: 'st' }
  )
  assert.deepEqual(parseCallbackQuery(new URLSearchParams({ code: 'abc', state: 'st' }), ISSUER), {
    ok: true,
    code: 'abc',
    state: 'st'
  })
  const mismatch = parseCallbackQuery(
    new URLSearchParams({ code: 'abc', state: 'st', iss: 'https://evil.example/api/auth' }),
    ISSUER
  )
  assert.equal(mismatch.ok, false)
  if (!mismatch.ok) {
    assert.equal(mismatch.error, 'invalid_issuer')
  }
  const denied = parseCallbackQuery(
    new URLSearchParams({ error: 'access_denied', error_description: 'denied', state: 'st' }),
    ISSUER
  )
  assert.equal(denied.ok, false)
  if (!denied.ok) {
    assert.equal(denied.error, 'access_denied')
    assert.equal(denied.state, 'st')
  }
  const missing = parseCallbackQuery(new URLSearchParams({ state: 'st' }), ISSUER)
  assert.equal(missing.ok, false)
})

test('parseTokenResponse requires access_token and supports optional rotated refresh_token', () => {
  assert.deepEqual(
    parseTokenResponse({
      access_token: 'at_jwt',
      refresh_token: 'rt_1',
      token_type: 'Bearer',
      expires_in: 900,
      scope: 'openid profile email offline_access api.access'
    }),
    {
      accessToken: 'at_jwt',
      refreshToken: 'rt_1',
      tokenType: 'bearer',
      expiresIn: 900,
      scope: 'openid profile email offline_access api.access'
    }
  )
  assert.equal(parseTokenResponse({ access_token: 'at_only' })?.refreshToken, '')
  assert.equal(
    parseTokenResponse({ access_token: 'at_only' })?.expiresIn,
    PIGEONCLOUD_DEFAULT_ACCESS_TOKEN_TTL_SECONDS
  )
  assert.equal(parseTokenResponse({ access_token: 'at', token_type: 'dpop' }), null)
  assert.equal(parseTokenResponse({ refresh_token: 'rt' }), null)
  assert.equal(parseTokenResponse({ access_token: 'at', refresh_token: 42 }), null)
})

test('parseUserInfo validates sub, HTTPS picture, and role', () => {
  assert.deepEqual(
    parseUserInfo({
      sub: 'usr_1',
      preferred_username: 'akari',
      name: 'Akari',
      email: 'akari@example.com',
      email_verified: true,
      picture: 'https://account.akarin.us/avatar.png',
      role: 'admin'
    }),
    {
      sub: 'usr_1',
      username: 'akari',
      name: 'Akari',
      email: 'akari@example.com',
      emailVerified: true,
      picture: 'https://account.akarin.us/avatar.png',
      role: 'admin'
    }
  )
  assert.equal(parseUserInfo({ sub: 'usr_2', picture: 'http://insecure/a.png' })?.picture, '')
  assert.equal(parseUserInfo({ sub: 'usr_2', role: 'other' })?.role, 'user')
  assert.equal(parseUserInfo({ preferred_username: 'no-sub' }), null)
})

test('describeOAuthFailure maps OAuth errors and envelopes cleanly in Chinese', () => {
  const denied = describeOAuthFailure(400, { error: 'access_denied' }, 0)
  assert.equal(denied.terminal, true)
  assert.equal(denied.invalidatesSession, false)
  assert.ok(denied.message.includes('Akarin ID'))

  const invalidGrant = describeOAuthFailure(400, { error: 'invalid_grant' }, 0)
  assert.equal(invalidGrant.invalidatesSession, true)

  const banned = describeOAuthFailure(403, { error: { code: 'account_banned' } }, 0)
  assert.equal(banned.invalidatesSession, true)
  assert.equal(banned.terminal, true)

  const limited = describeOAuthFailure(429, null, retryAfterSeconds('30'))
  assert.equal(limited.retryable, true)
  assert.equal(limited.retryAfterSeconds, 30)

  const serverError = describeOAuthFailure(503, null, 0)
  assert.equal(serverError.retryable, true)
})

test('signedOutAccountState and phase labels reflect the new OAuth flow', () => {
  const state = signedOutAccountState(ACCOUNT_CENTER, AKARIN_ACCOUNT)
  assert.equal(state.phase, 'signed-out')
  assert.equal(state.profile, null)
  assert.equal(state.loginExpiresAt, 0)
  assert.equal(state.pendingRevocationUrl, '')
  assert.equal(state.accountCenterUrl, ACCOUNT_CENTER)
  assert.equal(state.akarinAccountUrl, AKARIN_ACCOUNT)
  for (const phase of [
    'signed-out',
    'preparing',
    'awaiting-browser',
    'exchanging',
    'signed-in',
    'restoring',
    'signing-out'
  ]) {
    assert.ok(accountPhaseLabel(phase).length > 0, phase)
  }
  assert.equal(PIGEONCLOUD_DEFAULT_ISSUER, ISSUER)
  assert.equal(PIGEONCLOUD_DEFAULT_AKARIN_ACCOUNT_URL, AKARIN_ACCOUNT)
})
