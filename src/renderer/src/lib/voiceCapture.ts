import { ASR_SAMPLE_RATE_HZ, encodePcm16, resampleMonoLinear } from '../../../common/asrWav'
import { VoiceActivityDetector } from './voiceActivity'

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
  onFrame: (frame: CapturedAudioFrame) => void
): Promise<VoiceCaptureController> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('当前环境不支持麦克风录音')
  }
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      autoGainControl: true,
      echoCancellation: true,
      noiseSuppression: true
    },
    video: false
  })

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
    for (const track of stream.getTracks()) {
      try {
        track.stop()
      } catch {
        void 0
      }
    }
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
        const observed = vad.observe(pendingSamples, new Float32Array(0), ASR_SAMPLE_RATE_HZ, durationMs)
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
