import { cn } from '@renderer/lib/utils'
import { BotIcon } from 'lucide-react'

import ModelIcon from './ModelIcon'

interface ProviderIconSvgProps {
  className?: string
}

function OpencodeMonoIcon({ className }: ProviderIconSvgProps) {
  return (
    <svg
      viewBox='0 0 24 24'
      width='1em'
      height='1em'
      fill='currentColor'
      fillRule='evenodd'
      aria-hidden='true'
      focusable='false'
      className={className}
    >
      <path d='M16 6H8v12h8V6zm4 16H4V2h16v20z' />
    </svg>
  )
}

function SiliconCloudColorIcon({ className }: ProviderIconSvgProps) {
  return (
    <svg
      viewBox='0 0 24 24'
      width='1em'
      height='1em'
      aria-hidden='true'
      focusable='false'
      className={className}
    >
      <path
        clipRule='evenodd'
        d='M22.956 6.521H12.522c-.577 0-1.044.468-1.044 1.044v3.13c0 .577-.466 1.044-1.043 1.044H1.044c-.577 0-1.044.467-1.044 1.044v4.174C0 17.533.467 18 1.044 18h10.434c.577 0 1.044-.467 1.044-1.043v-3.13c0-.578.466-1.044 1.043-1.044h9.391c.577 0 1.044-.467 1.044-1.044V7.565c0-.576-.467-1.044-1.044-1.044z'
        fill='#6E29F6'
        fillRule='evenodd'
      />
    </svg>
  )
}

const PROVIDER_MODEL_FAMILIES = new Map<string, string>([
  ['deepseek', 'deepseek'],
  ['zhipuai', 'zhipu'],
  ['openai', 'openai'],
  ['anthropic', 'claude'],
  ['moonshotai-cn', 'kimi'],
  ['alibaba-cn', 'qwen']
])

export interface ProviderIconProps {
  providerId: string
  className?: string
}

export function ProviderIcon({ providerId, className }: ProviderIconProps) {
  if (providerId === 'opencode') {
    return <OpencodeMonoIcon className={cn('shrink-0 text-ink', className)} />
  }
  if (providerId === 'siliconflow-cn') {
    return <SiliconCloudColorIcon className={cn('shrink-0 text-ink', className)} />
  }
  const modelFamily = PROVIDER_MODEL_FAMILIES.get(providerId)
  if (modelFamily) {
    return <ModelIcon model={modelFamily} colored className={className} />
  }
  return <BotIcon aria-hidden='true' className={cn('shrink-0 text-ink', className)} />
}

export default ProviderIcon
