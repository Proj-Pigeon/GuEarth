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
import {
  DownloadIcon,
  SaveIcon,
  Trash2Icon,
  XIcon,
  ZapIcon
} from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'

import type {
  AiAsrEvent,
  AiAsrMode,
  AiAsrProtocol,
  AiAsrSettings,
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

const ASR_STANDALONE_CREDENTIAL_ID = 'ai-asr-standalone'

const MODE_OPTIONS: { value: AiAsrMode; label: string }[] = [
  { value: 'cloud', label: '云端模型' },
  { value: 'local', label: '本地模型' }
]

const PROTOCOL_OPTIONS: { value: AiAsrProtocol; label: string }[] = [
  { value: 'aliyun-bailian', label: '阿里云百炼' },
  { value: 'openai-compatible', label: 'OpenAI 兼容' },
  { value: 'deepseek-asr', label: 'DeepSeek ASR' }
]

const FALLBACK_LOCAL_MODELS: { id: AiLocalAsrModelId; label: string; description: string }[] = [
  {
    id: 'zipformer-zh-en-streaming',
    label: '中英双语实时流式（Zipformer，128 MB）',
    description: '480ms 低延迟逐字实时上屏，内置标点预测'
  },
  {
    id: 'sense-voice-int8',
    label: '多语种高精度（SenseVoiceSmall，158 MB）',
    description: '中文准确度高，支持标点与数字规范化，按停顿分段上屏'
  },
  {
    id: 'whisper-base-int8',
    label: 'OpenAI Whisper Base（int8，153 MB）',
    description: '轻量通用多语种，按停顿分段上屏并自动简繁归一'
  },
  {
    id: 'whisper-small-int8',
    label: 'OpenAI Whisper Small（int8，358 MB）',
    description: '更高地理术语识别精度，按停顿分段上屏并自动简繁归一'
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

function downloadPhaseLabel(phase: 'downloading' | 'verifying' | 'extracting'): string {
  if (phase === 'extracting') {
    return '解压中'
  }
  if (phase === 'verifying') {
    return '校验中'
  }
  return '下载中'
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
  const [downloadingModelId, setDownloadingModelId] = useState<AiLocalAsrModelId | null>(null)
  const [downloadPhase, setDownloadPhase] = useState<'downloading' | 'verifying' | 'extracting'>(
    'downloading'
  )
  const [downloadPercent, setDownloadPercent] = useState(0)
  const [deletingModelId, setDeletingModelId] = useState<AiLocalAsrModelId | null>(null)

  const refreshStandaloneKey = useCallback(async () => {
    try {
      const status = await window.guEarth.settings.hasProviderApiKey(ASR_STANDALONE_CREDENTIAL_ID)
      setStandaloneCredential(status)
    } catch {
      setStandaloneCredential({ configured: false, updatedAt: null })
    }
  }, [])

  const refreshLocalStatus = useCallback(async () => {
    if (!window.guEarth?.ai?.asr) {
      return
    }
    try {
      setLocalStatus(await window.guEarth.ai.asr.getLocalStatus())
    } catch {
      void 0
    }
  }, [])

  useEffect(() => {
    if (!active) {
      return
    }
    void refreshStandaloneKey()
    void refreshLocalStatus()
  }, [active, refreshLocalStatus, refreshStandaloneKey])

  useEffect(() => {
    if (typeof window === 'undefined' || !window.guEarth?.ai?.asr) {
      return
    }
    return window.guEarth.ai.asr.onEvent((event: AiAsrEvent) => {
      if (event.type !== 'local-download-progress') {
        return
      }
      setDownloadPhase(event.phase)
      if (event.totalBytes > 0) {
        setDownloadPercent(Math.min(100, Math.round((event.receivedBytes / event.totalBytes) * 100)))
      }
    })
  }, [])

  const sourceSelectValue =
    value.credentialSource === 'standalone'
      ? 'standalone'
      : value.reuseProviderId
        ? `reuse:${value.reuseProviderId}`
        : 'standalone'

  const sourceOptions = useMemo(
    () => [
      ...providers.map(provider => ({
        value: `reuse:${provider.id}`,
        label: `复用：${provider.name}`
      })),
      { value: 'standalone', label: '独立配置' }
    ],
    [providers]
  )

  const localModelOptions = useMemo(() => {
    const items = localStatus?.models ?? FALLBACK_LOCAL_MODELS
    return items.map(model => ({
      value: model.id,
      label: model.label
    }))
  }, [localStatus])

  const selectedLocalModel = localStatus?.models.find(item => item.id === value.localModelId)
  const selectedLocalMeta =
    selectedLocalModel ?? FALLBACK_LOCAL_MODELS.find(item => item.id === value.localModelId)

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
      protocol: inferred?.protocol ?? value.protocol,
      baseUrl: inferred?.baseUrl ?? matched?.baseUrl ?? value.baseUrl,
      modelId: inferred?.modelId ?? value.modelId,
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

  const saveStandaloneKey = async () => {
    const key = apiKeyDraft.trim()
    if (!key || savingKey || clearingKey) {
      return
    }
    setSavingKey(true)
    try {
      const status = await window.guEarth.settings.setProviderApiKey(
        ASR_STANDALONE_CREDENTIAL_ID,
        key
      )
      setStandaloneCredential(status)
      setApiKeyDraft('')
      toast.success('语音 API Key 已保存')
    } catch {
      toast.error('保存失败，请检查系统安全存储')
    } finally {
      setSavingKey(false)
    }
  }

  const clearStandaloneKey = async () => {
    if (savingKey || clearingKey) {
      return
    }
    setClearingKey(true)
    try {
      const status = await window.guEarth.settings.clearProviderApiKey(ASR_STANDALONE_CREDENTIAL_ID)
      setStandaloneCredential(status)
      setApiKeyDraft('')
      toast.success('语音 API Key 已清除')
    } catch {
      toast.error('清除失败，请重试')
    } finally {
      setClearingKey(false)
    }
  }

  const testCloudConnection = async () => {
    if (testing || !window.guEarth?.ai?.asr) {
      return
    }
    setTesting(true)
    try {
      const result = await window.guEarth.ai.asr.testConnection({
        credentialSource: value.credentialSource,
        reuseProviderId: value.reuseProviderId,
        protocol: value.protocol,
        baseUrl: value.baseUrl,
        modelId: value.modelId,
        realtimeStreaming: value.realtimeStreaming
      })
      toast.success(`连接正常，${result.latencyMs} ms`)
    } catch (error) {
      toast.error(ipcErrorMessage(error, 'ASR 连接测试失败'))
    } finally {
      setTesting(false)
    }
  }

  const downloadLocalModel = async () => {
    if (downloadingModelId || !window.guEarth?.ai?.asr) {
      return
    }
    setDownloadingModelId(value.localModelId)
    setDownloadPhase('downloading')
    setDownloadPercent(0)
    try {
      const nextStatus = await window.guEarth.ai.asr.downloadLocalModel(value.localModelId)
      setLocalStatus(nextStatus)
      toast.success('本地语音模型已就绪')
    } catch (error) {
      toast.error(ipcErrorMessage(error, '本地模型下载失败'))
    } finally {
      setDownloadingModelId(null)
    }
  }

  const cancelLocalDownload = async () => {
    await window.guEarth?.ai?.asr.cancelLocalDownload()
  }

  const deleteLocalModel = async () => {
    if (deletingModelId || !window.guEarth?.ai?.asr) {
      return
    }
    setDeletingModelId(value.localModelId)
    try {
      const nextStatus = await window.guEarth.ai.asr.deleteLocalModel(value.localModelId)
      setLocalStatus(nextStatus)
      toast.success('已删除本地语音模型文件')
    } catch (error) {
      toast.error(ipcErrorMessage(error, '删除本地模型失败'))
    } finally {
      setDeletingModelId(null)
    }
  }

  const isDownloadingSelected = downloadingModelId === value.localModelId

  return (
    <section className={styles.voiceSettings} aria-label='语音输入设置'>
      <div className={styles.fieldRow}>
        <label className={styles.fieldLabel}>识别方式</label>
        <Segmented<AiAsrMode>
          value={value.mode}
          options={MODE_OPTIONS}
          disabled={disabled}
          aria-label='语音识别方式'
          onChange={mode => onChange({ ...value, mode })}
        />
      </div>

      {value.mode === 'cloud' ? (
        <>
          <div className={styles.fieldRow}>
            <label className={styles.fieldLabel}>凭证来源</label>
            <Select
              value={sourceSelectValue}
              className={styles.controlFill}
              disabled={disabled}
              options={sourceOptions}
              aria-label='语音凭证来源'
              onChange={handleSourceChange}
            />
          </div>

          <div className={styles.fieldRow}>
            <label className={styles.fieldLabel}>接口类型</label>
            <Segmented<AiAsrProtocol>
              value={value.protocol}
              options={PROTOCOL_OPTIONS}
              disabled={disabled}
              aria-label='语音接口类型'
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
                  onChange={event => onChange({ ...value, baseUrl: event.target.value })}
                />
              </div>

              <div className={styles.fieldRow}>
                <label className={styles.fieldLabel}>API Key</label>
                <div className={styles.keyRow}>
                  <PasswordInput
                    value={apiKeyDraft}
                    disabled={disabled || savingKey || clearingKey}
                    placeholder={standaloneCredential.configured ? '已保存，留空保持不变' : '输入 API Key'}
                    autoComplete='off'
                    aria-label='语音 API Key'
                    onChange={event => setApiKeyDraft(event.target.value)}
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
            <label className={styles.fieldLabel}>模型代号</label>
            <div className={styles.modelRow}>
              <Input
                value={value.protocol === 'deepseek-asr' ? DEEPSEEK_ASR_MODEL : value.modelId}
                disabled={disabled || value.protocol === 'deepseek-asr'}
                placeholder={modelPlaceholder(value.protocol, value.realtimeStreaming)}
                aria-label='语音模型代号'
                onChange={event => onChange({ ...value, modelId: event.target.value })}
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
              <label className={styles.fieldLabel}>实时流式</label>
              <div className={styles.switchWrap}>
                <Tooltip title='开启后通过 WebSocket 逐字实时输出；失败时自动降级为同步接口'>
                  <span className='inline-flex'>
                    <Switch
                      checked={value.realtimeStreaming}
                      size='sm'
                      disabled={disabled}
                      aria-label='阿里云百炼实时流式'
                      onChange={realtimeStreaming =>
                        onChange({
                          ...value,
                          realtimeStreaming,
                          modelId: realtimeStreaming
                            ? ALIYUN_ASR_REALTIME_MODEL
                            : ALIYUN_ASR_SYNC_MODEL
                        })
                      }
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
              title={`当前平台（${localStatus.platformKey}）暂不支持本地离线语音模型，请切换为云端模式。`}
            />
          )}

          <div className={styles.fieldRow}>
            <label className={styles.fieldLabel}>离线模型</label>
            <Tooltip title={selectedLocalMeta?.description ?? ''}>
              <div className={styles.controlFill}>
                <Select
                  value={value.localModelId}
                  className='w-full'
                  disabled={disabled || Boolean(downloadingModelId)}
                  options={localModelOptions}
                  aria-label='本地离线语音模型'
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
                      {downloadPhaseLabel(downloadPhase)} {downloadPercent}%
                    </span>
                  </div>
                  <Button
                    size='sm'
                    icon={<XIcon className='size-3.5' />}
                    onClick={() => void cancelLocalDownload()}
                  >
                    取消
                  </Button>
                </>
              ) : selectedLocalModel?.installed ? (
                <>
                  <span className={`${styles.statusText} ${styles.statusReady}`}>已就绪</span>
                  <Button
                    size='sm'
                    danger
                    loading={deletingModelId === value.localModelId}
                    disabled={disabled || Boolean(downloadingModelId)}
                    icon={<Trash2Icon className='size-3.5' />}
                    onClick={() => void deleteLocalModel()}
                  >
                    删除本地文件
                  </Button>
                </>
              ) : (
                <>
                  <span className={styles.statusText}>未下载</span>
                  <Button
                    size='sm'
                    disabled={
                      disabled ||
                      Boolean(downloadingModelId) ||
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
        </>
      )}
    </section>
  )
}

export default VoiceInputSettings
