export type StatusTone = 'ready' | 'loading' | 'warning' | 'error' | 'muted'

export function StatusChip({
  label,
  detail,
  tone = 'muted',
}: {
  label: string
  detail: string
  tone?: StatusTone
}) {
  return (
    <div className={`status-chip tone-${tone}`} role="status">
      <span className="status-chip-dot" />
      <div>
        <strong>{label}</strong>
        <span>{detail}</span>
      </div>
    </div>
  )
}
