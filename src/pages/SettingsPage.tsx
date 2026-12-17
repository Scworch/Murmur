import type { CapabilityStatus, LoadStatus, RuntimeStatus } from '../types'
import { StatusChip, type StatusTone } from '../components/StatusChip'

interface SettingsPageProps {
  preferencesStatus: LoadStatus
  preferencesError: string | null
  runtimeStatusState: LoadStatus
  runtimeStatus: RuntimeStatus | null
  runtimeError: string | null
}

function statusDetail(status: CapabilityStatus | undefined, loadStatus: LoadStatus, unavailableDetail: string): string {
  if (status) return status.detail
  if (loadStatus === 'loading') return 'Checking desktop runtime'
  if (loadStatus === 'unavailable') return unavailableDetail
  return 'Status unavailable'
}

function loadTone(status: LoadStatus): StatusTone {
  switch (status) {
    case 'loading': return 'loading'
    case 'ready': return 'ready'
    case 'error': return 'error'
    case 'unavailable': return 'muted'
  }
}

function capabilityTone(status: CapabilityStatus | undefined, loadStatus: LoadStatus): StatusTone {
  if (loadStatus === 'loading') return 'loading'
  if (loadStatus === 'error') return 'error'
  if (status?.state === 'ready') return 'ready'
  if (status) return 'warning'
  return 'muted'
}

function SettingRow({
  label,
  value,
  detail,
  tone = 'muted',
}: {
  label: string
  value: string
  detail?: string
  tone?: StatusTone
}) {
  return (
    <div className={`settings-row tone-${tone}`}>
      <dt>{label}</dt>
      <dd>
        <strong>{value}</strong>
        {detail ? <small>{detail}</small> : null}
      </dd>
    </div>
  )
}

function preferencesLabel(status: LoadStatus): string {
  switch (status) {
    case 'loading': return 'Checking local preferences'
    case 'ready': return 'Local preferences available'
    case 'error': return 'Preferences unavailable'
    case 'unavailable': return 'Desktop app required'
  }
}

export function SettingsPage({
  preferencesStatus,
  preferencesError,
  runtimeStatusState,
  runtimeStatus,
  runtimeError,
}: SettingsPageProps) {
  return (
    <div className="page settings-page">
      <header className="page-heading">
        <div>
          <h1>Settings</h1>
          <p className="page-description">Current configuration and capability status.</p>
        </div>
        <StatusChip label="Preferences" detail={preferencesLabel(preferencesStatus)} tone={loadTone(preferencesStatus)} />
      </header>

      {preferencesError ? <p className="inline-error" role="alert">Local preferences unavailable: {preferencesError}</p> : null}
      {runtimeError ? <p className="inline-error" role="alert">Runtime status unavailable: {runtimeError}</p> : null}

      <div className="settings-layout">
        <div className="settings-main">
          <section className="settings-section">
            <header className="settings-section-heading">
              <h2>Capture</h2>
              <p>Audio input and recording behavior</p>
            </header>
            <dl className="settings-list">
              <SettingRow
                label="Microphone"
                value={statusDetail(runtimeStatus?.microphone, runtimeStatusState, 'Audio engine not implemented')}
                detail="Device selection will be available when audio input is implemented."
                tone={capabilityTone(runtimeStatus?.microphone, runtimeStatusState)}
              />
              <SettingRow
                label="Recording mode"
                value="Unavailable in this build"
                detail="Always Listening and Push-to-talk require the audio engine."
                tone="warning"
              />
            </dl>
          </section>

          <section className="settings-section">
            <header className="settings-section-heading">
              <h2>Speech & AI</h2>
              <p>Providers and local resources</p>
            </header>
            <dl className="settings-list">
              <SettingRow
                label="ASR provider"
                value={statusDetail(runtimeStatus?.asr, runtimeStatusState, 'No local ASR model configured')}
                detail="Only local processing is planned; no cloud provider is offered."
                tone={capabilityTone(runtimeStatus?.asr, runtimeStatusState)}
              />
              <SettingRow
                label="Local model directory"
                value="Unavailable in this build"
                detail="Model selection and loading are not implemented."
                tone="warning"
              />
            </dl>
          </section>
        </div>

        <section className="settings-section settings-application">
          <header className="settings-section-heading">
            <h2>Application</h2>
            <p>Interface and system behavior</p>
          </header>
          <dl className="settings-list">
            <SettingRow label="Interface" value="Dark" detail="The dark interface is the only supported theme." />
            <SettingRow label="Performance mode" value="Default" detail="Performance profiles are not implemented." />
            <SettingRow
              label="Start minimized"
              value="Unavailable in this build"
              detail="Startup behavior is not implemented."
              tone="warning"
            />
            <SettingRow
              label="Global shortcut"
              value={statusDetail(runtimeStatus?.globalShortcut, runtimeStatusState, 'Desktop app required')}
              tone={capabilityTone(runtimeStatus?.globalShortcut, runtimeStatusState)}
            />
          </dl>
        </section>
      </div>
    </div>
  )
}
