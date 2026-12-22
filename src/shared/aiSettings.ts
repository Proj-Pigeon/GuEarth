import type { AiProviderConfig, AiSearchProviderConfig, AiSettings } from '../preload'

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

export function defaultAiSettings(): AiSettings {
  return {
    providers: [],
    activeProviderId: '',
    activeModelId: '',
    searchProviders: defaultSearchProviders(),
    activeSearchProviderId: 'baidu',
    skipDeleteConversationConfirm: false,
    memoryEnabled: true,
    socraticEnabled: false
  }
}
