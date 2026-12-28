import type { AiLocalAsrModelId } from '../../../preload'

export const SHERPA_ONNX_VERSION = '2.0.4'

export interface SherpaRuntimeBuild {
  platformKey: string
  archiveName: string
  archiveUrl: string
  archiveSha256: string
  archiveBytes: number
  cApiLibraryName: string
  onnxRuntimePrefix: string
}

export const SHERPA_RUNTIME_BUILDS: Record<string, SherpaRuntimeBuild> = {
  'win32-x64': {
    platformKey: 'win32-x64',
    archiveName: `sherpa-onnx-v${SHERPA_ONNX_VERSION}-win-x64-shared-MT-Release-lib.tar.bz2`,
    archiveUrl: `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${SHERPA_ONNX_VERSION}/sherpa-onnx-v${SHERPA_ONNX_VERSION}-win-x64-shared-MT-Release-lib.tar.bz2`,
    archiveSha256: '895a0160132486804490370626028fc97eac9c2fa3fcf6284b838ebbe4d15050',
    archiveBytes: 8_720_908,
    cApiLibraryName: 'sherpa-onnx-c-api.dll',
    onnxRuntimePrefix: 'onnxruntime'
  },
  'win32-arm64': {
    platformKey: 'win32-arm64',
    archiveName: `sherpa-onnx-v${SHERPA_ONNX_VERSION}-win-arm64-shared-MT-Release-lib.tar.bz2`,
    archiveUrl: `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${SHERPA_ONNX_VERSION}/sherpa-onnx-v${SHERPA_ONNX_VERSION}-win-arm64-shared-MT-Release-lib.tar.bz2`,
    archiveSha256: 'e8da283ed187faa322fe2037822e1cb91f37a78d83e31adb1d1961b8ab52a528',
    archiveBytes: 8_283_983,
    cApiLibraryName: 'sherpa-onnx-c-api.dll',
    onnxRuntimePrefix: 'onnxruntime'
  },
  'linux-x64': {
    platformKey: 'linux-x64',
    archiveName: `sherpa-onnx-v${SHERPA_ONNX_VERSION}-linux-x64-shared-lib.tar.bz2`,
    archiveUrl: `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${SHERPA_ONNX_VERSION}/sherpa-onnx-v${SHERPA_ONNX_VERSION}-linux-x64-shared-lib.tar.bz2`,
    archiveSha256: 'aa6c181dc00285bb56ad0c9d7dcce77e536d44e265f96cb87da29cc8761ab242',
    archiveBytes: 10_803_890,
    cApiLibraryName: 'libsherpa-onnx-c-api.so',
    onnxRuntimePrefix: 'libonnxruntime'
  },
  'linux-arm64': {
    platformKey: 'linux-arm64',
    archiveName: `sherpa-onnx-v${SHERPA_ONNX_VERSION}-linux-aarch64-shared-cpu-lib.tar.bz2`,
    archiveUrl: `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${SHERPA_ONNX_VERSION}/sherpa-onnx-v${SHERPA_ONNX_VERSION}-linux-aarch64-shared-cpu-lib.tar.bz2`,
    archiveSha256: '1d2aa0aa974438cca101bb7cbf54995bf305ac0f6992d058f2b3fe29b5c2008c',
    archiveBytes: 13_572_156,
    cApiLibraryName: 'libsherpa-onnx-c-api.so',
    onnxRuntimePrefix: 'libonnxruntime'
  },
  'darwin-arm64': {
    platformKey: 'darwin-arm64',
    archiveName: `sherpa-onnx-v${SHERPA_ONNX_VERSION}-osx-arm64-shared-lib.tar.bz2`,
    archiveUrl: `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${SHERPA_ONNX_VERSION}/sherpa-onnx-v${SHERPA_ONNX_VERSION}-osx-arm64-shared-lib.tar.bz2`,
    archiveSha256: '9a4eed2cc5315d1de1edd5bba8c826605f1c2e319410c50c900f1b5df172751c',
    archiveBytes: 9_616_335,
    cApiLibraryName: 'libsherpa-onnx-c-api.dylib',
    onnxRuntimePrefix: 'libonnxruntime'
  },
  'darwin-x64': {
    platformKey: 'darwin-x64',
    archiveName: `sherpa-onnx-v${SHERPA_ONNX_VERSION}-osx-x64-shared-lib.tar.bz2`,
    archiveUrl: `https://github.com/k2-fsa/sherpa-onnx/releases/download/v${SHERPA_ONNX_VERSION}/sherpa-onnx-v${SHERPA_ONNX_VERSION}-osx-x64-shared-lib.tar.bz2`,
    archiveSha256: 'eeec93f462987619adfa83799fecf81c7a919566909948f2bbfc241fba706397',
    archiveBytes: 11_005_587,
    cApiLibraryName: 'libsherpa-onnx-c-api.dylib',
    onnxRuntimePrefix: 'libonnxruntime'
  }
}

export interface LocalModelArchiveSource {
  kind: 'archive'
  archiveName: string
  archiveUrl: string
  archiveSha256: string
  archiveBytes: number
  extractedDirName: string
}

export interface LocalModelFileEntry {
  fileName: string
  url: string
  sha256: string
  bytes: number
}

export interface LocalModelFilesSource {
  kind: 'files'
  files: readonly LocalModelFileEntry[]
}

export type LocalAsrModelFamily = 'online-transducer' | 'sense-voice' | 'whisper'

export interface LocalAsrModelSpec {
  id: AiLocalAsrModelId
  label: string
  description: string
  family: LocalAsrModelFamily
  streaming: boolean
  sizeBytes: number
  requiredFiles: readonly string[]
  source: LocalModelArchiveSource | LocalModelFilesSource
}

export const LOCAL_ASR_MODELS: readonly LocalAsrModelSpec[] = [
  {
    id: 'zipformer-zh-en-streaming',
    label: '中英双语实时流式（Zipformer，128 MB）',
    description: '480ms 低延迟逐字实时上屏，内置标点预测',
    family: 'online-transducer',
    streaming: true,
    sizeBytes: 133_895_136,
    requiredFiles: ['encoder.int8.onnx', 'decoder.onnx', 'joiner.int8.onnx', 'tokens.txt'],
    source: {
      kind: 'archive',
      archiveName:
        'sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05.tar.bz2',
      archiveUrl:
        'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05.tar.bz2',
      archiveSha256: 'fa5f63d618e5a01526e275a358bb7772e403f84808a4769fba52cffd8160bf74',
      archiveBytes: 133_895_136,
      extractedDirName:
        'sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05'
    }
  },
  {
    id: 'sense-voice-int8',
    label: '多语种高精度（SenseVoiceSmall，158 MB）',
    description: '中文准确度高，支持标点与数字规范化，按停顿分段上屏',
    family: 'sense-voice',
    streaming: false,
    sizeBytes: 165_783_878,
    requiredFiles: ['model.int8.onnx', 'tokens.txt'],
    source: {
      kind: 'archive',
      archiveName: 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09.tar.bz2',
      archiveUrl:
        'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09.tar.bz2',
      archiveSha256: '7305f7905bfcf77fa0b39388a313f3da35c68d971661a65475b56fb2162c8e63',
      archiveBytes: 165_783_878,
      extractedDirName: 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09'
    }
  },
  {
    id: 'whisper-base-int8',
    label: 'OpenAI Whisper Base（int8，153 MB）',
    description: '轻量通用多语种，按停顿分段上屏并自动简繁归一',
    family: 'whisper',
    streaming: false,
    sizeBytes: 160_609_290,
    requiredFiles: ['base-encoder.int8.onnx', 'base-decoder.int8.onnx', 'base-tokens.txt'],
    source: {
      kind: 'files',
      files: [
        {
          fileName: 'base-encoder.int8.onnx',
          url: 'https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base/resolve/main/base-encoder.int8.onnx',
          sha256: '0b8fb1304b6109976038efff5ace81720e00386f3ff6b54ee8c75291ca0a1e11',
          bytes: 29_120_534
        },
        {
          fileName: 'base-decoder.int8.onnx',
          url: 'https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base/resolve/main/base-decoder.int8.onnx',
          sha256: '9759d217388a01b3a4c7c15533201067b48ae819c4daafc8624e64b9409dc02d',
          bytes: 130_672_026
        },
        {
          fileName: 'base-tokens.txt',
          url: 'https://huggingface.co/csukuangfj/sherpa-onnx-whisper-base/resolve/main/base-tokens.txt',
          sha256: 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126',
          bytes: 816_730
        }
      ]
    }
  },
  {
    id: 'whisper-small-int8',
    label: 'OpenAI Whisper Small（int8，358 MB）',
    description: '更高地理术语识别精度，按停顿分段上屏并自动简繁归一',
    family: 'whisper',
    streaming: false,
    sizeBytes: 375_485_327,
    requiredFiles: ['small-encoder.int8.onnx', 'small-decoder.int8.onnx', 'small-tokens.txt'],
    source: {
      kind: 'files',
      files: [
        {
          fileName: 'small-encoder.int8.onnx',
          url: 'https://huggingface.co/csukuangfj/sherpa-onnx-whisper-small/resolve/main/small-encoder.int8.onnx',
          sha256: '4cbe7b22fa9026b843b60a68640c747de05bafb1a11b57edc0e66c232d9f33a9',
          bytes: 112_442_483
        },
        {
          fileName: 'small-decoder.int8.onnx',
          url: 'https://huggingface.co/csukuangfj/sherpa-onnx-whisper-small/resolve/main/small-decoder.int8.onnx',
          sha256: 'acad50b5c782696e91b55914cc5ab4f756f1532f76e22aa6fc615f39fb69a8ee',
          bytes: 262_226_114
        },
        {
          fileName: 'small-tokens.txt',
          url: 'https://huggingface.co/csukuangfj/sherpa-onnx-whisper-small/resolve/main/small-tokens.txt',
          sha256: 'b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126',
          bytes: 816_730
        }
      ]
    }
  }
]

const APPROVED_DOWNLOAD_HOSTS = new Set([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'huggingface.co',
  'cdn-lfs.huggingface.co',
  'cdn-lfs-us-1.hf.co',
  'cas-bridge.xethub.hf.co'
])

export function isApprovedAsrDownloadUrl(rawUrl: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    return false
  }
  const hostname = parsed.hostname.toLowerCase()
  return APPROVED_DOWNLOAD_HOSTS.has(hostname) || hostname.endsWith('.hf.co')
}

export function normalizePlatformArch(arch: string): string {
  if (arch === 'x64' || arch === 'x86_64' || arch === 'amd64') {
    return 'x64'
  }
  if (arch === 'arm64' || arch === 'aarch64') {
    return 'arm64'
  }
  return arch
}

export function currentPlatformKey(
  platform: string = process.platform,
  arch: string = process.arch
): string {
  return `${platform}-${normalizePlatformArch(arch)}`
}

export function sherpaRuntimeBuildFor(
  platform: string = process.platform,
  arch: string = process.arch
): SherpaRuntimeBuild | null {
  return SHERPA_RUNTIME_BUILDS[currentPlatformKey(platform, arch)] ?? null
}

export function findLocalAsrModelSpec(id: AiLocalAsrModelId): LocalAsrModelSpec {
  const spec = LOCAL_ASR_MODELS.find(item => item.id === id)
  if (!spec) {
    throw new Error(`未知本地语音模型：${id}`)
  }
  return spec
}
