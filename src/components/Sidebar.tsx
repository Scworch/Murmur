import type { LoadStatus, Page } from '../types'
import { Icon } from './Icon'

interface SidebarProps {
  page: Page
  onNavigate: (page: Page) => void
  runtimeStatusState: LoadStatus
}

const items: Array<{ id: Page; label: string; icon: 'home' | 'sessions' | 'settings' }> = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'sessions', label: 'Sessions', icon: 'sessions' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
]

const runtimeLabels: Record<LoadStatus, string> = {
  loading: 'Checking desktop runtime',
  ready: 'Desktop runtime connected',
  error: 'Runtime status unavailable',
  unavailable: 'Desktop app required',
}

export function Sidebar({ page, onNavigate, runtimeStatusState }: SidebarProps) {
  const runtimeLabel = runtimeLabels[runtimeStatusState]

  return (
    <aside className="sidebar">
      <div className="brand-mark">
        <span className="brand-symbol" aria-hidden="true">M</span>
        <span className="brand-name">Murmur</span>
      </div>
      <nav className="sidebar-nav" aria-label="Primary navigation">
        {items.map((item) => (
          <button
            type="button"
            key={item.id}
            className={page === item.id ? 'nav-item active' : 'nav-item'}
            onClick={() => onNavigate(item.id)}
            title={item.label}
            aria-label={item.label}
            aria-current={page === item.id ? 'page' : undefined}
          >
            <Icon name={item.icon} size={19} />
            <span>{item.label}</span>
          </button>
        ))}
      </nav>
      <div
        className="runtime-indicator"
        role="status"
        aria-label={runtimeLabel}
        title={runtimeLabel}
      >
        <span className={`runtime-indicator-dot tone-${runtimeStatusState}`} aria-hidden="true" />
        <span className="runtime-indicator-copy">
          <span>Desktop runtime</span>
          <strong>{runtimeLabel}</strong>
        </span>
      </div>
    </aside>
  )
}
