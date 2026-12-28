import { parentPort } from 'node:worker_threads'

import { SherpaAsrEngine } from './sherpaFfi'
import type { SherpaModelLoadOptions } from './sherpaFfi'
import { normalizeWhisperChinese } from './traditionalToSimplified'
import { int16ToFloat32 } from './wav'

export type AsrWorkerRequest =
  | { id: number; op: 'load'; payload: SherpaModelLoadOptions }
  | { id: number; op: 'startStream' }
  | { id: number; op: 'acceptWaveform'; payload: { pcm16: Uint8Array; sampleRate: number } }
  | { id: number; op: 'finishStream' }
  | { id: number; op: 'transcribeOffline'; payload: { pcm16: Uint8Array; sampleRate: number } }
  | { id: number; op: 'unload' }

export type AsrWorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: string }

const engine = new SherpaAsrEngine()
let queue: Promise<void> = Promise.resolve()

function dispatch(request: AsrWorkerRequest): unknown {
  switch (request.op) {
    case 'load': {
      engine.load(request.payload)
      return true
    }
    case 'startStream': {
      engine.startStream()
      return true
    }
    case 'acceptWaveform': {
      const samples = int16ToFloat32(request.payload.pcm16)
      return engine.acceptWaveform(samples, request.payload.sampleRate)
    }
    case 'finishStream': {
      return engine.finishStream()
    }
    case 'transcribeOffline': {
      const samples = int16ToFloat32(request.payload.pcm16)
      const text = engine.transcribeOffline(samples, request.payload.sampleRate)
      return engine.family() === 'whisper' ? normalizeWhisperChinese(text) : text
    }
    case 'unload': {
      engine.unload()
      return true
    }
  }
}

if (parentPort) {
  parentPort.on('message', (request: AsrWorkerRequest) => {
    queue = queue
      .then(() => {
        try {
          const result = dispatch(request)
          parentPort?.postMessage({ id: request.id, ok: true, result } satisfies AsrWorkerResponse)
        } catch (error) {
          parentPort?.postMessage({
            id: request.id,
            ok: false,
            error: error instanceof Error ? error.message : String(error)
          } satisfies AsrWorkerResponse)
        }
      })
      .catch(() => {})
  })
}
