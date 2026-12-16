import type { AppSettings } from '../types'

interface SettingsPageProps {
  settings: AppSettings
  onChange: (settings: AppSettings) => void
}

export function SettingsPage({ settings, onChange }: SettingsPageProps) {
  const update = <K extends keyof AppSettings>(key: K, value: AppSettings[K]) => {
    onChange({ ...settings, [key]: value })
  }

  return (
    <div className="page settings-page">
      <header className="page-heading">
        <div>
          <p className="eyebrow">PREFERENCES</p>
          <h1>Settings</h1>
        </div>
        <span className="saved-indicator"><span /> Saved locally</span>
      </header>

      <div className="settings-grid">
        <section className="panel settings-section">
          <div className="settings-section-heading">
            <span>01</span>
            <div><h2>Capture</h2><p>Audio input and recording behavior</p></div>
          </div>
          <label>
            <span>Microphone</span>
            <select value={settings.microphone} onChange={(event) => update('microphone', event.target.value)}>
              <option>System default</option>
            </select>
          </label>
          <label>
            <span>Recording mode</span>
            <select value={settings.recordingMode} onChange={(event) => update('recordingMode', event.target.value as AppSettings['recordingMode'])}>
              <option>Continuous</option>
              <option>Push to talk</option>
            </select>
          </label>
        </section>

        <section className="panel settings-section">
          <div className="settings-section-heading">
            <span>02</span>
            <div><h2>Speech & AI</h2><p>Providers and local resources</p></div>
          </div>
          <label>
            <span>ASR provider</span>
            <select value={settings.asrProvider} onChange={(event) => update('asrProvider', event.target.value as AppSettings['asrProvider'])}>
              <option>Local (not configured)</option>
              <option>Cloud (not configured)</option>
            </select>
          </label>
          <label>
            <span>Local model directory</span>
            <input value={settings.modelDirectory} onChange={(event) => update('modelDirectory', event.target.value)} placeholder="No local model path" />
          </label>
        </section>

        <section className="panel settings-section">
          <div className="settings-section-heading">
            <span>03</span>
            <div><h2>Application</h2><p>Interface and system behavior</p></div>
          </div>
          <label>
            <span>Interface</span>
            <select value={settings.interfaceMode} onChange={(event) => update('interfaceMode', event.target.value as AppSettings['interfaceMode'])}>
              <option>Dark</option>
              <option>Light</option>
            </select>
          </label>
          <label>
            <span>Performance mode</span>
            <select value={settings.performanceMode} onChange={(event) => update('performanceMode', event.target.value as AppSettings['performanceMode'])}>
              <option>Balanced</option>
              <option>Efficiency</option>
              <option>Quality</option>
            </select>
          </label>
          <label className="toggle-row">
            <span>
              <strong>Start minimized</strong>
              <small>Future startup option</small>
            </span>
            <input type="checkbox" checked={settings.startMinimized} onChange={(event) => update('startMinimized', event.target.checked)} />
          </label>
          <label>
            <span>Global shortcut</span>
            <input value={settings.globalShortcut} readOnly />
          </label>
        </section>
      </div>
    </div>
  )
}
