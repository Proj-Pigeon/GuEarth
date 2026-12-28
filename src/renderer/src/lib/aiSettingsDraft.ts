import type {
  AiAsrSettings,
  AiModelConfig,
  AiProviderConfig,
  AiSearchProviderConfig
} from '../../../preload'
import { defaultAsrSettings } from '../../../shared/aiSettings'

export interface AiDraftModel extends AiModelConfig {
  key: string
}

export interface AiDraftProvider extends AiProviderConfig {
  key: string
  models: AiDraftModel[]
}

export interface AiDraftState {
  providers: AiDraftProvider[]
  activeChoice: string
  searchProviders: AiSearchProviderConfig[]
  activeSearchProviderId: string
  asr?: AiAsrSettings
}

export interface AiPersistedState {
  providers: AiProviderConfig[]
  activeProviderId: string
  activeModelId: string
  searchProviders: AiSearchProviderConfig[]
  activeSearchProviderId: string
  asr?: AiAsrSettings
}

function asrSignature(asr?: AiAsrSettings): string {
  const value = asr ?? defaultAsrSettings()
  return JSON.stringify([
    value.mode,
    value.credentialSource,
    value.reuseProviderId,
    value.protocol,
    value.baseUrl.trim().replace(/\/+$/, ''),
    value.modelId.trim(),
    value.realtimeStreaming,
    value.localModelId,
    value.microphoneDeviceId.trim(),
    value.microphoneLabel.trim()
  ])
}

function modelSignature(model: AiModelConfig): string {
  const id = model.id.trim()
  return JSON.stringify([
    id,
    model.label.trim() || id,
    model.contextWindow,
    model.streaming,
    model.vision,
    model.thinking,
    model.thinkingLevel,
    model.enabled
  ])
}

function providerSignature(provider: AiProviderConfig): string {
  return JSON.stringify([
    provider.id,
    provider.name.trim(),
    provider.protocol,
    provider.baseUrl.trim(),
    provider.promptCaching ?? null,
    provider.models.map(modelSignature)
  ])
}

function searchSignature(provider: AiSearchProviderConfig): string {
  return JSON.stringify([provider.id, provider.name.trim(), provider.kind])
}

export interface ActiveModelPair {
  providerId: string
  modelId: string
}

export function normalizeActiveChoice(choice: unknown): string {
  return typeof choice === 'string' ? choice : ''
}

export function parseActiveChoice(choice: unknown): ActiveModelPair {
  const value = normalizeActiveChoice(choice)
  const separatorIndex = value.indexOf(':')
  if (separatorIndex === -1) {
    return { providerId: '', modelId: '' }
  }
  return { providerId: value.slice(0, separatorIndex), modelId: value.slice(separatorIndex + 1) }
}

export function activePairSignature(providerId: string, modelId: string): string {
  return modelId ? JSON.stringify([providerId, modelId]) : ''
}

export function draftChoiceSignature(choice: string | null | undefined): string {
  const { providerId, modelId } = parseActiveChoice(choice)
  return activePairSignature(providerId, modelId)
}

export function providerListSignature(providers: AiProviderConfig[]): string {
  return JSON.stringify(providers.map(providerSignature))
}

export function isAiDraftDirty(draft: AiDraftState, persisted: AiPersistedState): boolean {
  if (providerListSignature(draft.providers) !== providerListSignature(persisted.providers)) {
    return true
  }
  if (
    draftChoiceSignature(draft.activeChoice) !==
    activePairSignature(persisted.activeProviderId, persisted.activeModelId)
  ) {
    return true
  }
  if (
    JSON.stringify(draft.searchProviders.map(searchSignature)) !==
    JSON.stringify(persisted.searchProviders.map(searchSignature))
  ) {
    return true
  }
  if (draft.activeSearchProviderId !== persisted.activeSearchProviderId) {
    return true
  }
  return asrSignature(draft.asr) !== asrSignature(persisted.asr)
}
