import { Icon } from '../components/Icon'
import { StatusChip, type StatusTone } from '../components/StatusChip'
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

function loadTone(status: LoadStatus): StatusTone {
  switch (status) {
    case 'loading': return 'loading'
    case 'ready': return 'ready'
    case 'error': return 'error'
    case 'unavailable': return 'muted'
  }
}

function capabilityTone(capability: CapabilityStatus | undefined, loadStatus: LoadStatus): StatusTone {
  if (loadStatus === 'loading') return 'loading'
  if (loadStatus === 'error') return 'error'
  if (capability?.state === 'ready') return 'ready'
  if (capability) return 'warning'
  return 'muted'
}

function WatchRow({ label, value, tone }: { label: string; value: string; tone: StatusTone }) {
  return (
    <div className={`watch-row tone-${tone}`}>
      <dt>{label}</dt>
      <dd><span className="watch-dot" aria-hidden="true" />{value}</dd>
    </div>
  )
}

function PipelineStep({ label, value, tone }: { label: string; value: string; tone: StatusTone }) {
  return (
    <li className={`pipeline-step tone-${tone}`}>
      <span className="pipeline-marker" aria-hidden="true" />
      <div>
        <strong>{label}</strong>
        <span>{value}</span>
      </div>
    </li>
  )
}

export function HomePage({
  databaseStatus,
  databaseError,
  runtimeStatusState,
  runtimeStatus,
  runtimeError,
}: HomePageProps) {
  const microphoneDetail = capabilityDetail(
    runtimeStatus?.microphone,
    runtimeStatusState,
    'Audio engine not implemented',
  )
  const asrDetail = capabilityDetail(runtimeStatus?.asr, runtimeStatusState, 'No local ASR model configured')
  const databaseTone = loadTone(databaseStatus)

  return (
    <div className="page home-page">
      <header className="page-heading">
        <div>
          <h1>Capture</h1>
          <p className="page-description">Local voice notes for development sessions.</p>
        </div>
        <StatusChip
          label="Microphone input"
          detail={microphoneDetail}
          tone={capabilityTone(runtimeStatus?.microphone, runtimeStatusState)}
        />
      </header>

      <div className="home-grid">
        <section className="trace-inspector" aria-labelledby="trace-title">
          <header className="trace-header">
            <h2 id="trace-title">Capture trace</h2>
            <span className="trace-session-state">NO ACTIVE SESSION</span>
          </header>

          <ol className="pipeline-list" aria-label="Capture pipeline status">
            <PipelineStep
              label="Audio input"
              value={microphoneDetail}
              tone={capabilityTone(runtimeStatus?.microphone, runtimeStatusState)}
            />
            <PipelineStep
              label="Local session"
              value={databaseLabel(databaseStatus)}
              tone={databaseTone}
            />
            <PipelineStep
              label="Speech model"
              value={asrDetail}
              tone={capabilityTone(runtimeStatus?.asr, runtimeStatusState)}
            />
          </ol>

          <section className="transcript-region" aria-labelledby="transcript-title">
            <div className="transcript-region-heading">
              <h3 id="transcript-title">Transcript</h3>
              <span>Awaiting capture</span>
            </div>
            <div className="transcript-empty" role="status">
              <div className="trace-gutter" aria-hidden="true"><span /></div>
              <div>
                <h3>No transcript segments</h3>
                <p>Conversation text will appear here when local audio capture and speech recognition are available.</p>
              </div>
            </div>
          </section>

          <footer className="recording-controls">
            <button
              type="button"
              className="record-button"
              disabled
              title="Audio capture is not implemented in this build."
            >
              <Icon name="record" size={20} />
              <span>Start recording</span>
            </button>
            <div className="record-meta">
              <strong>Unavailable in this build</strong>
              <span>{microphoneDetail}</span>
            </div>
          </footer>
        </section>

        <aside className="runtime-column">
          <section className="inspector-panel" aria-labelledby="runtime-title">
            <header className="inspector-heading">
              <h2 id="runtime-title">Runtime watch</h2>
              <span className="runtime-label">{runtimeStatusState === 'ready' ? 'CONNECTED' : runtimeStatusState.toUpperCase()}</span>
            </header>
            <dl className="watch-list">
              <WatchRow
                label="ai.runtime"
                value={capabilityDetail(runtimeStatus?.aiRuntime, runtimeStatusState, 'AI runtime not implemented')}
                tone={capabilityTone(runtimeStatus?.aiRuntime, runtimeStatusState)}
              />
              <WatchRow
                label="system.tray"
                value={capabilityDetail(runtimeStatus?.tray, runtimeStatusState, 'Desktop app required')}
                tone={capabilityTone(runtimeStatus?.tray, runtimeStatusState)}
              />
              <WatchRow
                label="global.shortcut"
                value={capabilityDetail(runtimeStatus?.globalShortcut, runtimeStatusState, 'Desktop app required')}
                tone={capabilityTone(runtimeStatus?.globalShortcut, runtimeStatusState)}
              />
            </dl>
            {databaseError ? <p className="inline-error" role="alert">Database unavailable: {databaseError}</p> : null}
            {runtimeError ? <p className="inline-error" role="alert">Runtime status unavailable: {runtimeError}</p> : null}
          </section>
        </aside>
      </div>
    </div>
  )
}
