export function StatusChip({ label, detail, tone = 'muted' }: { label: string; detail: string; tone?: 'muted' | 'ready' }) {
  return (
    <div className={`status-chip ${tone}`}>
      <span className="status-chip-dot" />
      <div>
        <strong>{label}</strong>
        <span>{detail}</span>
      </div>
    </div>
  )
}
