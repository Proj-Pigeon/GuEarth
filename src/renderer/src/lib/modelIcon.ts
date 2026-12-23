export type ModelIconFamily =
  | 'openai'
  | 'claude'
  | 'deepseek'
  | 'gemini'
  | 'gemma'
  | 'grok'
  | 'kimi'
  | 'qwen'
  | 'zhipu'
  | 'doubao'
  | 'hunyuan'
  | 'wenxin'
  | 'minimax'
  | 'stepfun'
  | 'mistral'
  | 'meta'
  | 'cohere'
  | 'perplexity'
  | 'baichuan'
  | 'internlm'
  | 'yi'
  | 'spark'

interface ModelIconRule {
  family: ModelIconFamily
  pattern: RegExp
}

const MODEL_ICON_RULES: readonly ModelIconRule[] = [
  { family: 'claude', pattern: /claude|anthropic/i },
  { family: 'deepseek', pattern: /deepseek|深度求索/i },
  { family: 'gemini', pattern: /gemini/i },
  { family: 'gemma', pattern: /gemma/i },
  { family: 'grok', pattern: /grok|(?:^|[/_-])xai(?:$|[/_-])/i },
  { family: 'kimi', pattern: /kimi|moonshot|月之暗面/i },
  { family: 'qwen', pattern: /qwen|qwq|qvq|tongyi|通义|千问/i },
  { family: 'zhipu', pattern: /glm|chatglm|zhipu|智谱|清言|(?:^|[/_-])zai(?:$|[/_-])/i },
  { family: 'doubao', pattern: /doubao|豆包/i },
  { family: 'hunyuan', pattern: /hunyuan|混元|(?:^|[/_-])hy[34](?:$|[/_-])/i },
  { family: 'wenxin', pattern: /ernie|wenxin|irag|文心|一言/i },
  { family: 'minimax', pattern: /minimax|abab/i },
  { family: 'stepfun', pattern: /stepfun|(?:^|[/_-])step[-_]/i },
  {
    family: 'mistral',
    pattern: /mistral|mixtral|codestral|mathstral|pixtral|devstral|magistral|ministral/i
  },
  { family: 'meta', pattern: /llama|metaai|(?:^|[/_-])meta(?:$|[/_-])/i },
  { family: 'cohere', pattern: /cohere|command/i },
  { family: 'perplexity', pattern: /perplexity|pplx|sonar/i },
  { family: 'baichuan', pattern: /baichuan|百川/i },
  { family: 'internlm', pattern: /internlm|internvl/i },
  {
    family: 'openai',
    pattern: /openai|chatgpt|codex|(?:^|[^a-z])gpt(?![a-z])|(?:^|[/_-])o[134](?:[-_]|$)/i
  },
  { family: 'yi', pattern: /(?:^|[\s/_-])yi(?:$|[-_\s])/i },
  { family: 'spark', pattern: /spark|星火/i }
]

function matchModelIconFamily(value: string): ModelIconFamily | null {
  for (const rule of MODEL_ICON_RULES) {
    if (rule.pattern.test(value)) {
      return rule.family
    }
  }
  return null
}

export function resolveModelIconFamily(
  modelId: string,
  modelLabel?: string
): ModelIconFamily | null {
  const fromId = matchModelIconFamily(modelId)
  if (fromId) {
    return fromId
  }
  return modelLabel ? matchModelIconFamily(modelLabel) : null
}
