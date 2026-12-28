import { ASR_SAMPLE_RATE_HZ, encodePcm16, resampleMonoLinear } from '../../../common/asrWav'
import { VoiceActivityDetector } from './voiceActivity'

export interface MicrophoneSelection {
  microphoneDeviceId: string
  microphoneLabel: string
}

export interface MicrophoneDeviceOption {
  deviceId: string
  label: string
}

export interface MicrophoneLevelMonitorController {
  stop: () => void
}

export interface CapturedAudioFrame {
  samples16k: Float32Array
  pcm16: Uint8Array
  durationMs: number
  isSpeech: boolean
}

export interface VoiceCaptureController {
  stop: () => void
  hasVoiceDetected: () => boolean
}

const TARGET_FRAME_SAMPLES = 1600
const PROCESSOR_BUFFER_SIZE = 2048
const MIC_LEVEL_INTERVAL_MS = 80
const MIC_LEVEL_FFT_SIZE = 1024
const MIC_LEVEL_GAIN = 5

const BASE_AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  autoGainControl: true,
  echoCancellation: true,
  noiseSuppression: true
}

function isVirtualDefaultDeviceId(deviceId: string): boolean {
  return deviceId === 'default' || deviceId === 'communications'
}

function normalizeDeviceLabel(label: string): string {
  return label.trim().toLowerCase()
}

export function resolveMicrophoneDeviceId(
  selection: Partial<MicrophoneSelection> | undefined,
  devices: readonly MicrophoneDeviceOption[]
): string {
  const wantedId = selection?.microphoneDeviceId?.trim() ?? ''
  const wantedLabel = selection?.microphoneLabel?.trim() ?? ''
  if (!wantedId && !wantedLabel) {
    return ''
  }
  if (wantedId && devices.some(device => device.deviceId === wantedId)) {
    return wantedId
  }
  if (!wantedLabel) {
    return ''
  }
  const exactMatch = devices.find(device => device.label.trim() === wantedLabel)
  if (exactMatch) {
    return exactMatch.deviceId
  }
  const lowerWanted = normalizeDeviceLabel(wantedLabel)
  const fuzzyMatch = devices.find(device => normalizeDeviceLabel(device.label) === lowerWanted)
  return fuzzyMatch?.deviceId ?? ''
}

function toMicrophoneOptions(devices: readonly MediaDeviceInfo[]): MicrophoneDeviceOption[] {
  const seen = new Set<string>()
  const options: MicrophoneDeviceOption[] = []
  for (const device of devices) {
    if (device.kind !== 'audioinput') {
      continue
    }
    const id = device.deviceId.trim()
    if (!id || isVirtualDefaultDeviceId(id) || seen.has(id)) {
      continue
    }
    seen.add(id)
    options.push({
      deviceId: id,
      label: device.label.trim() || `麦克风 ${options.length + 1}`
    })
  }
  return options
}

export async function listMicrophoneDevices(options?: {
  requestPermission?: boolean
}): Promise<MicrophoneDeviceOption[]> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
    return []
  }
  let devices = await navigator.mediaDevices.enumerateDevices()
  const needsLabelPermission =
    Boolean(options?.requestPermission) &&
    typeof navigator.mediaDevices.getUserMedia === 'function' &&
    devices.every(device => device.kind !== 'audioinput' || !device.label.trim())
  if (needsLabelPermission) {
    const tempStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false })
    for (const track of tempStream.getTracks()) {
      try {
        track.stop()
      } catch {
        void 0
      }
    }
    devices = await navigator.mediaDevices.enumerateDevices()
  }
  return toMicrophoneOptions(devices)
}

function isRecoverableDeviceError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  const name = 'name' in error ? String(error.name) : ''
  return name === 'NotFoundError' || name === 'OverconstrainedError'
}

async function openMicrophoneStream(
  selection?: Partial<MicrophoneSelection>
): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('当前环境不支持麦克风录音')
  }
  const wantedId = selection?.microphoneDeviceId?.trim() ?? ''
  const wantedLabel = selection?.microphoneLabel?.trim() ?? ''
  if (!wantedId && !wantedLabel) {
    return navigator.mediaDevices.getUserMedia({ audio: BASE_AUDIO_CONSTRAINTS, video: false })
  }

  let devices: MicrophoneDeviceOption[]
  try {
    devices = await listMicrophoneDevices({ requestPermission: false })
  } catch {
    devices = []
  }
  const resolvedId =
    devices.length > 0
      ? resolveMicrophoneDeviceId(
          { microphoneDeviceId: wantedId, microphoneLabel: wantedLabel },
          devices
        )
      : wantedId

  if (resolvedId) {
    try {
      return await navigator.mediaDevices.getUserMedia({
        audio: {
          ...BASE_AUDIO_CONSTRAINTS,
          deviceId: { exact: resolvedId }
        },
        video: false
      })
    } catch (error) {
      if (!isRecoverableDeviceError(error)) {
        throw error
      }
      if (wantedLabel) {
        try {
          const freshDevices = await listMicrophoneDevices({ requestPermission: false })
          const recoveredId = resolveMicrophoneDeviceId(
            { microphoneDeviceId: '', microphoneLabel: wantedLabel },
            freshDevices
          )
          if (recoveredId && recoveredId !== resolvedId) {
            return await navigator.mediaDevices.getUserMedia({
              audio: {
                ...BASE_AUDIO_CONSTRAINTS,
                deviceId: { exact: recoveredId }
              },
              video: false
            })
          }
        } catch {
          void 0
        }
      }
    }
  }

  return navigator.mediaDevices.getUserMedia({ audio: BASE_AUDIO_CONSTRAINTS, video: false })
}

function stopStreamTracks(stream: MediaStream): void {
  for (const track of stream.getTracks()) {
    try {
      track.stop()
    } catch {
      void 0
    }
  }
}

export async function startMicrophoneLevelMonitor(
  selection: Partial<MicrophoneSelection> | undefined,
  onLevel: (level: number) => void
): Promise<MicrophoneLevelMonitorController> {
  const stream = await openMicrophoneStream(selection)
  let context: AudioContext | null = null
  let source: MediaStreamAudioSourceNode | null = null
  let analyser: AnalyserNode | null = null
  let timer: ReturnType<typeof setInterval> | null = null
  let stopped = false

  const cleanup = (): void => {
    if (stopped) {
      return
    }
    stopped = true
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
    try {
      source?.disconnect()
    } catch {
      void 0
    }
    try {
      analyser?.disconnect()
    } catch {
      void 0
    }
    stopStreamTracks(stream)
    if (context) {
      void context.close().catch(() => {})
      context = null
    }
  }

  try {
    context = new AudioContext()
    source = context.createMediaStreamSource(stream)
    analyser = context.createAnalyser()
    analyser.fftSize = MIC_LEVEL_FFT_SIZE
    source.connect(analyser)
    if (context.state === 'suspended') {
      await context.resume()
    }
    const samples = new Float32Array(analyser.fftSize)
    timer = setInterval(() => {
      if (stopped || !analyser) {
        return
      }
      analyser.getFloatTimeDomainData(samples)
      let sumSquares = 0
      for (const sample of samples) {
        sumSquares += sample * sample
      }
      const rms = Math.sqrt(sumSquares / Math.max(1, samples.length))
      onLevel(Math.min(1, rms * MIC_LEVEL_GAIN))
    }, MIC_LEVEL_INTERVAL_MS)
  } catch (error) {
    cleanup()
    throw error
  }

  return {
    stop: cleanup
  }
}

function downmixToMono(buffer: AudioBuffer): Float32Array {
  const channels = Math.max(1, buffer.numberOfChannels)
  if (channels === 1) {
    return Float32Array.from(buffer.getChannelData(0))
  }
  const length = buffer.length
  const mixed = new Float32Array(length)
  for (let channel = 0; channel < channels; channel += 1) {
    const channelData = buffer.getChannelData(channel)
    for (let index = 0; index < length; index += 1) {
      mixed[index] += channelData[index] / channels
    }
  }
  return mixed
}

export async function startVoiceCapture(
  onFrame: (frame: CapturedAudioFrame) => void,
  selection?: Partial<MicrophoneSelection>
): Promise<VoiceCaptureController> {
  const stream = await openMicrophoneStream(selection)

  let context: AudioContext | null = null
  let source: MediaStreamAudioSourceNode | null = null
  let analyser: AnalyserNode | null = null
  let processor: ScriptProcessorNode | null = null
  let gain: GainNode | null = null
  let stopped = false
  let pendingSamples = new Float32Array(0)
  const vad = new VoiceActivityDetector()

  const cleanup = (): void => {
    if (stopped) {
      return
    }
    stopped = true
    if (processor) {
      processor.onaudioprocess = null
    }
    try {
      source?.disconnect()
    } catch {
      void 0
    }
    try {
      analyser?.disconnect()
    } catch {
      void 0
    }
    try {
      processor?.disconnect()
    } catch {
      void 0
    }
    try {
      gain?.disconnect()
    } catch {
      void 0
    }
    stopStreamTracks(stream)
    if (context) {
      void context.close().catch(() => {})
      context = null
    }
  }

  try {
    context = new AudioContext()
    source = context.createMediaStreamSource(stream)
    analyser = context.createAnalyser()
    analyser.fftSize = 2048
    processor = context.createScriptProcessor(PROCESSOR_BUFFER_SIZE, 1, 1)
    gain = context.createGain()
    gain.gain.value = 0
    const frequencies = new Float32Array(analyser.frequencyBinCount)

    processor.onaudioprocess = event => {
      if (stopped || !context || !analyser) {
        return
      }
      const mono = downmixToMono(event.inputBuffer)
      const resampled = resampleMonoLinear(mono, context.sampleRate, ASR_SAMPLE_RATE_HZ)
      const combined = new Float32Array(pendingSamples.length + resampled.length)
      combined.set(pendingSamples, 0)
      combined.set(resampled, pendingSamples.length)

      analyser.getFloatFrequencyData(frequencies)
      let offset = 0
      while (offset + TARGET_FRAME_SAMPLES <= combined.length) {
        const chunk = combined.slice(offset, offset + TARGET_FRAME_SAMPLES)
        offset += TARGET_FRAME_SAMPLES
        const durationMs = (chunk.length / ASR_SAMPLE_RATE_HZ) * 1000
        const observed = vad.observe(chunk, frequencies, context.sampleRate, durationMs)
        onFrame({
          samples16k: chunk,
          pcm16: encodePcm16(chunk),
          durationMs,
          isSpeech: observed.isSpeech
        })
      }
      pendingSamples = combined.slice(offset)
    }

    source.connect(analyser)
    analyser.connect(processor)
    processor.connect(gain)
    gain.connect(context.destination)

    if (context.state === 'suspended') {
      await context.resume()
    }
  } catch (error) {
    cleanup()
    throw error
  }

  return {
    stop: () => {
      if (!stopped && pendingSamples.length > 0) {
        const durationMs = (pendingSamples.length / ASR_SAMPLE_RATE_HZ) * 1000
        const observed = vad.observe(
          pendingSamples,
          new Float32Array(0),
          ASR_SAMPLE_RATE_HZ,
          durationMs
        )
        onFrame({
          samples16k: pendingSamples,
          pcm16: encodePcm16(pendingSamples),
          durationMs,
          isSpeech: observed.isSpeech
        })
        pendingSamples = new Float32Array(0)
      }
      cleanup()
    },
    hasVoiceDetected: () => vad.snapshot().voiceDetected
  }
}
