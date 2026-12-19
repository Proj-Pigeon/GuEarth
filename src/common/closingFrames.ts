export interface ClosingFrameTiming {
  timestampUs: number
  durationUs: number
}

export function closingFrameTimings(
  lastTimestampUs: number,
  recordingElapsedMs: number | undefined,
  framerate: number,
  minFrameGapUs: number,
  firstTimestampUs = 0
): ClosingFrameTiming[] {
  if (
    typeof recordingElapsedMs !== 'number' ||
    !Number.isFinite(recordingElapsedMs) ||
    recordingElapsedMs <= 0
  ) {
    return []
  }
  const durationUs = Math.max(minFrameGapUs, Math.round(1_000_000 / Math.max(1, framerate)))
  const targetEndUs = firstTimestampUs + Math.round(recordingElapsedMs * 1000)
  if (targetEndUs - lastTimestampUs > 2 * durationUs) {
    return [targetEndUs - 2 * durationUs, targetEndUs - durationUs].map(timestampUs => ({
      timestampUs,
      durationUs
    }))
  }
  return [{ timestampUs: lastTimestampUs + durationUs, durationUs }]
}
