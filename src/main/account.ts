import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { join } from 'node:path'

import { app, BrowserWindow, clipboard, ipcMain, net, shell } from 'electron'

import { logger } from '../common/logger'
import {
  accountCenterUrl,
  accountPhaseLabel,
  buildAuthorizationUrl,
  describeOAuthFailure,
  discoveryUrls,
  encodeBase64Url,
  isRecord,
  MAX_CLIENT_ID_BYTES,
  normalizeExternalAccountUrl,
  normalizeIssuer,
  parseAbsoluteUrl,
  parseCallbackQuery,
  parseDiscovery,
  parseHttpsUrl,
  parseTokenResponse,
  parseUserInfo,
  PIGEONCLOUD_AUTH_CODE_GRANT_TYPE,
  PIGEONCLOUD_DEFAULT_AKARIN_ACCOUNT_URL,
  PIGEONCLOUD_DEFAULT_API_AUDIENCE,
  PIGEONCLOUD_DEFAULT_CLIENT_ID,
  PIGEONCLOUD_DEFAULT_ISSUER,
  PIGEONCLOUD_LOGIN_TIMEOUT_MS,
  PIGEONCLOUD_LOOPBACK_CALLBACK_PATH,
  PIGEONCLOUD_LOOPBACK_HOST,
  PIGEONCLOUD_REFRESH_GRANT_TYPE,
  PIGEONCLOUD_SCOPES,
  retryAfterSeconds,
  scopeParameter,
  signedOutAccountState,
  truncateToUtf8Bytes
} from '../common/pigeonCloudAuth'
import type {
  AccountPhase,
  AccountProfile,
  AccountState,
  OAuthEndpoints,
  OAuthTokenResponse
} from '../common/pigeonCloudAuth'
import { readJson, serialQueue, writeJson } from './jsonStore'
import { clearProviderKey, readProviderKey, writeProviderKey } from './keyVault'

const REQUEST_TIMEOUT_MS = 15_000
const LEGACY_REVOKE_TIMEOUT_MS = 5000
const DISCOVERY_TTL_MS = 5 * 60_000
const ACCESS_TOKEN_MARGIN_MS = 60_000
const ACCOUNT_SCHEMA_VERSION = 2
const REFRESH_TOKEN_SECRET_ID = 'pigeoncloud-refresh-token'
const REFRESH_TOKEN_ISSUER_SECRET_ID = 'pigeoncloud-refresh-issuer'
const LEGACY_REFRESH_TOKEN_SECRET_ID = 'passport-refresh-token'
const LEGACY_REFRESH_TOKEN_ISSUER_SECRET_ID = 'passport-refresh-issuer'
const LEGACY_INSTALLATION_SECRET_ID = 'passport-installation'
const LEGACY_PASSPORT_DEFAULT_ISSUER = 'https://passport.project-pigeon.com'
const LEGACY_PASSPORT_DEFAULT_ACCOUNT_ORIGIN = 'https://account.project-pigeon.com'
const LEGACY_PASSPORT_DEFAULT_CLIENT_ID = 'cli_TZ4_-PaJDbmX2wlKY-fpsQ'
const LEGACY_PASSPORT_DEVICE_LIST_PATH = '/account/security'

interface PersistedAccount {
  schemaVersion: number
  issuer: string
  profile: AccountProfile | null
  signedInAt: number
  pendingRemoteRevocation: boolean
  pendingRevocationUrl: string
  legacyPendingRevocationUrls: string[]
}

class LoginCancelledError extends Error {
  constructor() {
    super('登录已取消')
    this.name = 'LoginCancelledError'
  }
}

interface LoopbackCallbackSession {
  redirectUri: string
  expiresAt: number
  waitForCallback: () => Promise<{ code: string }>
  close: () => void
}

interface LegacyPassportTarget {
  issuer: string
  clientId: string
}

let accountPath = ''
let endpoints: OAuthEndpoints | null = null
let endpointsFetchedAt = 0
let accessToken = ''
let accessTokenExpiresAt = 0
let profile: AccountProfile | null = null
let signedInAt = 0
let sessionPendingRevocation = false
let legacyPendingRevocationUrls: string[] = []
let phase: AccountPhase = 'signed-out'
let statusError = ''
let loginExpiresAt = 0
let activeAuthorizationUrl = ''
let activeCallbackClose: (() => void) | null = null
let loginController: AbortController | null = null
let loginTask: Promise<AccountState> | null = null
let refreshInFlight: Promise<string> | null = null
let restoreController: AbortController | null = null
let migrationTask: Promise<void> | null = null
let sessionGeneration = 0
let restoring = false

const enqueueAccount = serialQueue()

function authIssuer(): string {
  return (
    normalizeIssuer(process.env.GUEARTH_AUTH_ISSUER ?? PIGEONCLOUD_DEFAULT_ISSUER) ||
    PIGEONCLOUD_DEFAULT_ISSUER
  )
}

function apiAudience(): string {
  const raw = process.env.GUEARTH_API_AUDIENCE
  if (raw !== undefined) {
    const trimmed = raw.trim()
    if (trimmed === '') {
      return ''
    }
    const parsed = parseAbsoluteUrl(trimmed)
    return parsed ? parsed.toString() : PIGEONCLOUD_DEFAULT_API_AUDIENCE
  }
  return PIGEONCLOUD_DEFAULT_API_AUDIENCE
}

function oauthClientId(): string {
  const raw = process.env.GUEARTH_OAUTH_CLIENT_ID ?? PIGEONCLOUD_DEFAULT_CLIENT_ID
  return truncateToUtf8Bytes(raw.trim(), MAX_CLIENT_ID_BYTES) || PIGEONCLOUD_DEFAULT_CLIENT_ID
}

function configuredAccountCenterUrl(): string {
  const derived = accountCenterUrl(authIssuer())
  return normalizeExternalAccountUrl(process.env.GUEARTH_ACCOUNT_URL, derived)
}

function configuredAkarinAccountUrl(): string {
  return normalizeExternalAccountUrl(
    process.env.GUEARTH_AKARIN_ACCOUNT_URL,
    PIGEONCLOUD_DEFAULT_AKARIN_ACCOUNT_URL
  )
}

function passportIssuer(): string {
  if (process.env.GUEARTH_PASSPORT_ISSUER !== undefined) {
    return normalizeIssuer(process.env.GUEARTH_PASSPORT_ISSUER)
  }
  return LEGACY_PASSPORT_DEFAULT_ISSUER
}

function passportClientId(): string {
  if (process.env.GUEARTH_PASSPORT_CLIENT_ID !== undefined) {
    return truncateToUtf8Bytes(process.env.GUEARTH_PASSPORT_CLIENT_ID.trim(), MAX_CLIENT_ID_BYTES)
  }
  return LEGACY_PASSPORT_DEFAULT_CLIENT_ID
}

function legacyPassportDeviceListUrl(issuerHint = ''): string {
  let origin: string
  if (process.env.GUEARTH_PASSPORT_ACCOUNT_ORIGIN !== undefined) {
    origin = parseAbsoluteUrl(process.env.GUEARTH_PASSPORT_ACCOUNT_ORIGIN)?.origin ?? ''
  } else if (
    process.env.GUEARTH_PASSPORT_ISSUER === undefined &&
    (!issuerHint || issuerHint === LEGACY_PASSPORT_DEFAULT_ISSUER)
  ) {
    origin = LEGACY_PASSPORT_DEFAULT_ACCOUNT_ORIGIN
  } else {
    origin =
      parseAbsoluteUrl(issuerHint || passportIssuer())?.origin ??
      LEGACY_PASSPORT_DEFAULT_ACCOUNT_ORIGIN
  }
  const built = origin
    ? parseAbsoluteUrl(`${origin}${LEGACY_PASSPORT_DEVICE_LIST_PATH}`)
    : parseAbsoluteUrl(
        `${LEGACY_PASSPORT_DEFAULT_ACCOUNT_ORIGIN}${LEGACY_PASSPORT_DEVICE_LIST_PATH}`
      )
  return built ? built.toString() : ''
}

function extractJwtIssuer(token: string): string {
  const parts = token.split('.')
  if (parts.length !== 3 || parts.some(part => part === '')) {
    return ''
  }
  try {
    const decoded = Buffer.from(parts[1], 'base64url').toString('utf8')
    const parsed: unknown = JSON.parse(decoded)
    return isRecord(parsed) ? normalizeIssuer(parsed.iss) : ''
  } catch {
    return ''
  }
}

function confirmLegacyPassportTarget(
  refreshToken: string,
  rawAccount: unknown,
  isLegacyPassport: boolean
): LegacyPassportTarget | null {
  let tokenIssuer = normalizeIssuer(readProviderKey(LEGACY_REFRESH_TOKEN_ISSUER_SECRET_ID))
  if (!tokenIssuer && isLegacyPassport && isRecord(rawAccount)) {
    tokenIssuer = normalizeIssuer(rawAccount.issuer)
  }
  if (!tokenIssuer) {
    tokenIssuer = extractJwtIssuer(refreshToken)
  }
  if (!tokenIssuer) {
    return null
  }
  const configuredIssuer = passportIssuer()
  const clientId = passportClientId()
  if (!configuredIssuer || tokenIssuer !== configuredIssuer || !clientId) {
    return null
  }
  return { issuer: tokenIssuer, clientId }
}

function invalidateSessionGeneration(): void {
  sessionGeneration += 1
  restoreController?.abort()
  restoreController = null
}

function isSessionStale(generation: number, signal?: AbortSignal): boolean {
  return generation !== sessionGeneration || signal?.aborted === true
}

function snapshot(): AccountState {
  const activeRevocationUrl = sessionPendingRevocation
    ? configuredAccountCenterUrl()
    : (legacyPendingRevocationUrls[0] ?? '')
  const hasPendingRevocation = sessionPendingRevocation || legacyPendingRevocationUrls.length > 0
  return {
    ...signedOutAccountState(
      configuredAccountCenterUrl(),
      configuredAkarinAccountUrl(),
      statusError,
      hasPendingRevocation,
      activeRevocationUrl
    ),
    phase,
    profile: profile ? { ...profile, scopes: [...profile.scopes] } : null,
    loginExpiresAt,
    signedInAt
  }
}

export function getAccountState(): AccountState {
  return snapshot()
}

function emitState(): void {
  const state = snapshot()
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send('account:event', state)
    }
  }
}

function setPhase(next: AccountPhase, error = ''): void {
  phase = next
  statusError = error
  logger.info('account', `账户状态：${accountPhaseLabel(next)}`)
  emitState()
}

function fallbackEndpoints(issuer: string): OAuthEndpoints {
  return {
    issuer,
    authorizationEndpoint: `${issuer}/oauth2/authorize`,
    tokenEndpoint: `${issuer}/oauth2/token`,
    userinfoEndpoint: `${issuer}/oauth2/userinfo`,
    revocationEndpoint: `${issuer}/oauth2/revoke`
  }
}

function requestSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  return signal ? AbortSignal.any([signal, timeout]) : timeout
}

async function postForm(
  url: string,
  body: URLSearchParams,
  signal: AbortSignal
): Promise<Response> {
  return net.fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json'
    },
    body: body.toString(),
    signal: requestSignal(signal),
    redirect: 'error'
  })
}

async function readPayload(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return null
  }
}

async function resolveEndpoints(signal?: AbortSignal): Promise<OAuthEndpoints> {
  const issuer = authIssuer()
  const cached = endpoints
  if (cached?.issuer === issuer && Date.now() - endpointsFetchedAt < DISCOVERY_TTL_MS) {
    return cached
  }
  const candidates = discoveryUrls(issuer)
  for (const candidate of candidates) {
    try {
      const response = await net.fetch(candidate, {
        headers: { Accept: 'application/json' },
        signal: requestSignal(signal),
        redirect: 'error'
      })
      if (response.ok) {
        const discovered = parseDiscovery(await readPayload(response), issuer)
        if (discovered) {
          endpoints = discovered
          endpointsFetchedAt = Date.now()
          return discovered
        }
        logger.warn('account', `发现文档缺少必要端点：${candidate}`)
      } else {
        logger.warn('account', `发现文档请求返回 HTTP ${response.status}：${candidate}`)
      }
    } catch (error) {
      if (signal?.aborted) {
        break
      }
      logger.warn('account', `发现文档请求失败：${candidate}`, error)
    }
  }
  const fallback = fallbackEndpoints(issuer)
  endpoints = fallback
  endpointsFetchedAt = Date.now()
  return fallback
}

function readRefreshToken(expectedIssuer = authIssuer()): string {
  const value = readProviderKey(REFRESH_TOKEN_SECRET_ID)
  if (typeof value !== 'string' || value === '') {
    clearProviderKey(REFRESH_TOKEN_ISSUER_SECRET_ID)
    return ''
  }
  const normalizedExpected = normalizeIssuer(expectedIssuer)
  const storedIssuer = normalizeIssuer(readProviderKey(REFRESH_TOKEN_ISSUER_SECRET_ID))
  if (!normalizedExpected || !storedIssuer || storedIssuer !== normalizedExpected) {
    logger.warn('account', '检测到刷新令牌签发方缺失或不匹配，已清理本机凭据')
    clearProviderKey(REFRESH_TOKEN_SECRET_ID)
    clearProviderKey(REFRESH_TOKEN_ISSUER_SECRET_ID)
    return ''
  }
  return value
}

function writeRefreshToken(value: string, issuer = authIssuer()): void {
  const normalizedIssuer = normalizeIssuer(issuer)
  if (!normalizedIssuer) {
    throw new Error('无效的登录签发方')
  }
  try {
    writeProviderKey(REFRESH_TOKEN_ISSUER_SECRET_ID, normalizedIssuer)
    writeProviderKey(REFRESH_TOKEN_SECRET_ID, value)
  } catch (error) {
    clearProviderKey(REFRESH_TOKEN_SECRET_ID)
    clearProviderKey(REFRESH_TOKEN_ISSUER_SECRET_ID)
    throw error
  }
}

function forgetTokens(): void {
  accessToken = ''
  accessTokenExpiresAt = 0
  clearProviderKey(REFRESH_TOKEN_SECRET_ID)
  clearProviderKey(REFRESH_TOKEN_ISSUER_SECRET_ID)
}

function clearLegacySecrets(): void {
  try {
    clearProviderKey(LEGACY_REFRESH_TOKEN_SECRET_ID)
  } catch {
    void 0
  }
  try {
    clearProviderKey(LEGACY_REFRESH_TOKEN_ISSUER_SECRET_ID)
  } catch {
    void 0
  }
  try {
    clearProviderKey(LEGACY_INSTALLATION_SECRET_ID)
  } catch {
    void 0
  }
}

function readProfileCache(value: unknown): AccountProfile | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null
  }
  const record = value as Record<string, unknown>
  if (
    typeof record.profile !== 'object' ||
    record.profile === null ||
    Array.isArray(record.profile)
  ) {
    return null
  }
  const cached = record.profile as Record<string, unknown>
  if (typeof cached.sub !== 'string') {
    return null
  }
  const scopes = Array.isArray(cached.scopes)
    ? cached.scopes.filter((scope): scope is string => typeof scope === 'string')
    : []
  return {
    sub: cached.sub,
    username: typeof cached.username === 'string' ? cached.username : '',
    name: typeof cached.name === 'string' ? cached.name : '',
    email: typeof cached.email === 'string' ? cached.email : '',
    emailVerified: cached.emailVerified === true,
    picture: parseHttpsUrl(cached.picture),
    role: cached.role === 'admin' ? 'admin' : 'user',
    scopes
  }
}

function parsePendingRevocationUrl(value: unknown, fallback = ''): string {
  const parsed = parseAbsoluteUrl(value)
  if (parsed) {
    parsed.hash = ''
    return parsed.toString()
  }
  const fallbackParsed = parseAbsoluteUrl(fallback)
  if (fallbackParsed) {
    fallbackParsed.hash = ''
    return fallbackParsed.toString()
  }
  return ''
}

function mergePendingRevocationUrls(...candidates: readonly unknown[]): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const candidate of candidates) {
    const items = Array.isArray(candidate) ? candidate : [candidate]
    for (const item of items) {
      const normalized = parsePendingRevocationUrl(item)
      if (!normalized) {
        continue
      }
      const key = normalized.replace(/\/$/, '')
      if (seen.has(key)) {
        continue
      }
      seen.add(key)
      result.push(normalized)
    }
  }
  return result
}

function addLegacyPendingRevocationUrl(url: string): void {
  legacyPendingRevocationUrls = mergePendingRevocationUrls(legacyPendingRevocationUrls, url)
}

function readPersistedAccount(value: unknown): {
  persisted: PersistedAccount
  migrated: boolean
  isLegacyPassport: boolean
  normalized: boolean
} {
  const currentIssuer = authIssuer()
  const record =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  if (!record) {
    return {
      persisted: {
        schemaVersion: ACCOUNT_SCHEMA_VERSION,
        issuer: currentIssuer,
        profile: null,
        signedInAt: 0,
        pendingRemoteRevocation: false,
        pendingRevocationUrl: '',
        legacyPendingRevocationUrls: []
      },
      migrated: false,
      isLegacyPassport: false,
      normalized: false
    }
  }
  const storedVersion = typeof record.schemaVersion === 'number' ? record.schemaVersion : 0
  const storedIssuer = normalizeIssuer(record.issuer)
  const storedPending = record.pendingRemoteRevocation === true
  const explicitLegacyUrls = mergePendingRevocationUrls(
    record.legacyPendingRevocationUrls,
    record.legacyPendingRevocationUrl
  )
  const isLegacyPassport = storedVersion < ACCOUNT_SCHEMA_VERSION
  if (storedVersion !== ACCOUNT_SCHEMA_VERSION || storedIssuer !== currentIssuer) {
    const fallbackRevocationUrl = isLegacyPassport
      ? legacyPassportDeviceListUrl()
      : accountCenterUrl(storedIssuer)
    const migratedPendingUrl = storedPending
      ? parsePendingRevocationUrl(record.pendingRevocationUrl, fallbackRevocationUrl)
      : ''
    return {
      persisted: {
        schemaVersion: ACCOUNT_SCHEMA_VERSION,
        issuer: currentIssuer,
        profile: null,
        signedInAt: 0,
        pendingRemoteRevocation: false,
        pendingRevocationUrl: '',
        legacyPendingRevocationUrls: mergePendingRevocationUrls(
          migratedPendingUrl,
          explicitLegacyUrls
        )
      },
      migrated: true,
      isLegacyPassport,
      normalized: false
    }
  }
  const currentCenterUrl = configuredAccountCenterUrl()
  const normalizedCurrentCenter = currentCenterUrl.replace(/\/$/, '')
  const storedRevocationUrl = parsePendingRevocationUrl(record.pendingRevocationUrl)
  const normalizedStoredRevocation = storedRevocationUrl.replace(/\/$/, '')
  const storedIsExternal =
    storedPending &&
    normalizedStoredRevocation !== '' &&
    normalizedStoredRevocation !== normalizedCurrentCenter
  const hasLegacyStringField =
    typeof record.legacyPendingRevocationUrl === 'string' &&
    record.legacyPendingRevocationUrl !== ''
  const signedIn =
    typeof record.signedInAt === 'number' && Number.isFinite(record.signedInAt)
      ? record.signedInAt
      : 0
  return {
    persisted: {
      schemaVersion: ACCOUNT_SCHEMA_VERSION,
      issuer: currentIssuer,
      profile: readProfileCache(value),
      signedInAt: signedIn,
      pendingRemoteRevocation: storedPending && !storedIsExternal,
      pendingRevocationUrl: storedPending && !storedIsExternal ? currentCenterUrl : '',
      legacyPendingRevocationUrls: storedIsExternal
        ? mergePendingRevocationUrls(explicitLegacyUrls, storedRevocationUrl)
        : explicitLegacyUrls
    },
    migrated: false,
    isLegacyPassport: false,
    normalized: storedIsExternal || hasLegacyStringField
  }
}

function persistAccount(issuer = authIssuer()): Promise<void> {
  const payload: PersistedAccount = {
    schemaVersion: ACCOUNT_SCHEMA_VERSION,
    issuer,
    profile: profile ? { ...profile, scopes: [...profile.scopes] } : null,
    signedInAt,
    pendingRemoteRevocation: sessionPendingRevocation,
    pendingRevocationUrl: sessionPendingRevocation ? accountCenterUrl(issuer) : '',
    legacyPendingRevocationUrls: [...legacyPendingRevocationUrls]
  }
  return enqueueAccount(() => writeJson(accountPath, payload))
}

function statesEqual(actual: string, expected: string): boolean {
  const actualBuf = Buffer.from(actual, 'utf8')
  const expectedBuf = Buffer.from(expected, 'utf8')
  if (actualBuf.length !== expectedBuf.length || actualBuf.length === 0) {
    return false
  }
  return timingSafeEqual(actualBuf, expectedBuf)
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function renderCallbackPage(title: string, message: string, ok: boolean): string {
  const safeTitle = escapeHtml(title)
  const safeMessage = escapeHtml(message)
  const mark = ok ? '✓' : '!'
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${safeTitle}</title>
<style>
  :root { color-scheme: light dark; }
  body {
    margin: 0;
    min-height: 100vh;
    display: flex;
    align-items: center;
    justify-content: center;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    background: #fafafa;
    color: #171717;
    padding: 24px;
    box-sizing: border-box;
  }
  @media (prefers-color-scheme: dark) {
    body { background: #0a0a0a; color: #f5f5f5; }
    .card { background: #141414; border-color: #262626; }
    .desc { color: #a3a3a3; }
    .mark { background: #f5f5f5; color: #0a0a0a; }
  }
  .card {
    width: 100%;
    max-width: 400px;
    background: #ffffff;
    border: 1px solid #e5e5e5;
    border-radius: 16px;
    padding: 32px 28px;
    text-align: center;
    box-shadow: 0 8px 24px rgba(0, 0, 0, 0.04);
  }
  .mark {
    width: 44px;
    height: 44px;
    margin: 0 auto 16px;
    border-radius: 999px;
    background: #171717;
    color: #ffffff;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 20px;
    font-weight: 600;
  }
  h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; line-height: 1.4; }
  .desc { margin: 0; font-size: 14px; line-height: 1.6; color: #525252; }
</style>
</head>
<body>
  <main class="card">
    <div class="mark" aria-hidden="true">${mark}</div>
    <h1>${safeTitle}</h1>
    <p class="desc">${safeMessage}</p>
  </main>
</body>
</html>`
}

function sendCallbackPage(response: ServerResponse, status: number, pageMarkup: string): void {
  const body = Buffer.from(pageMarkup, 'utf8')
  response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Length': body.byteLength,
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'"
  })
  response.end(body)
}

function focusMainWindow(): void {
  const window = BrowserWindow.getAllWindows().find(item => !item.isDestroyed())
  if (!window) {
    return
  }
  if (window.isMinimized()) {
    window.restore()
  }
  window.show()
  window.focus()
}

function closeHttpServer(server: Server): void {
  try {
    server.close()
    if (typeof server.closeAllConnections === 'function') {
      server.closeAllConnections()
    }
  } catch {
    void 0
  }
}

async function startLoopbackCallbackServer(
  expectedState: string,
  expectedIssuer: string,
  signal: AbortSignal,
  timeoutMs = PIGEONCLOUD_LOGIN_TIMEOUT_MS
): Promise<LoopbackCallbackSession> {
  let settled = false
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let resolveCallback: ((value: { code: string }) => void) | null = null
  let rejectCallback: ((reason: Error) => void) | null = null

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const rawUrl = req.url ?? ''
    if (req.method !== 'GET') {
      sendCallbackPage(
        res,
        405,
        renderCallbackPage('请求无效', '请返回咕咕地球重新发起登录。', false)
      )
      return
    }
    let parsed: URL
    try {
      parsed = new URL(rawUrl, `http://${PIGEONCLOUD_LOOPBACK_HOST}`)
    } catch {
      sendCallbackPage(
        res,
        400,
        renderCallbackPage('请求无效', '请返回咕咕地球重新发起登录。', false)
      )
      return
    }
    if (parsed.pathname !== PIGEONCLOUD_LOOPBACK_CALLBACK_PATH) {
      res.writeHead(404, { 'Cache-Control': 'no-store' })
      res.end()
      return
    }
    const callback = parseCallbackQuery(parsed.searchParams, expectedIssuer)
    if (!statesEqual(callback.state, expectedState)) {
      sendCallbackPage(
        res,
        400,
        renderCallbackPage(
          '登录链接已过期',
          '该回调不对应当前登录请求，请返回咕咕地球重试。',
          false
        )
      )
      return
    }
    if (!callback.ok) {
      if (callback.error === 'invalid_issuer') {
        sendCallbackPage(
          res,
          400,
          renderCallbackPage('登录校验失败', '登录回调来源校验失败，请重新发起登录。', false)
        )
        settleReject(new Error(callback.description))
        return
      }
      const failure = describeOAuthFailure(
        400,
        {
          error: callback.error,
          error_description: callback.description
        },
        0
      )
      sendCallbackPage(
        res,
        400,
        renderCallbackPage('未能完成登录', '请返回咕咕地球查看详情并重试。', false)
      )
      settleReject(new Error(failure.message))
      return
    }
    sendCallbackPage(
      res,
      200,
      renderCallbackPage(
        '已收到登录回调',
        '请返回咕咕地球查看最终登录结果，此页面可稍后关闭。',
        true
      )
    )
    focusMainWindow()
    settleResolve({ code: callback.code })
  })

  const cleanup = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    signal.removeEventListener('abort', onAbort)
    if (!closed) {
      closed = true
      closeHttpServer(server)
    }
  }

  const settleResolve = (value: { code: string }): void => {
    if (settled) {
      return
    }
    settled = true
    cleanup()
    resolveCallback?.(value)
  }

  const settleReject = (reason: Error): void => {
    if (settled) {
      return
    }
    settled = true
    cleanup()
    rejectCallback?.(reason)
  }

  const onAbort = (): void => {
    settleReject(new LoginCancelledError())
  }

  const callbackPromise = new Promise<{ code: string }>((resolve, reject) => {
    resolveCallback = resolve
    rejectCallback = reject
  })
  callbackPromise.catch(() => {})

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.removeListener('listening', onListening)
      reject(error)
    }
    const onListening = (): void => {
      server.removeListener('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(0, PIGEONCLOUD_LOOPBACK_HOST)
  })

  const address = server.address()
  if (!address || typeof address === 'string') {
    cleanup()
    throw new Error('无法启动本地登录回调服务')
  }

  if (signal.aborted) {
    cleanup()
    throw new LoginCancelledError()
  }

  signal.addEventListener('abort', onAbort, { once: true })
  const expiresAt = Date.now() + timeoutMs
  timer = setTimeout(() => {
    settleReject(new Error('登录确认已超时，请重新发起登录'))
  }, timeoutMs)

  return {
    redirectUri: `http://${PIGEONCLOUD_LOOPBACK_HOST}:${address.port}${PIGEONCLOUD_LOOPBACK_CALLBACK_PATH}`,
    expiresAt,
    waitForCallback: () => callbackPromise,
    close: () => {
      if (settled) {
        cleanup()
      } else {
        settleReject(new LoginCancelledError())
      }
    }
  }
}

async function fetchUserInfo(token: string, signal?: AbortSignal): Promise<AccountProfile> {
  const active = await resolveEndpoints(signal)
  const response = await net.fetch(active.userinfoEndpoint, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
    signal: requestSignal(signal),
    redirect: 'error'
  })
  const payload = await readPayload(response)
  if (!response.ok) {
    const failure = describeOAuthFailure(
      response.status,
      payload,
      retryAfterSeconds(response.headers.get('retry-after'))
    )
    throw Object.assign(new Error(failure.message), {
      invalidatesSession: failure.invalidatesSession || response.status === 401
    })
  }
  const info = parseUserInfo(payload)
  if (!info) {
    throw new Error('鸽云返回的账户信息无效')
  }
  return {
    sub: info.sub,
    username: info.username,
    name: info.name,
    email: info.email,
    emailVerified: info.emailVerified,
    picture: info.picture,
    role: info.role,
    scopes: scopeParameter(PIGEONCLOUD_SCOPES).split(' ').filter(Boolean)
  }
}

async function requestToken(
  body: URLSearchParams,
  signal: AbortSignal
): Promise<OAuthTokenResponse> {
  const active = await resolveEndpoints(signal)
  const response = await postForm(active.tokenEndpoint, body, signal)
  const payload = await readPayload(response)
  if (!response.ok) {
    const failure = describeOAuthFailure(
      response.status,
      payload,
      retryAfterSeconds(response.headers.get('retry-after'))
    )
    throw Object.assign(new Error(failure.message), {
      terminal: failure.terminal,
      retryable: failure.retryable,
      retryAfterSeconds: failure.retryAfterSeconds,
      invalidatesSession: failure.invalidatesSession
    })
  }
  const tokens = parseTokenResponse(payload)
  if (!tokens) {
    throw new Error('登录服务返回的数据无效，请重新发起登录')
  }
  return tokens
}

function defaultScopes(): string[] {
  return scopeParameter(PIGEONCLOUD_SCOPES).split(' ').filter(Boolean)
}

function degradedProfile(scopes = defaultScopes()): AccountProfile {
  return {
    sub: '',
    username: '',
    name: '',
    email: '',
    emailVerified: false,
    picture: '',
    role: 'user',
    scopes
  }
}

async function adoptTokens(tokens: OAuthTokenResponse, issuer: string): Promise<AccountProfile> {
  if (!tokens.refreshToken) {
    throw new Error('登录服务未返回刷新令牌，请重新发起登录')
  }
  invalidateSessionGeneration()
  writeRefreshToken(tokens.refreshToken, issuer)
  accessToken = tokens.accessToken
  accessTokenExpiresAt = Date.now() + tokens.expiresIn * 1000
  const scopes = tokens.scope ? tokens.scope.split(/\s+/).filter(Boolean) : defaultScopes()
  let nextProfile: AccountProfile
  try {
    nextProfile = await fetchUserInfo(accessToken)
    nextProfile = { ...nextProfile, scopes }
  } catch (error) {
    logger.warn('account', '令牌已签发但获取账户信息失败', error)
    nextProfile = degradedProfile(scopes)
  }
  profile = nextProfile
  signedInAt = Date.now()
  sessionPendingRevocation = false
  await persistAccount(issuer)
  return nextProfile
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted
}

function waitForMigration(signal?: AbortSignal): Promise<void> {
  const pending = migrationTask
  if (!pending) {
    return Promise.resolve()
  }
  if (!signal) {
    return pending.catch(() => {})
  }
  if (signal.aborted) {
    return Promise.reject(new LoginCancelledError())
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      reject(new LoginCancelledError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    void pending
      .catch(() => {})
      .finally(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      })
  })
}

async function startLogin(): Promise<AccountState> {
  if (loginController) {
    throw new Error('已有登录流程正在进行')
  }
  if (phase === 'signed-in') {
    throw new Error('当前已登录，请先退出登录')
  }
  const controller = new AbortController()
  loginController = controller
  loginExpiresAt = 0
  activeAuthorizationUrl = ''
  let adopted = false
  let adoptedRefreshToken = ''
  let loginIssuer = authIssuer()
  let callbackSession: LoopbackCallbackSession | null = null
  try {
    setPhase('preparing')
    await waitForMigration(controller.signal)
    if (isAborted(controller.signal)) {
      throw new LoginCancelledError()
    }
    if (readRefreshToken()) {
      await restoreSession(true)
      if (snapshot().phase === 'signed-in') {
        return snapshot()
      }
      if (isAborted(controller.signal)) {
        throw new LoginCancelledError()
      }
      setPhase('preparing')
    }
    const issuer = authIssuer()
    loginIssuer = issuer
    const codeVerifier = encodeBase64Url(randomBytes(32))
    const codeChallenge = encodeBase64Url(createHash('sha256').update(codeVerifier).digest())
    const state = encodeBase64Url(randomBytes(32))
    const [active, callback] = await Promise.all([
      resolveEndpoints(controller.signal),
      startLoopbackCallbackServer(state, issuer, controller.signal, PIGEONCLOUD_LOGIN_TIMEOUT_MS)
    ])
    callbackSession = callback
    activeCallbackClose = callback.close
    if (controller.signal.aborted) {
      throw new LoginCancelledError()
    }
    const resource = apiAudience()
    const authorizationUrl = buildAuthorizationUrl({
      authorizationEndpoint: active.authorizationEndpoint,
      clientId: oauthClientId(),
      redirectUri: callback.redirectUri,
      scope: scopeParameter(PIGEONCLOUD_SCOPES),
      state,
      codeChallenge,
      resource: resource || undefined
    })
    activeAuthorizationUrl = authorizationUrl
    loginExpiresAt = callback.expiresAt
    setPhase('awaiting-browser')
    void shell.openExternal(authorizationUrl).catch(() => {})
    const { code } = await callback.waitForCallback()
    activeAuthorizationUrl = ''
    loginExpiresAt = 0
    if (controller.signal.aborted) {
      throw new LoginCancelledError()
    }
    setPhase('exchanging')
    const tokenBody = new URLSearchParams({
      grant_type: PIGEONCLOUD_AUTH_CODE_GRANT_TYPE,
      client_id: oauthClientId(),
      code,
      code_verifier: codeVerifier,
      redirect_uri: callback.redirectUri
    })
    if (resource) {
      tokenBody.set('resource', resource)
    }
    const tokens = await requestToken(tokenBody, controller.signal)
    if (controller.signal.aborted) {
      throw new LoginCancelledError()
    }
    await adoptTokens(tokens, issuer)
    adoptedRefreshToken = tokens.refreshToken
    adopted = true
    if (controller.signal.aborted) {
      throw new LoginCancelledError()
    }
    setPhase('signed-in')
    return snapshot()
  } catch (error) {
    activeAuthorizationUrl = ''
    loginExpiresAt = 0
    if (error instanceof LoginCancelledError || controller.signal.aborted) {
      if (adopted) {
        await discardAdoptedSession(adoptedRefreshToken, loginIssuer)
      } else {
        setPhase('signed-out')
      }
      return snapshot()
    }
    const message = error instanceof Error ? error.message : '登录失败，请稍后再试'
    logger.error('account', 'Akarin ID 登录失败', message)
    setPhase('signed-out', message)
    return snapshot()
  } finally {
    callbackSession?.close()
    activeCallbackClose = null
    activeAuthorizationUrl = ''
    loginExpiresAt = 0
    loginController = null
  }
}

function cancelLogin(): void {
  activeCallbackClose?.()
  loginController?.abort()
}

function beginLogin(): Promise<AccountState> {
  if (loginTask) {
    return Promise.reject(new Error('已有登录流程正在进行'))
  }
  const task = startLogin()
  loginTask = task
  void task.then(
    () => {
      if (loginTask === task) {
        loginTask = null
      }
    },
    () => {
      if (loginTask === task) {
        loginTask = null
      }
    }
  )
  return task
}

async function refreshAccessToken(signal?: AbortSignal): Promise<string> {
  await waitForMigration(signal)
  if (accessToken && Date.now() < accessTokenExpiresAt - ACCESS_TOKEN_MARGIN_MS) {
    return accessToken
  }
  if (refreshInFlight) {
    return refreshInFlight
  }
  const generation = sessionGeneration
  const issuer = authIssuer()
  const refreshToken = readRefreshToken(issuer)
  if (!refreshToken) {
    throw new Error('登录状态已失效，请重新登录')
  }
  const controller = new AbortController()
  const onAbort = (): void => {
    controller.abort(signal?.reason)
  }
  if (signal?.aborted) {
    controller.abort(signal.reason)
  } else {
    signal?.addEventListener('abort', onAbort, { once: true })
  }
  const timer = setTimeout(() => {
    controller.abort()
  }, REQUEST_TIMEOUT_MS)
  const task = (async () => {
    try {
      const body = new URLSearchParams()
      body.set('grant_type', PIGEONCLOUD_REFRESH_GRANT_TYPE)
      body.set('client_id', oauthClientId())
      body.set('refresh_token', refreshToken)
      const resource = apiAudience()
      if (resource) {
        body.set('resource', resource)
      }
      const tokens = await requestToken(body, controller.signal)
      if (isSessionStale(generation, controller.signal)) {
        throw new Error('登录状态已变更')
      }
      accessToken = tokens.accessToken
      accessTokenExpiresAt = Date.now() + tokens.expiresIn * 1000
      if (tokens.refreshToken) {
        writeRefreshToken(tokens.refreshToken, issuer)
      }
      return accessToken
    } finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    }
  })()
  refreshInFlight = task
  try {
    return await task
  } catch (error) {
    const failure = error as Error & { invalidatesSession?: boolean }
    if (failure.invalidatesSession && !isSessionStale(generation)) {
      await endSessionLocally('登录状态已失效，请重新登录')
    }
    throw error
  } finally {
    if (refreshInFlight === task) {
      refreshInFlight = null
    }
  }
}

export function getAccountAccessToken(): Promise<string> {
  return refreshAccessToken()
}

async function endSessionLocally(error: string, pendingRevocation = false): Promise<void> {
  invalidateSessionGeneration()
  cancelLogin()
  forgetTokens()
  profile = null
  signedInAt = 0
  loginExpiresAt = 0
  activeAuthorizationUrl = ''
  sessionPendingRevocation = pendingRevocation
  await persistAccount()
  setPhase('signed-out', error)
}

async function discardAdoptedSession(refreshTokenToRevoke: string, _issuer: string): Promise<void> {
  let revokedRemotely = true
  if (refreshTokenToRevoke) {
    revokedRemotely = await revokeRemote(
      refreshTokenToRevoke,
      AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    )
  }
  await endSessionLocally('', refreshTokenToRevoke !== '' && !revokedRemotely)
}

async function resolveLegacyRevocationEndpoint(issuer: string): Promise<string> {
  try {
    const response = await net.fetch(`${issuer}/.well-known/openid-configuration`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(LEGACY_REVOKE_TIMEOUT_MS),
      redirect: 'error'
    })
    if (response.ok) {
      const payload = await readPayload(response)
      if (isRecord(payload) && normalizeIssuer(payload.issuer) === issuer) {
        const revocationUrl = parseAbsoluteUrl(payload.revocation_endpoint)
        const issuerUrl = parseAbsoluteUrl(issuer)
        if (revocationUrl && issuerUrl && revocationUrl.origin === issuerUrl.origin) {
          return revocationUrl.toString()
        }
      }
    }
  } catch (error) {
    logger.warn('account', '旧版通行证 discovery 请求失败，已回退到确认签发方的撤销端点', error)
  }
  return `${issuer}/oauth2/revoke`
}

async function revokeLegacyPassportToken(
  refreshToken: string,
  target: LegacyPassportTarget
): Promise<boolean> {
  try {
    const endpoint = await resolveLegacyRevocationEndpoint(target.issuer)
    const body = new URLSearchParams()
    body.set('client_id', target.clientId)
    body.set('token', refreshToken)
    body.set('token_type_hint', 'refresh_token')
    const response = await net.fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json'
      },
      body: body.toString(),
      signal: AbortSignal.timeout(LEGACY_REVOKE_TIMEOUT_MS),
      redirect: 'error'
    })
    if (response.ok) {
      return true
    }
    logger.warn('account', `旧版通行证撤销请求返回 HTTP ${response.status}`)
    return false
  } catch (error) {
    logger.warn('account', '旧版通行证撤销请求失败', error)
    return false
  }
}

async function revokeRemote(refreshToken: string, signal: AbortSignal): Promise<boolean> {
  try {
    const active = await resolveEndpoints(signal)
    const body = new URLSearchParams()
    body.set('client_id', oauthClientId())
    body.set('token', refreshToken)
    body.set('token_type_hint', 'refresh_token')
    const response = await postForm(active.revocationEndpoint, body, signal)
    if (response.ok) {
      return true
    }
    logger.warn('account', `鸽云令牌撤销请求返回 HTTP ${response.status}`)
    return false
  } catch (error) {
    logger.warn('account', '鸽云令牌撤销请求失败', error)
    return false
  }
}

async function signOut(): Promise<AccountState> {
  if (phase === 'signing-out') {
    return snapshot()
  }
  cancelLogin()
  await loginTask?.catch(() => {})
  await waitForMigration()
  invalidateSessionGeneration()
  const refreshToken = readRefreshToken()
  setPhase('signing-out')
  let revokedRemotely = true
  if (refreshToken) {
    revokedRemotely = await revokeRemote(refreshToken, AbortSignal.timeout(REQUEST_TIMEOUT_MS))
  }
  forgetTokens()
  profile = null
  signedInAt = 0
  loginExpiresAt = 0
  activeAuthorizationUrl = ''
  sessionPendingRevocation = refreshToken !== '' && !revokedRemotely
  await persistAccount()
  if (sessionPendingRevocation) {
    setPhase('signed-out', '本机已退出登录，但鸽云端授权未能撤销，请前往控制台手动撤销此应用')
  } else {
    setPhase('signed-out')
  }
  return snapshot()
}

async function restoreSession(allowDuringLogin = false): Promise<void> {
  if (restoring || (!allowDuringLogin && loginController)) {
    return
  }
  const refreshToken = readRefreshToken()
  if (!refreshToken) {
    if (profile || signedInAt) {
      profile = null
      signedInAt = 0
      await persistAccount()
      emitState()
    }
    return
  }
  const generation = sessionGeneration
  const controller = new AbortController()
  restoreController = controller
  restoring = true
  setPhase('restoring')
  try {
    await refreshAccessToken(controller.signal)
    if (isSessionStale(generation, controller.signal)) {
      return
    }
    try {
      const info = await fetchUserInfo(accessToken, controller.signal)
      if (isSessionStale(generation, controller.signal)) {
        return
      }
      profile = { ...info, scopes: profile?.scopes?.length ? profile.scopes : info.scopes }
    } catch (error) {
      if (isSessionStale(generation, controller.signal)) {
        return
      }
      if ((error as Error & { invalidatesSession?: boolean }).invalidatesSession) {
        await endSessionLocally(
          error instanceof Error ? error.message : '登录状态已失效，请重新登录'
        )
        return
      }
      profile ??= degradedProfile()
      logger.warn('account', '恢复登录状态时获取账户信息失败，已使用本机缓存或降级账户状态', error)
    }
    if (isSessionStale(generation, controller.signal)) {
      return
    }
    signedInAt ||= Date.now()
    sessionPendingRevocation = false
    await persistAccount()
    if (isSessionStale(generation, controller.signal)) {
      return
    }
    setPhase('signed-in')
  } catch (error) {
    if (isSessionStale(generation, controller.signal)) {
      return
    }
    const message = error instanceof Error ? error.message : '恢复登录状态失败'
    if (phase === 'signed-out') {
      logger.warn('account', '恢复登录状态失败，令牌已失效并清理', message)
    } else {
      logger.warn('account', '恢复登录状态失败，已保留本机令牌以便重试', message)
      setPhase('signed-out', '暂时无法验证登录状态，请检查网络后重试')
    }
  } finally {
    if (restoreController === controller) {
      restoreController = null
    }
    restoring = false
  }
}

async function dismissRevocationWarning(): Promise<AccountState> {
  await waitForMigration()
  if (sessionPendingRevocation) {
    sessionPendingRevocation = false
    if (phase === 'signed-out') {
      statusError = ''
    }
  } else if (legacyPendingRevocationUrls.length === 0) {
    return snapshot()
  } else {
    legacyPendingRevocationUrls = legacyPendingRevocationUrls.slice(1)
  }
  await persistAccount()
  emitState()
  return snapshot()
}

async function openLoginPage(): Promise<void> {
  const url = activeAuthorizationUrl
  if (!url || !parseAbsoluteUrl(url)) {
    throw new Error('当前没有可打开的登录页')
  }
  await shell.openExternal(url)
}

async function copyLoginUrl(): Promise<void> {
  const url = activeAuthorizationUrl
  if (!url || !parseAbsoluteUrl(url)) {
    throw new Error('当前没有可复制的登录链接')
  }
  await clipboard.writeText(url)
}

async function openAccountCenter(): Promise<void> {
  const url = configuredAccountCenterUrl()
  if (!url) {
    throw new Error('鸽云控制台地址不可用')
  }
  await shell.openExternal(url)
}

async function openRevocationPage(): Promise<void> {
  const rawTarget = sessionPendingRevocation
    ? configuredAccountCenterUrl()
    : (legacyPendingRevocationUrls[0] ?? '')
  const target = parsePendingRevocationUrl(rawTarget, configuredAccountCenterUrl())
  if (!target) {
    throw new Error('授权撤销页面地址不可用')
  }
  await shell.openExternal(target)
}

async function openAkarinAccount(): Promise<void> {
  const url = configuredAkarinAccountUrl()
  if (!url) {
    throw new Error('Akarin ID 地址不可用')
  }
  await shell.openExternal(url)
}

export function shutdownAccount(): void {
  cancelLogin()
}

async function runLoadAndMigrateAccountState(): Promise<void> {
  let rawAccount: unknown = null
  let readFailed = false
  try {
    rawAccount = await readJson(accountPath)
  } catch {
    readFailed = true
  }
  const legacyToken = readProviderKey(LEGACY_REFRESH_TOKEN_SECRET_ID)
  const hasLegacyToken = typeof legacyToken === 'string' && legacyToken !== ''
  const { persisted, migrated, isLegacyPassport, normalized } = readPersistedAccount(rawAccount)
  profile = persisted.profile
  signedInAt = persisted.signedInAt
  sessionPendingRevocation = persisted.pendingRemoteRevocation
  legacyPendingRevocationUrls = [...persisted.legacyPendingRevocationUrls]

  let legacyNeedsReminder = false
  let legacyReminderUrl = ''
  if (hasLegacyToken) {
    const target = confirmLegacyPassportTarget(legacyToken, rawAccount, isLegacyPassport)
    if (target) {
      const revoked = await revokeLegacyPassportToken(legacyToken, target)
      legacyNeedsReminder = !revoked
      if (legacyNeedsReminder) {
        legacyReminderUrl = legacyPassportDeviceListUrl(target.issuer)
      }
    } else {
      logger.warn('account', '无法确认旧版通行证令牌签发方，已跳过远端撤销并保留手动撤销提醒')
      legacyNeedsReminder = true
      legacyReminderUrl = legacyPassportDeviceListUrl()
    }
  }
  clearLegacySecrets()

  if (legacyNeedsReminder) {
    addLegacyPendingRevocationUrl(legacyReminderUrl)
  }

  if (migrated) {
    forgetTokens()
    await persistAccount()
    logger.info(
      'account',
      isLegacyPassport
        ? '检测到旧版通行证账号存储，已清理并切换至鸽云 OAuth 2.1'
        : '检测到签发方变更，已清理旧账号状态'
    )
    if (sessionPendingRevocation || legacyPendingRevocationUrls.length > 0) {
      emitState()
    }
    return
  }

  if (legacyNeedsReminder || normalized) {
    await persistAccount()
    emitState()
    return
  }

  if (readFailed) {
    profile = null
  } else if (profile || legacyPendingRevocationUrls.length > 0) {
    emitState()
  }
}

function loadAndMigrateAccountState(): Promise<void> {
  if (migrationTask) {
    return migrationTask
  }
  const task = runLoadAndMigrateAccountState().finally(() => {
    if (migrationTask === task) {
      migrationTask = null
    }
  })
  migrationTask = task
  return task
}

export function initAccount(): void {
  accountPath = join(app.getPath('userData'), 'account.json')
  ipcMain.handle('account:get-state', (): AccountState => snapshot())
  ipcMain.handle('account:login', (): Promise<AccountState> => beginLogin())
  ipcMain.handle('account:cancel-login', async (): Promise<AccountState> => {
    cancelLogin()
    await loginTask?.catch(() => {})
    return snapshot()
  })
  ipcMain.handle('account:sign-out', (): Promise<AccountState> => signOut())
  ipcMain.handle('account:dismiss-revocation-warning', (): Promise<AccountState> =>
    dismissRevocationWarning()
  )
  ipcMain.handle('account:open-login-page', (): Promise<void> => openLoginPage())
  ipcMain.handle('account:copy-login-url', (): Promise<void> => copyLoginUrl())
  ipcMain.handle('account:open-account-center', (): Promise<void> => openAccountCenter())
  ipcMain.handle('account:open-revocation-page', (): Promise<void> => openRevocationPage())
  ipcMain.handle('account:open-akarin-account', (): Promise<void> => openAkarinAccount())

  void (async () => {
    await loadAndMigrateAccountState()
    await restoreSession()
  })()
}
