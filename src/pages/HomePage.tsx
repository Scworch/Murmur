import { Icon } from '../components/Icon'
import { StatusChip } from '../components/StatusChip'

export function HomePage({ databaseReady }: { databaseReady: boolean }) {
  return (
    <div className="page home-page">
      <header className="page-heading">
        <div>
          <p className="eyebrow">LIVE DESKTOP WORKSPACE</p>
          <h1>Capture workspace</h1>
        </div>
        <StatusChip label="Microphone" detail="System default" />
      </header>

      <div className="home-grid">
        <section className="session-card panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">CURRENT SESSION</p>
              <h2>No active session</h2>
            </div>
            <span className="idle-badge">IDLE</span>
          </div>

          <div className="transcript-stage">
            <div className="waveform" aria-hidden="true">
              {Array.from({ length: 36 }, (_, index) => (
                <span key={index} style={{ '--bar': `${18 + ((index * 17) % 45)}%` } as React.CSSProperties} />
              ))}
            </div>
            <div className="empty-transcript">
              <Icon name="mic" size={26} />
              <p>Transcription will appear here</p>
            </div>
          </div>

          <div className="recording-controls">
            <button type="button" className="record-button" disabled title="Audio engine is available in a later stage">
              <Icon name="record" size={20} />
              <span>Recording unavailable</span>
            </button>
            <div className="record-meta">
              <span>00:00</span>
              <span>Foundation build</span>
            </div>
          </div>
        </section>

        <aside className="runtime-column">
          <section className="panel compact-panel">
            <p className="eyebrow">SPEECH ENGINE</p>
            <div className="provider-row">
              <div className="provider-icon"><Icon name="spark" size={18} /></div>
              <div>
                <strong>ASR Provider</strong>
                <span>Not configured</span>
              </div>
            </div>
          </section>

          <section className="panel compact-panel">
            <p className="eyebrow">AI RUNTIME</p>
            <StatusChip label="AI Runtime" detail="Ready for integration" tone="ready" />
          </section>

          <section className="panel compact-panel">
            <p className="eyebrow">SYSTEM</p>
            <div className="system-list">
              <div><span>Database</span><strong>{databaseReady ? 'Connected' : 'Starting'}</strong></div>
              <div><span>Tray</span><strong>Active</strong></div>
              <div><span>Hotkey</span><strong>Ctrl+Shift+Space</strong></div>
            </div>
          </section>
        </aside>
      </div>
    </div>
  )
}
