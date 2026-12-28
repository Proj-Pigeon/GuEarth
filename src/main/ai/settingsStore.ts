import type {
  AiAsrCredentialSource,
  AiAsrMode,
  AiAsrProtocol,
  AiAsrSettings,
  AiLocalAsrModelId,
  AiModelConfig,
  AiProviderConfig,
  AiProtocol,
  AiSearchProviderConfig,
  AiSettings,
  AiThinkingLevel
} from '../../preload'
import {
  AI_LOCAL_ASR_MODEL_IDS,
  defaultAiSettings,
  defaultAsrSettings,
  defaultSearchProviders
} from '../../shared/aiSettings'
import { readJson, serialQueue, writeJson } from '../jsonStore'

const thinkingLevels = new Set<AiThinkingLevel>(['low', 'medium', 'high'])
const protocols = new Set<AiProtocol>(['openai', 'anthropic'])
const asrModes = new Set<AiAsrMode>(['cloud', 'local'])
const asrCredentialSources = new Set<AiAsrCredentialSource>(['reuse', 'standalone'])
const asrProtocols = new Set<AiAsrProtocol>(['aliyun-bailian', 'openai-compatible', 'deepseek-asr'])
const localAsrModelIds = new Set<AiLocalAsrModelId>(AI_LOCAL_ASR_MODEL_IDS)
const idPattern = /^[a-z0-9][a-z0-9_-]{0,63}$/i
const maxModelsPerProvider = 256

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeModel(value: unknown): AiModelConfig | null {
  if (!isRecord(value)) {
    return null
  }
  const id = typeof value.id === 'string' ? value.id.trim().slice(0, 200) : ''
  if (!id) {
    return null
  }
  const label =
    typeof value.label === 'string' && value.label.trim() ? value.label.trim().slice(0, 80) : id
  const contextWindow =
    typeof value.contextWindow === 'number' && Number.isFinite(value.contextWindow)
      ? Math.min(2_000_000, Math.max(4096, Math.round(value.contextWindow)))
      : 128_000
  const thinkingLevel = thinkingLevels.has(value.thinkingLevel as AiThinkingLevel)
    ? (value.thinkingLevel as AiThinkingLevel)
    : 'medium'
  return {
    id,
    label,
    contextWindow,
    streaming: value.streaming !== false,
    vision: value.vision === true,
    thinking: value.thinking === true,
    thinkingLevel,
    enabled: value.enabled !== false
  }
}

function normalizeProvider(value: unknown): AiProviderConfig | null {
  if (!isRecord(value)) {
    return null
  }
  const id = typeof value.id === 'string' && idPattern.test(value.id) ? value.id : ''
  if (!id) {
    return null
  }
  const name =
    typeof value.name === 'string' && value.name.trim() ? value.name.trim().slice(0, 80) : id
  const protocol = protocols.has(value.protocol as AiProtocol)
    ? (value.protocol as AiProtocol)
    : 'openai'
  let baseUrl = typeof value.baseUrl === 'string' ? value.baseUrl.trim() : ''
  if (!baseUrl) {
    baseUrl = protocol === 'anthropic' ? 'https://api.anthropic.com' : ''
  }
  baseUrl = baseUrl.replace(/\/+$/, '').slice(0, 500)
  const models = Array.isArray(value.models)
    ? value.models
        .map(normalizeModel)
        .filter((model): model is AiModelConfig => model !== null)
        .slice(0, maxModelsPerProvider)
    : []
  const promptCaching = typeof value.promptCaching === 'boolean' ? value.promptCaching : undefined
  return {
    id,
    name,
    protocol,
    baseUrl,
    models,
    ...(promptCaching === undefined ? {} : { promptCaching })
  }
}

function normalizeAsrSettings(value: unknown, providers: AiProviderConfig[]): AiAsrSettings {
  const defaults = defaultAsrSettings()
  if (!isRecord(value)) {
    return defaults
  }
  const mode = asrModes.has(value.mode as AiAsrMode) ? (value.mode as AiAsrMode) : defaults.mode
  let credentialSource = asrCredentialSources.has(value.credentialSource as AiAsrCredentialSource)
    ? (value.credentialSource as AiAsrCredentialSource)
    : defaults.credentialSource
  const rawReuseId = typeof value.reuseProviderId === 'string' ? value.reuseProviderId : ''
  const reuseProviderId = providers.some(provider => provider.id === rawReuseId)
    ? rawReuseId
    : (providers[0]?.id ?? '')
  if (credentialSource === 'reuse' && !reuseProviderId && providers.length === 0) {
    credentialSource = 'reuse'
  }
  const protocol = asrProtocols.has(value.protocol as AiAsrProtocol)
    ? (value.protocol as AiAsrProtocol)
    : defaults.protocol
  const baseUrl =
    typeof value.baseUrl === 'string' ? value.baseUrl.trim().replace(/\/+$/, '').slice(0, 500) : ''
  const modelId = typeof value.modelId === 'string' ? value.modelId.trim().slice(0, 200) : ''
  const realtimeStreaming = protocol === 'aliyun-bailian' && value.realtimeStreaming === true
  const localModelId = localAsrModelIds.has(value.localModelId as AiLocalAsrModelId)
    ? (value.localModelId as AiLocalAsrModelId)
    : defaults.localModelId
  const microphoneDeviceId =
    typeof value.microphoneDeviceId === 'string'
      ? value.microphoneDeviceId.trim().slice(0, 256)
      : ''
  const microphoneLabel =
    typeof value.microphoneLabel === 'string' ? value.microphoneLabel.trim().slice(0, 200) : ''
  return {
    mode,
    credentialSource,
    reuseProviderId,
    protocol,
    baseUrl,
    modelId,
    realtimeStreaming,
    localModelId,
    microphoneDeviceId,
    microphoneLabel
  }
}

export function normalizeAiSettings(value: unknown): AiSettings {
  const source = isRecord(value) ? value : {}
  const providers = Array.isArray(source.providers)
    ? source.providers
        .map(normalizeProvider)
        .filter((provider): provider is AiProviderConfig => provider !== null)
        .slice(0, 16)
    : []
  const activeProviderId = providers.some(provider => provider.id === source.activeProviderId)
    ? (source.activeProviderId as string)
    : ''
  const activeProvider =
    providers.find(provider => provider.id === activeProviderId) ?? providers[0]
  const activeModel =
    activeProvider?.models.find(model => model.id === source.activeModelId && model.enabled) ??
    activeProvider?.models.find(model => model.enabled)
  const activeModelId = activeModel?.id ?? ''
  const seenSearchIds = new Set<string>()
  const searchProviders = Array.isArray(source.searchProviders)
    ? source.searchProviders
        .flatMap((value): AiSearchProviderConfig[] => {
          if (!isRecord(value) || value.kind !== 'baidu' || typeof value.id !== 'string') {
            return []
          }
          if (!/^[a-z0-9][a-z0-9_-]{0,53}$/i.test(value.id) || seenSearchIds.has(value.id)) {
            return []
          }
          seenSearchIds.add(value.id)
          const name =
            typeof value.name === 'string' && value.name.trim()
              ? value.name.trim().slice(0, 80)
              : '百度千帆'
          return [{ id: value.id, name, kind: 'baidu' }]
        })
        .slice(0, 16)
    : []
  if (searchProviders.length === 0) {
    searchProviders.push(...defaultSearchProviders())
  }
  const activeSearchProviderId = searchProviders.some(
    provider => provider.id === source.activeSearchProviderId
  )
    ? (source.activeSearchProviderId as string)
    : searchProviders[0].id
  return {
    providers,
    activeProviderId: activeProvider?.id ?? '',
    activeModelId,
    searchProviders,
    activeSearchProviderId,
    skipDeleteConversationConfirm: source.skipDeleteConversationConfirm === true,
    memoryEnabled: source.memoryEnabled !== false,
    socraticEnabled: source.socraticEnabled === true,
    asr: normalizeAsrSettings(source.asr, providers)
  }
}

export class AiSettingsStore {
  private path = ''
  private settings: AiSettings = defaultAiSettings()

  private readonly enqueue = serialQueue()

  async init(path: string): Promise<void> {
    this.path = path
    this.settings = await this.read()
  }

  private async read(): Promise<AiSettings> {
    try {
      return normalizeAiSettings(await readJson(this.path))
    } catch {
      return defaultAiSettings()
    }
  }

  snapshot(): AiSettings {
    return this.settings
  }

  update(value: unknown): Promise<AiSettings> {
    const next = normalizeAiSettings(value)
    return this.enqueue(async () => {
      await writeJson(this.path, next)
      this.settings = next
      return this.settings
    })
  }
}
