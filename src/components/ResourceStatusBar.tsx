import type { ResourceMetrics } from '../types'

function megabytes(bytes: number | null): string {
  if (bytes === null) return '—'
  return `${(bytes / (1024 * 1024)).toFixed(0)} MB`
}

export function ResourceStatusBar({
  metrics,
  isDesktopApp,
}: {
  metrics: ResourceMetrics | null
  isDesktopApp: boolean
}) {
  const unavailable = !isDesktopApp || metrics === null
  const gpuUsage = unavailable
    ? '—'
    : `${metrics.gpuPercent === null ? '—' : `${metrics.gpuPercent.toFixed(1)}%`} · VRAM ${megabytes(metrics.gpuMemoryBytes)}`

  return (
    <footer
      className="resource-status-bar"
      aria-label="Application resource usage"
      title={`Murmur and its child processes${metrics ? ` · ${metrics.processCount} processes` : ''}`}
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
      <span className="resource-status-processes">
        {unavailable ? 'Waiting for process metrics' : `${metrics.processCount} processes`}
      </span>
    </footer>
  )
}
