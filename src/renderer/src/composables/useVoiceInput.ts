import { useToast } from '@renderer/components/ui'
import { ipcErrorMessage } from '@renderer/lib/ipcError'
import { UtteranceSegmenter } from '@renderer/lib/voiceActivity'
import { startVoiceCapture } from '@renderer/lib/voiceCapture'
import type { VoiceCaptureController } from '@renderer/lib/voiceCapture'
import { useAiStore } from '@renderer/stores/ai'
import { useSettingsWindowStore } from '@renderer/stores/settingsWindow'
import { useCallback, useEffect, useRef, useState } from 'react'

import type { AiAsrEvent } from '../../../preload'

export type VoiceInputPhase = 'idle' | 'starting' | 'recording' | 'finalizing'

const MAX_RECORDING_DURATION_MS = 5 * 60_000
const TIMER_INTERVAL_MS = 200

function getAsrBridge(): Window['guEarth']['ai']['asr'] | undefined {
  if (typeof window === 'undefined') {
    return undefined
  }
  const maybeWindow = window as Partial<Window>
  return maybeWindow.guEarth?.ai.asr
}

export function formatRecordingDuration(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export interface TranscriptInsertionState {
  prefix: string
  inserted: string
  suffix: string
  fullText: string
}

export function buildTranscriptInsertion(
  prefix: string,
  transcript: string,
  suffix: string
): TranscriptInsertionState {
  if (!transcript) {
    const fullText = `${prefix}${suffix}`
    return { prefix, inserted: '', suffix, fullText }
  }
  const needsLeadingSpace =
    prefix.length > 0 && /[A-Za-z0-9]$/.test(prefix) && /^[A-Za-z0-9]/.test(transcript)
  const needsTrailingSpace =
    suffix.length > 0 && /[A-Za-z0-9]$/.test(transcript) && /^[A-Za-z0-9]/.test(suffix)
  const inserted = `${needsLeadingSpace ? ' ' : ''}${transcript}${needsTrailingSpace ? ' ' : ''}`
  return {
    prefix,
    inserted,
    suffix,
    fullText: `${prefix}${inserted}${suffix}`
  }
}

export function joinTranscriptText(prefix: string, transcript: string, suffix: string): string {
  return buildTranscriptInsertion(prefix, transcript, suffix).fullText
}

export function reconcileTranscriptEdit(
  state: TranscriptInsertionState,
  currentText: string
): { prefix: string; suffix: string } {
  if (currentText === state.fullText) {
    return { prefix: state.prefix, suffix: state.suffix }
  }
  const rangeStart = state.prefix.length
  const rangeEnd = rangeStart + state.inserted.length
  let commonPre = 0
  const maxPre = Math.min(currentText.length, state.fullText.length)
  while (
    commonPre < maxPre &&
    currentText.charCodeAt(commonPre) === state.fullText.charCodeAt(commonPre)
  ) {
    commonPre += 1
  }
  let commonSuf = 0
  const maxSuf = Math.min(currentText.length - commonPre, state.fullText.length - commonPre)
  while (
    commonSuf < maxSuf &&
    currentText.charCodeAt(currentText.length - 1 - commonSuf) ===
      state.fullText.charCodeAt(state.fullText.length - 1 - commonSuf)
  ) {
    commonSuf += 1
  }
  if (commonPre >= rangeEnd) {
    return {
      prefix: state.prefix,
      suffix: currentText.slice(rangeEnd)
    }
  }
  const tailFromRangeStart = state.fullText.length - rangeStart
  if (commonSuf >= tailFromRangeStart) {
    return {
      prefix: currentText.slice(0, currentText.length - tailFromRangeStart),
      suffix: state.suffix
    }
  }
  if (state.inserted.length > 0) {
    let bestIndex = -1
    let searchFrom = 0
    while (searchFrom <= currentText.length - state.inserted.length) {
      const found = currentText.indexOf(state.inserted, searchFrom)
      if (found === -1) {
        break
      }
      if (bestIndex === -1 || Math.abs(found - rangeStart) < Math.abs(bestIndex - rangeStart)) {
        bestIndex = found
      }
      searchFrom = found + 1
    }
    if (bestIndex !== -1) {
      return {
        prefix: currentText.slice(0, bestIndex),
        suffix: currentText.slice(bestIndex + state.inserted.length)
      }
    }
  }
  const nextPrefixEnd = Math.min(commonPre, rangeStart)
  const keptSuffixLen = Math.min(commonSuf, state.suffix.length)
  const nextSuffixStart = Math.max(nextPrefixEnd, currentText.length - keptSuffixLen)
  return {
    prefix: currentText.slice(0, nextPrefixEnd),
    suffix: currentText.slice(nextSuffixStart)
  }
}

export interface UseVoiceInputOptions {
  getText: () => string
  setText: (text: string) => void
  getSelection: () => { start: number; end: number } | null
  focusInput: () => void
  disabled?: boolean
}

export interface UseVoiceInputResult {
  phase: VoiceInputPhase
  elapsedMs: number
  formattedDuration: string
  isRecording: boolean
  isBusy: boolean
  start: () => Promise<void>
  stop: () => Promise<void>
}

export function useVoiceInput({
  getText,
  setText,
  getSelection,
  focusInput,
  disabled = false
}: UseVoiceInputOptions): UseVoiceInputResult {
  const toast = useToast()
  const openSettings = useSettingsWindowStore(state => state.open)

  const [phase, setPhase] = useState<VoiceInputPhase>('idle')
  const [elapsedMs, setElapsedMs] = useState(0)

  const phaseRef = useRef<VoiceInputPhase>('idle')
  phaseRef.current = phase
  const startSeqRef = useRef(0)
  const sessionIdRef = useRef('')
  const streamingRef = useRef(false)
  const captureRef = useRef<VoiceCaptureController | null>(null)
  const segmenterRef = useRef<UtteranceSegmenter>(new UtteranceSegmenter())
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const startedAtRef = useRef(0)
  const insertionRef = useRef<TranscriptInsertionState>({
    prefix: '',
    inserted: '',
    suffix: '',
    fullText: ''
  })
  const committedRef = useRef('')
  const partialRef = useRef('')
  const getTextRef = useRef(getText)
  getTextRef.current = getText
  const setTextRef = useRef(setText)
  setTextRef.current = setText
  const focusInputRef = useRef(focusInput)
  focusInputRef.current = focusInput

  const stopTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const applyMergedTranscript = useCallback((committed: string, partial: string) => {
    if (!committed && !partial && !committedRef.current && !partialRef.current) {
      // 尚未识别到任何语音文字时忽略空快照，避免吞掉开始时保留的选区文本
      return
    }
    committedRef.current = committed
    partialRef.current = partial
    const current = getTextRef.current()
    const { prefix, suffix } = reconcileTranscriptEdit(insertionRef.current, current)
    const nextInsertion = buildTranscriptInsertion(prefix, `${committed}${partial}`, suffix)
    insertionRef.current = nextInsertion
    setTextRef.current(nextInsertion.fullText)
  }, [])

  const releaseCapture = useCallback(() => {
    stopTimer()
    const controller = captureRef.current
    captureRef.current = null
    controller?.stop()
  }, [stopTimer])

  const finishUi = useCallback(() => {
    stopTimer()
    sessionIdRef.current = ''
    streamingRef.current = false
    setPhase('idle')
    focusInputRef.current()
  }, [stopTimer])

  const stop = useCallback(async (): Promise<void> => {
    const activePhase = phaseRef.current
    if (activePhase !== 'recording' && activePhase !== 'starting') {
      return
    }
    const sessionId = sessionIdRef.current
    const streaming = streamingRef.current
    const controller = captureRef.current
    setPhase('finalizing')
    releaseCapture()
    startSeqRef.current += 1
    const stopSeq = startSeqRef.current
    const ownsStop = (): boolean => startSeqRef.current === stopSeq
    const asr = getAsrBridge()
    if (!sessionId || !asr) {
      finishUi()
      return
    }
    try {
      let tailWav: Uint8Array | undefined
      let voiceDetected = controller?.hasVoiceDetected() ?? true
      if (!streaming) {
        const tail = segmenterRef.current.flushTail()
        if (tail) {
          tailWav = tail.wavBytes
          voiceDetected = tail.voiceDetected
        }
      }
      const finalText = await asr.stopSession(sessionId, tailWav, voiceDetected)
      if (!ownsStop()) {
        return
      }
      if (finalText.trim()) {
        applyMergedTranscript(finalText.trim(), '')
      }
    } catch (error) {
      if (ownsStop()) {
        toast.error(ipcErrorMessage(error, '语音识别失败'))
      }
    } finally {
      if (ownsStop()) {
        finishUi()
      }
    }
  }, [applyMergedTranscript, finishUi, releaseCapture, toast])

  const stopRef = useRef(stop)
  stopRef.current = stop

  useEffect(() => {
    const asr = getAsrBridge()
    if (!asr) {
      return
    }
    return asr.onEvent((event: AiAsrEvent) => {
      if (!('sessionId' in event)) {
        return
      }
      if (!sessionIdRef.current || event.sessionId !== sessionIdRef.current) {
        return
      }
      if (event.type === 'transcript') {
        applyMergedTranscript(event.committedText, event.partialText)
        return
      }
      if (event.type === 'done') {
        if (event.noSpeech) {
          toast.info('未检测到说话声')
        } else if (event.text.trim()) {
          applyMergedTranscript(event.text.trim(), '')
        }
        return
      }
      const failedSessionId = sessionIdRef.current
      releaseCapture()
      startSeqRef.current += 1
      void asr.cancelSession(failedSessionId).catch(() => {})
      finishUi()
      toast.error(event.message)
    })
  }, [applyMergedTranscript, finishUi, releaseCapture, toast])

  const start = useCallback(async (): Promise<void> => {
    if (disabled || phaseRef.current !== 'idle') {
      return
    }
    const asr = getAsrBridge()
    if (!asr) {
      toast.warning('当前环境暂不支持语音输入')
      return
    }
    const seq = ++startSeqRef.current
    setPhase('starting')
    setElapsedMs(0)
    committedRef.current = ''
    partialRef.current = ''
    segmenterRef.current.reset()

    const currentText = getTextRef.current()
    const selection = getSelection()
    const hasValidSelection =
      selection !== null &&
      selection.start >= 0 &&
      selection.end >= selection.start &&
      selection.end <= currentText.length
    const initialPrefix = hasValidSelection ? currentText.slice(0, selection.start) : currentText
    const initialInserted = hasValidSelection
      ? currentText.slice(selection.start, selection.end)
      : ''
    const initialSuffix = hasValidSelection ? currentText.slice(selection.end) : ''
    insertionRef.current = {
      prefix: initialPrefix,
      inserted: initialInserted,
      suffix: initialSuffix,
      fullText: currentText
    }

    let startedSessionId = ''
    try {
      const started = await asr.startSession()
      if (startSeqRef.current !== seq) {
        void asr.cancelSession(started.sessionId).catch(() => {})
        return
      }
      startedSessionId = started.sessionId
      sessionIdRef.current = started.sessionId
      streamingRef.current = started.streaming
      const { microphoneDeviceId, microphoneLabel } = useAiStore.getState().settings.asr
      const controller = await startVoiceCapture(
        frame => {
          if (startSeqRef.current !== seq || sessionIdRef.current !== started.sessionId) {
            return
          }
          if (streamingRef.current) {
            asr.pushAudio(started.sessionId, frame.pcm16)
            return
          }
          const segment = segmenterRef.current.pushPcm16(
            frame.pcm16,
            frame.durationMs,
            frame.isSpeech
          )
          if (segment) {
            void asr.commitSegment(started.sessionId, segment.index, segment.wavBytes)
          }
        },
        { microphoneDeviceId, microphoneLabel }
      )
      if (startSeqRef.current !== seq) {
        controller.stop()
        if (sessionIdRef.current === startedSessionId) {
          sessionIdRef.current = ''
          streamingRef.current = false
        }
        void asr.cancelSession(startedSessionId).catch(() => {})
        return
      }
      captureRef.current = controller
      startedAtRef.current = Date.now()
      setPhase('recording')
      timerRef.current = setInterval(() => {
        const elapsed = Date.now() - startedAtRef.current
        setElapsedMs(elapsed)
        if (elapsed >= MAX_RECORDING_DURATION_MS) {
          toast.info('单次录音最长 5 分钟，已自动停止')
          void stopRef.current()
        }
      }, TIMER_INTERVAL_MS)
    } catch (error) {
      if (startedSessionId) {
        void asr.cancelSession(startedSessionId).catch(() => {})
      }
      if (startSeqRef.current !== seq) {
        return
      }
      releaseCapture()
      sessionIdRef.current = ''
      streamingRef.current = false
      setPhase('idle')
      const message = ipcErrorMessage(error, '无法启动语音输入')
      toast.warning(message)
      if (/API Key|密钥|服务商|尚未下载|未配置|设置/.test(message)) {
        openSettings('ai')
      }
    }
  }, [disabled, getSelection, openSettings, releaseCapture, toast])

  useEffect(
    () => () => {
      releaseCapture()
      startSeqRef.current += 1
      const activeId = sessionIdRef.current
      sessionIdRef.current = ''
      streamingRef.current = false
      const asr = getAsrBridge()
      if (activeId && asr) {
        void asr.cancelSession(activeId).catch(() => {})
      }
    },
    [releaseCapture]
  )

  return {
    phase,
    elapsedMs,
    formattedDuration: formatRecordingDuration(elapsedMs),
    isRecording: phase === 'starting' || phase === 'recording',
    isBusy: phase !== 'idle',
    start,
    stop
  }
}
