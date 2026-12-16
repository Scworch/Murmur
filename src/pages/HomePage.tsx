import { Icon } from '../components/Icon'
import { StatusChip } from '../components/StatusChip'
import type { CapabilityStatus, LoadStatus, RuntimeStatus } from '../types'

interface HomePageProps {
  databaseStatus: LoadStatus
  databaseError: string | null
  runtimeStatusState: LoadStatus
  runtimeStatus: RuntimeStatus | null
  runtimeError: string | null
}

function capabilityDetail(
  capability: CapabilityStatus | undefined,
  loadStatus: LoadStatus,
  unavailableDetail: string,
): string {
  if (capability) return capability.detail
  if (loadStatus === 'loading') return 'Checking desktop runtime'
  if (loadStatus === 'unavailable') return unavailableDetail
  return 'Status unavailable'
}

function databaseLabel(status: LoadStatus): string {
  switch (status) {
    case 'loading': return 'Checking…'
    case 'ready': return 'Connected'
    case 'error': return 'Unavailable'
    case 'unavailable': return 'Desktop app required'
  }
}

export function HomePage({
  databaseStatus,
  databaseError,
  runtimeStatusState,
  runtimeStatus,
  runtimeError,
}: HomePageProps) {
  return (
    <div className="page home-page">
      <header className="page-heading">
        <div>
          <h1>Capture workspace</h1>
        </div>
        <StatusChip
          label="Microphone"
          detail={capabilityDetail(runtimeStatus?.microphone, runtimeStatusState, 'Audio engine not implemented')}
        />
      </header>

      <div className="home-grid">
        <section className="session-card panel">
          <div className="panel-heading">
            <div>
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
            <h3 className="panel-title">Speech engine</h3>
            <div className="provider-row">
              <div className="provider-icon"><Icon name="spark" size={18} /></div>
              <div>
                <strong>ASR</strong>
                <span>{capabilityDetail(runtimeStatus?.asr, runtimeStatusState, 'No local ASR model configured')}</span>
              </div>
            </div>
          </section>

          <section className="panel compact-panel">
            <h3 className="panel-title">AI runtime</h3>
            <StatusChip
              label="Local AI"
              detail={capabilityDetail(runtimeStatus?.aiRuntime, runtimeStatusState, 'AI runtime not implemented')}
              tone={runtimeStatus?.aiRuntime.state === 'ready' ? 'ready' : 'muted'}
            />
          </section>

          <section className="panel compact-panel">
            <h3 className="panel-title">System status</h3>
            <div className="system-list">
              <div><span>Database</span><strong>{databaseLabel(databaseStatus)}</strong></div>
              <div>
                <span>Tray</span>
                <strong>{capabilityDetail(runtimeStatus?.tray, runtimeStatusState, 'Desktop app required')}</strong>
              </div>
              <div>
                <span>Hotkey</span>
                <strong>{capabilityDetail(runtimeStatus?.globalShortcut, runtimeStatusState, 'Desktop app required')}</strong>
              </div>
            </div>
            {databaseError ? <p className="inline-error" role="alert">Database unavailable: {databaseError}</p> : null}
            {runtimeError ? <p className="inline-error" role="alert">Runtime status unavailable: {runtimeError}</p> : null}
          </section>
        </aside>
      </div>
    </div>
  )
}
