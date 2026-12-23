import type { AiModelConfig, AiProviderConfig, AiThinkingLevel } from '../../../preload'

export interface AiProviderPreset {
  id: string
  name: string
  description: string
  protocol: AiProviderConfig['protocol']
  baseUrl: string
  models: readonly AiModelConfig[]
  promptCaching?: boolean
}

interface PresetModelOptions {
  contextWindow: number
  vision?: boolean
  thinking?: boolean
  thinkingLevel?: AiThinkingLevel
}

function presetModel(
  id: string,
  label: string,
  { contextWindow, vision = false, thinking = true, thinkingLevel = 'high' }: PresetModelOptions
): AiModelConfig {
  return {
    id,
    label,
    contextWindow,
    streaming: true,
    vision,
    thinking,
    thinkingLevel,
    enabled: true
  }
}

export const AI_PROVIDER_PRESETS: readonly AiProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    description: 'DeepSeek 官方 API',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com',
    models: [
      presetModel('deepseek-flash', 'DeepSeek V4.1 Flash', {
        contextWindow: 1_048_576,
        vision: true
      }),
      presetModel('deepseek-v4-pro', 'DeepSeek V4 Pro', { contextWindow: 1_048_576 })
    ]
  },
  {
    id: 'zhipuai',
    name: '智谱 GLM',
    description: '智谱开放平台（BigModel）官方 API',
    protocol: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: [
      presetModel('glm-5.4', 'GLM-5.4', { contextWindow: 1_000_000, vision: true }),
      presetModel('glm-5.3-flash', 'GLM-5.3-Flash', { contextWindow: 1_000_000, vision: true }),
      presetModel('glm-5.3', 'GLM-5.3', { contextWindow: 1_000_000 })
    ]
  },
  {
    id: 'opencode',
    name: 'OpenCode',
    description: 'OpenCode 官方 Console 网关',
    protocol: 'openai',
    baseUrl: 'https://opencode.ai/inference/openai/v1',
    models: [
      presetModel('gpt-6.2-sol', 'GPT-6.2 Sol', { contextWindow: 1_050_000, vision: true }),
      presetModel('claude-sonnet-5-5', 'Claude Sonnet 5.5', {
        contextWindow: 1_000_000,
        vision: true
      }),
      presetModel('claude-haiku-5-5', 'Claude Haiku 5.5', {
        contextWindow: 1_000_000,
        vision: true
      }),
      presetModel('gemini-4-hydrogen', 'Gemini 4 Hydrogen', {
        contextWindow: 1_048_576,
        vision: true
      }),
      presetModel('grok-4.7', 'Grok 4.7', { contextWindow: 500_000, vision: true }),
      presetModel('deepseek-v4.1-flash', 'DeepSeek V4.1 Flash', {
        contextWindow: 1_000_000,
        vision: true
      }),
      presetModel('glm-5.3', 'GLM-5.3', { contextWindow: 1_000_000 }),
      presetModel('qwen3.8-max', 'Qwen3.8 Max', { contextWindow: 262_144, vision: true }),
      presetModel('kimi-k3', 'Kimi K3', { contextWindow: 1_048_576, vision: true })
    ]
  },
  {
    id: 'openai',
    name: 'OpenAI',
    description: 'OpenAI 官方 API',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    models: [
      presetModel('gpt-6.3-astra', 'GPT-6.3 Astra', { contextWindow: 1_050_000, vision: true }),
      presetModel('gpt-6.2-sol', 'GPT-6.2 Sol', { contextWindow: 1_050_000, vision: true }),
      presetModel('gpt-6-luna', 'GPT-6 Luna', { contextWindow: 1_050_000, vision: true })
    ]
  },
  {
    id: 'anthropic',
    name: 'Anthropic Claude',
    description: 'Anthropic 官方 API',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    promptCaching: true,
    models: [
      presetModel('claude-sonnet-5-5', 'Claude Sonnet 5.5', {
        contextWindow: 1_000_000,
        vision: true
      }),
      presetModel('claude-haiku-5-5', 'Claude Haiku 5.5', {
        contextWindow: 1_000_000,
        vision: true
      }),
      presetModel('claude-opus-5-5', 'Claude Opus 5.5', {
        contextWindow: 1_000_000,
        vision: true
      })
    ]
  },
  {
    id: 'moonshotai-cn',
    name: 'Kimi 月之暗面',
    description: 'Moonshot 官方 API',
    protocol: 'openai',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: [
      presetModel('kimi-k3.1-pro', 'Kimi K3.1 Pro', { contextWindow: 1_048_576, vision: true }),
      presetModel('kimi-k3', 'Kimi K3', { contextWindow: 1_048_576, vision: true }),
      presetModel('kimi-k2.7-code', 'Kimi K2.7 Code', {
        contextWindow: 262_144,
        vision: true,
        thinking: false
      })
    ]
  },
  {
    id: 'alibaba-cn',
    name: '通义千问',
    description: '阿里云百炼（DashScope）官方 API',
    protocol: 'openai',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: [
      presetModel('qwen4-max', 'Qwen4 Max', { contextWindow: 1_000_000, vision: true }),
      presetModel('qwen4-35b-a3b', 'Qwen4 35B-A3B', { contextWindow: 1_000_000, vision: true }),
      presetModel('qwen3.8-flash', 'Qwen3.8 Flash', { contextWindow: 1_000_000, vision: true })
    ]
  },
  {
    id: 'siliconflow-cn',
    name: '硅基流动',
    description: 'SiliconFlow 官方 API',
    protocol: 'openai',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: [
      presetModel('deepseek-ai/DeepSeek-V4.1-Flash', 'DeepSeek V4.1 Flash', {
        contextWindow: 1_000_000,
        vision: true
      }),
      presetModel('zai-org/GLM-5.3-Flash', 'GLM-5.3-Flash', {
        contextWindow: 1_048_576,
        vision: true
      }),
      presetModel('Qwen/Qwen3.8-27B', 'Qwen3.8 27B', {
        contextWindow: 262_144,
        vision: true
      })
    ]
  }
]

export function buildPresetProvider(preset: AiProviderPreset, id: string): AiProviderConfig {
  return {
    id,
    name: preset.name,
    protocol: preset.protocol,
    baseUrl: preset.baseUrl,
    models: preset.models.map(model => ({ ...model })),
    ...(preset.promptCaching === undefined ? {} : { promptCaching: preset.promptCaching })
  }
}

function randomInstanceSuffix(): string {
  return crypto.randomUUID().replaceAll('-', '').slice(0, 8)
}

export function createPresetProviderId(
  presetId: string,
  takenIds: readonly string[],
  makeSuffix: () => string = randomInstanceSuffix
): string {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const suffix = makeSuffix()
      .toLowerCase()
      .replaceAll(/[^a-z0-9]/g, '')
      .slice(0, 12)
    if (!suffix) {
      continue
    }
    const candidate = `${presetId}-${suffix}`
    if (candidate.length <= 64 && !takenIds.includes(candidate)) {
      return candidate
    }
  }
  return `${presetId}-${Date.now().toString(36)}`
}
