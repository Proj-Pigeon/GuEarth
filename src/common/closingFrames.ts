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
  const timescale = Math.max(1, framerate)
  const endRelativeUs = Math.round(recordingElapsedMs * 1000)
  const lastRelativeUs = lastTimestampUs - firstTimestampUs
  if (lastRelativeUs >= endRelativeUs) {
    return []
  }
  const toUnits = (microseconds: number): number => (microseconds * timescale) / 1_000_000
  const endTick = Math.round(toUnits(endRelativeUs))
  const lastTick = Math.round(toUnits(lastRelativeUs))
  const endUs = firstTimestampUs + endRelativeUs

  const timestampInTick = (tick: number, afterUs: number, beforeUs: number): number | null => {
    const low = Math.max(Math.ceil(((tick - 0.5) * 1_000_000) / timescale), afterUs + 1)
    const high = Math.min(Math.ceil(((tick + 0.5) * 1_000_000) / timescale) - 1, beforeUs)
    if (low > high) {
      return null
    }
    const center = Math.round((tick * 1_000_000) / timescale)
    let cursor = Math.min(high, Math.max(low, center))
    while (cursor <= high && Math.round(toUnits(cursor)) !== tick) {
      cursor += 1
    }
    return cursor <= high ? cursor : null
  }

  if (endTick === lastTick) {
    return [{ timestampUs: endUs, durationUs: 0 }]
  }

  const spacedPartner = timestampInTick(endTick, lastRelativeUs, endRelativeUs - minFrameGapUs)
  const partner = spacedPartner ?? timestampInTick(endTick, lastRelativeUs, endRelativeUs - 1)
  if (partner !== null) {
    return [
      { timestampUs: firstTimestampUs + partner, durationUs: 0 },
      { timestampUs: endUs, durationUs: 0 }
    ]
  }

  const fallbackTick = endTick - 1
  if (fallbackTick === lastTick) {
    const only = timestampInTick(fallbackTick, lastRelativeUs, endRelativeUs)
    return only === null ? [] : [{ timestampUs: firstTimestampUs + only, durationUs: 0 }]
  }

  const closing: ClosingFrameTiming[] = []
  const anchorTick = endTick - 2
  if (lastTick < anchorTick) {
    const anchor = timestampInTick(anchorTick, lastRelativeUs, endRelativeUs)
    if (anchor === null) {
      return []
    }
    closing.push({ timestampUs: firstTimestampUs + anchor, durationUs: 0 })
  }
  const anchorUs = closing.length > 0 ? closing[0].timestampUs - firstTimestampUs : lastRelativeUs
  const tail = timestampInTick(fallbackTick, anchorUs, endRelativeUs)
  if (tail === null) {
    return []
  }
  closing.push({
    timestampUs: firstTimestampUs + tail,
    durationUs: Math.round(1_000_000 / timescale)
  })
  return closing
}
