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

const {
  ASR_SAMPLE_RATE_HZ,
  createTestToneWav,
  encodePcm16Wav,
  readWavLayout,
  resampleMonoLinear,
  wavDurationMs,
  wavToFloat32
} = await import('../src/common/asrWav.ts')
const { UtteranceSegmenter, VoiceActivityDetector } =
  await import('../src/renderer/src/lib/voiceActivity.ts')

test('resampleMonoLinear converts 48kHz audio to 16kHz preserving duration', () => {
  const input = new Float32Array(48_000)
  for (let index = 0; index < input.length; index += 1) {
    input[index] = Math.sin((2 * Math.PI * 440 * index) / 48_000) * 0.5
  }
  const output = resampleMonoLinear(input, 48_000, ASR_SAMPLE_RATE_HZ)
  assert.equal(output.length, 16_000)
  assert.ok(Math.abs(output[0]) < 0.05)
})

test('encodePcm16Wav and readWavLayout round-trip mono 16-bit PCM WAV accurately', () => {
  const wav = createTestToneWav(500, 16_000)
  const layout = readWavLayout(wav)
  assert.ok(layout)
  assert.equal(layout.format, 1)
  assert.equal(layout.channels, 1)
  assert.equal(layout.bitsPerSample, 16)
  assert.equal(layout.sampleRateHz, 16_000)
  assert.equal(layout.dataBytes, 16_000)
  assert.equal(wavDurationMs(wav), 500)

  const decoded = wavToFloat32(wav)
  assert.equal(decoded.sampleRateHz, 16_000)
  assert.equal(decoded.samples.length, 8000)
})

test('encodePcm16Wav handles empty input cleanly', () => {
  const wav = encodePcm16Wav(new Float32Array(0), 16_000)
  const layout = readWavLayout(wav)
  assert.ok(layout)
  assert.equal(layout.dataBytes, 0)
})

test('VoiceActivityDetector distinguishes speech-band energy from silence and low noise', () => {
  const detector = new VoiceActivityDetector()
  const silence = new Float32Array(1600)
  const lowFreqs = new Float32Array(1024).fill(-80)
  const quiet = detector.observe(silence, lowFreqs, 48_000, 100)
  assert.equal(quiet.isSpeech, false)
  assert.equal(quiet.snapshot.voiceDetected, false)

  const speech = new Float32Array(1600)
  for (let index = 0; index < speech.length; index += 1) {
    speech[index] = Math.sin((2 * Math.PI * 500 * index) / 16_000) * 0.1
  }
  const speechFreqs = new Float32Array(1024).fill(-80)
  for (let bin = 10; bin <= 120; bin += 1) {
    speechFreqs[bin] = -10
  }
  detector.observe(speech, speechFreqs, 48_000, 100)
  detector.observe(speech, speechFreqs, 48_000, 100)
  const detected = detector.observe(speech, speechFreqs, 48_000, 100)
  assert.equal(detected.isSpeech, true)
  assert.equal(detected.snapshot.voiceDetected, true)
  assert.equal(detected.snapshot.speechDurationMs, 300)
})

test('UtteranceSegmenter preserves pre-roll and emits segment after trailing silence', () => {
  const segmenter = new UtteranceSegmenter({
    sampleRateHz: 16_000,
    minSpeechMs: 200,
    silenceSplitMs: 400,
    preRollMs: 100
  })
  const frame = new Float32Array(1600).fill(0.05)

  assert.equal(segmenter.pushSamples(frame, false), null)
  assert.equal(segmenter.pushSamples(frame, false), null)
  assert.equal(segmenter.pushSamples(frame, true), null)
  assert.equal(segmenter.pushSamples(frame, true), null)
  assert.equal(segmenter.pushSamples(frame, false), null)
  assert.equal(segmenter.pushSamples(frame, false), null)
  assert.equal(segmenter.pushSamples(frame, false), null)

  const emitted = segmenter.pushSamples(frame, false)
  assert.ok(emitted)
  assert.equal(emitted.index, 0)
  assert.equal(emitted.durationMs, 700)
  const layout = readWavLayout(emitted.wavBytes)
  assert.ok(layout)
  assert.equal(layout.dataBytes, 7 * 1600 * 2)
})

test('UtteranceSegmenter flushTail returns buffered audio and voice detection status', () => {
  const segmenter = new UtteranceSegmenter({
    sampleRateHz: 16_000,
    minSpeechMs: 200,
    silenceSplitMs: 500
  })
  const frame = new Float32Array(1600).fill(0.05)
  segmenter.pushSamples(frame, true)
  const shortTail = segmenter.flushTail()
  assert.ok(shortTail)
  assert.equal(shortTail.voiceDetected, false)

  segmenter.pushSamples(frame, true)
  segmenter.pushSamples(frame, true)
  const validTail = segmenter.flushTail()
  assert.ok(validTail)
  assert.equal(validTail.voiceDetected, true)
  assert.equal(segmenter.flushTail(), null)
})

test('UtteranceSegmenter discards max-duration buffer when speech duration is below minSpeechMs', () => {
  const segmenter = new UtteranceSegmenter({
    sampleRateHz: 16_000,
    minSpeechMs: 250,
    silenceSplitMs: 400,
    maxSegmentMs: 500,
    preRollMs: 0
  })
  const frame100ms = new Float32Array(1600).fill(0.05)

  assert.equal(segmenter.pushSamples(frame100ms, true), null)
  assert.equal(segmenter.pushSamples(frame100ms, false), null)
  assert.equal(segmenter.pushSamples(frame100ms, false), null)
  assert.equal(segmenter.pushSamples(frame100ms, false), null)
  assert.equal(segmenter.pushSamples(frame100ms, false), null)
  assert.equal(segmenter.flushTail(), null)

  assert.equal(segmenter.pushSamples(frame100ms, true), null)
  assert.equal(segmenter.pushSamples(frame100ms, true), null)
  assert.equal(segmenter.pushSamples(frame100ms, true), null)
  assert.equal(segmenter.pushSamples(frame100ms, false), null)
  const emitted = segmenter.pushSamples(frame100ms, false)
  assert.ok(emitted)
  assert.equal(emitted.index, 0)
  assert.equal(emitted.durationMs, 500)
})
