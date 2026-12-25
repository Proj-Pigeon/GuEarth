export type AccountRole = 'user' | 'admin'

export const PIGEONCLOUD_DEFAULT_ISSUER = 'https://cloud.project-pigeon.com/api/auth'
export const PIGEONCLOUD_DEFAULT_API_AUDIENCE = 'https://openapi.project-pigeon.com/v1'
export const PIGEONCLOUD_DEFAULT_AKARIN_ACCOUNT_URL = 'https://account.akarin.us'
export const PIGEONCLOUD_DEFAULT_CLIENT_ID = 'guearth-desktop'
export const PIGEONCLOUD_SCOPES: readonly string[] = [
  'openid',
  'profile',
  'email',
  'offline_access',
  'api.access'
]
export const PIGEONCLOUD_AUTH_CODE_GRANT_TYPE = 'authorization_code'
export const PIGEONCLOUD_REFRESH_GRANT_TYPE = 'refresh_token'
export const PIGEONCLOUD_OIDC_DISCOVERY_PATH = '/.well-known/openid-configuration'
export const PIGEONCLOUD_OAUTH_DISCOVERY_PATH = '/.well-known/oauth-authorization-server'
export const PIGEONCLOUD_LOOPBACK_HOST = '127.0.0.1'
export const PIGEONCLOUD_LOOPBACK_CALLBACK_PATH = '/callback'
export const PIGEONCLOUD_ACCOUNT_CENTER_PATH = '/account'
export const PIGEONCLOUD_LOGIN_TIMEOUT_MS = 300_000
export const PIGEONCLOUD_DEFAULT_ACCESS_TOKEN_TTL_SECONDS = 900

export const MAX_CLIENT_ID_BYTES = 128
export const MAX_SECRET_BYTES = 4096
export const MAX_RETRY_AFTER_SECONDS = 600
export const MAX_CODE_BYTES = 2048
export const MAX_STATE_BYTES = 512
export const MAX_URL_BYTES = 2048

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function utf8ByteLength(value: string): number {
  let length = 0
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0
    if (code < 0x80) {
      length += 1
    } else if (code < 0x8_00) {
      length += 2
    } else if (code < 0x1_00_00) {
      length += 3
    } else {
      length += 4
    }
  }
  return length
}

export function encodeBase64Url(bytes: Uint8Array): string {
  let output = ''
  let accumulator = 0
  let bits = 0
  for (const byte of bytes) {
    accumulator = (accumulator << 8) | byte
    bits += 8
    while (bits >= 6) {
      bits -= 6
      output += BASE64URL_ALPHABET[(accumulator >>> bits) & 0x3f]
    }
  }
  if (bits > 0) {
    output += BASE64URL_ALPHABET[(accumulator << (6 - bits)) & 0x3f]
  }
  return output
}

export function truncateToUtf8Bytes(value: string, maxBytes: number): string {
  if (utf8ByteLength(value) <= maxBytes) {
    return value
  }
  let output = ''
  for (const character of value) {
    const candidate = output + character
    if (utf8ByteLength(candidate) > maxBytes) {
      break
    }
    output = candidate
  }
  return output
}

export function scopeParameter(scopes: readonly string[]): string {
  return [...new Set(scopes.filter(scope => /^[A-Za-z0-9:._-]{1,80}$/.test(scope)))].join(' ')
}

function isLocalHostname(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    hostname === '::1'
  )
}

export function parseAbsoluteUrl(value: unknown): URL | null {
  if (typeof value !== 'string' || value.trim() === '') {
    return null
  }
  let url: URL
  try {
    url = new URL(value.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocalHostname(url.hostname))) {
    return null
  }
  return url
}

export function parseHttpsUrl(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') {
    return ''
  }
  const trimmed = value.trim()
  if (utf8ByteLength(trimmed) > MAX_URL_BYTES) {
    return ''
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return ''
  }
  if (url.protocol !== 'https:') {
    return ''
  }
  return url.toString()
}

export function normalizeIssuer(value: unknown): string {
  const url = parseAbsoluteUrl(value)
  if (!url) {
    return ''
  }
  url.pathname = url.pathname === '/' ? '' : url.pathname.replace(/\/+$/, '')
  url.search = ''
  url.hash = ''
  return url.toString().replace(/\/$/, '')
}

export function discoveryUrls(issuer: string): string[] {
  const normalized = normalizeIssuer(issuer)
  const parsed = parseAbsoluteUrl(normalized)
  if (!normalized || !parsed) {
    return []
  }
  const pathSuffix = parsed.pathname === '/' ? '' : parsed.pathname.replace(/\/+$/, '')
  const oidcUrl = `${normalized}${PIGEONCLOUD_OIDC_DISCOVERY_PATH}`
  const rfc8414Url = `${parsed.origin}${PIGEONCLOUD_OAUTH_DISCOVERY_PATH}${pathSuffix}`
  return oidcUrl === rfc8414Url ? [oidcUrl] : [oidcUrl, rfc8414Url]
}

export function accountCenterUrl(issuer: string): string {
  const parsed = parseAbsoluteUrl(issuer)
  if (!parsed) {
    return ''
  }
  parsed.pathname = PIGEONCLOUD_ACCOUNT_CENTER_PATH
  parsed.search = ''
  parsed.hash = ''
  return parsed.toString()
}

export function normalizeExternalAccountUrl(value: unknown, fallback: string): string {
  const parsed = parseAbsoluteUrl(value)
  if (!parsed) {
    const fallbackUrl = parseAbsoluteUrl(fallback)
    return fallbackUrl ? fallbackUrl.toString().replace(/\/$/, '') : ''
  }
  parsed.hash = ''
  return parsed.toString().replace(/\/$/, '')
}

export function retryAfterSeconds(headerValue: string | null): number {
  if (typeof headerValue !== 'string') {
    return 0
  }
  const seconds = Number.parseInt(headerValue.trim(), 10)
  if (!Number.isFinite(seconds) || seconds < 0) {
    return 0
  }
  return Math.min(MAX_RETRY_AFTER_SECONDS, seconds)
}

export interface OAuthEndpoints {
  issuer: string
  authorizationEndpoint: string
  tokenEndpoint: string
  userinfoEndpoint: string
  revocationEndpoint: string
}

function endpointUnderIssuer(
  payload: Record<string, unknown>,
  key: string,
  issuerUrl: URL
): string {
  const url = parseAbsoluteUrl(payload[key])
  if (!url) {
    return ''
  }
  if (url.origin !== issuerUrl.origin) {
    return ''
  }
  return url.toString()
}

export function parseDiscovery(payload: unknown, expectedIssuer?: string): OAuthEndpoints | null {
  if (!isRecord(payload)) {
    return null
  }
  const issuer = normalizeIssuer(payload.issuer)
  if (!issuer) {
    return null
  }
  if (expectedIssuer !== undefined && normalizeIssuer(expectedIssuer) !== issuer) {
    return null
  }
  const issuerUrl = parseAbsoluteUrl(issuer)
  if (!issuerUrl) {
    return null
  }
  const authorizationEndpoint = endpointUnderIssuer(payload, 'authorization_endpoint', issuerUrl)
  const tokenEndpoint = endpointUnderIssuer(payload, 'token_endpoint', issuerUrl)
  const userinfoEndpoint = endpointUnderIssuer(payload, 'userinfo_endpoint', issuerUrl)
  const revocationEndpoint = endpointUnderIssuer(payload, 'revocation_endpoint', issuerUrl)
  if (!authorizationEndpoint || !tokenEndpoint || !userinfoEndpoint || !revocationEndpoint) {
    return null
  }
  return {
    issuer,
    authorizationEndpoint,
    tokenEndpoint,
    userinfoEndpoint,
    revocationEndpoint
  }
}

export interface AuthorizationUrlParams {
  authorizationEndpoint: string
  clientId: string
  redirectUri: string
  scope: string
  state: string
  codeChallenge: string
  resource?: string
}

export function buildAuthorizationUrl(params: AuthorizationUrlParams): string {
  const url = new URL(params.authorizationEndpoint)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('client_id', params.clientId)
  url.searchParams.set('redirect_uri', params.redirectUri)
  url.searchParams.set('scope', params.scope)
  url.searchParams.set('state', params.state)
  url.searchParams.set('code_challenge', params.codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  if (params.resource && params.resource.trim() !== '') {
    url.searchParams.set('resource', params.resource.trim())
  }
  return url.toString()
}

export type OAuthCallbackResult =
  | { ok: true; code: string; state: string }
  | { ok: false; error: string; description: string; state: string }

function boundedString(value: unknown, maxBytes: number): string {
  if (typeof value !== 'string') {
    return ''
  }
  const trimmed = value.trim()
  if (trimmed === '' || utf8ByteLength(trimmed) > maxBytes) {
    return ''
  }
  return trimmed
}

function positiveNumber(value: unknown, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return fallback
  }
  return Math.min(max, value)
}

export function parseCallbackQuery(
  searchParams: URLSearchParams,
  expectedIssuer: string
): OAuthCallbackResult {
  const state = boundedString(searchParams.get('state'), MAX_STATE_BYTES)
  const rawIssuer = searchParams.get('iss')
  if (rawIssuer !== null && rawIssuer.trim() !== '') {
    const normalizedActual = normalizeIssuer(rawIssuer)
    const normalizedExpected = normalizeIssuer(expectedIssuer)
    if (!normalizedActual || !normalizedExpected || normalizedActual !== normalizedExpected) {
      return {
        ok: false,
        error: 'invalid_issuer',
        description: '登录回调来源校验失败，请重新登录',
        state
      }
    }
  }
  const oauthError = boundedString(searchParams.get('error'), 128)
  if (oauthError) {
    return {
      ok: false,
      error: oauthError,
      description: boundedString(searchParams.get('error_description'), 512),
      state
    }
  }
  const code = boundedString(searchParams.get('code'), MAX_CODE_BYTES)
  if (!code || !state) {
    return {
      ok: false,
      error: 'invalid_request',
      description: '登录回调缺少必要参数，请重新登录',
      state
    }
  }
  return { ok: true, code, state }
}

export interface OAuthTokenResponse {
  accessToken: string
  refreshToken: string
  tokenType: string
  expiresIn: number
  scope: string
}

export function parseTokenResponse(payload: unknown): OAuthTokenResponse | null {
  if (!isRecord(payload)) {
    return null
  }
  const accessToken = boundedString(payload.access_token, MAX_SECRET_BYTES)
  if (!accessToken) {
    return null
  }
  let refreshToken = ''
  if (payload.refresh_token !== undefined && payload.refresh_token !== null) {
    if (typeof payload.refresh_token !== 'string') {
      return null
    }
    const trimmedRefresh = payload.refresh_token.trim()
    if (trimmedRefresh !== '') {
      if (utf8ByteLength(trimmedRefresh) > MAX_SECRET_BYTES) {
        return null
      }
      refreshToken = trimmedRefresh
    }
  }
  const tokenType =
    typeof payload.token_type === 'string' ? payload.token_type.trim().toLowerCase() : ''
  if (tokenType !== '' && tokenType !== 'bearer') {
    return null
  }
  return {
    accessToken,
    refreshToken,
    tokenType: tokenType === '' ? 'bearer' : tokenType,
    expiresIn: positiveNumber(
      payload.expires_in,
      PIGEONCLOUD_DEFAULT_ACCESS_TOKEN_TTL_SECONDS,
      86_400
    ),
    scope: typeof payload.scope === 'string' ? payload.scope.trim().slice(0, 2048) : ''
  }
}

export interface OAuthUserInfo {
  sub: string
  username: string
  name: string
  email: string
  emailVerified: boolean
  picture: string
  role: AccountRole
}

export function parseUserInfo(payload: unknown): OAuthUserInfo | null {
  if (!isRecord(payload)) {
    return null
  }
  const sub = boundedString(payload.sub, 256)
  if (!sub) {
    return null
  }
  return {
    sub,
    username: boundedString(payload.preferred_username, 256),
    name: boundedString(payload.name, 256),
    email: boundedString(payload.email, 320),
    emailVerified: payload.email_verified === true,
    picture: parseHttpsUrl(payload.picture),
    role: payload.role === 'admin' ? 'admin' : 'user'
  }
}

export interface AuthorizationFailure {
  message: string
  terminal: boolean
  retryable: boolean
  retryAfterSeconds: number
  invalidatesSession: boolean
}

export function parseOAuthError(payload: unknown): { error: string; description: string } | null {
  if (!isRecord(payload)) {
    return null
  }
  const error = typeof payload.error === 'string' ? payload.error.trim() : ''
  if (!error) {
    return null
  }
  return {
    error,
    description: typeof payload.error_description === 'string' ? payload.error_description : ''
  }
}

export function parseErrorEnvelope(payload: unknown): { code: string; message: string } | null {
  if (!isRecord(payload) || !isRecord(payload.error)) {
    return null
  }
  const code = typeof payload.error.code === 'string' ? payload.error.code.trim() : ''
  if (!code) {
    return null
  }
  return { code, message: typeof payload.error.message === 'string' ? payload.error.message : '' }
}

const OAUTH_ERROR_MESSAGES: Record<string, string> = {
  access_denied: '已取消 Akarin ID 登录授权',
  invalid_grant: '登录授权已失效，请重新使用 Akarin ID 登录',
  invalid_client: '当前客户端配置无效，请联系管理员或更新应用',
  unauthorized_client: '当前应用暂时无法登录，请更新后重试',
  invalid_request: '登录请求无效，请重新发起登录',
  invalid_target: '请求的鸽云服务资源不可用',
  unsupported_grant_type: '登录服务暂时不可用，请更新应用后重试',
  invalid_scope: '登录权限异常，请重新发起登录',
  invalid_issuer: '登录回调来源校验失败，请重新发起登录',
  temporarily_unavailable: '鸽云登录服务暂时不可用，请稍后再试',
  server_error: '鸽云登录服务出现故障，请稍后再试'
}

const TERMINAL_OAUTH_ERRORS = new Set([
  'access_denied',
  'invalid_grant',
  'invalid_client',
  'unauthorized_client',
  'invalid_request',
  'invalid_target',
  'unsupported_grant_type',
  'invalid_scope',
  'invalid_issuer'
])

const SESSION_INVALIDATING_ERRORS = new Set([
  'invalid_grant',
  'invalid_client',
  'unauthorized_client',
  'unsupported_grant_type',
  'account_banned'
])

const ENVELOPE_MESSAGES: Record<string, string> = {
  rate_limited: '操作过于频繁，请稍后再试',
  dependency_unavailable: '鸽云登录服务暂时不可用，请稍后再试',
  internal_error: '鸽云登录服务出现故障，请稍后再试',
  validation_failed: '登录请求无效，请重新发起登录',
  account_banned: '该鸽云账号已被停用'
}

function failure(
  message: string,
  options: Partial<AuthorizationFailure> = {}
): AuthorizationFailure {
  return {
    message,
    terminal: options.terminal ?? false,
    retryable: options.retryable ?? false,
    retryAfterSeconds: options.retryAfterSeconds ?? 0,
    invalidatesSession: options.invalidatesSession ?? false
  }
}

export function describeOAuthFailure(
  status: number,
  payload: unknown,
  retryAfter: number
): AuthorizationFailure {
  const oauthError = parseOAuthError(payload)
  if (oauthError) {
    const message = OAUTH_ERROR_MESSAGES[oauthError.error] ?? `登录失败（${oauthError.error}）`
    return failure(message, {
      terminal: TERMINAL_OAUTH_ERRORS.has(oauthError.error),
      retryable:
        oauthError.error === 'temporarily_unavailable' || oauthError.error === 'server_error',
      retryAfterSeconds: retryAfter,
      invalidatesSession: SESSION_INVALIDATING_ERRORS.has(oauthError.error)
    })
  }
  const envelope = parseErrorEnvelope(payload)
  if (envelope) {
    const message = ENVELOPE_MESSAGES[envelope.code] ?? '鸽云登录服务暂时不可用，请稍后再试'
    return failure(message, {
      terminal: envelope.code === 'validation_failed' || envelope.code === 'account_banned',
      retryable: envelope.code !== 'validation_failed' && envelope.code !== 'account_banned',
      retryAfterSeconds: retryAfter,
      invalidatesSession: SESSION_INVALIDATING_ERRORS.has(envelope.code)
    })
  }
  if (status === 429) {
    return failure(ENVELOPE_MESSAGES.rate_limited, {
      retryable: true,
      retryAfterSeconds: retryAfter
    })
  }
  if (status >= 500) {
    return failure('鸽云登录服务暂时不可用，请稍后再试', {
      retryable: true,
      retryAfterSeconds: retryAfter
    })
  }
  if (status === 401 || status === 403) {
    return failure('鸽云登录服务拒绝了本次请求，请重新登录', {
      terminal: true,
      invalidatesSession: status === 401
    })
  }
  return failure('鸽云登录服务暂时不可用，请稍后再试', { terminal: status < 500 })
}

export type AccountPhase =
  | 'signed-out'
  | 'preparing'
  | 'awaiting-browser'
  | 'exchanging'
  | 'signed-in'
  | 'restoring'
  | 'signing-out'

export interface AccountProfile {
  sub: string
  username: string
  name: string
  email: string
  emailVerified: boolean
  picture: string
  role: AccountRole
  scopes: string[]
}

export interface AccountState {
  phase: AccountPhase
  profile: AccountProfile | null
  loginExpiresAt: number
  signedInAt: number
  error: string
  pendingRemoteRevocation: boolean
  pendingRevocationUrl: string
  accountCenterUrl: string
  akarinAccountUrl: string
}

export function signedOutAccountState(
  accountCenterUrlValue: string,
  akarinAccountUrlValue: string,
  error = '',
  pendingRemoteRevocation = false,
  pendingRevocationUrl = ''
): AccountState {
  return {
    phase: 'signed-out',
    profile: null,
    loginExpiresAt: 0,
    signedInAt: 0,
    error,
    pendingRemoteRevocation,
    pendingRevocationUrl,
    accountCenterUrl: accountCenterUrlValue,
    akarinAccountUrl: akarinAccountUrlValue
  }
}

export function accountPhaseLabel(phase: AccountPhase): string {
  switch (phase) {
    case 'preparing': {
      return '正在准备登录'
    }
    case 'awaiting-browser': {
      return '等待浏览器完成登录'
    }
    case 'exchanging': {
      return '正在完成登录'
    }
    case 'restoring': {
      return '正在恢复登录状态'
    }
    case 'signing-out': {
      return '正在退出登录'
    }
    case 'signed-in': {
      return '已登录'
    }
    default: {
      return '未登录'
    }
  }
}
