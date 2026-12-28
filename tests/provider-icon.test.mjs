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
const { default: ProviderIcon } = await import('../src/renderer/src/components/ProviderIcon.tsx')
const { createElement } = await import('react')
const { renderToStaticMarkup } = await import('react-dom/server')

function renderProviderIcon(providerId, className = 'size-5') {
  return renderToStaticMarkup(createElement(ProviderIcon, { providerId, className }))
}

test('every preset provider renders a dedicated Lobehub SVG icon', () => {
  for (const preset of AI_PROVIDER_PRESETS) {
    const markup = renderProviderIcon(preset.id)
    assert.match(markup, /^<svg /, `${preset.id} should render an svg`)
    assert.doesNotMatch(markup, /lucide-bot/, `${preset.id} should not fall back to generic bot`)
    assert.match(markup, /size-5/, `${preset.id} should forward className`)
  }
})

test('colored preset providers render their Lobehub brand colors', () => {
  const expectedColors = new Map([
    ['deepseek', /#4D6BFE/],
    ['zhipuai', /#3859FF/],
    ['anthropic', /#D97757/],
    ['moonshotai-cn', /#1783FF/],
    ['alibaba-cn', /#082dff/],
    ['siliconflow-cn', /#6E29F6/]
  ])
  for (const [providerId, colorPattern] of expectedColors) {
    assert.match(renderProviderIcon(providerId), colorPattern, providerId)
  }
})

test('monochrome-only preset providers use currentColor SVG artwork', () => {
  for (const providerId of ['openai', 'opencode']) {
    const markup = renderProviderIcon(providerId)
    assert.match(markup, /fill="currentColor"/, providerId)
    assert.doesNotMatch(markup, /lucide-bot/, providerId)
  }
})

test('unknown provider ids fall back to the generic bot icon', () => {
  assert.match(renderProviderIcon('custom-provider'), /lucide-bot/)
})
