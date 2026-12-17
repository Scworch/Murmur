import { History, House, Mic, Settings2, type LucideIcon } from 'lucide-react'

type IconName = 'home' | 'sessions' | 'settings' | 'record'

interface IconProps {
  name: IconName
  size?: number
}

const icons: Record<IconName, LucideIcon> = {
  home: House,
  sessions: History,
  settings: Settings2,
  record: Mic,
}

export function Icon({ name, size = 18 }: IconProps) {
  const LucideIcon = icons[name]
  return <LucideIcon size={size} strokeWidth={1.7} aria-hidden="true" focusable="false" />
}
