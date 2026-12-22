import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

import { test } from 'vite-plus/test'

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context)
    } catch (error) {
      if (specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
        return nextResolve(`${specifier}.ts`, context)
      }
      throw error
    }
  }
})

const { AI_PROVIDER_PRESETS, buildPresetProvider, createPresetProviderId } =
  await import('../src/renderer/src/lib/aiProviderPresets.ts')

test('preset provider ids are unique and valid credential ids', () => {
  const ids = AI_PROVIDER_PRESETS.map(preset => preset.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const id of ids) {
    assert.match(id, /^[a-z0-9][a-z0-9_-]{0,63}$/i)
  }
})

test('preset providers carry complete, usable connection settings', () => {
  for (const preset of AI_PROVIDER_PRESETS) {
    assert.ok(preset.name.trim(), `${preset.id} needs a name`)
    assert.ok(preset.description.trim(), `${preset.id} needs a description`)
    assert.ok(['openai', 'anthropic'].includes(preset.protocol))
    const url = new URL(preset.baseUrl)
    assert.equal(url.protocol, 'https:', `${preset.id} must use HTTPS`)
    assert.equal(url.search, '')
    assert.ok(preset.models.length > 0, `${preset.id} needs preset models`)
  }
})

test('preset models are valid and unique within each provider', () => {
  for (const preset of AI_PROVIDER_PRESETS) {
    const modelIds = preset.models.map(model => model.id)
    assert.equal(new Set(modelIds).size, modelIds.length, `${preset.id} has duplicate models`)
    for (const model of preset.models) {
      assert.ok(model.id.trim(), `${preset.id} has a model without an id`)
      assert.ok(model.label.trim(), `${preset.id} ${model.id} needs a label`)
      assert.ok(Number.isFinite(model.contextWindow))
      assert.ok(model.contextWindow >= 4096 && model.contextWindow <= 2_000_000)
      assert.ok(['low', 'medium', 'high'].includes(model.thinkingLevel))
      assert.equal(model.streaming, true)
      assert.equal(model.enabled, true)
    }
  }
})

test('official providers requested for presets ship with their endpoints and models', () => {
  const byId = new Map(AI_PROVIDER_PRESETS.map(preset => [preset.id, preset]))

  const deepseek = byId.get('deepseek')
  assert.ok(deepseek)
  assert.equal(deepseek.baseUrl, 'https://api.deepseek.com')
  assert.deepEqual(
    deepseek.models.map(model => model.id),
    ['deepseek-flash', 'deepseek-v4-pro']
  )

  const glm = byId.get('zhipuai')
  assert.ok(glm)
  assert.equal(glm.baseUrl, 'https://open.bigmodel.cn/api/paas/v4')
  assert.ok(glm.models.some(model => model.id === 'glm-5.4'))

  const opencode = byId.get('opencode')
  assert.ok(opencode)
  assert.equal(opencode.baseUrl, 'https://opencode.ai/inference/openai/v1')
  assert.ok(opencode.models.length >= 3)

  const anthropic = byId.get('anthropic')
  assert.ok(anthropic)
  assert.equal(anthropic.protocol, 'anthropic')
  assert.equal(anthropic.baseUrl, 'https://api.anthropic.com')
  assert.equal(anthropic.promptCaching, true)
  assert.equal(buildPresetProvider(anthropic, 'anthropic-abc123').promptCaching, true)
})

test('buildPresetProvider copies models so later draft edits do not mutate presets', () => {
  const preset = AI_PROVIDER_PRESETS[0]
  const provider = buildPresetProvider(preset, 'deepseek-2')

  assert.equal(provider.id, 'deepseek-2')
  assert.equal(provider.name, preset.name)
  assert.equal(provider.protocol, preset.protocol)
  assert.equal(provider.baseUrl, preset.baseUrl)
  assert.deepEqual(provider.models, preset.models)

  provider.models[0].contextWindow = 4096
  provider.models[0].label = 'changed'
  provider.models.pop()
  assert.equal(preset.models[0].contextWindow, 1_048_576)
  assert.equal(preset.models[0].label, 'DeepSeek V4.1 Flash')
  assert.equal(preset.models.length, 2)
})

test('createPresetProviderId always allocates a fresh instance id that avoids taken ids', () => {
  assert.equal(
    createPresetProviderId('deepseek', [], () => 'abc123'),
    'deepseek-abc123'
  )
  assert.equal(
    createPresetProviderId('deepseek', ['openai'], () => 'abc123'),
    'deepseek-abc123'
  )
  const suffixes = ['dup', 'dup', 'fresh']
  assert.equal(
    createPresetProviderId('deepseek', ['deepseek-dup'], () => suffixes.shift() ?? 'fresh'),
    'deepseek-fresh'
  )
  assert.notEqual(
    createPresetProviderId('deepseek', ['deepseek']),
    'deepseek',
    'adding a preset again must never reuse the bare preset id'
  )
  assert.match(createPresetProviderId('moonshotai-cn', []), /^moonshotai-cn-[a-z0-9]{4,12}$/)
})
