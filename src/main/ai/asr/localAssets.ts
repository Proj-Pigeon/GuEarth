import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'

import { net } from 'electron'

import type {
  AiLocalAsrActiveDownload,
  AiLocalAsrDownloadPhase,
  AiLocalAsrModelId,
  AiLocalAsrStatus
} from '../../../preload'
import {
  currentPlatformKey,
  findLocalAsrModelSpec,
  isApprovedAsrDownloadUrl,
  LOCAL_ASR_MODELS,
  SHERPA_ONNX_VERSION,
  sherpaRuntimeBuildFor
} from './localCatalog'
import type { LocalAsrModelSpec, SherpaRuntimeBuild } from './localCatalog'

const runFile = promisify(execFile)
const MAX_REDIRECTS = 6
const STAMP_FILE = '.stamp.json'
export const LOCAL_DOWNLOAD_PROGRESS_INTERVAL_MS = 120

function assertNotAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new Error('下载已取消')
  }
}

export interface LocalDownloadProgress {
  modelId: AiLocalAsrModelId
  phase: AiLocalAsrDownloadPhase
  receivedBytes: number
  totalBytes: number
}

export function createDownloadProgressThrottle(
  emit: (progress: LocalDownloadProgress) => void,
  intervalMs = LOCAL_DOWNLOAD_PROGRESS_INTERVAL_MS,
  now: () => number = () => Date.now()
): (progress: LocalDownloadProgress) => void {
  let lastModelId: AiLocalAsrModelId | null = null
  let lastPhase: AiLocalAsrDownloadPhase | null = null
  let lastReceived = -1
  let lastAt = 0
  return (progress: LocalDownloadProgress) => {
    const timestamp = now()
    const isComplete = progress.totalBytes > 0 && progress.receivedBytes >= progress.totalBytes
    const stateChanged = progress.modelId !== lastModelId || progress.phase !== lastPhase
    const completionChanged = isComplete && progress.receivedBytes !== lastReceived
    const intervalElapsed =
      timestamp - lastAt >= intervalMs && progress.receivedBytes !== lastReceived
    if (!stateChanged && !completionChanged && !intervalElapsed) {
      return
    }
    lastModelId = progress.modelId
    lastPhase = progress.phase
    lastReceived = progress.receivedBytes
    lastAt = timestamp
    emit(progress)
  }
}

interface AssetStamp {
  version: string
  sha256: string
  files: string[]
}

function tarCommand(): string {
  if (process.platform !== 'win32') {
    return 'tar'
  }
  const systemTar = join(process.env.SystemRoot ?? String.raw`C:\Windows`, 'System32', 'tar.exe')
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- SystemRoot 来自系统环境变量，仅探测系统自带 tar
  return existsSync(systemTar) ? systemTar : 'tar'
}

export function asrRootDir(userDataPath: string): string {
  return join(userDataPath, 'asr')
}

export function asrRuntimeDir(userDataPath: string): string {
  return join(asrRootDir(userDataPath), 'runtime')
}

export function asrModelDir(userDataPath: string, modelId: AiLocalAsrModelId): string {
  const spec = findLocalAsrModelSpec(modelId)
  const modelsRoot = resolve(asrRootDir(userDataPath), 'models')
  const targetDir = resolve(modelsRoot, spec.id)
  const rel = relative(modelsRoot, targetDir)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`非法的本地语音模型路径：${String(modelId)}`)
  }
  return targetDir
}

async function stampValid(
  dir: string,
  expectedSha256: string,
  requiredFiles: readonly string[]
): Promise<boolean> {
  const stampPath = join(dir, STAMP_FILE)
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- stampPath 由内部语音资源目录拼接
  if (!existsSync(stampPath)) {
    return false
  }
  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 仅读取语音资源目录内的校验标记
    const parsed = JSON.parse(await readFile(stampPath, 'utf8')) as Partial<AssetStamp>
    if (parsed.sha256 !== expectedSha256) {
      return false
    }
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 校验语音资源目录内的必需文件
    return requiredFiles.every(file => existsSync(join(dir, file)))
  } catch {
    return false
  }
}

export async function isRuntimeInstalled(
  userDataPath: string,
  runtime = sherpaRuntimeBuildFor()
): Promise<boolean> {
  if (!runtime) {
    return false
  }
  const dir = asrRuntimeDir(userDataPath)
  return stampValid(dir, runtime.archiveSha256, [runtime.cApiLibraryName])
}

export async function isModelInstalled(
  userDataPath: string,
  modelId: AiLocalAsrModelId
): Promise<boolean> {
  const spec = findLocalAsrModelSpec(modelId)
  const expectedSha =
    spec.source.kind === 'archive'
      ? spec.source.archiveSha256
      : spec.source.files.map(item => item.sha256).join(':')
  return stampValid(asrModelDir(userDataPath, modelId), expectedSha, spec.requiredFiles)
}

export async function getLocalAsrStatus(userDataPath: string): Promise<AiLocalAsrStatus> {
  const runtime = sherpaRuntimeBuildFor()
  const runtimeInstalled = await isRuntimeInstalled(userDataPath, runtime)
  const models = await Promise.all(
    LOCAL_ASR_MODELS.map(async spec => ({
      id: spec.id,
      label: spec.label,
      description: spec.description,
      sizeBytes: spec.sizeBytes,
      streaming: spec.streaming,
      installed: await isModelInstalled(userDataPath, spec.id)
    }))
  )
  return {
    supported: runtime !== null,
    platformKey: currentPlatformKey(),
    runtimeInstalled,
    models
  }
}

async function downloadAndVerifyFile(
  url: string,
  destination: string,
  expectedSha256: string,
  expectedBytes: number,
  signal: AbortSignal,
  onBytes: (received: number) => void
): Promise<void> {
  if (!isApprovedAsrDownloadUrl(url)) {
    throw new Error(`拒绝下载未经验证的地址：${url}`)
  }
  assertNotAborted(signal)
  const partPath = `${destination}.part`
  await rm(partPath, { force: true })
  assertNotAborted(signal)
  const hash = createHash('sha256')
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- partPath 位于受信任的下载工作目录
  const writer = createWriteStream(partPath)
  let earlyStreamError: Error | null = null
  const captureEarlyError = (error: Error): void => {
    earlyStreamError = error
  }
  writer.on('error', captureEarlyError)
  let received = 0

  try {
    await new Promise<void>((resolvePromise, rejectPromise) => {
      let settled = false
      let redirectCount = 0

      const fail = (error: Error): void => {
        if (settled) {
          return
        }
        settled = true
        signal.removeEventListener('abort', onAbort)
        try {
          request.abort()
        } catch {
          void 0
        }
        writer.destroy()
        rejectPromise(error)
      }

      const succeed = (): void => {
        if (settled) {
          return
        }
        settled = true
        signal.removeEventListener('abort', onAbort)
        resolvePromise()
      }

      const onAbort = (): void => {
        fail(new Error('下载已取消'))
      }

      const request = net.request({ url, redirect: 'manual' })
      request.setHeader('User-Agent', 'GuEarth-ASR-Fetch')

      writer.off('error', captureEarlyError)
      writer.on('error', error => {
        fail(error instanceof Error ? error : new Error(String(error)))
      })
      if (earlyStreamError) {
        fail(earlyStreamError)
        return
      }

      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })

      request.on('redirect', (_statusCode, _method, redirectUrl) => {
        redirectCount += 1
        if (redirectCount > MAX_REDIRECTS) {
          fail(new Error('下载重定向次数过多'))
          return
        }
        let resolvedUrl: string
        try {
          resolvedUrl = new URL(redirectUrl, url).href
        } catch {
          fail(new Error(`下载重定向地址无效：${redirectUrl}`))
          return
        }
        if (!isApprovedAsrDownloadUrl(resolvedUrl)) {
          fail(new Error(`拒绝下载未经验证的重定向地址：${resolvedUrl}`))
          return
        }
        request.followRedirect()
      })

      request.on('error', error => {
        fail(error instanceof Error ? error : new Error(String(error)))
      })

      request.on('response', response => {
        const statusCode = response.statusCode ?? 0
        if (statusCode < 200 || statusCode >= 300) {
          response.on('data', () => {})
          fail(new Error(`下载失败（HTTP ${statusCode}）`))
          return
        }
        response.on('data', (chunk: Buffer) => {
          if (settled || signal.aborted) {
            return
          }
          hash.update(chunk)
          received += chunk.byteLength
          onBytes(received)
          writer.write(chunk)
        })
        response.on('error', error => {
          fail(error instanceof Error ? error : new Error(String(error)))
        })
        response.on('aborted', () => {
          fail(new Error('下载连接意外中断'))
        })
        response.on('end', () => {
          if (settled) {
            return
          }
          writer.end((error?: Error | null) => {
            if (error) {
              fail(error)
            } else {
              succeed()
            }
          })
        })
      })

      request.end()
    })

    assertNotAborted(signal)
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- partPath 位于受信任的下载工作目录
    const actualBytes = (await stat(partPath)).size
    if (expectedBytes > 0 && actualBytes !== expectedBytes) {
      throw new Error(`文件大小校验失败（期望 ${expectedBytes}，实际 ${actualBytes}）`)
    }
    const digest = hash.digest('hex')
    if (digest !== expectedSha256) {
      throw new Error('文件 SHA-256 校验失败，已丢弃损坏文件')
    }
    assertNotAborted(signal)
    await rm(destination, { force: true })
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 校验通过后把临时文件重命名到目标路径
    await rename(partPath, destination)
  } catch (error) {
    writer.destroy()
    await rm(partPath, { force: true }).catch(() => {})
    throw error
  }
}

async function copyDirectoryContents(
  sourceDir: string,
  targetDir: string,
  signal: AbortSignal
): Promise<void> {
  assertNotAborted(signal)
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- 目标目录由受信任的安装流程拼接
  await mkdir(targetDir, { recursive: true })
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- sourceDir 为下载解压后的工作目录
  const entries = await readdir(sourceDir, { withFileTypes: true })
  for (const entry of entries) {
    assertNotAborted(signal)
    const from = join(sourceDir, entry.name)
    const to = join(targetDir, entry.name)
    if (entry.isDirectory()) {
      await copyDirectoryContents(from, to, signal)
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      await copyFile(from, to)
    }
  }
}

async function commitStagedDirectory(
  sourceDir: string,
  targetDir: string,
  stamp: AssetStamp,
  signal: AbortSignal,
  requiredFiles: readonly string[] = []
): Promise<void> {
  assertNotAborted(signal)
  const readyDir = `${sourceDir}-ready`
  await rm(readyDir, { recursive: true, force: true })
  await copyDirectoryContents(sourceDir, readyDir, signal)
  assertNotAborted(signal)
  for (const fileName of requiredFiles) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 校验暂存目录内的模型必需文件
    if (!existsSync(join(readyDir, fileName))) {
      throw new Error(`模型文件缺失：${fileName}`)
    }
  }
  assertNotAborted(signal)
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- 写入暂存目录内的校验标记
  await writeFile(join(readyDir, STAMP_FILE), JSON.stringify(stamp, null, 2), 'utf8')
  assertNotAborted(signal)
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- 目标目录由受信任的安装流程拼接
  await mkdir(dirname(targetDir), { recursive: true })
  await rm(targetDir, { recursive: true, force: true })
  try {
    assertNotAborted(signal)
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- 暂存目录校验完成后提交到目标路径
    await rename(readyDir, targetDir)
  } catch (error) {
    await rm(targetDir, { recursive: true, force: true }).catch(() => {})
    throw error
  }
}

async function findNestedDirectory(
  baseDir: string,
  targetFileName: string
): Promise<string | null> {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- baseDir 为受信任的解压工作目录
  const entries = await readdir(baseDir, { withFileTypes: true })
  if (entries.some(entry => entry.isFile() && entry.name === targetFileName)) {
    return baseDir
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const nested = await findNestedDirectory(join(baseDir, entry.name), targetFileName)
      if (nested) {
        return nested
      }
    }
  }
  return null
}

async function extractTarBz2(
  archivePath: string,
  destinationDir: string,
  signal: AbortSignal
): Promise<void> {
  assertNotAborted(signal)
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- destinationDir 为受信任的解压目标目录
  await mkdir(destinationDir, { recursive: true })
  try {
    await runFile(tarCommand(), ['-xf', archivePath, '-C', destinationDir], {
      windowsHide: true,
      signal
    })
  } catch (error) {
    if (signal.aborted) {
      throw new Error('下载已取消', { cause: error })
    }
    throw error
  }
  assertNotAborted(signal)
}

async function installRuntime(
  userDataPath: string,
  runtime: SherpaRuntimeBuild,
  modelId: AiLocalAsrModelId,
  signal: AbortSignal,
  baseBytes: number,
  totalBytes: number,
  onProgress: (progress: LocalDownloadProgress) => void
): Promise<void> {
  const root = asrRootDir(userDataPath)
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- root 位于 userData 下的语音资源目录
  await mkdir(root, { recursive: true })
  const workDir = await mkdtemp(join(root, '.runtime-'))
  try {
    const archivePath = join(workDir, runtime.archiveName)
    await downloadAndVerifyFile(
      runtime.archiveUrl,
      archivePath,
      runtime.archiveSha256,
      runtime.archiveBytes,
      signal,
      received => {
        onProgress({
          modelId,
          phase: 'downloading',
          receivedBytes: baseBytes + received,
          totalBytes
        })
      }
    )
    onProgress({
      modelId,
      phase: 'extracting',
      receivedBytes: baseBytes + runtime.archiveBytes,
      totalBytes
    })
    const extractDir = join(workDir, 'out')
    await extractTarBz2(archivePath, extractDir, signal)
    const libDir = await findNestedDirectory(extractDir, runtime.cApiLibraryName)
    if (!libDir) {
      throw new Error(`运行时压缩包中未找到 ${runtime.cApiLibraryName}`)
    }
    const stamp: AssetStamp = {
      version: SHERPA_ONNX_VERSION,
      sha256: runtime.archiveSha256,
      files: [runtime.cApiLibraryName]
    }
    await commitStagedDirectory(libDir, asrRuntimeDir(userDataPath), stamp, signal, [
      runtime.cApiLibraryName
    ])
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

async function installModel(
  userDataPath: string,
  spec: LocalAsrModelSpec,
  signal: AbortSignal,
  baseBytes: number,
  totalBytes: number,
  onProgress: (progress: LocalDownloadProgress) => void
): Promise<void> {
  const root = asrRootDir(userDataPath)
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- root 位于 userData 下的语音资源目录
  await mkdir(root, { recursive: true })
  const workDir = await mkdtemp(join(root, `.model-${spec.id}-`))
  const targetDir = asrModelDir(userDataPath, spec.id)
  try {
    if (spec.source.kind === 'archive') {
      const archivePath = join(workDir, spec.source.archiveName)
      await downloadAndVerifyFile(
        spec.source.archiveUrl,
        archivePath,
        spec.source.archiveSha256,
        spec.source.archiveBytes,
        signal,
        received => {
          onProgress({
            modelId: spec.id,
            phase: 'downloading',
            receivedBytes: baseBytes + received,
            totalBytes
          })
        }
      )
      onProgress({ modelId: spec.id, phase: 'extracting', receivedBytes: totalBytes, totalBytes })
      const extractDir = join(workDir, 'out')
      await extractTarBz2(archivePath, extractDir, signal)
      const modelSourceDir = await findNestedDirectory(extractDir, spec.requiredFiles[0])
      if (!modelSourceDir) {
        throw new Error(`模型压缩包中未找到 ${spec.requiredFiles[0]}`)
      }
      const stamp: AssetStamp = {
        version: SHERPA_ONNX_VERSION,
        sha256: spec.source.archiveSha256,
        files: [...spec.requiredFiles]
      }
      await commitStagedDirectory(modelSourceDir, targetDir, stamp, signal, spec.requiredFiles)
      return
    }
    const stagingDir = join(workDir, 'files')
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- stagingDir 位于受信任的下载工作目录
    await mkdir(stagingDir, { recursive: true })
    let completed = 0
    for (const entry of spec.source.files) {
      assertNotAborted(signal)
      const destination = join(stagingDir, entry.fileName)
      const offset = baseBytes + completed
      await downloadAndVerifyFile(
        entry.url,
        destination,
        entry.sha256,
        entry.bytes,
        signal,
        received => {
          onProgress({
            modelId: spec.id,
            phase: 'downloading',
            receivedBytes: offset + received,
            totalBytes
          })
        }
      )
      completed += entry.bytes
    }
    assertNotAborted(signal)
    onProgress({ modelId: spec.id, phase: 'verifying', receivedBytes: totalBytes, totalBytes })
    const stamp: AssetStamp = {
      version: SHERPA_ONNX_VERSION,
      sha256: spec.source.files.map(item => item.sha256).join(':'),
      files: [...spec.requiredFiles]
    }
    await commitStagedDirectory(stagingDir, targetDir, stamp, signal, spec.requiredFiles)
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {})
  }
}

interface ActiveDownloadTask {
  controller: AbortController
  progress: AiLocalAsrActiveDownload
}

export class LocalAsrAssetManager {
  private readonly userDataPath: string
  private activeTask: ActiveDownloadTask | null = null
  private deletingCount = 0

  constructor(userDataPath: string) {
    this.userDataPath = userDataPath
  }

  async status(): Promise<AiLocalAsrStatus> {
    const base = await getLocalAsrStatus(this.userDataPath)
    return {
      ...base,
      activeDownload: this.activeTask ? { ...this.activeTask.progress } : null
    }
  }

  cancelDownload(): void {
    this.activeTask?.controller.abort()
  }

  async resolveReadyPaths(modelId: AiLocalAsrModelId): Promise<{
    runtimeDir: string
    cApiLibraryPath: string
    onnxRuntimePrefix: string
    modelDir: string
    spec: LocalAsrModelSpec
  }> {
    if (this.deletingCount > 0) {
      throw new Error('正在删除本地语音模型，请稍后再试')
    }
    const runtime = sherpaRuntimeBuildFor()
    if (!runtime) {
      throw new Error('当前设备暂不支持本地语音模型')
    }
    const spec = findLocalAsrModelSpec(modelId)
    if (!(await isRuntimeInstalled(this.userDataPath, runtime))) {
      throw new Error('本地语音组件尚未下载，请在设置中重新下载模型')
    }
    if (!(await isModelInstalled(this.userDataPath, modelId))) {
      throw new Error(`模型「${spec.label}」尚未下载，请先在设置中下载`)
    }
    const runtimeDir = asrRuntimeDir(this.userDataPath)
    return {
      runtimeDir,
      cApiLibraryPath: join(runtimeDir, runtime.cApiLibraryName),
      onnxRuntimePrefix: runtime.onnxRuntimePrefix,
      modelDir: asrModelDir(this.userDataPath, modelId),
      spec
    }
  }

  async downloadModel(
    modelId: AiLocalAsrModelId,
    onProgress: (progress: LocalDownloadProgress) => void
  ): Promise<AiLocalAsrStatus> {
    if (this.deletingCount > 0) {
      throw new Error('正在删除本地语音模型，请稍后再试')
    }
    if (this.activeTask) {
      throw new Error('已有本地模型正在下载中')
    }
    const runtime = sherpaRuntimeBuildFor()
    if (!runtime) {
      throw new Error(`当前平台（${currentPlatformKey()}）暂不支持本地语音模型`)
    }
    const spec = findLocalAsrModelSpec(modelId)
    const controller = new AbortController()
    const task: ActiveDownloadTask = {
      controller,
      progress: {
        modelId: spec.id,
        phase: 'downloading',
        receivedBytes: 0,
        totalBytes: spec.sizeBytes
      }
    }
    this.activeTask = task
    try {
      assertNotAborted(controller.signal)
      const needRuntime = !(await isRuntimeInstalled(this.userDataPath, runtime))
      assertNotAborted(controller.signal)
      const needModel = !(await isModelInstalled(this.userDataPath, spec.id))
      assertNotAborted(controller.signal)
      const totalBytes = (needRuntime ? runtime.archiveBytes : 0) + (needModel ? spec.sizeBytes : 0)
      const initialProgress: LocalDownloadProgress = {
        modelId: spec.id,
        phase: 'downloading',
        receivedBytes: 0,
        totalBytes
      }
      task.progress = { ...initialProgress }
      const reportProgress = createDownloadProgressThrottle(progress => {
        if (this.activeTask !== task || controller.signal.aborted) {
          return
        }
        task.progress = { ...progress }
        onProgress(progress)
      })
      reportProgress(initialProgress)
      let baseBytes = 0
      if (needRuntime) {
        await installRuntime(
          this.userDataPath,
          runtime,
          spec.id,
          controller.signal,
          baseBytes,
          totalBytes,
          reportProgress
        )
        baseBytes += runtime.archiveBytes
      }
      if (needModel) {
        await installModel(
          this.userDataPath,
          spec,
          controller.signal,
          baseBytes,
          totalBytes,
          reportProgress
        )
      }
      assertNotAborted(controller.signal)
      return await getLocalAsrStatus(this.userDataPath)
    } finally {
      if (this.activeTask === task) {
        this.activeTask = null
      }
    }
  }

  async deleteModel(
    modelId: AiLocalAsrModelId,
    beforeRemove?: (context: { removingLastModel: boolean }) => Promise<void>
  ): Promise<AiLocalAsrStatus> {
    const spec = findLocalAsrModelSpec(modelId)
    if (this.activeTask) {
      throw new Error('正在下载本地语音模型，请先等待完成或取消下载后再删除')
    }
    if (this.deletingCount > 0) {
      throw new Error('正在删除本地语音模型，请稍后再试')
    }
    this.deletingCount += 1
    try {
      const currentStatus = await getLocalAsrStatus(this.userDataPath)
      const removingLastModel = currentStatus.models.every(
        model => model.id === spec.id || !model.installed
      )
      if (beforeRemove) {
        await beforeRemove({ removingLastModel })
      }
      await rm(asrModelDir(this.userDataPath, spec.id), { recursive: true, force: true })
      const status = await this.status()
      if (status.models.every(model => !model.installed)) {
        await rm(asrRuntimeDir(this.userDataPath), { recursive: true, force: true })
      }
      return await this.status()
    } finally {
      this.deletingCount -= 1
    }
  }
}
