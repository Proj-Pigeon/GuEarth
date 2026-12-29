export const ASR_SAMPLE_RATE_HZ = 16_000

export interface WavLayout {
  bitsPerSample: number
  channels: number
  dataOffset: number
  dataBytes: number
  format: number
  sampleRateHz: number
}

function writeAscii(view: DataView, offset: number, value: string): void {
  for (let index = 0; index < value.length; index += 1) {
    view.setUint8(offset + index, value.charCodeAt(index))
  }
}

function asciiAt(bytes: Uint8Array, offset: number, length: number): string {
  let value = ''
  for (let index = 0; index < length; index += 1) {
    value += String.fromCharCode(bytes[offset + index] ?? 0)
  }
  return value
}

export function encodePcm16(samples: Float32Array): Uint8Array {
  const bytesPerSample = 2
  const buffer = new ArrayBuffer(samples.length * bytesPerSample)
  const view = new DataView(buffer)
  let index = 0
  for (const rawSample of samples) {
    const sample = Math.min(1, Math.max(-1, rawSample))
    view.setInt16(
      index * bytesPerSample,
      sample < 0 ? Math.round(sample * 0x80_00) : Math.round(sample * 0x7f_ff),
      true
    )
    index += 1
  }
  return new Uint8Array(buffer)
}

export function int16ToFloat32(pcmBytes: Uint8Array): Float32Array {
  const sampleCount = Math.floor(pcmBytes.byteLength / 2)
  const view = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, sampleCount * 2)
  const samples: number[] = []
  for (let index = 0; index < sampleCount; index += 1) {
    const value = view.getInt16(index * 2, true)
    samples.push(value < 0 ? value / 0x80_00 : value / 0x7f_ff)
  }
  return Float32Array.from(samples)
}

export function encodePcm16WavChunks(
  chunks: readonly Uint8Array[],
  sampleRateHz = ASR_SAMPLE_RATE_HZ
): Uint8Array {
  if (!Number.isInteger(sampleRateHz) || sampleRateHz < 1) {
    throw new Error('WAV 采样率必须为正整数')
  }
  const dataByteLength = chunks.reduce((total, chunk) => total + chunk.byteLength, 0)
  if (dataByteLength % 2 !== 0) {
    throw new Error('PCM16 数据长度必须为偶数字节')
  }
  const bytesPerSample = 2
  const buffer = new ArrayBuffer(44 + dataByteLength)
  const view = new DataView(buffer)
  writeAscii(view, 0, 'RIFF')
  view.setUint32(4, 36 + dataByteLength, true)
  writeAscii(view, 8, 'WAVE')
  writeAscii(view, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRateHz, true)
  view.setUint32(28, sampleRateHz * bytesPerSample, true)
  view.setUint16(32, bytesPerSample, true)
  view.setUint16(34, 16, true)
  writeAscii(view, 36, 'data')
  view.setUint32(40, dataByteLength, true)
  const output = new Uint8Array(buffer)
  let offset = 44
  for (const chunk of chunks) {
    output.set(chunk, offset)
    offset += chunk.byteLength
  }
  return output
}

export function encodePcm16Wav(
  samples: Float32Array,
  sampleRateHz = ASR_SAMPLE_RATE_HZ
): Uint8Array {
  return encodePcm16WavChunks([encodePcm16(samples)], sampleRateHz)
}

export function readWavLayout(bytes: Uint8Array): WavLayout | undefined {
  if (bytes.byteLength < 12) {
    return undefined
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (asciiAt(bytes, 0, 4) !== 'RIFF' || asciiAt(bytes, 8, 4) !== 'WAVE') {
    return undefined
  }
  let offset = 12
  let format: number | undefined
  let channels: number | undefined
  let sampleRateHz: number | undefined
  let bitsPerSample: number | undefined
  let dataOffset: number | undefined
  let dataBytes: number | undefined
  while (offset + 8 <= bytes.byteLength) {
    const id = asciiAt(bytes, offset, 4)
    const size = view.getUint32(offset + 4, true)
    const start = offset + 8
    if (size > bytes.byteLength - start) {
      return undefined
    }
    if (id === 'fmt ' && size >= 16) {
      format = view.getUint16(start, true)
      channels = view.getUint16(start + 2, true)
      sampleRateHz = view.getUint32(start + 4, true)
      bitsPerSample = view.getUint16(start + 14, true)
    } else if (id === 'data') {
      dataOffset = start
      dataBytes = size
    }
    offset = start + size + (size % 2)
  }
  if (
    format === undefined ||
    channels === undefined ||
    sampleRateHz === undefined ||
    bitsPerSample === undefined ||
    dataOffset === undefined ||
    dataBytes === undefined
  ) {
    return undefined
  }
  return { bitsPerSample, channels, dataOffset, dataBytes, format, sampleRateHz }
}

export function wavToFloat32(bytes: Uint8Array): { samples: Float32Array; sampleRateHz: number } {
  const layout = readWavLayout(bytes)
  if (layout?.format !== 1 || layout.bitsPerSample !== 16) {
    throw new Error('仅支持 16-bit PCM WAV 音频')
  }
  const pcm = bytes.subarray(layout.dataOffset, layout.dataOffset + layout.dataBytes)
  if (layout.channels === 1) {
    return { samples: int16ToFloat32(pcm), sampleRateHz: layout.sampleRateHz }
  }
  const frameCount = Math.floor(layout.dataBytes / (layout.channels * 2))
  const view = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength)
  const mixed: number[] = []
  for (let frame = 0; frame < frameCount; frame += 1) {
    let sum = 0
    for (let ch = 0; ch < layout.channels; ch += 1) {
      const value = view.getInt16((frame * layout.channels + ch) * 2, true)
      sum += value < 0 ? value / 0x80_00 : value / 0x7f_ff
    }
    mixed.push(sum / layout.channels)
  }
  return { samples: Float32Array.from(mixed), sampleRateHz: layout.sampleRateHz }
}

export function resampleMonoLinear(
  input: Float32Array,
  fromRateHz: number,
  toRateHz = ASR_SAMPLE_RATE_HZ
): Float32Array {
  if (input.length === 0 || fromRateHz === toRateHz) {
    return input
  }
  if (fromRateHz <= 0 || toRateHz <= 0) {
    return input
  }
  const ratio = fromRateHz / toRateHz
  const outLength = Math.max(1, Math.round(input.length / ratio))
  const output: number[] = []
  for (let index = 0; index < outLength; index += 1) {
    const position = index * ratio
    const left = Math.floor(position)
    const right = Math.min(input.length - 1, left + 1)
    const frac = position - left
    const leftSample = input.at(left) ?? 0
    const rightSample = input.at(right) ?? 0
    output.push(leftSample * (1 - frac) + rightSample * frac)
  }
  return Float32Array.from(output)
}

export function createTestToneWav(durationMs = 500, sampleRateHz = ASR_SAMPLE_RATE_HZ): Uint8Array {
  const sampleCount = Math.max(1, Math.round((sampleRateHz * durationMs) / 1000))
  const samples = Float32Array.from(
    { length: sampleCount },
    (_, index) => Math.sin((2 * Math.PI * 440 * index) / sampleRateHz) * 0.08
  )
  return encodePcm16Wav(samples, sampleRateHz)
}

export function wavDurationMs(bytes: Uint8Array): number {
  const layout = readWavLayout(bytes)
  if (!layout || layout.channels <= 0 || layout.sampleRateHz <= 0 || layout.bitsPerSample <= 0) {
    return 0
  }
  const bytesPerSecond = layout.sampleRateHz * layout.channels * (layout.bitsPerSample / 8)
  return Math.round((layout.dataBytes / bytesPerSecond) * 1000)
}
