import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { resolve as resolvePath } from 'node:path'
import { pathToFileURL } from 'node:url'

import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from '@typescript/typescript6'
import { test } from 'vite-plus/test'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('@renderer/')) {
      const target = resolvePath('src/renderer/src', specifier.slice(10))
      if (/\.[a-z]+$/i.test(target)) {
        return nextResolve(pathToFileURL(target).href, context)
      }
      try {
        return nextResolve(pathToFileURL(`${target}.ts`).href, context)
      } catch {
        return nextResolve(pathToFileURL(`${target}.tsx`).href, context)
      }
    }
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
        try {
          return nextResolve(`${specifier}.ts`, context)
        } catch {
          return nextResolve(`${specifier}.tsx`, context)
        }
      }
      throw error
    }
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.tsx')) {
      const source = transpileModule(readFileSync(new URL(url), 'utf8'), {
        compilerOptions: {
          jsx: JsxEmit.ReactJSX,
          module: ModuleKind.ESNext,
          target: ScriptTarget.ES2022
        }
      }).outputText
      return { format: 'module', source, shortCircuit: true }
    }
    return nextLoad(url, context)
  }
})

const { AI_PROVIDER_PRESETS } = await import('../src/renderer/src/lib/aiProviderPresets.ts')
const { resolveModelIconFamily } = await import('../src/renderer/src/lib/modelIcon.ts')
const { default: ModelIcon } = await import('../src/renderer/src/components/ModelIcon.tsx')
const { createElement } = await import('react')
const { renderToStaticMarkup } = await import('react-dom/server')

const EXPECTED_PRESET_FAMILIES = new Map([
  ['deepseek-flash', 'deepseek'],
  ['deepseek-v4-pro', 'deepseek'],
  ['glm-5.4', 'zhipu'],
  ['glm-5.3-flash', 'zhipu'],
  ['glm-5.3', 'zhipu'],
  ['gpt-6.2-sol', 'openai'],
  ['claude-sonnet-5-5', 'claude'],
  ['claude-haiku-5-5', 'claude'],
  ['claude-opus-5-5', 'claude'],
  ['gemini-4-hydrogen', 'gemini'],
  ['grok-4.7', 'grok'],
  ['deepseek-v4.1-flash', 'deepseek'],
  ['qwen3.8-max', 'qwen'],
  ['kimi-k3', 'kimi'],
  ['gpt-6.3-astra', 'openai'],
  ['gpt-6-luna', 'openai'],
  ['kimi-k3.1-pro', 'kimi'],
  ['kimi-k2.7-code', 'kimi'],
  ['qwen4-max', 'qwen'],
  ['qwen4-35b-a3b', 'qwen'],
  ['qwen3.8-flash', 'qwen'],
  ['deepseek-ai/DeepSeek-V4.1-Flash', 'deepseek'],
  ['zai-org/GLM-5.3-Flash', 'zhipu'],
  ['Qwen/Qwen3.8-27B', 'qwen']
])

test('every preset model resolves to its model family icon', () => {
  for (const preset of AI_PROVIDER_PRESETS) {
    for (const model of preset.models) {
      assert.ok(EXPECTED_PRESET_FAMILIES.has(model.id), `missing expectation for ${model.id}`)
      assert.equal(
        resolveModelIconFamily(model.id, model.label),
        EXPECTED_PRESET_FAMILIES.get(model.id),
        `${preset.id}/${model.id}`
      )
    }
  }
})

test('model family rules cover common custom model ids', () => {
  const cases = [
    ['o3-mini', 'openai'],
    ['openai/gpt-oss-120b', 'openai'],
    ['codex-mini-latest', 'openai'],
    ['gemma-3-27b-it', 'gemma'],
    ['meta-llama/Llama-3.1-8B-Instruct', 'meta'],
    ['mistral-large-latest', 'mistral'],
    ['doubao-pro-32k', 'doubao'],
    ['hunyuan-turbos-latest', 'hunyuan'],
    ['ernie-4.5-8k-preview', 'wenxin'],
    ['abab6.5s-chat', 'minimax'],
    ['step-2-16k', 'stepfun'],
    ['command-r-plus', 'cohere'],
    ['sonar-pro', 'perplexity'],
    ['Baichuan4', 'baichuan'],
    ['internlm2.5-latest', 'internlm'],
    ['yi-large', 'yi'],
    ['yi', 'yi'],
    ['01-ai/Yi-34B-Chat', 'yi'],
    ['01-ai_Yi-34B-Chat', 'yi'],
    ['01-ai/Yi-34B-Chat-GPTQ', 'yi'],
    ['gpt-4-yi', 'openai'],
    ['gpt-4-yi-large', 'openai'],
    ['gpt4', 'openai'],
    ['llama-2-7b-gptq', 'meta'],
    ['spark-max', 'spark'],
    ['spark-max-GPTQ', 'spark'],
    ['chatglm3-6b', 'zhipu'],
    ['my-local-model', null]
  ]
  for (const [modelId, family] of cases) {
    assert.equal(resolveModelIconFamily(modelId), family, modelId)
  }
})

test('label acts as a fallback while the model id takes precedence', () => {
  assert.equal(resolveModelIconFamily('custom-model', 'Claude Sonnet 5.5'), 'claude')
  assert.equal(resolveModelIconFamily('gpt-6.2-sol', 'Claude Sonnet 5.5'), 'openai')
  assert.equal(resolveModelIconFamily('custom-model', 'Yi'), 'yi')
  assert.equal(resolveModelIconFamily('custom-model', 'Yi Large'), 'yi')
  assert.equal(resolveModelIconFamily('custom-model', '零一万物 Yi-Large'), 'yi')
  assert.equal(resolveModelIconFamily('custom-model', 'GPT-4 Yi'), 'openai')
  assert.equal(resolveModelIconFamily('custom-model', 'GPT-4 Yi Large'), 'openai')
  assert.equal(resolveModelIconFamily('custom-model', 'GPTQ'), null)
  assert.equal(resolveModelIconFamily('custom-model', '未知模型'), null)
})

function renderIcon(props) {
  return renderToStaticMarkup(createElement(ModelIcon, props))
}

test('selected model icons use color artwork while unselected icons stay monochrome', () => {
  const selected = renderIcon({
    model: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    colored: true,
    className: 'size-4'
  })
  assert.match(selected, /#D97757/)
  assert.match(selected, /class="[^"]*text-ink(?![-\w])/)
  assert.match(selected, /size-4/)

  const idle = renderIcon({ model: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' })
  assert.doesNotMatch(idle, /#D97757/)
  assert.match(idle, /fill="currentColor"/)
  assert.match(idle, /text-ink-tertiary/)
})

test('monochrome-only families fall back to ink color when selected', () => {
  const idle = renderIcon({ model: 'grok-4.7' })
  assert.match(idle, /fill="currentColor"/)
  assert.match(idle, /text-ink-tertiary/)

  const selected = renderIcon({ model: 'grok-4.7', colored: true })
  assert.match(selected, /fill="currentColor"/)
  assert.match(selected, /class="[^"]*text-ink(?![-\w])/)
})

test('gradient artwork renders unique gradient ids per icon instance', () => {
  const markup = renderToStaticMarkup(
    createElement(
      'div',
      null,
      createElement(ModelIcon, { model: 'gemini-4-hydrogen', colored: true }),
      createElement(ModelIcon, { model: 'gemini-4-hydrogen', colored: true })
    )
  )
  const ids = [...markup.matchAll(/ id="([^"]+)"/g)].map(match => match[1])
  assert.equal(ids.length, 6)
  assert.equal(new Set(ids).size, ids.length)
  assert.match(markup, /fill="url\(#/)
})

test('unknown model families fall back to the generic model icon', () => {
  const markup = renderIcon({ model: 'my-local-model', colored: true })
  assert.match(markup, /lucide-bot/)
  assert.match(markup, /class="[^"]*text-ink(?![-\w])/)
})
