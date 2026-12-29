import type {
  AiAsrProtocol,
  AiAsrSettings,
  AiLocalAsrModelId,
  AiProviderConfig,
  AiSearchProviderConfig,
  AiSettings
} from '../preload'

export function isOfficialAnthropicBaseUrl(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl)
    return url.protocol === 'https:' && url.hostname.toLowerCase() === 'api.anthropic.com'
  } catch {
    return false
  }
}

export function anthropicPromptCachingEnabled(
  provider: Pick<AiProviderConfig, 'protocol' | 'baseUrl' | 'promptCaching'>
): boolean {
  if (provider.protocol !== 'anthropic') {
    return false
  }
  return provider.promptCaching ?? isOfficialAnthropicBaseUrl(provider.baseUrl)
}

export function defaultSearchProviders(): AiSearchProviderConfig[] {
  return [{ id: 'baidu', name: '百度千帆', kind: 'baidu' }]
}

export const ALIYUN_ASR_REALTIME_MODEL = 'qwen-audio-3.0-asr-flash-streaming'
export const ALIYUN_ASR_SYNC_MODEL = 'qwen-audio-3.0-asr-flash'
export const DEEPSEEK_ASR_MODEL = 'deepseek-asr'
export const SILICONFLOW_ASR_MODEL = 'FunAudioLLM/SenseVoiceSmall'
export const OPENAI_ASR_MODEL = 'gpt-4o-mini-transcribe'
export const GROQ_ASR_MODEL = 'whisper-large-v3-turbo'

export const AI_LOCAL_ASR_MODEL_IDS: readonly AiLocalAsrModelId[] = [
  'zipformer-zh-en-streaming',
  'sense-voice-int8',
  'whisper-base-int8',
  'whisper-small-int8'
]

export function isLocalAsrModelId(value: unknown): value is AiLocalAsrModelId {
  return typeof value === 'string' && (AI_LOCAL_ASR_MODEL_IDS as readonly string[]).includes(value)
}

export function defaultAsrSettings(): AiAsrSettings {
  return {
    mode: 'cloud',
    credentialSource: 'reuse',
    reuseProviderId: '',
    protocol: 'openai-compatible',
    baseUrl: '',
    modelId: '',
    realtimeStreaming: false,
    localModelId: 'zipformer-zh-en-streaming',
    microphoneDeviceId: '',
    microphoneLabel: ''
  }
}

export interface InferredAsrDefaults {
  protocol: AiAsrProtocol
  baseUrl: string
  modelId: string
  realtimeStreaming: boolean
}

export function inferAsrDefaultsForProvider(
  provider: Pick<AiProviderConfig, 'baseUrl'>
): InferredAsrDefaults | null {
  let parsed: URL
  try {
    parsed = new URL(provider.baseUrl)
  } catch {
    return null
  }
  const hostname = parsed.hostname.toLowerCase()
  const origin = parsed.origin
  const cleanPath = parsed.pathname.replace(/\/+$/, '')

  if (
    hostname === 'dashscope.aliyuncs.com' ||
    hostname.endsWith('.dashscope.aliyuncs.com') ||
    hostname === 'dashscope-intl.aliyuncs.com' ||
    hostname.endsWith('.dashscope-intl.aliyuncs.com')
  ) {
    const bailianPath = cleanPath
      ? cleanPath.replace(/\/compatible-mode\/v1$/i, '/api/v1')
      : '/api/v1'
    return {
      protocol: 'aliyun-bailian',
      baseUrl: `${origin}${bailianPath}`,
      modelId: ALIYUN_ASR_REALTIME_MODEL,
      realtimeStreaming: true
    }
  }
  if (
    hostname === 'api.siliconflow.cn' ||
    hostname.endsWith('.siliconflow.cn') ||
    hostname === 'api.siliconflow.com' ||
    hostname.endsWith('.siliconflow.com')
  ) {
    const sfPath = cleanPath || '/v1'
    return {
      protocol: 'openai-compatible',
      baseUrl: `${origin}${sfPath}`,
      modelId: SILICONFLOW_ASR_MODEL,
      realtimeStreaming: false
    }
  }
  if (hostname === 'api.deepseek.com' || hostname.endsWith('.deepseek.com')) {
    const dsPath = cleanPath && /\/v\d+$/i.test(cleanPath) ? cleanPath : `${cleanPath}/v1`
    return {
      protocol: 'deepseek-asr',
      baseUrl: `${origin}${dsPath}`,
      modelId: DEEPSEEK_ASR_MODEL,
      realtimeStreaming: false
    }
  }
  if (hostname === 'api.openai.com') {
    const oaPath = cleanPath || '/v1'
    return {
      protocol: 'openai-compatible',
      baseUrl: `${origin}${oaPath}`,
      modelId: OPENAI_ASR_MODEL,
      realtimeStreaming: false
    }
  }
  if (hostname === 'api.groq.com') {
    const groqPath = cleanPath || '/openai/v1'
    return {
      protocol: 'openai-compatible',
      baseUrl: `${origin}${groqPath}`,
      modelId: GROQ_ASR_MODEL,
      realtimeStreaming: false
    }
  }
  return {
    protocol: 'openai-compatible',
    baseUrl: provider.baseUrl.replace(/\/+$/, ''),
    modelId: '',
    realtimeStreaming: false
  }
}

export function defaultAiSettings(): AiSettings {
  return {
    providers: [],
    activeProviderId: '',
    activeModelId: '',
    searchProviders: defaultSearchProviders(),
    activeSearchProviderId: 'baidu',
    skipDeleteConversationConfirm: false,
    memoryEnabled: true,
    socraticEnabled: false,
    asr: defaultAsrSettings()
  }
}
