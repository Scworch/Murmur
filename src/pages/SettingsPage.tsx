import type { ReactNode } from 'react'
import type {
  AppSettings,
  AsrCapabilities,
  AsrStatus,
  AudioDevice,
  AudioStatus,
  BuildInfo,
  CapabilityStatus,
  LoadStatus,
  RuntimeStatus,
} from '../types'
import { StatusChip, type StatusTone } from '../components/StatusChip'

interface SettingsPageProps {
  preferencesStatus: LoadStatus
  preferencesError: string | null
  runtimeStatusState: LoadStatus
  runtimeStatus: RuntimeStatus | null
  runtimeError: string | null
  buildInfoStatus: LoadStatus
  buildInfo: BuildInfo | null
  buildInfoError: string | null
  asrStatus: AsrStatus
  asrStatusState: LoadStatus
  asrCapabilities: AsrCapabilities | null
  asrError: string | null
  isDesktopApp: boolean
  settings: AppSettings
  onSettingsChange: (updates: Partial<AppSettings>) => void
  audioDevices: AudioDevice[]
  audioDeviceStatus: LoadStatus
  audioStatus: AudioStatus
  audioError: string | null
  onRefreshAudioDevices: () => Promise<void>
  onDownloadAsrModel: () => Promise<void>
  onLoadAsrModel: (backend: AppSettings['asrBackend']) => Promise<void>
  onUnloadAsrModel: () => Promise<void>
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
    <div className={`settings-row tone-${tone}`} data-debug-name={`${label} setting row`}>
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

function AudioSettingRow({
  label,
  detail,
  children,
}: {
  label: string
  detail: string
  children: ReactNode
}) {
  return (
    <div className="settings-control-row" data-debug-name={`${label} setting`}>
      <div className="settings-control-copy">
        <strong>{label}</strong>
        <small>{detail}</small>
      </div>
      <div className="settings-control-input">{children}</div>
    </div>
  )
}

export function SettingsPage({
  preferencesStatus,
  preferencesError,
  runtimeStatusState,
  runtimeStatus,
  runtimeError,
  buildInfoStatus,
  buildInfo,
  buildInfoError,
  asrStatus,
  asrStatusState,
  asrCapabilities,
  asrError,
  isDesktopApp,
  settings,
  onSettingsChange,
  audioDevices,
  audioDeviceStatus,
  audioStatus,
  audioError,
  onRefreshAudioDevices,
  onDownloadAsrModel,
  onLoadAsrModel,
  onUnloadAsrModel,
}: SettingsPageProps) {
  const capturing = audioStatus.state === 'capturing'
  const selectedDeviceExists = audioDevices.some((device) => device.id === settings.microphone)
  const asrBusy = asrStatus.state === 'downloading'
    || asrStatus.state === 'loading'
    || asrStatus.state === 'transcribing'
  const downloadPercent = asrStatus.totalBytes
    ? Math.min(100, Math.round(asrStatus.downloadedBytes / asrStatus.totalBytes * 100))
    : 0
  const modelSize = asrCapabilities
    ? `${(asrCapabilities.modelSizeBytes / 1_073_741_824).toFixed(2)} GiB`
    : 'about 1.51 GiB'

  return (
    <div className="page settings-page" data-debug-name="Settings page">
      <header className="page-heading">
        <div>
          <h1>Settings</h1>
          <p className="page-description">Current configuration and capability status.</p>
        </div>
        <StatusChip label="Preferences" detail={preferencesLabel(preferencesStatus)} tone={loadTone(preferencesStatus)} />
      </header>

      {preferencesError ? <p className="inline-error" role="alert">Local preferences unavailable: {preferencesError}</p> : null}
      {runtimeError ? <p className="inline-error" role="alert">Runtime status unavailable: {runtimeError}</p> : null}
      {audioError ? <p className="inline-error" role="alert">{audioError}</p> : null}
      {asrError ? <p className="inline-error" role="alert">{asrError}</p> : null}

      <div className="settings-layout">
        <div className="settings-main">
          <section className="settings-section" data-debug-name="Capture settings">
            <header className="settings-section-heading">
              <h2>Capture</h2>
              <p>Microphone input and local buffering</p>
            </header>
            <div className="settings-controls">
              <AudioSettingRow
                label="Input device"
                detail={capturing ? 'Stop capture before switching devices.' : 'Device selection is saved between launches.'}
              >
                <div className="device-picker">
                  <select
                    aria-label="Microphone input device"
                    value={settings.microphone}
                    disabled={capturing || preferencesStatus === 'loading' || audioDeviceStatus === 'loading'}
                    onChange={(event) => onSettingsChange({ microphone: event.currentTarget.value })}
                  >
                    <option value="default">System default microphone</option>
                    {!selectedDeviceExists && settings.microphone !== 'default' ? (
                      <option value={settings.microphone}>Saved device unavailable</option>
                    ) : null}
                    {audioDevices.map((device) => (
                      <option value={device.id} key={device.id}>
                        {device.name}{device.isDefault ? ' · default' : ''}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="refresh-devices-button"
                    disabled={audioDeviceStatus === 'loading'}
                    onClick={() => { void onRefreshAudioDevices().catch(() => undefined) }}
                  >
                    {audioDeviceStatus === 'loading' ? 'Scanning…' : 'Refresh'}
                  </button>
                </div>
              </AudioSettingRow>

              <AudioSettingRow label="Recording mode" detail="Start and stop capture manually from Home.">
                <strong className="settings-value">
                  {settings.recordingMode === 'Continuous' ? 'Continuous capture' : 'Push to talk (not active)'}
                </strong>
              </AudioSettingRow>
            </div>

            <header className="settings-section-heading settings-subsection-heading">
              <h2>Voice activity detection</h2>
              <p>Silero runs locally on 16 kHz mono frames; audio is not stored.</p>
            </header>
            <div className="settings-controls">
              <AudioSettingRow label="Silero VAD" detail="Detect speech boundaries while capture is running.">
                <label className="toggle-control">
                  <input
                    type="checkbox"
                    checked={settings.vadEnabled}
                    disabled={capturing || preferencesStatus === 'loading'}
                    onChange={(event) => onSettingsChange({ vadEnabled: event.currentTarget.checked })}
                  />
                  <span>{settings.vadEnabled ? 'Enabled' : 'Disabled'}</span>
                </label>
              </AudioSettingRow>

              <AudioSettingRow label="Sensitivity" detail="Higher thresholds require stronger speech confidence.">
                <div className="range-control">
                  <input
                    type="range"
                    min="0.1"
                    max="0.9"
                    step="0.05"
                    value={settings.vadThreshold}
                    disabled={!settings.vadEnabled || capturing || preferencesStatus === 'loading'}
                    onChange={(event) => onSettingsChange({ vadThreshold: Number(event.currentTarget.value) })}
                  />
                  <output>{settings.vadThreshold.toFixed(2)}</output>
                </div>
              </AudioSettingRow>

              <AudioSettingRow label="End-of-speech silence" detail="Quiet time required before a segment closes.">
                <div className="range-control">
                  <input
                    type="range"
                    min="100"
                    max="3000"
                    step="50"
                    value={settings.vadSilenceDurationMs}
                    disabled={!settings.vadEnabled || capturing || preferencesStatus === 'loading'}
                    onChange={(event) => onSettingsChange({ vadSilenceDurationMs: Number(event.currentTarget.value) })}
                  />
                  <output>{settings.vadSilenceDurationMs} ms</output>
                </div>
              </AudioSettingRow>

              <AudioSettingRow label="Pre-roll" detail="Audio retained before the detected speech boundary.">
                <div className="range-control">
                  <input
                    type="range"
                    min="0"
                    max="1000"
                    step="20"
                    value={settings.vadPreRollMs}
                    disabled={!settings.vadEnabled || capturing || preferencesStatus === 'loading'}
                    onChange={(event) => onSettingsChange({ vadPreRollMs: Number(event.currentTarget.value) })}
                  />
                  <output>{settings.vadPreRollMs} ms</output>
                </div>
              </AudioSettingRow>

              <AudioSettingRow label="Post-roll" detail="Audio retained after the detected speech boundary.">
                <div className="range-control">
                  <input
                    type="range"
                    min="0"
                    max="1000"
                    step="20"
                    value={settings.vadPostRollMs}
                    disabled={!settings.vadEnabled || capturing || preferencesStatus === 'loading'}
                    onChange={(event) => onSettingsChange({ vadPostRollMs: Number(event.currentTarget.value) })}
                  />
                  <output>{settings.vadPostRollMs} ms</output>
                </div>
              </AudioSettingRow>
            </div>
          </section>

          <section className="settings-section" data-debug-name="Speech and AI settings">
            <header className="settings-section-heading">
              <h2>Speech & AI</h2>
              <p>Local inference with whisper.cpp</p>
            </header>
            <div className="settings-controls">
              <AudioSettingRow
                label="ASR provider"
                detail={asrStatusState === 'loading' ? 'Checking local runtime.' : asrStatus.detail}
              >
                <strong className="settings-value">Whisper.cpp · large-v3 Turbo</strong>
              </AudioSettingRow>

              <AudioSettingRow
                label="Compute backend"
                detail={`CUDA build: ${asrCapabilities?.cudaCompiled ? 'available' : 'not compiled'} · NVIDIA driver: ${asrCapabilities?.cudaDriverAvailable ? 'detected' : 'not detected'} · cuBLAS runtime: ${asrCapabilities?.cudaRuntimeAvailable ? 'available' : 'not found'}.`}
              >
                <select
                  aria-label="Whisper compute backend"
                  value={settings.asrBackend}
                  disabled={!isDesktopApp || asrBusy || asrStatus.modelLoaded || preferencesStatus === 'loading'}
                  onChange={(event) => onSettingsChange({
                    asrBackend: event.currentTarget.value as AppSettings['asrBackend'],
                  })}
                >
                  <option value="auto">Automatic · CUDA with CPU fallback</option>
                  <option value="cuda">NVIDIA CUDA</option>
                  <option value="cpu">CPU</option>
                </select>
              </AudioSettingRow>

              <AudioSettingRow
                label="Model file"
                detail={`Stored outside the application bundle · ${modelSize}.`}
              >
                <code className="settings-model-path">
                  {asrStatus.modelPath || 'Local application data'}
                </code>
              </AudioSettingRow>

              <AudioSettingRow
                label="Download"
                detail={asrStatus.detail}
              >
                <div className="asr-model-actions">
                  <button
                    type="button"
                    className="refresh-devices-button"
                    disabled={!isDesktopApp || asrBusy || asrStatus.modelDownloaded}
                    onClick={() => { void onDownloadAsrModel().catch(() => undefined) }}
                  >
                    {asrStatus.state === 'downloading'
                      ? `Downloading · ${downloadPercent}%`
                      : asrStatus.modelDownloaded
                        ? 'Model downloaded'
                        : `Download model · ${modelSize}`}
                  </button>
                  {asrStatus.state === 'downloading' ? (
                    <progress
                      className="asr-download-progress"
                      max={asrStatus.totalBytes ?? 100}
                      value={asrStatus.downloadedBytes}
                      aria-label="Whisper model download progress"
                    />
                  ) : null}
                </div>
              </AudioSettingRow>

              <AudioSettingRow
                label="Model runtime"
                detail={asrStatus.error ?? asrStatus.detail}
              >
                <div className="asr-model-actions">
                  <button
                    type="button"
                    className="refresh-devices-button"
                    disabled={!isDesktopApp || !asrStatus.modelDownloaded || asrBusy || asrStatus.modelLoaded}
                    onClick={() => { void onLoadAsrModel(settings.asrBackend).catch(() => undefined) }}
                  >
                    {asrStatus.state === 'loading' && !asrStatus.modelLoaded
                      ? 'Loading…'
                      : asrStatus.modelLoaded
                        ? `Loaded · ${asrStatus.backend?.toUpperCase() ?? 'READY'}`
                        : 'Load model'}
                  </button>
                  <button
                    type="button"
                    className="refresh-devices-button"
                    disabled={!isDesktopApp || !asrStatus.modelLoaded || asrBusy}
                    onClick={() => { void onUnloadAsrModel().catch(() => undefined) }}
                  >
                    Unload
                  </button>
                </div>
              </AudioSettingRow>
            </div>
          </section>
        </div>

        <section className="settings-section settings-application" data-debug-name="Application settings">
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
          <header className="settings-section-heading settings-subsection-heading">
            <h2>Running build</h2>
            <p>Identity reported by the executable currently open.</p>
          </header>
          <dl className="settings-list">
            <SettingRow
              label="Version"
              value={buildInfo?.version ?? (buildInfoStatus === 'loading' ? 'Reading…' : 'Unavailable')}
              detail={buildInfoError ?? 'Package version embedded at build time.'}
              tone={loadTone(buildInfoStatus)}
            />
            <SettingRow
              label="Build ID"
              value={buildInfo?.buildId ?? (buildInfoStatus === 'loading' ? 'Reading…' : 'Unavailable')}
              detail={buildInfo
                ? `${buildInfo.profile} · ${buildInfo.builtAtUnixSeconds
                  ? new Date(buildInfo.builtAtUnixSeconds * 1000).toLocaleString()
                  : 'Build time unavailable'}`
                : buildInfoError ?? 'Git commit and working-tree state embedded at build time.'}
              tone={loadTone(buildInfoStatus)}
            />
            <SettingRow
              label="Executable"
              value={buildInfo?.executablePath ?? (buildInfoStatus === 'loading' ? 'Reading…' : 'Unavailable')}
              detail={buildInfoError ?? 'Full path of the running executable.'}
              tone={loadTone(buildInfoStatus)}
            />
          </dl>
        </section>
      </div>
    </div>
  )
}
