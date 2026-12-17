import type { LoadStatus, Page } from '../types'
import { Icon } from './Icon'
import { useTranslate } from '../i18n'

interface SidebarProps {
  page: Page
  onNavigate: (page: Page) => void
  runtimeStatusState: LoadStatus
}

const items: Array<{ id: Page; label: string; icon: 'home' | 'sessions' | 'thoughts' | 'projects' | 'settings' }> = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'sessions', label: 'Sessions', icon: 'sessions' },
  { id: 'thoughts', label: 'Thoughts', icon: 'thoughts' },
  { id: 'projects', label: 'Projects', icon: 'projects' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
]

const runtimeLabels: Record<LoadStatus, string> = {
  loading: 'Checking desktop runtime',
  ready: 'Desktop runtime connected',
  error: 'Runtime status unavailable',
  unavailable: 'Desktop app required',
}

export function Sidebar({ page, onNavigate, runtimeStatusState }: SidebarProps) {
  const t = useTranslate()
  const runtimeLabel = t(runtimeLabels[runtimeStatusState])

  return (
    <aside className="sidebar" data-debug-name="Layout / Navigation / Primary sidebar">
      <div className="brand-wordmark" data-debug-name="Navigation / Brand mark">
        <span className="brand-name">Murmur</span>
      </div>
      <nav
        className="sidebar-nav"
        aria-label={t('Primary navigation')}
        data-debug-name="Navigation / Page links"
      >
        {items.map((item) => (
          <button
            type="button"
            key={item.id}
            className={page === item.id ? 'nav-item active' : 'nav-item'}
            onClick={() => onNavigate(item.id)}
            title={t(item.label)}
            aria-label={t(item.label)}
            aria-current={page === item.id ? 'page' : undefined}
            data-debug-name={`Navigation / Page link / ${item.id}`}
          >
            <Icon name={item.icon} size={19} />
            <span>{t(item.label)}</span>
          </button>
        ))}
      </nav>
      <div
        className="runtime-indicator"
        role="status"
        aria-label={runtimeLabel}
        title={runtimeLabel}
        data-debug-name="Navigation / Runtime status"
      >
        <span className={`runtime-indicator-dot tone-${runtimeStatusState}`} aria-hidden="true" />
        <span className="runtime-indicator-copy">
          <span>{t('Desktop runtime')}</span>
          <strong>{runtimeLabel}</strong>
        </span>
      </div>
    </aside>
  )
}
