import { useState } from 'react'
import { Copy, Crosshair, X } from 'lucide-react'
import type { ElementInspection } from '../hooks/useElementPicker'
import type {
  AsrStatus,
  ProcessResourceMetrics,
  ResourceMetrics,
  RuntimeInstallProgress,
} from '../types'
import type { LlmProgressPayload } from '../commands/llm'
import { useInterfaceLanguage, useTranslate } from '../i18n'
import { getModelDisplayName } from '../data/modelCatalog'

interface ElementPickerControls {
  active: boolean
  hovered: ElementInspection | null
  selected: ElementInspection | null
  toggle: () => void
  clear: () => void
}

function gigabytes(bytes: number | null): string {
  if (bytes === null) return '—'
  return `${(bytes / 1_073_741_824).toFixed(1)} GB`
}

function capacityGigabytes(bytes: number | null): string {
  if (bytes === null) return '—'
  return `${Math.round(bytes / 1_073_741_824)} GB`
}

function processCountLabel(count: number, language: 'en' | 'ru'): string {
  if (language === 'en') return `${count} ${count === 1 ? 'process' : 'processes'}`
  const lastTwo = count % 100
  const last = count % 10
  const noun = lastTwo >= 11 && lastTwo <= 14
    ? 'процессов'
    : last === 1
      ? 'процесс'
      : last >= 2 && last <= 4
        ? 'процесса'
        : 'процессов'
  return `${count} ${noun}`
}

function percentageTone(value: number | null): 'muted' | 'low' | 'medium' | 'high' | 'critical' {
  if (value === null || Number(value.toFixed(1)) === 0) return 'muted'
  if (value < 20) return 'low'
  if (value < 50) return 'medium'
  if (value < 75) return 'high'
  return 'critical'
}

function memoryPercent(bytes: number | null, totalBytes: number | null): number | null {
  if (bytes === null || totalBytes === null || totalBytes <= 0) return null
  return Math.min(100, bytes / totalBytes * 100)
}

function ProcessPercentage({ label, value }: { label: string; value: number | null }) {
  return (
    <span className="resource-process-usage-item">
      {label}
      <strong data-tone={percentageTone(value)}>
        {value === null ? '—' : `${value.toFixed(1)}%`}
      </strong>
    </span>
  )
}

function ProcessMemory({ label, bytes, totalBytes }: {
  label: string
  bytes: number | null
  totalBytes: number | null
}) {
  const percent = memoryPercent(bytes, totalBytes)
  return (
    <span className="resource-process-usage-item">
      {label}
      <strong data-tone={percentageTone(percent)}>
        {bytes === null ? '—' : gigabytes(bytes)}
        {percent === null ? '' : ` · ${percent.toFixed(1)}%`}
      </strong>
    </span>
  )
}

function processUsage(process: ProcessResourceMetrics, metrics: ResourceMetrics) {
  return (
    <span className="resource-process-usage">
      <ProcessPercentage label="CPU" value={process.cpuPercent} />
      <ProcessPercentage label="GPU" value={process.gpuPercent} />
      <ProcessMemory label="RAM" bytes={process.ramBytes} totalBytes={metrics.ramTotalBytes} />
      <ProcessMemory label="VRAM" bytes={process.gpuMemoryBytes} totalBytes={metrics.gpuMemoryTotalBytes} />
    </span>
  )
}

function ProcessResourcePopover({ metrics }: { metrics: ResourceMetrics | null }) {
  const t = useTranslate()
  const language = useInterfaceLanguage()
  const processes = metrics?.processes
    .slice()
    .sort((left, right) => right.cpuPercent - left.cpuPercent || right.ramBytes - left.ramBytes) ?? []

  return (
    <div
      className="resource-status-popover"
      id="resource-process-details"
      role="tooltip"
      data-debug-name="Status bar / Process resource details"
    >
      <header>
        <strong>{t('Process usage')}</strong>
        <span>{metrics ? processCountLabel(metrics.processCount, language) : t('Waiting for metrics')}</span>
      </header>
      {processes.length > 0 ? (
        <ul>
          {processes.map((process) => (
            <li
              key={process.pid}
              data-debug-name={`Status bar / Process / ${process.name} / PID ${process.pid}`}
            >
              <span className="resource-process-name" title={process.name}>
                {process.name}
                <small>
                  {process.processType ? t(process.processType) : t('Main process')}
                  {' · PID '}{process.pid}
                  {process.parentPid !== null ? ` · ${t('Parent PID')} ${process.parentPid}` : ` · ${t('No parent process')}`}
                </small>
              </span>
              {metrics ? processUsage(process, metrics) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p>{metrics ? t('No process details are available.') : t('Process details are unavailable.')}</p>
      )}
    </div>
  )
}

function ElementPickerPanel({ picker }: { picker: ElementPickerControls }) {
  const [copyMessage, setCopyMessage] = useState('')
  const t = useTranslate()

  const copySelector = async () => {
    if (!picker.selected) return
    try {
      await navigator.clipboard.writeText(picker.selected.selector)
      setCopyMessage(t('Selector copied'))
    } catch (reason: unknown) {
      setCopyMessage(reason instanceof Error
        ? t('Copy failed: {reason}').replace('{reason}', reason.message)
        : t('Copy failed: clipboard access is unavailable.'))
    }
  }

  return (
    <div
      className="element-picker-controls"
      data-picker-control
      data-debug-name="Status bar / Element inspector controls"
    >
      {picker.active && picker.hovered ? (
        <span className="element-picker-current" aria-live="polite" title={picker.hovered.label}>
          {picker.hovered.label}
        </span>
      ) : null}
      <button
        type="button"
        className={`element-picker-toggle${picker.active ? ' is-active' : ''}`}
        aria-label={t(picker.active ? 'Stop inspecting interface elements' : 'Inspect interface elements')}
        aria-pressed={picker.active}
        title={t(picker.active ? 'Click an element to inspect · Esc to cancel' : 'Inspect interface elements')}
        data-debug-name="Status bar / Element inspector toggle"
        onClick={picker.toggle}
      >
        <Crosshair size={15} strokeWidth={1.8} aria-hidden="true" />
      </button>
      {picker.selected ? (
        <section
          className="element-picker-card"
          aria-label={t('Inspected interface element')}
          data-debug-name="Status bar / Element inspector result"
        >
          <header>
            <div>
              <strong>{picker.selected.label}</strong>
              <span>{t(picker.selected.page)} · &lt;{picker.selected.tagName}&gt;{picker.selected.role ? ` · role=${picker.selected.role}` : ''}</span>
            </div>
            <button
              type="button"
              aria-label={t('Close element details')}
              data-debug-name="Status bar / Element inspector / Close details"
              onClick={picker.clear}
            >
              <X size={14} aria-hidden="true" />
            </button>
          </header>
          <code>{picker.selected.selector}</code>
          <div className="element-picker-card-actions">
            <button
              type="button"
              data-debug-name="Status bar / Element inspector / Copy selector"
              onClick={() => { void copySelector() }}
            >
              <Copy size={13} aria-hidden="true" />
              <span>{t('Copy selector')}</span>
            </button>
            <span aria-live="polite">{copyMessage}</span>
          </div>
        </section>
      ) : null}
    </div>
  )
}

export function ResourceStatusBar({
  metrics,
  isDesktopApp,
  elementPicker,
  asrStatus,
  onCancelAsrDownload,
  llmDownloadProgress,
  runtimeInstallProgress,
}: {
  metrics: ResourceMetrics | null
  isDesktopApp: boolean
  elementPicker: ElementPickerControls
  asrStatus: AsrStatus
  onCancelAsrDownload: () => Promise<void>
  llmDownloadProgress: Record<string, LlmProgressPayload>
  runtimeInstallProgress: RuntimeInstallProgress | null
}) {
  const t = useTranslate()
  const language = useInterfaceLanguage()
  const unavailable = !isDesktopApp || metrics === null
  const ramPercent = memoryPercent(metrics?.ramBytes ?? null, metrics?.ramTotalBytes ?? null)
  const vramPercent = memoryPercent(metrics?.gpuMemoryBytes ?? null, metrics?.gpuMemoryTotalBytes ?? null)
  const vramUsage = metrics?.gpuMemoryBytes === null || metrics?.gpuMemoryBytes === undefined
    ? `— / ${capacityGigabytes(metrics?.gpuMemoryTotalBytes ?? null)}`
    : `${gigabytes(Math.min(metrics.gpuMemoryBytes, metrics.gpuMemoryTotalBytes ?? metrics.gpuMemoryBytes))} / ${capacityGigabytes(metrics.gpuMemoryTotalBytes)}`
  const gpuUsage = unavailable
    ? '—'
    : `${metrics.gpuPercent === null ? '—' : `${metrics.gpuPercent.toFixed(1)}%`} · VRAM ${vramUsage}${vramPercent === null ? '' : ` · ${vramPercent.toFixed(1)}%`}`
  const downloadPercent = asrStatus.totalBytes
    ? Math.min(100, Math.round(asrStatus.downloadedBytes / asrStatus.totalBytes * 100))
    : null
  const runtimePercent = runtimeInstallProgress?.total
    ? Math.min(100, Math.round(runtimeInstallProgress.completed / runtimeInstallProgress.total * 100))
    : null
  const downloadActivities: Array<{
    key: string
    label: string
    percent: number | null
    status?: string
    cancelAsr?: boolean
  }> = []
  if (asrStatus.state === 'downloading') {
    downloadActivities.push({
      key: 'asr',
      label: asrStatus.provider === 'qwen3' ? t('Qwen3-ASR') : t('Whisper'),
      percent: downloadPercent,
      cancelAsr: true,
    })
  }
  if (runtimeInstallProgress && !['installed', 'error'].includes(runtimeInstallProgress.status)) {
    downloadActivities.push({
      key: `runtime:${runtimeInstallProgress.provider}`,
      label: runtimeInstallProgress.provider === 'ollama' ? t('Installing Ollama') : t('Installing llama.cpp'),
      percent: runtimePercent,
    })
  }
  Object.entries(llmDownloadProgress).forEach(([key, payload]) => {
    const progress = payload.progress
    const total = typeof progress.total === 'number' ? progress.total : null
    const completed = typeof progress.completed === 'number' ? progress.completed : null
    downloadActivities.push({
      key,
      label: `${getModelDisplayName(payload.model)} · ${payload.provider === 'ollama' ? 'Ollama' : 'GGUF'}`,
      percent: total && completed !== null
        ? Math.min(100, Math.round(completed / total * 100))
        : null,
      status: progress.status,
    })
  })

  return (
    <footer
      className="resource-status-bar"
      aria-label={t('Application resource usage')}
      data-debug-name="Layout / Status bar / Resource metrics"
    >
      <span className="resource-status-title">{t('RESOURCES')}</span>
      <span className="resource-status-value">
        <strong>CPU</strong>
        <span>{unavailable ? '—' : `${metrics.cpuPercent.toFixed(1)}%`}</span>
      </span>
      <span className="resource-status-value">
        <strong>GPU</strong>
        <span>{gpuUsage}</span>
      </span>
      <span className="resource-status-value">
        <strong>RAM</strong>
        <span>{unavailable ? '—' : `${gigabytes(metrics.ramBytes)} / ${capacityGigabytes(metrics.ramTotalBytes)}`}</span>
        {!unavailable && ramPercent !== null ? (
          <strong data-tone={percentageTone(ramPercent)}>{ramPercent.toFixed(1)}%</strong>
        ) : null}
      </span>
      {downloadActivities.length > 0 ? (
        <div className="resource-status-downloads" role="status" aria-label={t('Download activity')} data-debug-name="Status bar / Download activity">
          {downloadActivities.map((activity) => (
            <div className="resource-status-download" key={activity.key}>
              <span className="download-activity-dot" aria-hidden="true" />
              <strong title={activity.label}>{activity.label}</strong>
              <span>
                {activity.status === 'error'
                  ? t('Download failed')
                  : activity.status === 'completed'
                    ? t('Completed')
                    : activity.percent === null ? t('In progress') : `${activity.percent}%`}
              </span>
              {activity.cancelAsr ? (
                <button
                  type="button"
                  aria-label={t('Cancel download')}
                  title={t('Cancel download')}
                  onClick={() => { void onCancelAsrDownload().catch(() => undefined) }}
                  data-debug-name="Status bar / ASR model download / Cancel"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      <div
        className="resource-status-process-group"
        tabIndex={0}
        role="group"
        aria-label={t('Process resource details')}
        aria-describedby="resource-process-details"
        data-debug-name="Status bar / Process usage summary"
      >
        <span
          className="resource-status-processes"
          data-count={unavailable ? '—' : metrics.processCount}
        >
          {unavailable ? t('Waiting for process metrics') : processCountLabel(metrics.processCount, language)}
        </span>
        <ProcessResourcePopover metrics={unavailable ? null : metrics} />
      </div>
      <ElementPickerPanel picker={elementPicker} />
    </footer>
  )
}
