import {
  Alert,
  Button,
  Input,
  PasswordInput,
  Progress,
  Segmented,
  Select,
  Switch,
  Tooltip,
  useToast
} from '@renderer/components/ui'
import { ipcErrorMessage } from '@renderer/lib/ipcError'
import { listMicrophoneDevices, startMicrophoneLevelMonitor } from '@renderer/lib/voiceCapture'
import type {
  MicrophoneDeviceOption,
  MicrophoneLevelMonitorController
} from '@renderer/lib/voiceCapture'
import {
  DownloadIcon,
  MicIcon,
  RefreshCwIcon,
  SaveIcon,
  SquareIcon,
  Trash2Icon,
  XIcon,
  ZapIcon
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import type {
  AiAsrEvent,
  AiAsrMode,
  AiAsrProtocol,
  AiAsrSettings,
  AiLocalAsrActiveDownload,
  AiLocalAsrDownloadPhase,
  AiLocalAsrModelId,
  AiLocalAsrStatus,
  AiProviderConfig,
  ProviderCredentialStatus
} from '../../../preload'
import {
  ALIYUN_ASR_REALTIME_MODEL,
  ALIYUN_ASR_SYNC_MODEL,
  DEEPSEEK_ASR_MODEL,
  inferAsrDefaultsForProvider
} from '../../../shared/aiSettings'

import styles from './VoiceInputSettings.module.css'

const DEFAULT_MIC_VALUE = '__default__'

function getAsrBridge(): Window['guEarth']['ai']['asr'] | undefined {
  if (typeof window === 'undefined') {
    return undefined
  }
  const maybeWindow = window as Partial<Window>
  return maybeWindow.guEarth?.ai.asr
}

const MODE_OPTIONS: { value: AiAsrMode; label: string }[] = [
  { value: 'cloud', label: '云端模型' },
  { value: 'local', label: '本地模型' }
]

const PROTOCOL_OPTIONS: { value: AiAsrProtocol; label: string }[] = [
  { value: 'aliyun-bailian', label: '阿里云百炼' },
  { value: 'openai-compatible', label: 'OpenAI 兼容' },
  { value: 'deepseek-asr', label: 'DeepSeek' }
]

const FALLBACK_LOCAL_MODELS: { id: AiLocalAsrModelId; label: string; description: string }[] = [
  {
    id: 'zipformer-zh-en-streaming',
    label: '中英实时（Zipformer，128 MB）',
    description: '边说边出字，反应快，自带标点'
  },
  {
    id: 'sense-voice-int8',
    label: '中文高准度（SenseVoice，158 MB）',
    description: '中文与多语种识别准，停顿时自动出字'
  },
  {
    id: 'whisper-base-int8',
    label: 'Whisper 轻量版（Base，153 MB）',
    description: '体积小、多语种通用，停顿时自动出字'
  },
  {
    id: 'whisper-small-int8',
    label: 'Whisper 增强版（Small，358 MB）',
    description: '地理专有名词识别更准，停顿时自动出字'
  }
]

export interface VoiceInputSettingsProps {
  value: AiAsrSettings
  providers: readonly Pick<AiProviderConfig, 'id' | 'name' | 'baseUrl'>[]
  disabled?: boolean
  active?: boolean
  onChange: (next: AiAsrSettings) => void
}

function modelPlaceholder(protocol: AiAsrProtocol, realtimeStreaming: boolean): string {
  if (protocol === 'aliyun-bailian') {
    return realtimeStreaming ? ALIYUN_ASR_REALTIME_MODEL : ALIYUN_ASR_SYNC_MODEL
  }
  if (protocol === 'deepseek-asr') {
    return DEEPSEEK_ASR_MODEL
  }
  return '如 FunAudioLLM/SenseVoiceSmall 或 gpt-4o-mini-transcribe'
}

function endpointPlaceholder(protocol: AiAsrProtocol): string {
  if (protocol === 'aliyun-bailian') {
    return 'https://dashscope.aliyuncs.com/api/v1'
  }
  if (protocol === 'deepseek-asr') {
    return 'https://api.deepseek.com/v1'
  }
  return 'https://api.siliconflow.cn/v1 或 http://127.0.0.1:8000/v1'
}

function downloadPhaseLabel(phase: AiLocalAsrDownloadPhase): string {
  if (phase === 'extracting') {
    return '正在安装'
  }
  if (phase === 'verifying') {
    return '检查文件'
  }
  return '下载中'
}

function calcDownloadPercent(download: AiLocalAsrActiveDownload | null): number {
  if (!download || download.totalBytes <= 0) {
    return 0
  }
  return Math.min(100, Math.round((download.receivedBytes / download.totalBytes) * 100))
}

export function VoiceInputSettings({
  value,
  providers,
  disabled = false,
  active = false,
  onChange
}: VoiceInputSettingsProps) {
  const toast = useToast()
  const [standaloneCredential, setStandaloneCredential] = useState<ProviderCredentialStatus>({
    configured: false,
    updatedAt: null
  })
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [savingKey, setSavingKey] = useState(false)
  const [clearingKey, setClearingKey] = useState(false)
  const [testing, setTesting] = useState(false)
  const [localStatus, setLocalStatus] = useState<AiLocalAsrStatus | null>(null)
  const [activeDownload, setActiveDownload] = useState<AiLocalAsrActiveDownload | null>(null)
  const [cancellingDownload, setCancellingDownload] = useState(false)
  const [deletingModelId, setDeletingModelId] = useState<AiLocalAsrModelId | null>(null)
  const [micDevices, setMicDevices] = useState<MicrophoneDeviceOption[]>([])
  const [refreshingMics, setRefreshingMics] = useState(false)
  const [startingMicTest, setStartingMicTest] = useState(false)
  const [testingMic, setTestingMic] = useState(false)
  const [micLevel, setMicLevel] = useState(0)

  const micMonitorRef = useRef<MicrophoneLevelMonitorController | null>(null)
  const micMonitorSeqRef = useRef(0)

  const stopMicTest = useCallback(() => {
    micMonitorSeqRef.current += 1
    const controller = micMonitorRef.current
    micMonitorRef.current = null
    controller?.stop()
    setStartingMicTest(false)
    setTestingMic(false)
    setMicLevel(0)
  }, [])

  const refreshStandaloneKey = useCallback(async () => {
    const asr = getAsrBridge()
    if (!asr) {
      return
    }
    try {
      const status = await asr.getStandaloneKeyStatus()
      setStandaloneCredential(status)
    } catch {
      setStandaloneCredential({ configured: false, updatedAt: null })
    }
  }, [])

  const refreshLocalStatus = useCallback(async () => {
    const asr = getAsrBridge()
    if (!asr) {
      return
    }
    try {
      const status = await asr.getLocalStatus()
      setLocalStatus(status)
      setActiveDownload(status.activeDownload ?? null)
    } catch {
      void 0
    }
  }, [])

  const refreshMicrophones = useCallback(
    async (requestPermission = false) => {
      setRefreshingMics(true)
      try {
        setMicDevices(await listMicrophoneDevices({ requestPermission }))
      } catch (error) {
        if (requestPermission) {
          toast.warning(ipcErrorMessage(error, '无法读取麦克风列表，请检查系统麦克风权限'))
        }
      } finally {
        setRefreshingMics(false)
      }
    },
    [toast]
  )

  useEffect(() => {
    if (!active) {
      stopMicTest()
      return
    }
    void refreshStandaloneKey()
    void refreshLocalStatus()
    void refreshMicrophones(false)
  }, [active, refreshLocalStatus, refreshMicrophones, refreshStandaloneKey, stopMicTest])

  useEffect(() => {
    if (!active || typeof navigator === 'undefined') {
      return
    }
    const mediaDevices = (navigator as Partial<Navigator>).mediaDevices
    if (!mediaDevices) {
      return
    }
    const handleDeviceChange = () => {
      void refreshMicrophones(false)
    }
    mediaDevices.addEventListener('devicechange', handleDeviceChange)
    return () => {
      mediaDevices.removeEventListener('devicechange', handleDeviceChange)
    }
  }, [active, refreshMicrophones])

  useEffect(() => {
    stopMicTest()
  }, [stopMicTest, value.microphoneDeviceId, value.microphoneLabel])

  useEffect(
    () => () => {
      stopMicTest()
    },
    [stopMicTest]
  )

  useEffect(() => {
    const asr = getAsrBridge()
    if (!asr) {
      return
    }
    return asr.onEvent((event: AiAsrEvent) => {
      if (event.type === 'local-download-progress') {
        setActiveDownload({
          modelId: event.modelId,
          phase: event.phase,
          receivedBytes: event.receivedBytes,
          totalBytes: event.totalBytes
        })
        return
      }
      if (event.type === 'local-download-done') {
        setActiveDownload(null)
        setCancellingDownload(false)
        void refreshLocalStatus()
      }
    })
  }, [refreshLocalStatus])

  const sourceSelectValue =
    value.credentialSource === 'standalone'
      ? 'standalone'
      : value.reuseProviderId
        ? `reuse:${value.reuseProviderId}`
        : undefined

  const sourceOptions = useMemo(() => {
    const items: { value: string; label: string; disabled?: boolean }[] = providers.map(
      provider => ({
        value: `reuse:${provider.id}`,
        label: `使用 ${provider.name}`
      })
    )
    if (
      value.credentialSource === 'reuse' &&
      value.reuseProviderId &&
      !providers.some(provider => provider.id === value.reuseProviderId)
    ) {
      items.push({
        value: `reuse:${value.reuseProviderId}`,
        label: '原服务商已删除，请重新选择',
        disabled: true
      })
    }
    items.push({ value: 'standalone', label: '单独配置' })
    return items
  }, [providers, value.credentialSource, value.reuseProviderId])

  const localModels = useMemo(() => localStatus?.models ?? FALLBACK_LOCAL_MODELS, [localStatus])

  const localModelOptions = useMemo(
    () =>
      localModels.map(model => ({
        value: model.id,
        label: model.label
      })),
    [localModels]
  )

  const selectedLocalModel = localStatus?.models.find(item => item.id === value.localModelId)
  const selectedLocalMeta =
    selectedLocalModel ?? FALLBACK_LOCAL_MODELS.find(item => item.id === value.localModelId)
  const downloadingModelMeta = activeDownload
    ? (localModels.find(item => item.id === activeDownload.modelId) ??
      FALLBACK_LOCAL_MODELS.find(item => item.id === activeDownload.modelId))
    : undefined
  const downloadPercent = calcDownloadPercent(activeDownload)
  const isDownloadingSelected = activeDownload?.modelId === value.localModelId
  const isDownloadingOther = activeDownload !== null && !isDownloadingSelected

  const micSelectValue = value.microphoneDeviceId || DEFAULT_MIC_VALUE
  const micOptions = useMemo(() => {
    const items = [
      { value: DEFAULT_MIC_VALUE, label: '系统默认' },
      ...micDevices.map(device => ({
        value: device.deviceId,
        label: device.label
      }))
    ]
    if (
      value.microphoneDeviceId &&
      !micDevices.some(device => device.deviceId === value.microphoneDeviceId)
    ) {
      items.push({
        value: value.microphoneDeviceId,
        label: `${value.microphoneLabel || value.microphoneDeviceId}（未连接）`
      })
    }
    return items
  }, [micDevices, value.microphoneDeviceId, value.microphoneLabel])

  const handleSourceChange = (selected: string | null | undefined) => {
    if (!selected) {
      return
    }
    if (selected === 'standalone') {
      onChange({ ...value, credentialSource: 'standalone' })
      return
    }
    const providerId = selected.replace(/^reuse:/, '')
    const matched = providers.find(item => item.id === providerId)
    const inferred = matched ? inferAsrDefaultsForProvider(matched) : null
    onChange({
      ...value,
      credentialSource: 'reuse',
      reuseProviderId: providerId,
      protocol: inferred?.protocol ?? 'openai-compatible',
      baseUrl: inferred?.baseUrl || matched?.baseUrl || '',
      modelId: inferred?.modelId ?? '',
      realtimeStreaming: inferred?.realtimeStreaming ?? false
    })
  }

  const handleProtocolChange = (protocol: AiAsrProtocol) => {
    const nextModel =
      protocol === 'deepseek-asr'
        ? DEEPSEEK_ASR_MODEL
        : protocol === 'aliyun-bailian'
          ? ALIYUN_ASR_REALTIME_MODEL
          : value.modelId === DEEPSEEK_ASR_MODEL ||
              value.modelId === ALIYUN_ASR_REALTIME_MODEL ||
              value.modelId === ALIYUN_ASR_SYNC_MODEL
            ? ''
            : value.modelId
    onChange({
      ...value,
      protocol,
      modelId: nextModel,
      realtimeStreaming: protocol === 'aliyun-bailian'
    })
  }

  const handleMicrophoneChange = (selected: string | null | undefined) => {
    if (!selected || selected === DEFAULT_MIC_VALUE) {
      onChange({ ...value, microphoneDeviceId: '', microphoneLabel: '' })
      return
    }
    const matched = micDevices.find(device => device.deviceId === selected)
    onChange({
      ...value,
      microphoneDeviceId: selected,
      microphoneLabel: matched?.label ?? value.microphoneLabel
    })
  }

  const toggleMicTest = async () => {
    if (testingMic || startingMicTest) {
      stopMicTest()
      return
    }
    const seq = ++micMonitorSeqRef.current
    setStartingMicTest(true)
    setMicLevel(0)
    try {
      const controller = await startMicrophoneLevelMonitor(
        {
          microphoneDeviceId: value.microphoneDeviceId,
          microphoneLabel: value.microphoneLabel
        },
        level => {
          if (micMonitorSeqRef.current === seq) {
            setMicLevel(level)
          }
        }
      )
      if (micMonitorSeqRef.current !== seq) {
        controller.stop()
        return
      }
      micMonitorRef.current = controller
      setTestingMic(true)
      void refreshMicrophones(false)
    } catch (error) {
      if (micMonitorSeqRef.current === seq) {
        toast.warning(ipcErrorMessage(error, '无法启动麦克风测试，请检查设备与权限'))
      }
    } finally {
      if (micMonitorSeqRef.current === seq) {
        setStartingMicTest(false)
      }
    }
  }

  const saveStandaloneKey = async () => {
    const asr = getAsrBridge()
    const key = apiKeyDraft.trim()
    if (!key || savingKey || clearingKey || !asr) {
      return
    }
    setSavingKey(true)
    try {
      const status = await asr.setStandaloneKey({
        apiKey: key,
        protocol: value.protocol,
        baseUrl: value.baseUrl
      })
      setStandaloneCredential(status)
      setApiKeyDraft('')
      toast.success('API Key 已保存')
    } catch (error) {
      toast.error(ipcErrorMessage(error, '保存失败，请稍后重试'))
    } finally {
      setSavingKey(false)
    }
  }

  const clearStandaloneKey = async () => {
    const asr = getAsrBridge()
    if (savingKey || clearingKey || !asr) {
      return
    }
    setClearingKey(true)
    try {
      const status = await asr.clearStandaloneKey()
      setStandaloneCredential(status)
      setApiKeyDraft('')
      toast.success('API Key 已清除')
    } catch (error) {
      toast.error(ipcErrorMessage(error, '清除失败，请重试'))
    } finally {
      setClearingKey(false)
    }
  }

  const testCloudConnection = async () => {
    const asr = getAsrBridge()
    if (testing || !asr) {
      return
    }
    setTesting(true)
    try {
      const draftKey = apiKeyDraft.trim()
      const result = await asr.testConnection({
        credentialSource: value.credentialSource,
        reuseProviderId: value.reuseProviderId,
        protocol: value.protocol,
        baseUrl: value.baseUrl,
        modelId: value.modelId,
        realtimeStreaming: value.realtimeStreaming,
        ...(value.credentialSource === 'standalone' && draftKey ? { apiKey: draftKey } : {})
      })
      toast.success(`连接正常（${result.latencyMs} ms）`)
    } catch (error) {
      toast.error(ipcErrorMessage(error, '连接测试失败'))
    } finally {
      setTesting(false)
    }
  }

  const downloadLocalModel = async () => {
    const asr = getAsrBridge()
    if (activeDownload || deletingModelId || !asr) {
      return
    }
    const targetModelId = value.localModelId
    setActiveDownload({
      modelId: targetModelId,
      phase: 'downloading',
      receivedBytes: 0,
      totalBytes: selectedLocalModel?.sizeBytes ?? 0
    })
    setCancellingDownload(false)
    try {
      const nextStatus = await asr.downloadLocalModel(targetModelId)
      setLocalStatus(nextStatus)
      setActiveDownload(null)
      toast.success('本地模型已下载完成')
    } catch (error) {
      setActiveDownload(null)
      void refreshLocalStatus()
      toast.error(ipcErrorMessage(error, '模型下载失败'))
    } finally {
      setCancellingDownload(false)
    }
  }

  const cancelLocalDownload = async () => {
    const asr = getAsrBridge()
    if (cancellingDownload || !asr) {
      return
    }
    setCancellingDownload(true)
    try {
      await asr.cancelLocalDownload()
    } catch {
      setCancellingDownload(false)
    }
  }

  const deleteLocalModel = async () => {
    const asr = getAsrBridge()
    if (deletingModelId || activeDownload || !asr) {
      return
    }
    setDeletingModelId(value.localModelId)
    try {
      const nextStatus = await asr.deleteLocalModel(value.localModelId)
      setLocalStatus(nextStatus)
      toast.success('本地模型已删除')
    } catch (error) {
      toast.error(ipcErrorMessage(error, '删除模型失败'))
    } finally {
      setDeletingModelId(null)
    }
  }

  return (
    <section className={styles.voiceSettings} aria-label='语音输入设置'>
      <div className={styles.fieldRow}>
        <label className={styles.fieldLabel}>识别方式</label>
        <Segmented<AiAsrMode>
          value={value.mode}
          options={MODE_OPTIONS}
          disabled={disabled}
          aria-label='语音识别方式'
          onChange={mode => {
            onChange({ ...value, mode })
          }}
        />
      </div>

      {value.mode === 'cloud' ? (
        <>
          <div className={styles.fieldRow}>
            <label className={styles.fieldLabel}>服务来源</label>
            <Select
              value={sourceSelectValue}
              className={styles.controlFill}
              disabled={disabled}
              placeholder='选择已配置的服务商或单独填写'
              options={sourceOptions}
              aria-label='语音服务来源'
              onChange={handleSourceChange}
            />
          </div>

          <div className={styles.fieldRow}>
            <label className={styles.fieldLabel}>协议</label>
            <Segmented<AiAsrProtocol>
              value={value.protocol}
              options={PROTOCOL_OPTIONS}
              disabled={disabled}
              aria-label='语音协议'
              onChange={handleProtocolChange}
            />
          </div>

          {value.credentialSource === 'standalone' && (
            <>
              <div className={styles.fieldRow}>
                <label className={styles.fieldLabel}>接口地址</label>
                <Input
                  value={value.baseUrl}
                  disabled={disabled}
                  placeholder={endpointPlaceholder(value.protocol)}
                  aria-label='语音接口地址'
                  onChange={event => {
                    onChange({ ...value, baseUrl: event.target.value })
                  }}
                />
              </div>

              <div className={styles.fieldRow}>
                <label className={styles.fieldLabel}>API Key</label>
                <div className={styles.keyRow}>
                  <PasswordInput
                    value={apiKeyDraft}
                    disabled={disabled || savingKey || clearingKey}
                    placeholder={
                      standaloneCredential.configured ? '已保存，留空保持不变' : '输入 API Key'
                    }
                    autoComplete='off'
                    aria-label='语音 API Key'
                    onChange={event => {
                      setApiKeyDraft(event.target.value)
                    }}
                    onPressEnter={() => void saveStandaloneKey()}
                  />
                  <Button
                    loading={savingKey}
                    disabled={disabled || !apiKeyDraft.trim() || clearingKey}
                    icon={<SaveIcon className='size-3.5' />}
                    onClick={() => void saveStandaloneKey()}
                  >
                    保存
                  </Button>
                  <Button
                    loading={clearingKey}
                    disabled={disabled || !standaloneCredential.configured || savingKey}
                    icon={<Trash2Icon className='size-3.5' />}
                    onClick={() => void clearStandaloneKey()}
                  >
                    清除
                  </Button>
                </div>
              </div>
            </>
          )}

          <div className={styles.fieldRow}>
            <label className={styles.fieldLabel}>识别模型</label>
            <div className={styles.modelRow}>
              <Input
                value={value.protocol === 'deepseek-asr' ? DEEPSEEK_ASR_MODEL : value.modelId}
                disabled={disabled || value.protocol === 'deepseek-asr'}
                placeholder={modelPlaceholder(value.protocol, value.realtimeStreaming)}
                aria-label='语音识别模型'
                onChange={event => {
                  onChange({ ...value, modelId: event.target.value })
                }}
              />
              <Button
                loading={testing}
                disabled={disabled || testing}
                icon={<ZapIcon className='size-3.5' />}
                onClick={() => void testCloudConnection()}
              >
                测试连接
              </Button>
            </div>
          </div>

          {value.protocol === 'aliyun-bailian' && (
            <div className={styles.fieldRow}>
              <label className={styles.fieldLabel}>实时出字</label>
              <div className={styles.switchWrap}>
                <Tooltip title='说话时实时显示文字；实时连接失败时，将在停止录音后识别并显示文字'>
                  <span className='inline-flex'>
                    <Switch
                      checked={value.realtimeStreaming}
                      size='sm'
                      disabled={disabled}
                      aria-label='阿里云百炼实时出字'
                      onChange={realtimeStreaming => {
                        onChange({
                          ...value,
                          realtimeStreaming,
                          modelId: realtimeStreaming
                            ? ALIYUN_ASR_REALTIME_MODEL
                            : ALIYUN_ASR_SYNC_MODEL
                        })
                      }}
                    />
                  </span>
                </Tooltip>
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          {localStatus && !localStatus.supported && (
            <Alert
              type='warning'
              showIcon
              title='当前设备暂不支持本地语音模型，请切换为「云端模型」。'
            />
          )}

          <div className={styles.fieldRow}>
            <label className={styles.fieldLabel}>本地模型</label>
            <Tooltip title={selectedLocalMeta?.description ?? ''}>
              <div className={styles.controlFill}>
                <Select
                  value={value.localModelId}
                  className='w-full'
                  disabled={disabled}
                  options={localModelOptions}
                  aria-label='本地语音模型'
                  onChange={nextId => {
                    if (nextId) {
                      onChange({ ...value, localModelId: nextId })
                    }
                  }}
                />
              </div>
            </Tooltip>
          </div>

          <div className={styles.fieldRow}>
            <label className={styles.fieldLabel}>模型状态</label>
            <div className={styles.localActions}>
              {isDownloadingSelected ? (
                <>
                  <div className={styles.progressWrap}>
                    <Progress percent={downloadPercent} />
                    <span className={styles.progressText}>
                      {downloadPhaseLabel(activeDownload.phase)} {downloadPercent}%
                    </span>
                  </div>
                  <Button
                    size='sm'
                    loading={cancellingDownload}
                    disabled={cancellingDownload}
                    icon={<XIcon className='size-3.5' />}
                    onClick={() => void cancelLocalDownload()}
                  >
                    取消
                  </Button>
                </>
              ) : selectedLocalModel?.installed ? (
                <>
                  <span className={`${styles.statusText} ${styles.statusReady}`}>已下载</span>
                  <Button
                    size='sm'
                    danger
                    loading={deletingModelId === value.localModelId}
                    disabled={disabled || activeDownload !== null}
                    icon={<Trash2Icon className='size-3.5' />}
                    onClick={() => void deleteLocalModel()}
                  >
                    删除
                  </Button>
                </>
              ) : (
                <>
                  <span className={styles.statusText}>未下载</span>
                  <Button
                    size='sm'
                    disabled={
                      disabled ||
                      activeDownload !== null ||
                      deletingModelId !== null ||
                      (localStatus !== null && !localStatus.supported)
                    }
                    icon={<DownloadIcon className='size-3.5' />}
                    onClick={() => void downloadLocalModel()}
                  >
                    下载模型
                  </Button>
                </>
              )}
            </div>
          </div>

          {isDownloadingOther && (
            <div className={styles.fieldRow}>
              <span className={styles.fieldLabel} />
              <div className={`${styles.controlFill} ${styles.downloadBanner}`}>
                <span className={styles.downloadBannerMeta}>
                  正在下载：{downloadingModelMeta?.label ?? activeDownload.modelId}
                </span>
                <div className={styles.localActions}>
                  <div className={styles.progressWrap}>
                    <Progress percent={downloadPercent} />
                    <span className={styles.progressText}>
                      {downloadPhaseLabel(activeDownload.phase)} {downloadPercent}%
                    </span>
                  </div>
                  <Button
                    size='sm'
                    loading={cancellingDownload}
                    disabled={cancellingDownload}
                    icon={<XIcon className='size-3.5' />}
                    onClick={() => void cancelLocalDownload()}
                  >
                    取消
                  </Button>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      <div className={styles.fieldRow}>
        <label className={styles.fieldLabel}>麦克风</label>
        <div className={styles.micRow}>
          <Select
            value={micSelectValue}
            className={styles.controlFill}
            disabled={disabled}
            options={micOptions}
            aria-label='选择麦克风'
            onChange={handleMicrophoneChange}
          />
          <Tooltip title='刷新麦克风列表'>
            <Button
              loading={refreshingMics}
              disabled={disabled || refreshingMics}
              aria-label='刷新麦克风列表'
              icon={<RefreshCwIcon className='size-3.5' />}
              onClick={() => void refreshMicrophones(true)}
            />
          </Tooltip>
          <Button
            loading={startingMicTest}
            disabled={disabled}
            icon={
              testingMic ? <SquareIcon className='size-3.5' /> : <MicIcon className='size-3.5' />
            }
            onClick={() => void toggleMicTest()}
          >
            {testingMic ? '停止' : '测试'}
          </Button>
        </div>
      </div>

      {testingMic && (
        <div className={styles.fieldRow}>
          <label className={styles.fieldLabel}>输入音量</label>
          <div className={styles.meterRow}>
            <div
              className={styles.meterTrack}
              role='meter'
              aria-label='输入音量'
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(micLevel * 100)}
            >
              <div
                className={styles.meterSegments}
                style={{ clipPath: `inset(0 ${100 - Math.round(micLevel * 100)}% 0 0)` }}
              >
                <span className={styles.meterZoneSafe} />
                <span className={styles.meterZoneWarn} />
                <span className={styles.meterZonePeak} />
              </div>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}

export default VoiceInputSettings
