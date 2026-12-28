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
  let hostname: string
  try {
    hostname = new URL(provider.baseUrl).hostname.toLowerCase()
  } catch {
    return null
  }
  if (hostname === 'dashscope.aliyuncs.com' || hostname.endsWith('.dashscope.aliyuncs.com')) {
    return {
      protocol: 'aliyun-bailian',
      baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
      modelId: ALIYUN_ASR_REALTIME_MODEL,
      realtimeStreaming: true
    }
  }
  if (hostname === 'api.siliconflow.cn' || hostname.endsWith('.siliconflow.cn')) {
    return {
      protocol: 'openai-compatible',
      baseUrl: 'https://api.siliconflow.cn/v1',
      modelId: SILICONFLOW_ASR_MODEL,
      realtimeStreaming: false
    }
  }
  if (hostname === 'api.deepseek.com') {
    return {
      protocol: 'deepseek-asr',
      baseUrl: 'https://api.deepseek.com/v1',
      modelId: DEEPSEEK_ASR_MODEL,
      realtimeStreaming: false
    }
  }
  if (hostname === 'api.openai.com') {
    return {
      protocol: 'openai-compatible',
      baseUrl: 'https://api.openai.com/v1',
      modelId: OPENAI_ASR_MODEL,
      realtimeStreaming: false
    }
  }
  if (hostname === 'api.groq.com') {
    return {
      protocol: 'openai-compatible',
      baseUrl: 'https://api.groq.com/openai/v1',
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
