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

export function formatRecordingDuration(elapsedMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(elapsedMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}

export function joinTranscriptText(prefix: string, transcript: string, suffix: string): string {
  if (!transcript) {
    return `${prefix}${suffix}`
  }
  const needsLeadingSpace =
    prefix.length > 0 && /[A-Za-z0-9]$/.test(prefix) && /^[A-Za-z0-9]/.test(transcript)
  const needsTrailingSpace =
    suffix.length > 0 && /[A-Za-z0-9]$/.test(transcript) && /^[A-Za-z0-9]/.test(suffix)
  return `${prefix}${needsLeadingSpace ? ' ' : ''}${transcript}${needsTrailingSpace ? ' ' : ''}${suffix}`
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
  const sessionIdRef = useRef('')
  const streamingRef = useRef(false)
  const captureRef = useRef<VoiceCaptureController | null>(null)
  const segmenterRef = useRef<UtteranceSegmenter>(new UtteranceSegmenter())
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const startedAtRef = useRef(0)
  const prefixRef = useRef('')
  const suffixRef = useRef('')
  const lastAppliedTextRef = useRef('')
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
    committedRef.current = committed
    partialRef.current = partial
    const current = getTextRef.current()
    if (current !== lastAppliedTextRef.current) {
      prefixRef.current = current
      suffixRef.current = ''
    }
    const combined = `${committed}${partial}`
    const merged = joinTranscriptText(prefixRef.current, combined, suffixRef.current)
    lastAppliedTextRef.current = merged
    setTextRef.current(merged)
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
    if (!sessionId || !window.guEarth?.ai?.asr) {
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
      const finalText = await window.guEarth.ai.asr.stopSession(sessionId, tailWav, voiceDetected)
      if (finalText.trim()) {
        applyMergedTranscript(finalText.trim(), '')
      }
    } catch (error) {
      toast.error(ipcErrorMessage(error, '语音转写失败'))
    } finally {
      finishUi()
    }
  }, [applyMergedTranscript, finishUi, releaseCapture, toast])

  const stopRef = useRef(stop)
  stopRef.current = stop

  useEffect(() => {
    if (typeof window === 'undefined' || !window.guEarth?.ai?.asr) {
      return
    }
    return window.guEarth.ai.asr.onEvent((event: AiAsrEvent) => {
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
          toast.info('未检测到有效语音')
        } else if (event.text.trim()) {
          applyMergedTranscript(event.text.trim(), '')
        }
        return
      }
      toast.error(event.message)
    })
  }, [applyMergedTranscript, toast])

  const start = useCallback(async (): Promise<void> => {
    if (disabled || phaseRef.current !== 'idle') {
      return
    }
    if (!window.guEarth?.ai?.asr) {
      toast.warning('当前环境暂不支持语音输入')
      return
    }
    setPhase('starting')
    setElapsedMs(0)
    committedRef.current = ''
    partialRef.current = ''
    segmenterRef.current.reset()

    const currentText = getTextRef.current()
    const selection = getSelection()
    if (selection && selection.start >= 0 && selection.end <= currentText.length) {
      prefixRef.current = currentText.slice(0, selection.start)
      suffixRef.current = currentText.slice(selection.end)
    } else {
      prefixRef.current = currentText
      suffixRef.current = ''
    }
    lastAppliedTextRef.current = currentText

    let startedSessionId = ''
    try {
      const started = await window.guEarth.ai.asr.startSession()
      startedSessionId = started.sessionId
      sessionIdRef.current = started.sessionId
      streamingRef.current = started.streaming
      const { microphoneDeviceId, microphoneLabel } = useAiStore.getState().settings.asr
      const controller = await startVoiceCapture(
        frame => {
          const activeId = sessionIdRef.current
          if (!activeId) {
            return
          }
          if (streamingRef.current) {
            window.guEarth.ai.asr.pushAudio(activeId, frame.pcm16)
            return
          }
          const segment = segmenterRef.current.pushPcm16(
            frame.pcm16,
            frame.durationMs,
            frame.isSpeech
          )
          if (segment) {
            void window.guEarth.ai.asr.commitSegment(activeId, segment.index, segment.wavBytes)
          }
        },
        { microphoneDeviceId, microphoneLabel }
      )
      captureRef.current = controller
      startedAtRef.current = Date.now()
      setPhase('recording')
      timerRef.current = setInterval(() => {
        const elapsed = Date.now() - startedAtRef.current
        setElapsedMs(elapsed)
        if (elapsed >= MAX_RECORDING_DURATION_MS) {
          toast.info('已达到单次 5 分钟录音上限')
          void stopRef.current()
        }
      }, TIMER_INTERVAL_MS)
    } catch (error) {
      releaseCapture()
      if (startedSessionId) {
        void window.guEarth.ai.asr.cancelSession(startedSessionId).catch(() => {})
      }
      sessionIdRef.current = ''
      streamingRef.current = false
      setPhase('idle')
      const message = ipcErrorMessage(error, '无法启动语音输入')
      toast.warning(message)
      if (/API Key|服务商|尚未下载|运行时尚未|未配置/.test(message)) {
        openSettings('ai')
      }
    }
  }, [disabled, getSelection, openSettings, releaseCapture, toast])

  useEffect(
    () => () => {
      const activeId = sessionIdRef.current
      releaseCapture()
      if (activeId && window.guEarth?.ai?.asr) {
        void window.guEarth.ai.asr.cancelSession(activeId).catch(() => {})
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
