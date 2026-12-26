import {
  Alert,
  Button,
  Drawer,
  Modal,
  RadioDot,
  RadioGroup,
  RadioItem,
  Segmented,
  Select,
  Slider,
  Switch,
  Tag,
  Tooltip
} from '@renderer/components/ui'
import {
  basemapCategories,
  detectBasemapSourcePreset,
  isCredentialConfigured,
  preferredCategoryProvider,
  providerCatalog,
  terrainCatalog,
  useGlobeStore
} from '@renderer/stores/globe'
import type { BasemapSourcePreset, LayerMeta, ProviderMeta } from '@renderer/stores/globe'
import { useSettingsWindowStore } from '@renderer/stores/settingsWindow'
import { MoreHorizontalIcon, RotateCwIcon, XIcon } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { MouseEvent } from 'react'

import {
  isTiandituBasemapProviderId,
  TIANDITU_CREDENTIAL_ID,
  TIANDITU_TERRAIN_PROVIDER_ID
} from '../../../common/tianditu'

import styles from './LayerPanel.module.css'

export interface LayerPanelProps {
  open: boolean
  layers: LayerMeta[]
  selectedLayerId: string
  error: string
  terrainError: string
  terrainProviderId: string
  activeTerrainId: string
  terrainExaggeration: number
  terrainLighting: boolean
  onClose: () => void
  onSelect: (id: string) => void
  onOpacity: (id: string, opacity: number) => void
  onRetry: () => void
  onTerrain: (id: string) => void
  onTerrainExaggeration: (value: number) => void
  onTerrainLighting: (value: boolean) => void
}

interface BasemapOption {
  id: string
  name: string
  selected: boolean
  providers: ProviderMeta[]
  activeProviderId: string
  activeProviderName: string
  activeLayer?: LayerMeta
}

const terrainSelectOptions = terrainCatalog.map(option => ({
  value: option.id,
  label: option.name,
  title: option.description
}))

const exaggerationMarks = { 1: '1×', 3: '3×', 5: '5×' }

const basemapSourceOptions: { value: BasemapSourcePreset; label: string }[] = [
  { value: 'default', label: '默认' },
  { value: 'tianditu', label: '天地图' }
]

export function LayerPanel({
  open,
  layers,
  selectedLayerId,
  error,
  terrainError,
  terrainProviderId,
  activeTerrainId,
  terrainExaggeration,
  terrainLighting,
  onClose,
  onSelect,
  onOpacity,
  onRetry,
  onTerrain,
  onTerrainExaggeration,
  onTerrainLighting
}: LayerPanelProps) {
  const [settingsCategoryId, setSettingsCategoryId] = useState('')
  const [tiandituPromptVisible, setTiandituPromptVisible] = useState(false)

  const categoryProviders = useGlobeStore(state => state.categoryProviders)
  const providerCredentials = useGlobeStore(state => state.providerCredentials)
  const tiandituAnnotations = useGlobeStore(state => state.tiandituAnnotations)
  const tiandituBoundaries = useGlobeStore(state => state.tiandituBoundaries)
  const applyBasemapSourcePreset = useGlobeStore(state => state.applyBasemapSourcePreset)
  const setTiandituAnnotations = useGlobeStore(state => state.setTiandituAnnotations)
  const setTiandituBoundaries = useGlobeStore(state => state.setTiandituBoundaries)
  const openSettings = useSettingsWindowStore(state => state.open)

  const tiandituConfigured = isCredentialConfigured(providerCredentials, TIANDITU_CREDENTIAL_ID)
  const sourcePreset = useMemo(
    () => detectBasemapSourcePreset(categoryProviders),
    [categoryProviders]
  )

  useEffect(() => {
    if (tiandituConfigured) {
      setTiandituPromptVisible(false)
    }
  }, [tiandituConfigured])

  const isProviderConfigured = useCallback(
    (provider: ProviderMeta): boolean => {
      if (!provider.requiresKey) {
        return true
      }
      const credentialId = provider.credentialId ?? provider.id
      return isCredentialConfigured(providerCredentials, credentialId)
    },
    [providerCredentials]
  )

  const basemapOptions = useMemo<BasemapOption[]>(
    () =>
      basemapCategories.map(category => {
        const providers = category.providerIds
          .map(id => providerCatalog.find(provider => provider.id === id))
          .filter((provider): provider is ProviderMeta => Boolean(provider))
        const preferredId = preferredCategoryProvider(categoryProviders, category.id)
        const preferredProvider = providers.find(provider => provider.id === preferredId)
        const activeProviderId = providers.some(provider => provider.id === selectedLayerId)
          ? selectedLayerId
          : preferredProvider && isProviderConfigured(preferredProvider)
            ? preferredProvider.id
            : (providers[0]?.id ?? '')
        return {
          id: category.id,
          name: category.name,
          selected: category.providerIds.includes(selectedLayerId),
          providers,
          activeProviderId,
          activeProviderName:
            providers.find(provider => provider.id === activeProviderId)?.name ?? '',
          activeLayer: layers.find(layer => layer.id === activeProviderId)
        }
      }),
    [categoryProviders, isProviderConfigured, layers, selectedLayerId]
  )

  const activeTerrainName =
    terrainCatalog.find(terrain => terrain.id === activeTerrainId)?.name ?? ''
  const terrainDegraded = Boolean(activeTerrainId) && activeTerrainId !== terrainProviderId
  const tiandituTerrainUnconfigured =
    terrainProviderId === TIANDITU_TERRAIN_PROVIDER_ID && !tiandituConfigured
  const settingsCategory = basemapOptions.find(option => option.id === settingsCategoryId)
  const settingsOpacity = Math.round((settingsCategory?.activeLayer?.opacity ?? 1) * 100)
  const settingsCategoryIsTianditu = Boolean(
    settingsCategory && isTiandituBasemapProviderId(settingsCategory.activeProviderId)
  )

  function handleOpenMapSettings(): void {
    openSettings('map')
  }

  function handleBasemapSourceChange(value: BasemapSourcePreset | 'custom'): void {
    if (value === 'custom') {
      return
    }
    if (value === 'tianditu' && !tiandituConfigured) {
      setTiandituPromptVisible(true)
      return
    }
    setTiandituPromptVisible(false)
    const nextLayerId = applyBasemapSourcePreset(value)
    if (nextLayerId) {
      onSelect(nextLayerId)
    }
  }

  function handleModalProviderChange(value: string): void {
    const provider = providerCatalog.find(item => item.id === value)
    if (provider && !isProviderConfigured(provider)) {
      setTiandituPromptVisible(true)
      return
    }
    setTiandituPromptVisible(false)
    onSelect(value)
  }

  function openCategorySettings(id: string, event: MouseEvent): void {
    event.stopPropagation()
    setSettingsCategoryId(id)
  }

  function closeCategorySettings(): void {
    setSettingsCategoryId('')
  }

  function handleSettingsOpacity(value: number): void {
    const layer = settingsCategory?.activeLayer
    if (layer) {
      onOpacity(layer.id, value / 100)
    }
  }

  return (
    <Drawer
      open={open}
      placement='right'
      size={360}
      title={
        <div className={styles.panelTitle}>
          <h2 className={styles.panelHeading}>图层管理</h2>
          <Button
            variant='ghost'
            size='sm'
            aria-label='关闭图层管理'
            icon={<XIcon className='size-4' />}
            onClick={onClose}
          />
        </div>
      }
      onClose={onClose}
    >
      {error && (
        <Alert
          type='error'
          showIcon
          title={error}
          className={styles.panelAlert}
          action={
            <Button
              variant='ghost'
              size='sm'
              icon={<RotateCwIcon className='size-3.5' />}
              onClick={onRetry}
            >
              重试
            </Button>
          }
        />
      )}
      <div className={styles.layerSpin}>
        <section className={styles.panelSection}>
          <div className={styles.sourceBar}>
            <span className={styles.sourceLabel}>底图源</span>
            <Segmented<BasemapSourcePreset | 'custom'>
              size='sm'
              value={sourcePreset}
              options={basemapSourceOptions}
              aria-label='底图源'
              onChange={handleBasemapSourceChange}
            />
          </div>
          {tiandituPromptVisible && !tiandituConfigured && (
            <Alert
              type='warning'
              showIcon
              title='使用天地图需先配置密钥'
              className={styles.sourceAlert}
              action={
                <Button variant='ghost' size='sm' onClick={handleOpenMapSettings}>
                  去配置
                </Button>
              }
            />
          )}
          <div className={styles.basemapList}>
            {basemapOptions.map(option => (
              <div
                key={option.id}
                className={
                  option.selected
                    ? `${styles.basemapItem} ${styles.basemapItemSelected}`
                    : styles.basemapItem
                }
                onClick={() => onSelect(option.activeProviderId)}
              >
                <RadioDot
                  checked={option.selected}
                  aria-label={`选择${option.name}底图`}
                  onClick={event => event.stopPropagation()}
                  onChange={() => onSelect(option.activeProviderId)}
                />
                <div className={styles.basemapCopy}>
                  <div className={styles.basemapName}>{option.name}</div>
                  <div className={styles.basemapDescription}>{option.activeProviderName}</div>
                </div>
                <Tooltip title={`${option.name}设置`}>
                  <Button
                    variant='ghost'
                    size='sm'
                    className={styles.moreButton}
                    aria-label={`${option.name}设置`}
                    icon={<MoreHorizontalIcon className='size-4' />}
                    onClick={event => {
                      openCategorySettings(option.id, event)
                    }}
                  />
                </Tooltip>
              </div>
            ))}
          </div>
        </section>

        <section className={styles.panelSection}>
          <div className={styles.sectionHeading}>
            <span>3D 地形</span>
          </div>
          <Select
            value={terrainProviderId}
            className={styles.fullSelect}
            options={terrainSelectOptions}
            aria-label='选择 3D 地形'
            onChange={value => {
              if (value) {
                onTerrain(value)
              }
            }}
          />
          {tiandituTerrainUnconfigured && (
            <Alert
              type='warning'
              showIcon
              title='天地图 3D 地形需先配置密钥'
              className={styles.terrainAlert}
              action={
                <Button variant='ghost' size='sm' onClick={handleOpenMapSettings}>
                  去配置
                </Button>
              }
            />
          )}
          {terrainDegraded && (
            <div className={styles.terrainActiveHint}>当前实际使用“{activeTerrainName}”</div>
          )}
          <div className={styles.terrainSliderHead}>
            <span>垂直夸张</span>
            <span className='tabular-nums'>{terrainExaggeration}×</span>
          </div>
          <Slider
            value={terrainExaggeration}
            min={1}
            max={5}
            step={0.5}
            marks={exaggerationMarks}
            aria-label='地形垂直夸张倍数'
            onChange={value => onTerrainExaggeration(value)}
          />
          <div className={styles.terrainLightingRow}>
            <span>太阳光照</span>
            <Switch
              size='sm'
              checked={terrainLighting}
              aria-label='太阳光照'
              onChange={value => onTerrainLighting(value)}
            />
          </div>
          {terrainError && (
            <Alert type='warning' title={terrainError} showIcon className={styles.terrainAlert} />
          )}
        </section>
      </div>

      <Modal
        open={settingsCategory !== undefined}
        title={settingsCategory ? `${settingsCategory.name}设置` : ''}
        footer={null}
        width={420}
        onCancel={closeCategorySettings}
      >
        {settingsCategory && (
          <>
            <div className={styles.modalBlock}>
              <div className={styles.settingHead}>
                <span>不透明度</span>
                <span className='tabular-nums'>{settingsOpacity}%</span>
              </div>
              <Slider
                value={settingsOpacity}
                min={0}
                max={100}
                step={5}
                aria-label={`${settingsCategory.name}不透明度`}
                onChange={handleSettingsOpacity}
              />
            </div>
            {settingsCategory.providers.length > 1 && (
              <div className={styles.modalBlock}>
                <div className={styles.settingHead}>
                  <span>地图源</span>
                </div>
                <RadioGroup
                  value={settingsCategory.activeProviderId}
                  className={styles.providerGroup}
                  aria-label='地图源'
                  onChange={handleModalProviderChange}
                >
                  {settingsCategory.providers.map(provider => {
                    const configured = isProviderConfigured(provider)
                    return (
                      <RadioItem
                        key={provider.id}
                        value={provider.id}
                        className={styles.providerRadio}
                      >
                        <div className={styles.providerCopy}>
                          <div className={styles.providerTitleRow}>
                            <span className={styles.providerName}>{provider.name}</span>
                            {!configured && <Tag tone='neutral'>未配置</Tag>}
                          </div>
                          <div className={styles.providerDescription}>{provider.description}</div>
                        </div>
                      </RadioItem>
                    )
                  })}
                </RadioGroup>
                {tiandituPromptVisible && !tiandituConfigured && (
                  <Alert
                    type='warning'
                    showIcon
                    title='使用天地图需先配置密钥'
                    className={styles.modalAlert}
                    action={
                      <Button
                        variant='ghost'
                        size='sm'
                        onClick={() => {
                          closeCategorySettings()
                          handleOpenMapSettings()
                        }}
                      >
                        去配置
                      </Button>
                    }
                  />
                )}
              </div>
            )}
            {settingsCategoryIsTianditu && (
              <div className={styles.modalToggleGroup}>
                <div className={styles.modalToggleRow}>
                  <span>显示中文地名</span>
                  <Switch
                    size='sm'
                    checked={tiandituAnnotations}
                    aria-label='显示中文地名'
                    onChange={setTiandituAnnotations}
                  />
                </div>
                <div className={styles.modalToggleRow}>
                  <span>显示国界线</span>
                  <Switch
                    size='sm'
                    checked={tiandituBoundaries}
                    aria-label='显示国界线'
                    onChange={setTiandituBoundaries}
                  />
                </div>
              </div>
            )}
          </>
        )}
      </Modal>
    </Drawer>
  )
}

export default LayerPanel
