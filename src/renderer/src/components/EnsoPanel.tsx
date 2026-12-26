import { Button, Segmented } from '@renderer/components/ui'
import { useClimateStore } from '@renderer/stores/climate'
import { ensoPhaseMeta, ensoPhaseOptions } from '@renderer/thematic/ensoPhases'
import { XIcon } from 'lucide-react'

import styles from './EnsoPanel.module.css'

export interface EnsoPanelProps {
  onClose: () => void
}

export function EnsoPanel({ onClose }: EnsoPanelProps) {
  const phase = useClimateStore(state => state.ensoPhase)
  const setEnsoPhase = useClimateStore(state => state.setEnsoPhase)
  const meta = ensoPhaseMeta[phase]

  return (
    <div className={styles.ensoPanel} role='group' aria-label='ENSO 演示'>
      <div className={styles.panelHeader}>
        <span className={styles.panelTitle}>ENSO：厄尔尼诺与拉尼娜</span>
        <Button
          variant='ghost'
          size='sm'
          aria-label='关闭 ENSO 演示'
          icon={<XIcon className='size-3.5' />}
          onClick={onClose}
        />
      </div>
      <Segmented
        value={phase}
        options={ensoPhaseOptions}
        size='sm'
        aria-label='ENSO 相位'
        onChange={value => setEnsoPhase(value)}
      />
      <div className={styles.phaseSummary}>{meta.summary}</div>
      <div className={styles.walkerLine}>
        <span className={styles.sectionTitle}>沃克环流变化</span> {meta.walker}
      </div>
      <div className={styles.sectionTitle}>对地理格局的主要影响</div>
      <ul className='m-0 list-disc pl-4'>
        {meta.impacts.map(impact => (
          <li key={impact} className={styles.impactItem}>
            {impact}
          </li>
        ))}
      </ul>
      <div className={styles.panelNote}>
        在地球上：沿赤道的着色带为海温距平（红=偏暖、蓝=偏冷），紫色框为 Niño3.4
        关键监测区，太平洋上空的叠加图为沃克环流剖面。点击着色带可查看讲解。
      </div>
    </div>
  )
}

export default EnsoPanel
