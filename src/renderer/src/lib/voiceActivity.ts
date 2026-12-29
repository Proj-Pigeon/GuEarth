import { ASR_SAMPLE_RATE_HZ, encodePcm16, encodePcm16WavChunks } from '../../../common/asrWav'

export const MIN_SPEECH_DURATION_MS = 240
export const SILENCE_SPLIT_DURATION_MS = 480
export const MAX_SEGMENT_DURATION_MS = 25_000
const PRE_ROLL_DURATION_MS = 150
const MINIMUM_SPEECH_BAND_RATIO = 0.6
const MINIMUM_SPEECH_RMS = 0.006
const NOISE_FLOOR_MULTIPLIER = 3
const NOISE_FLOOR_SMOOTHING = 0.04
const SPEECH_BAND_START_HZ = 80
const SPEECH_BAND_END_HZ = 4000
const SPEECH_GAP_TOLERANCE_MS = 200
const SPECTRUM_END_HZ = 8000

export interface VoiceActivitySnapshot {
  speechDurationMs: number
  voiceDetected: boolean
}

export function computeRms(samples: Float32Array): number {
  if (samples.length === 0) {
    return 0
  }
  let sumOfSquares = 0
  for (const sample of samples) {
    sumOfSquares += sample * sample
  }
  return Math.sqrt(sumOfSquares / samples.length)
}

function speechBandRatio(frequencies: Float32Array, sampleRateHz: number): number {
  const binWidthHz = sampleRateHz / (frequencies.length * 2)
  if (!Number.isFinite(binWidthHz) || binWidthHz <= 0) {
    return 0
  }
  const startBin = Math.ceil(SPEECH_BAND_START_HZ / binWidthHz)
  const speechEndBin = Math.min(frequencies.length - 1, Math.floor(SPEECH_BAND_END_HZ / binWidthHz))
  const endBin = Math.min(frequencies.length - 1, Math.floor(SPECTRUM_END_HZ / binWidthHz))
  if (startBin > speechEndBin || speechEndBin > endBin) {
    return 0
  }
  let totalEnergy = 0
  let speechEnergy = 0
  for (let index = startBin; index <= endBin; index += 1) {
    const decibels = frequencies[index]
    if (decibels === undefined || !Number.isFinite(decibels)) {
      continue
    }
    const energy = 10 ** (decibels / 10)
    totalEnergy += energy
    if (index <= speechEndBin) {
      speechEnergy += energy
    }
  }
  return totalEnergy === 0 ? 0 : speechEnergy / totalEnergy
}

export class VoiceActivityDetector {
  private currentSpeechDurationMs = 0
  private longestSpeechDurationMs = 0
  private noiseFloor = 0.001
  private silenceDurationMs = 0

  observe(
    samples: Float32Array,
    frequencies: Float32Array,
    sampleRateHz: number,
    frameDurationMs: number
  ): { isSpeech: boolean; snapshot: VoiceActivitySnapshot } {
    if (
      samples.length === 0 ||
      !Number.isFinite(sampleRateHz) ||
      sampleRateHz <= 0 ||
      !Number.isFinite(frameDurationMs) ||
      frameDurationMs <= 0
    ) {
      return { isSpeech: false, snapshot: this.snapshot() }
    }
    const level = computeRms(samples)
    const requiredLevel = Math.max(MINIMUM_SPEECH_RMS, this.noiseFloor * NOISE_FLOOR_MULTIPLIER)
    const bandOk =
      frequencies.length === 0 ||
      speechBandRatio(frequencies, sampleRateHz) >= MINIMUM_SPEECH_BAND_RATIO
    const isSpeech = level >= requiredLevel && bandOk

    if (isSpeech) {
      this.currentSpeechDurationMs += frameDurationMs
      this.silenceDurationMs = 0
      this.longestSpeechDurationMs = Math.max(
        this.longestSpeechDurationMs,
        this.currentSpeechDurationMs
      )
      return { isSpeech: true, snapshot: this.snapshot() }
    }

    this.noiseFloor += (level - this.noiseFloor) * NOISE_FLOOR_SMOOTHING
    this.silenceDurationMs += frameDurationMs
    if (this.silenceDurationMs > SPEECH_GAP_TOLERANCE_MS) {
      this.currentSpeechDurationMs = 0
    }
    return { isSpeech: false, snapshot: this.snapshot() }
  }

  snapshot(): VoiceActivitySnapshot {
    return {
      speechDurationMs: Math.round(this.longestSpeechDurationMs),
      voiceDetected: this.longestSpeechDurationMs >= MIN_SPEECH_DURATION_MS
    }
  }

  reset(): void {
    this.currentSpeechDurationMs = 0
    this.longestSpeechDurationMs = 0
    this.noiseFloor = 0.001
    this.silenceDurationMs = 0
  }
}

export interface UtteranceSegment {
  index: number
  wavBytes: Uint8Array
  durationMs: number
}

export interface UtteranceSegmenterOptions {
  sampleRateHz?: number
  minSpeechMs?: number
  silenceSplitMs?: number
  maxSegmentMs?: number
  preRollMs?: number
}

export class UtteranceSegmenter {
  private readonly sampleRateHz: number
  private readonly minSpeechMs: number
  private readonly silenceSplitMs: number
  private readonly maxSegmentMs: number
  private readonly preRollMaxBytes: number
  private readonly preRollChunks: Uint8Array[] = []
  private preRollBytes = 0
  private activeChunks: Uint8Array[] = []
  private activeBytes = 0
  private activeSpeechMs = 0
  private activeTotalMs = 0
  private trailingSilenceMs = 0
  private inSpeech = false
  private nextIndex = 0

  constructor(options: UtteranceSegmenterOptions = {}) {
    this.sampleRateHz = options.sampleRateHz ?? ASR_SAMPLE_RATE_HZ
    this.minSpeechMs = options.minSpeechMs ?? MIN_SPEECH_DURATION_MS
    this.silenceSplitMs = options.silenceSplitMs ?? SILENCE_SPLIT_DURATION_MS
    this.maxSegmentMs = options.maxSegmentMs ?? MAX_SEGMENT_DURATION_MS
    const preRollMs = options.preRollMs ?? PRE_ROLL_DURATION_MS
    this.preRollMaxBytes = Math.round((this.sampleRateHz * 2 * preRollMs) / 1000)
  }

  private pushPreRoll(pcm16: Uint8Array): void {
    this.preRollChunks.push(pcm16)
    this.preRollBytes += pcm16.byteLength
    while (this.preRollBytes > this.preRollMaxBytes && this.preRollChunks.length > 0) {
      const dropped = this.preRollChunks.shift()
      if (dropped) {
        this.preRollBytes -= dropped.byteLength
      }
    }
  }

  private clearActiveSegment(): void {
    this.activeChunks = []
    this.activeBytes = 0
    this.activeSpeechMs = 0
    this.activeTotalMs = 0
    this.trailingSilenceMs = 0
    this.inSpeech = false
    this.preRollChunks.length = 0
    this.preRollBytes = 0
  }

  private buildCurrentSegment(): UtteranceSegment {
    const wavBytes = encodePcm16WavChunks(this.activeChunks, this.sampleRateHz)
    const durationMs = Math.max(1, Math.round(this.activeTotalMs))
    const index = this.nextIndex
    this.nextIndex += 1
    this.clearActiveSegment()
    return { index, wavBytes, durationMs }
  }

  pushSamples(samples16k: Float32Array, isSpeech: boolean): UtteranceSegment | null {
    if (samples16k.length === 0) {
      return null
    }
    const pcm16 = encodePcm16(samples16k)
    return this.pushPcm16(pcm16, (samples16k.length / this.sampleRateHz) * 1000, isSpeech)
  }

  pushPcm16(pcm16: Uint8Array, durationMs: number, isSpeech: boolean): UtteranceSegment | null {
    if (pcm16.byteLength === 0 || durationMs <= 0) {
      return null
    }
    if (!this.inSpeech) {
      if (!isSpeech) {
        this.pushPreRoll(pcm16)
        return null
      }
      this.inSpeech = true
      this.activeChunks = [...this.preRollChunks, pcm16]
      this.activeBytes = this.preRollBytes + pcm16.byteLength
      this.activeTotalMs = (this.preRollBytes / (this.sampleRateHz * 2)) * 1000 + durationMs
      this.activeSpeechMs = durationMs
      this.trailingSilenceMs = 0
      this.preRollChunks.length = 0
      this.preRollBytes = 0
      return null
    }

    this.activeChunks.push(pcm16)
    this.activeBytes += pcm16.byteLength
    this.activeTotalMs += durationMs
    if (isSpeech) {
      this.activeSpeechMs += durationMs
      this.trailingSilenceMs = 0
    } else {
      this.trailingSilenceMs += durationMs
    }

    const reachedMax = this.activeTotalMs >= this.maxSegmentMs
    const reachedSplit =
      this.trailingSilenceMs >= this.silenceSplitMs && this.activeSpeechMs >= this.minSpeechMs
    if (reachedMax || reachedSplit) {
      if (this.activeSpeechMs < this.minSpeechMs) {
        if (reachedMax) {
          this.clearActiveSegment()
        }
        return null
      }
      return this.buildCurrentSegment()
    }
    return null
  }

  flushTail(): { wavBytes: Uint8Array; voiceDetected: boolean } | null {
    if (this.activeBytes === 0) {
      return null
    }
    const voiceDetected = this.activeSpeechMs >= this.minSpeechMs
    const segment = this.buildCurrentSegment()
    return { wavBytes: segment.wavBytes, voiceDetected }
  }

  reset(): void {
    this.preRollChunks.length = 0
    this.preRollBytes = 0
    this.activeChunks = []
    this.activeBytes = 0
    this.activeSpeechMs = 0
    this.activeTotalMs = 0
    this.trailingSilenceMs = 0
    this.inSpeech = false
    this.nextIndex = 0
  }
}
