import { useState } from 'react'
import { Copy, Crosshair, X } from 'lucide-react'
import type { ElementInspection } from '../hooks/useElementPicker'
import type { ProcessResourceMetrics, ResourceMetrics } from '../types'

interface ElementPickerControls {
  active: boolean
  hovered: ElementInspection | null
  selected: ElementInspection | null
  toggle: () => void
  clear: () => void
}

function megabytes(bytes: number | null): string {
  if (bytes === null) return '—'
  return `${(bytes / (1024 * 1024)).toFixed(0)} MB`
}

function processUsage(process: ProcessResourceMetrics): string {
  return [
    `CPU ${process.cpuPercent.toFixed(1)}%`,
    `GPU ${process.gpuPercent === null ? '—' : `${process.gpuPercent.toFixed(1)}%`}`,
    `RAM ${megabytes(process.ramBytes)}`,
    `VRAM ${megabytes(process.gpuMemoryBytes)}`,
  ].join(' · ')
}

function ProcessResourcePopover({ metrics }: { metrics: ResourceMetrics | null }) {
  const processes = metrics?.processes
    .slice()
    .sort((left, right) => right.cpuPercent - left.cpuPercent || right.ramBytes - left.ramBytes) ?? []

  return (
    <div className="resource-status-popover" id="resource-process-details" role="tooltip">
      <header>
        <strong>Process usage</strong>
        <span>{metrics ? `${metrics.processCount} processes` : 'Waiting for metrics'}</span>
      </header>
      {processes.length > 0 ? (
        <ul>
          {processes.map((process) => (
            <li key={process.pid}>
              <span className="resource-process-name" title={process.name}>
                {process.name}
                <small>PID {process.pid}</small>
              </span>
              <span className="resource-process-usage">{processUsage(process)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p>{metrics ? 'No process details are available.' : 'Process details are unavailable.'}</p>
      )}
    </div>
  )
}

function ElementPickerPanel({ picker }: { picker: ElementPickerControls }) {
  const [copyMessage, setCopyMessage] = useState('')

  const copySelector = async () => {
    if (!picker.selected) return
    try {
      await navigator.clipboard.writeText(picker.selected.selector)
      setCopyMessage('Selector copied')
    } catch (reason: unknown) {
      setCopyMessage(reason instanceof Error
        ? `Copy failed: ${reason.message}`
        : 'Copy failed: clipboard access is unavailable.')
    }
  }

  return (
    <div className="element-picker-controls" data-picker-control>
      {picker.active && picker.hovered ? (
        <span className="element-picker-current" aria-live="polite">
          {picker.hovered.label}
        </span>
      ) : null}
      <button
        type="button"
        className={`element-picker-toggle${picker.active ? ' is-active' : ''}`}
        aria-label={picker.active ? 'Stop inspecting interface elements' : 'Inspect interface elements'}
        aria-pressed={picker.active}
        title={picker.active ? 'Click an element to inspect · Esc to cancel' : 'Inspect interface elements'}
        onClick={picker.toggle}
      >
        <Crosshair size={15} strokeWidth={1.8} aria-hidden="true" />
      </button>
      {picker.selected ? (
        <section className="element-picker-card" aria-label="Inspected interface element">
          <header>
            <div>
              <strong>{picker.selected.label}</strong>
              <span>{picker.selected.page} · &lt;{picker.selected.tagName}&gt;{picker.selected.role ? ` · role=${picker.selected.role}` : ''}</span>
            </div>
            <button type="button" aria-label="Close element details" onClick={picker.clear}>
              <X size={14} aria-hidden="true" />
            </button>
          </header>
          <code>{picker.selected.selector}</code>
          <div className="element-picker-card-actions">
            <button type="button" onClick={() => { void copySelector() }}>
              <Copy size={13} aria-hidden="true" />
              <span>Copy selector</span>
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
}: {
  metrics: ResourceMetrics | null
  isDesktopApp: boolean
  elementPicker: ElementPickerControls
}) {
  const unavailable = !isDesktopApp || metrics === null
  const gpuUsage = unavailable
    ? '—'
    : `${metrics.gpuPercent === null ? '—' : `${metrics.gpuPercent.toFixed(1)}%`} · VRAM ${megabytes(metrics.gpuMemoryBytes)}`

  return (
    <footer
      className="resource-status-bar"
      aria-label="Application resource usage"
    >
      <span className="resource-status-title">RESOURCES</span>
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
        <span>{unavailable ? '—' : megabytes(metrics.ramBytes)}</span>
      </span>
      <div
        className="resource-status-process-group"
        tabIndex={0}
        role="group"
        aria-label="Process resource details"
        aria-describedby="resource-process-details"
      >
        <span
          className="resource-status-processes"
          data-count={unavailable ? '—' : metrics.processCount}
        >
          {unavailable ? 'Waiting for process metrics' : `${metrics.processCount} processes`}
        </span>
        <ProcessResourcePopover metrics={unavailable ? null : metrics} />
      </div>
      <ElementPickerPanel picker={elementPicker} />
    </footer>
  )
}
