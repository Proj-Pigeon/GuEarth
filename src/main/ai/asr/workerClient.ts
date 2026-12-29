import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'

import type { AiLocalAsrModelId } from '../../../preload'
import type { SherpaModelLoadOptions } from './sherpaFfi'
import type { AsrWorkerRequest, AsrWorkerResponse } from './worker'

const REQUEST_TIMEOUT_MS = 60_000
const IDLE_UNLOAD_MS = 5 * 60_000

type AsrWorkerRequestBody =
  | { op: 'load'; payload: SherpaModelLoadOptions }
  | { op: 'startStream' }
  | { op: 'acceptWaveform'; payload: { pcm16: Uint8Array; sampleRate: number } }
  | { op: 'finishStream' }
  | { op: 'transcribeOffline'; payload: { pcm16: Uint8Array; sampleRate: number } }
  | { op: 'unload' }

interface PendingRequest {
  worker: Worker
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

function defaultWorkerPath(): string {
  if (typeof __dirname === 'string') {
    return join(__dirname, 'asrWorker.js')
  }
  return join(import.meta.dirname, 'asrWorker.js')
}

export type AsrWorkerFactory = (workerPath: string) => Worker

export class AsrWorkerClient {
  private readonly workerPath: string
  private readonly workerFactory?: AsrWorkerFactory
  private worker: Worker | null = null
  private unloadPromise: Promise<void> | null = null
  private loadedModelId: AiLocalAsrModelId | null = null
  private idleTimer: NodeJS.Timeout | null = null
  private nextRequestId = 1
  private readonly pending = new Map<number, PendingRequest>()

  constructor(workerPath = defaultWorkerPath(), workerFactory?: AsrWorkerFactory) {
    this.workerPath = workerPath
    this.workerFactory = workerFactory
  }

  getLoadedModelId(): AiLocalAsrModelId | null {
    return this.loadedModelId
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  private scheduleIdleUnload(): void {
    this.clearIdleTimer()
    this.idleTimer = setTimeout(() => {
      void this.unload()
    }, IDLE_UNLOAD_MS)
    this.idleTimer.unref()
  }

  private rejectPendingForWorker(targetWorker: Worker, error: Error): void {
    for (const [id, entry] of this.pending) {
      if (entry.worker !== targetWorker) {
        continue
      }
      clearTimeout(entry.timer)
      this.pending.delete(id)
      entry.reject(error)
    }
  }

  private hasPendingForWorker(targetWorker: Worker): boolean {
    for (const entry of this.pending.values()) {
      if (entry.worker === targetWorker) {
        return true
      }
    }
    return false
  }

  private ensureWorker(): Worker {
    if (this.worker) {
      return this.worker
    }
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- workerPath 由打包目录或 __dirname 推导
    if (!this.workerFactory && !existsSync(this.workerPath)) {
      throw new Error('本地语音工作线程文件缺失，请重新构建应用')
    }
    const worker = this.workerFactory
      ? this.workerFactory(this.workerPath)
      : new Worker(this.workerPath)
    worker.on('message', (response: AsrWorkerResponse) => {
      const entry = this.pending.get(response.id)
      if (entry?.worker !== worker) {
        return
      }
      clearTimeout(entry.timer)
      this.pending.delete(response.id)
      if (response.ok) {
        entry.resolve(response.result)
      } else {
        entry.reject(new Error(response.error))
      }
    })
    worker.on('error', error => {
      if (this.worker === worker) {
        this.worker = null
        this.loadedModelId = null
      }
      this.rejectPendingForWorker(worker, error instanceof Error ? error : new Error(String(error)))
    })
    worker.on('exit', code => {
      if (this.worker === worker) {
        this.worker = null
        this.loadedModelId = null
      }
      if (this.hasPendingForWorker(worker)) {
        this.rejectPendingForWorker(worker, new Error(`本地语音工作线程已退出（code=${code}）`))
      }
    })
    this.worker = worker
    return worker
  }

  private sendToWorker<T>(
    worker: Worker,
    body: AsrWorkerRequestBody,
    timeoutMs = REQUEST_TIMEOUT_MS
  ): Promise<T> {
    const id = this.nextRequestId
    this.nextRequestId += 1
    const request: AsrWorkerRequest = { ...body, id }
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`本地语音识别超时（${body.op}）`))
      }, timeoutMs)
      timer.unref()
      this.pending.set(id, {
        worker,
        resolve: value => {
          resolve(value as T)
        },
        reject,
        timer
      })
      worker.postMessage(request)
    })
  }

  private send<T>(body: AsrWorkerRequestBody, timeoutMs = REQUEST_TIMEOUT_MS): Promise<T> {
    return this.sendToWorker<T>(this.ensureWorker(), body, timeoutMs)
  }

  private async waitForUnload(): Promise<void> {
    while (this.unloadPromise) {
      await this.unloadPromise
    }
  }

  async ensureLoaded(modelId: AiLocalAsrModelId, options: SherpaModelLoadOptions): Promise<void> {
    this.clearIdleTimer()
    await this.waitForUnload()
    if (this.worker && this.loadedModelId === modelId) {
      return
    }
    this.loadedModelId = null
    await this.send<boolean>({ op: 'load', payload: options })
    this.loadedModelId = modelId
  }

  releaseSession(): void {
    if (this.worker && !this.unloadPromise) {
      this.scheduleIdleUnload()
    }
  }

  async startStream(): Promise<void> {
    this.clearIdleTimer()
    await this.waitForUnload()
    await this.send<boolean>({ op: 'startStream' })
  }

  async acceptWaveform(
    pcm16: Uint8Array,
    sampleRate = 16_000
  ): Promise<{ committedText: string; partialText: string }> {
    await this.waitForUnload()
    return this.send<{ committedText: string; partialText: string }>({
      op: 'acceptWaveform',
      payload: { pcm16, sampleRate }
    })
  }

  async finishStream(): Promise<string> {
    await this.waitForUnload()
    const text = await this.send<string>({ op: 'finishStream' })
    this.scheduleIdleUnload()
    return text
  }

  async transcribeOffline(pcm16: Uint8Array, sampleRate = 16_000): Promise<string> {
    await this.waitForUnload()
    const text = await this.send<string>({
      op: 'transcribeOffline',
      payload: { pcm16, sampleRate }
    })
    this.scheduleIdleUnload()
    return text
  }

  async unload(): Promise<void> {
    this.clearIdleTimer()
    if (this.unloadPromise) {
      await this.unloadPromise
      if (!this.worker) {
        return
      }
    }
    const worker = this.worker
    this.worker = null
    this.loadedModelId = null
    if (!worker) {
      return
    }
    const task = (async () => {
      try {
        await this.sendToWorker<boolean>(worker, { op: 'unload' }, 3000)
      } catch {
        void 0
      } finally {
        await worker.terminate().catch(() => {})
      }
    })()
    this.unloadPromise = task
    try {
      await task
    } finally {
      if (this.unloadPromise === task) {
        this.unloadPromise = null
      }
    }
  }

  async forceTerminate(): Promise<void> {
    this.clearIdleTimer()
    const worker = this.worker
    this.worker = null
    this.loadedModelId = null
    if (worker) {
      this.rejectPendingForWorker(worker, new Error('语音工作线程已销毁'))
      await worker.terminate().catch(() => {})
    }
    if (this.unloadPromise) {
      await this.unloadPromise.catch(() => {})
    }
  }
}
