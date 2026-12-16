import type { CapabilityStatus, LoadStatus, RuntimeStatus } from '../types'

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

function SettingRow({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="settings-row">
      <span>{label}</span>
      <div>
        <strong>{value}</strong>
        {detail ? <small>{detail}</small> : null}
      </div>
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
        </div>
        <span className={`saved-indicator ${preferencesStatus}`}>
          <span />
          {preferencesLabel(preferencesStatus)}
        </span>
      </header>

      {preferencesError ? <p className="inline-error" role="alert">Local preferences unavailable: {preferencesError}</p> : null}
      {runtimeError ? <p className="inline-error" role="alert">Runtime status unavailable: {runtimeError}</p> : null}

      <div className="settings-grid">
        <section className="panel settings-section">
          <div className="settings-section-heading">
            <div><h2>Capture</h2><p>Audio input and recording behavior</p></div>
          </div>
          <SettingRow
            label="Microphone"
            value={statusDetail(runtimeStatus?.microphone, runtimeStatusState, 'Audio engine not implemented')}
            detail="Device selection will be available when audio input is implemented."
          />
          <SettingRow
            label="Recording mode"
            value="Unavailable in this build"
            detail="Always Listening and Push-to-talk require the audio engine."
          />
        </section>

        <section className="panel settings-section">
          <div className="settings-section-heading">
            <div><h2>Speech & AI</h2><p>Providers and local resources</p></div>
          </div>
          <SettingRow
            label="ASR provider"
            value={statusDetail(runtimeStatus?.asr, runtimeStatusState, 'No local ASR model configured')}
            detail="Only local processing is planned; no cloud provider is offered."
          />
          <SettingRow
            label="Local model directory"
            value="Unavailable in this build"
            detail="Model selection and loading are not implemented."
          />
        </section>

        <section className="panel settings-section">
          <div className="settings-section-heading">
            <div><h2>Application</h2><p>Interface and system behavior</p></div>
          </div>
          <SettingRow label="Interface" value="Dark" detail="The dark interface is the only supported theme." />
          <SettingRow
            label="Performance mode"
            value="Default"
            detail="Performance profiles are not implemented."
          />
          <SettingRow
            label="Start minimized"
            value="Unavailable in this build"
            detail="Startup behavior is not implemented."
          />
          <SettingRow
            label="Global shortcut"
            value={statusDetail(runtimeStatus?.globalShortcut, runtimeStatusState, 'Desktop app required')}
          />
        </section>
      </div>
    </div>
  )
}
