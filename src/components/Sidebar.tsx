import type {
  AsrStatus,
  LlmModelRuntimeStatus,
  LlmProviderKind,
  ModelManagerStatus,
  Page,
} from '../types'
import { Icon } from './Icon'
import { useTranslate } from '../i18n'
import { getModelDisplayName } from '../data/modelCatalog'

interface SidebarProps {
  page: Page
  onNavigate: (page: Page) => void
  asrStatus: AsrStatus
  llmProvider: LlmProviderKind
  llmModel: string
  llmModelStatus: LlmModelRuntimeStatus | null
  modelManagerStatus: ModelManagerStatus | null
}

const items: Array<{ id: Page; label: string; icon: 'home' | 'sessions' | 'thoughts' | 'projects' | 'settings' }> = [
  { id: 'home', label: 'Home', icon: 'home' },
  { id: 'sessions', label: 'Sessions', icon: 'sessions' },
  { id: 'thoughts', label: 'Thoughts', icon: 'thoughts' },
  { id: 'projects', label: 'Projects', icon: 'projects' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
]

export function Sidebar({
  page,
  onNavigate,
  asrStatus,
  llmProvider,
  llmModel,
  llmModelStatus,
  modelManagerStatus,
}: SidebarProps) {
  const t = useTranslate()
  const asrWorking = modelManagerStatus?.activeModel === 'asr'
  const llmWorking = modelManagerStatus?.activeModel === 'llm'
  const asrTone = asrStatus.state === 'error'
    ? 'tone-error'
    : asrStatus.state === 'downloading'
      ? 'tone-loading'
      : asrStatus.modelLoaded ? 'tone-ready' : 'tone-muted'
  const llmTone = llmWorking || llmModelStatus?.loaded ? 'tone-ready' : 'tone-muted'
  const asrLabel = asrStatus.state === 'error'
    ? 'Status unavailable'
    : asrStatus.state === 'downloading'
    ? 'Downloading…'
    : asrStatus.state === 'loading'
      ? 'Loading…'
      : asrStatus.state === 'transcribing'
        ? 'Working'
    : asrStatus.modelLoaded
      ? asrWorking ? 'Working' : 'Loaded · idle'
      : asrStatus.modelDownloaded ? 'Downloaded · not loaded' : 'Not installed'
  const llmLabel = !llmModel
    ? 'No model selected'
    : llmWorking
      ? 'Working'
      : llmModelStatus?.loaded
        ? 'Loaded · idle'
        : llmModelStatus?.available
          ? 'Available · idle'
          : 'Status unavailable'
  const llmName = llmProvider === 'ollama' ? 'Ollama' : 'llama.cpp'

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
        className="network-status"
        role="status"
        aria-label={t('Selected model status')}
        data-debug-name="Navigation / Selected model status"
      >
        <div className="network-status-row">
          <span className={`runtime-indicator-dot ${asrTone}`} aria-hidden="true" />
          <span className="network-status-copy">
            <span>{t('Speech model')} · {t(asrStatus.provider === 'qwen3' ? 'Qwen3-ASR' : 'Whisper')}</span>
            <strong>{t(asrLabel)}</strong>
          </span>
        </div>
        <div className="network-status-row">
          <span className={`runtime-indicator-dot ${llmTone}`} aria-hidden="true" />
          <span className="network-status-copy">
            <span>{t('Language model')} · {llmName}</span>
            <strong title={llmModel ? getModelDisplayName(llmModel) : t(llmLabel)}>{llmModel ? `${getModelDisplayName(llmModel)} · ${t(llmLabel)}` : t(llmLabel)}</strong>
          </span>
        </div>
      </div>
    </aside>
  )
}
