import { useEffect, useState, type ReactNode } from 'react'
import type {
  AppSettings,
  AsrCapabilities,
  AsrProviderKind,
  AsrStatus,
  AsrStorageStatus,
  AudioDevice,
  AudioStatus,
  BuildInfo,
  LoadStatus,
} from '../types'
import { StatusChip, type StatusTone } from '../components/StatusChip'
import { LlmSettingsSection } from '../components/LlmSettingsSection'
import { useTranslate } from '../i18n'
import {
  chooseAsrModelDirectory,
  deleteAsrModel,
  getAsrStorageStatus,
  setAsrModelDirectory,
  verifyAsrModel,
} from '../commands/asr'
import {
  configureWindowBehavior,
  getStartAtLogin,
  setStartAtLogin,
} from '../commands/runtime'

interface SettingsPageProps {
  preferencesStatus: LoadStatus
  preferencesError: string | null
  runtimeError: string | null
  buildInfoStatus: LoadStatus
  buildInfo: BuildInfo | null
  buildInfoError: string | null
  updateStatus: 'checking' | 'up-to-date' | 'available' | 'installing' | 'unavailable' | 'unsupported' | 'error'
  updateVersion: string | null
  updateProgress: number | null
  updateError: string | null
  onCheckForUpdates: () => Promise<void>
  onInstallUpdate: () => Promise<void>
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
  onSelectAsrProvider: (provider: AsrProviderKind) => void
  onCancelAsrModelDownload: () => Promise<void>
  gpuMemoryTotalBytes: number | null
}

function loadTone(status: LoadStatus): StatusTone {
  switch (status) {
    case 'loading': return 'loading'
    case 'ready': return 'ready'
    case 'error': return 'error'
    case 'unavailable': return 'muted'
  }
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
  const t = useTranslate()
  return (
    <div className={`settings-row tone-${tone}`} data-debug-name={`Settings / Application / ${label} row`}>
      <dt>{t(label)}</dt>
      <dd>
        <strong>{t(value)}</strong>
        {detail ? <small>{t(detail)}</small> : null}
      </dd>
    </div>
  )
}

function preferencesLabel(status: LoadStatus, translate: (message: string) => string): string {
  switch (status) {
    case 'loading': return translate('Checking local preferences')
    case 'ready': return translate('Local preferences available')
    case 'error': return translate('Preferences unavailable')
    case 'unavailable': return translate('Desktop app required')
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
  const t = useTranslate()
  return (
    <div className="settings-control-row" data-debug-name={`Settings / ${label} setting`}>
      <div className="settings-control-copy">
        <strong>{t(label)}</strong>
        <small>{t(detail)}</small>
      </div>
      <div className="settings-control-input">{children}</div>
    </div>
  )
}

export function SettingsPage({
  preferencesStatus,
  preferencesError,
  runtimeError,
  buildInfoStatus,
  buildInfo,
  buildInfoError,
  updateStatus,
  updateVersion,
  updateProgress,
  updateError,
  onCheckForUpdates,
  onInstallUpdate,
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
  onSelectAsrProvider,
  onCancelAsrModelDownload,
  gpuMemoryTotalBytes,
}: SettingsPageProps) {
  const t = useTranslate()
  const [startupError, setStartupError] = useState<string | null>(null)
  const [maxLlmRamPercentDraft, setMaxLlmRamPercentDraft] = useState<string | null>(null)
  const [asrStorageStatus, setAsrStorageStatus] = useState<AsrStorageStatus | null>(null)
  const [modelManagementError, setModelManagementError] = useState<string | null>(null)
  const [modelManagementBusy, setModelManagementBusy] = useState(false)
  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    void getStartAtLogin()
      .then((enabled) => {
        if (active && enabled !== settings.startAtLogin) {
          onSettingsChange({ startAtLogin: enabled })
        }
      })
      .catch((reason: unknown) => {
        if (active) setStartupError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => {
      active = false
    }
  }, [isDesktopApp, onSettingsChange, settings.startAtLogin])

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    void configureWindowBehavior(settings.closeToTray, settings.minimizeToTray)
      .catch((reason: unknown) => {
        if (active) setStartupError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => {
      active = false
    }
  }, [isDesktopApp, settings.closeToTray, settings.minimizeToTray])

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    void getAsrStorageStatus()
      .then((status) => {
        if (active) setAsrStorageStatus(status)
      })
      .catch((reason: unknown) => {
        if (active) setModelManagementError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => {
      active = false
    }
  }, [asrStatus.modelPath, isDesktopApp])

  const runModelManagementAction = async (action: () => Promise<unknown>) => {
    setModelManagementBusy(true)
    setModelManagementError(null)
    try {
      await action()
      const storage = await getAsrStorageStatus()
      setAsrStorageStatus(storage)
    } catch (reason) {
      setModelManagementError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setModelManagementBusy(false)
    }
  }
  const capturing = audioStatus.state === 'capturing'
  const selectedDeviceExists = audioDevices.some((device) => device.id === settings.microphone)
  const asrBusy = asrStatus.state === 'downloading'
    || asrStatus.state === 'loading'
    || asrStatus.state === 'transcribing'
  const downloadPercent = asrStatus.totalBytes
    ? Math.min(100, Math.round(asrStatus.downloadedBytes / asrStatus.totalBytes * 100))
    : 0
  const modelSize = asrCapabilities
    ? `${(asrCapabilities.modelSizeBytes / 1_000_000_000).toFixed(2)} GB`
    : asrStatus.provider === 'qwen3' ? '4.69 GB' : '1.62 GB'
  const modelSizeLabel = t('about {size}').replace('{size}', modelSize)
  const freeStorageLabel = asrStorageStatus
    ? `${(asrStorageStatus.freeBytes / 1_000_000_000).toFixed(1)} GB`
    : t('Checking…')
  const modelInstallLabel = asrStatus.state === 'downloading'
    ? 'Downloading…'
    : asrStatus.state === 'error'
      ? 'Unavailable'
      : asrStatus.modelDownloaded ? 'Installed' : 'Not installed'

  const chooseModelStorage = () => runModelManagementAction(async () => {
    const directory = await chooseAsrModelDirectory()
    if (directory === null) return
    await setAsrModelDirectory(directory)
    onSettingsChange({ asrModelDirectory: directory })
  })

  const resetModelStorage = () => runModelManagementAction(async () => {
    await setAsrModelDirectory(null)
    onSettingsChange({ asrModelDirectory: '' })
  })

  const verifySelectedModel = () => runModelManagementAction(verifyAsrModel)

  const deleteSelectedModel = () => {
    if (!window.confirm(t('Delete the downloaded ASR model files?'))) return
    void runModelManagementAction(deleteAsrModel)
  }

  return (
    <div className="page settings-page" data-debug-name="Page / Settings / Workspace">
      <header className="page-heading" data-debug-name="Page / Settings / Header">
        <div>
          <h1>{t('Settings')}</h1>
          <p className="page-description">{t('Current configuration and capability status.')}</p>
        </div>
        <StatusChip
          label={t('Preferences')}
          detail={preferencesLabel(preferencesStatus, t)}
          tone={loadTone(preferencesStatus)}
        />
      </header>

      {preferencesError ? <p className="inline-error" role="alert">{t('Local preferences unavailable')}: {t(preferencesError)}</p> : null}
      {runtimeError ? <p className="inline-error" role="alert">{t('Runtime status unavailable')}: {t(runtimeError)}</p> : null}
      {audioError ? <p className="inline-error" role="alert">{t(audioError)}</p> : null}
      {asrError ? <p className="inline-error" role="alert">{t(asrError)}</p> : null}
      {modelManagementError ? <p className="inline-error" role="alert">{t(modelManagementError)}</p> : null}

      <div className="settings-layout">
        <div className="settings-main">
          <section className="settings-section" data-debug-name="Page / Settings / Capture settings">
            <header className="settings-section-heading">
              <h2>{t('Capture')}</h2>
              <p>{t('Microphone input and local buffering')}</p>
            </header>
            <div className="settings-controls">
              <AudioSettingRow
                label="Input device"
                detail={capturing ? 'Stop capture before switching devices.' : 'Device selection is saved between launches.'}
              >
                <div className="device-picker">
                  <select
                    aria-label={t('Microphone input device')}
                    value={settings.microphone}
                    disabled={capturing || preferencesStatus === 'loading' || audioDeviceStatus === 'loading'}
                    onChange={(event) => onSettingsChange({ microphone: event.currentTarget.value })}
                  >
                    <option value="default">{t('System default microphone')}</option>
                    {!selectedDeviceExists && settings.microphone !== 'default' ? (
                      <option value={settings.microphone}>{t('Saved device unavailable')}</option>
                    ) : null}
                    {audioDevices.map((device) => (
                      <option value={device.id} key={device.id}>
                        {device.name}{device.isDefault ? ` · ${t('default')}` : ''}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="refresh-devices-button"
                    disabled={audioDeviceStatus === 'loading'}
                    onClick={() => { void onRefreshAudioDevices().catch(() => undefined) }}
                  >
                    {t(audioDeviceStatus === 'loading' ? 'Scanning…' : 'Refresh')}
                  </button>
                </div>
              </AudioSettingRow>

              <AudioSettingRow label="Recording mode" detail="Start and stop capture manually from Home.">
                <select
                  aria-label={t('Recording mode')}
                  value={settings.recordingMode}
                  disabled={capturing || preferencesStatus === 'loading'}
                  onChange={(event) => onSettingsChange({
                    recordingMode: event.currentTarget.value === 'Push to talk'
                      ? 'Push to talk'
                      : 'Always Listening',
                  })}
                >
                  <option value="Always Listening">{t('Always Listening')}</option>
                  <option value="Push to talk">{t('Push to talk')}</option>
                </select>
              </AudioSettingRow>
              {settings.recordingMode === 'Push to talk' ? (
                <AudioSettingRow label="Push-to-talk behavior" detail="Control hold or toggle behavior for the global shortcut.">
                  <label className="toggle-control">
                    <input
                      type="checkbox"
                      checked={settings.pushToTalkToggle}
                      onChange={(event) => onSettingsChange({ pushToTalkToggle: event.currentTarget.checked })}
                    />
                    <span>{t(settings.pushToTalkToggle ? 'Toggle mode' : 'Hold mode')}</span>
                  </label>
                </AudioSettingRow>
              ) : null}
            </div>

            <header className="settings-section-heading settings-subsection-heading">
              <h2>{t('Voice activity detection')}</h2>
              <p>{t('Silero runs locally on 16 kHz mono frames; audio is not stored.')}</p>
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
                  <span>{t(settings.vadEnabled ? 'Enabled' : 'Disabled')}</span>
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

          <section className="settings-section" data-debug-name="Page / Settings / Speech and AI settings">
            <header className="settings-section-heading">
              <h2>{t('Speech & AI')}</h2>
              <p>{t('Local inference with the selected provider')}</p>
            </header>
            <div className="settings-controls">
              <AudioSettingRow
                label="ASR provider"
                detail={t(asrStatusState === 'loading' ? 'Checking local runtime.' : asrStatus.detail)}
              >
                <select
                  aria-label={t('ASR provider')}
                  value={settings.asrProvider}
                  disabled={!isDesktopApp || asrBusy || preferencesStatus === 'loading'}
                  onChange={(event) => {
                    onSelectAsrProvider(event.currentTarget.value === 'qwen3' ? 'qwen3' : 'whisper')
                  }}
                >
                  <option value="whisper">{t('Whisper.cpp · large-v3 Turbo')}</option>
                  <option value="qwen3">{t('Qwen3-ASR · 1.7B')}</option>
                </select>
              </AudioSettingRow>
              {settings.asrProvider === 'qwen3' ? (
                <p className="asr-provider-note" role="note">
                  {t('Qwen3-ASR detects a dominant language for each audio segment. For speech that switches between Russian and English, Whisper may give more reliable results.')}
                </p>
              ) : null}

              <AudioSettingRow
                label="Compute backend"
                detail={asrStatus.provider === 'qwen3'
                  ? t('Qwen checks CUDA availability when its local Python runtime is prepared.')
                  : `${t('CUDA build')}: ${asrCapabilities?.cudaCompiled ? t('available') : t('not compiled')} · ${t('NVIDIA driver')}: ${asrCapabilities?.cudaDriverAvailable ? t('detected') : t('not detected')} · ${t('cuBLAS runtime')}: ${asrCapabilities?.cudaRuntimeAvailable ? t('available') : t('not found')}.`}
              >
                <select
                  aria-label={t('ASR compute backend')}
                  value={settings.asrBackend}
                  disabled={!isDesktopApp || asrBusy || asrStatus.modelLoaded || preferencesStatus === 'loading'}
                  onChange={(event) => onSettingsChange({
                    asrBackend: event.currentTarget.value as AppSettings['asrBackend'],
                  })}
                >
                  <option value="auto">{t('Automatic · CUDA with CPU fallback')}</option>
                  <option value="cuda">{t('NVIDIA CUDA')}</option>
                  <option value="cpu">{t('CPU')}</option>
                </select>
              </AudioSettingRow>

              <AudioSettingRow
                label="Model file"
                detail={t('Stored outside the application bundle · {size}.').replace('{size}', modelSizeLabel)}
              >
                <code className="settings-model-path">
                  {asrStatus.modelPath || t('Local application data')}
                </code>
              </AudioSettingRow>

              <AudioSettingRow
                label="Model storage"
                detail={t('Free space: {space}').replace('{space}', freeStorageLabel)}
              >
                <div className="asr-model-actions">
                  <code className="settings-model-path">
                    {asrStorageStatus?.directory ?? t('Checking model storage')}
                  </code>
                  <button
                    type="button"
                    className="refresh-devices-button"
                    disabled={!isDesktopApp || modelManagementBusy || asrBusy || asrStatus.modelLoaded}
                    onClick={() => { void chooseModelStorage() }}
                  >
                    {t('Choose directory')}
                  </button>
                  <button
                    type="button"
                    className="refresh-devices-button"
                    disabled={!isDesktopApp || modelManagementBusy || asrBusy || asrStatus.modelLoaded || !settings.asrModelDirectory}
                    onClick={() => { void resetModelStorage() }}
                  >
                    {t('Use default')}
                  </button>
                </div>
              </AudioSettingRow>

              <AudioSettingRow
                label="Download"
                detail={t(asrStatus.detail)}
              >
                <div className="asr-model-actions">
                  <span className={`model-install-state${asrStatus.modelDownloaded ? ' is-installed' : asrStatus.state === 'downloading' ? ' is-downloading' : asrStatus.state === 'error' ? ' is-error' : ''}`}>
                    {t(modelInstallLabel)}
                  </span>
                  <button
                    type="button"
                    className="refresh-devices-button"
                    disabled={!isDesktopApp || asrBusy || asrStatus.modelDownloaded}
                    onClick={() => { void onDownloadAsrModel().catch(() => undefined) }}
                  >
                    {asrStatus.state === 'downloading'
                      ? asrStatus.provider === 'qwen3'
                        ? asrStatus.totalBytes === null
                          ? t('Preparing runtime…')
                          : t('Downloading · {percent}%').replace('{percent}', String(downloadPercent))
                        : t('Downloading · {percent}%').replace('{percent}', String(downloadPercent))
                      : asrStatus.modelDownloaded
                        ? t('Model downloaded')
                        : t('Download model · {size}').replace('{size}', modelSizeLabel)}
                  </button>
                  {asrStatus.state === 'downloading' && asrStatus.totalBytes !== null ? (
                    <progress
                      className="asr-download-progress"
                      max={asrStatus.totalBytes ?? 100}
                      value={asrStatus.downloadedBytes}
                      aria-label={t('ASR model download progress')}
                    />
                  ) : null}
                  {asrStatus.state === 'downloading' ? (
                    <button
                      type="button"
                      className="refresh-devices-button"
                      onClick={() => { void onCancelAsrModelDownload().catch(() => undefined) }}
                      data-debug-name="Settings / ASR model / Cancel download"
                    >
                      {t('Cancel download')}
                    </button>
                  ) : null}
                </div>
              </AudioSettingRow>

              <AudioSettingRow
                label="Model runtime"
                detail={t(asrStatus.error ?? asrStatus.detail)}
              >
                <div className="asr-model-actions">
                  <button
                    type="button"
                    className="refresh-devices-button"
                    disabled={!isDesktopApp || modelManagementBusy || asrBusy || !asrStatus.modelDownloaded || asrStatus.modelLoaded}
                    onClick={() => { void verifySelectedModel() }}
                  >
                    {t('Verify files')}
                  </button>
                  <button
                    type="button"
                    className="refresh-devices-button"
                    disabled={!isDesktopApp || modelManagementBusy || asrBusy || !asrStatus.modelDownloaded || asrStatus.modelLoaded}
                    onClick={deleteSelectedModel}
                  >
                    {t('Delete model')}
                  </button>
                  <button
                    type="button"
                    className="refresh-devices-button"
                    disabled={!isDesktopApp || !asrStatus.modelDownloaded || asrBusy || asrStatus.modelLoaded}
                    onClick={() => { void onLoadAsrModel(settings.asrBackend).catch(() => undefined) }}
                  >
                    {asrStatus.state === 'loading' && !asrStatus.modelLoaded
                      ? t('Loading…')
                      : asrStatus.modelLoaded
                      ? t('Loaded · {backend}').replace('{backend}', t(asrStatus.backend?.toUpperCase() ?? 'READY'))
                      : t('Load model')}
                  </button>
                  <button
                    type="button"
                    className="refresh-devices-button"
                    disabled={!isDesktopApp || !asrStatus.modelLoaded || asrBusy}
                    onClick={() => { void onUnloadAsrModel().catch(() => undefined) }}
                  >
                    {t('Unload')}
                  </button>
                </div>
              </AudioSettingRow>
            </div>
          </section>
          <LlmSettingsSection
            isDesktopApp={isDesktopApp}
            settings={settings}
            onSettingsChange={onSettingsChange}
            gpuMemoryTotalBytes={gpuMemoryTotalBytes}
          />
        </div>

        <section
          className="settings-section settings-application"
          data-debug-name="Page / Settings / Application settings"
        >
          <header className="settings-section-heading">
            <h2>{t('Application')}</h2>
            <p>{t('Interface and system behavior')}</p>
          </header>
          <div className="settings-controls">
            <AudioSettingRow
              label="Interface language"
              detail="Choose the language used across Murmur. More languages can be added later."
            >
              <select
                aria-label={t('Interface language')}
                value={settings.interfaceLanguage}
                disabled={preferencesStatus === 'loading'}
                onChange={(event) => onSettingsChange({
                  interfaceLanguage: event.currentTarget.value === 'ru' ? 'ru' : 'en',
                })}
              >
                <option value="en">{t('English')}</option>
                <option value="ru">{t('Русский')}</option>
              </select>
            </AudioSettingRow>
            <AudioSettingRow
              label={navigator.userAgent.includes('Windows') ? 'Start with Windows' : 'Start at login'}
              detail="Start Murmur automatically when you sign in."
            >
              <input
                type="checkbox"
                checked={settings.startAtLogin}
                disabled={!isDesktopApp}
                onChange={(event) => {
                  const enabled = event.currentTarget.checked
                  void setStartAtLogin(enabled)
                    .then((saved) => {
                      onSettingsChange({ startAtLogin: saved })
                      setStartupError(null)
                    })
                    .catch((reason: unknown) => setStartupError(reason instanceof Error ? reason.message : String(reason)))
                }}
              />
            </AudioSettingRow>
            <AudioSettingRow
              label="Start minimized"
              detail="Hide the main window when Murmur starts."
            >
              <input
                type="checkbox"
                checked={settings.startMinimized}
                onChange={(event) => onSettingsChange({ startMinimized: event.currentTarget.checked })}
              />
            </AudioSettingRow>
            <AudioSettingRow
              label="Close to tray"
              detail="Keep Murmur running when the main window is closed."
            >
              <input
                type="checkbox"
                checked={settings.closeToTray}
                onChange={(event) => onSettingsChange({ closeToTray: event.currentTarget.checked })}
              />
            </AudioSettingRow>
            <AudioSettingRow
              label="Minimize to tray"
              detail="Hide the main window to the tray instead of the taskbar."
            >
              <input
                type="checkbox"
                checked={settings.minimizeToTray}
                onChange={(event) => onSettingsChange({ minimizeToTray: event.currentTarget.checked })}
              />
            </AudioSettingRow>
            <AudioSettingRow
              label="Performance mode"
              detail="Automatic recommendations balance VRAM, RAM, GPU load, and model context."
            >
              <select
                aria-label={t('Performance mode')}
                value={settings.performanceMode}
                onChange={(event) => onSettingsChange({
                  performanceMode: event.currentTarget.value as AppSettings['performanceMode'],
                })}
              >
                <option value="Efficiency">{t('Efficiency')}</option>
                <option value="Balanced">{t('Balanced')}</option>
                <option value="Quality">{t('Quality')}</option>
              </select>
            </AudioSettingRow>
            <AudioSettingRow
              label="Sequential model loading"
              detail="Unload ASR before LLM generation to avoid two heavy models sharing VRAM."
            >
              <input
                type="checkbox"
                checked={settings.sequentialModelLoading}
                onChange={(event) => onSettingsChange({ sequentialModelLoading: event.currentTarget.checked })}
              />
            </AudioSettingRow>
            <AudioSettingRow
              label="Allow simultaneous loading"
              detail="Keep ASR and LLM resident only when the system has enough detected memory."
            >
              <input
                type="checkbox"
                checked={settings.simultaneousLoadingAllowed}
                onChange={(event) => onSettingsChange({ simultaneousLoadingAllowed: event.currentTarget.checked })}
              />
            </AudioSettingRow>
            <AudioSettingRow
              label="Unload delay"
              detail="Seconds to wait before releasing a heavy model after it is no longer active."
            >
              <input
                type="number"
                min={0}
                max={60}
                value={settings.modelUnloadDelaySeconds}
                onChange={(event) => onSettingsChange({
                  modelUnloadDelaySeconds: Math.min(60, Math.max(0, Number(event.currentTarget.value) || 0)),
                })}
              />
            </AudioSettingRow>
            <AudioSettingRow
              label="Maximum LLM RAM"
              detail="Reject generation when the estimated model use exceeds this share of system RAM; external runtimes control actual allocation."
            >
              <div className="settings-percent-input">
                <input
                  type="number"
                  aria-label={t('Maximum LLM RAM')}
                  min={25}
                  max={100}
                  step={1}
                  value={maxLlmRamPercentDraft ?? String(settings.maxLlmRamPercent)}
                  onChange={(event) => setMaxLlmRamPercentDraft(event.currentTarget.value)}
                  onBlur={() => {
                    const parsed = Number(maxLlmRamPercentDraft ?? settings.maxLlmRamPercent)
                    const value = Number.isFinite(parsed)
                      ? Math.min(100, Math.max(25, parsed))
                      : 25
                    setMaxLlmRamPercentDraft(null)
                    onSettingsChange({ maxLlmRamPercent: value })
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur()
                  }}
                />
                <span aria-hidden="true">%</span>
              </div>
            </AudioSettingRow>
          </div>
          {startupError ? <p className="inline-error" role="alert">{startupError}</p> : null}
          <header className="settings-section-heading settings-subsection-heading">
            <h2>{t('Running build')}</h2>
            <p>{t('Identity reported by the executable currently open.')}</p>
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
                  ? new Date(buildInfo.builtAtUnixSeconds * 1000).toLocaleString(
                    settings.interfaceLanguage === 'ru' ? 'ru-RU' : 'en-US',
                  )
                  : t('Build time unavailable')}`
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
          <header className="settings-section-heading settings-subsection-heading">
            <h2>{t('Software updates')}</h2>
            <p>{t('Check GitHub for a signed Murmur update.')}</p>
          </header>
          <SettingRow
            label="Update status"
            value={updateStatus === 'available' && updateVersion
              ? `${t('Version available')}: ${updateVersion}`
              : updateStatus === 'checking'
                ? 'Checking for updates'
                : updateStatus === 'up-to-date'
                  ? 'Murmur is up to date'
                  : updateStatus === 'installing'
                    ? updateProgress === null
                      ? 'Downloading update'
                      : `Downloading update: ${updateProgress}%`
                    : updateStatus === 'unavailable'
                      ? 'Update checks are disabled in development builds'
                      : updateStatus === 'unsupported'
                        ? 'Automatic updates are not supported for this package'
                      : 'Update check failed'}
            detail={updateError ?? (updateStatus === 'unsupported'
              ? 'Use your package manager to update this installation.'
              : 'Updates are downloaded from the official GitHub release and verified before installation.')}
            tone={updateStatus === 'error'
              ? 'error'
              : updateStatus === 'available' || updateStatus === 'installing'
                ? 'loading'
                : updateStatus === 'up-to-date'
                  ? 'ready'
                  : 'muted'}
          />
          <div className="settings-controls">
            <div className="settings-control-row">
              <div className="settings-control-copy">
                <strong>{t('Update actions')}</strong>
                <small>{t('Update checks run automatically when Murmur starts.')}</small>
              </div>
              <div className="settings-control-input">
                <button
                  type="button"
                  className="refresh-devices-button"
                  disabled={!isDesktopApp || updateStatus === 'checking' || updateStatus === 'installing' || updateStatus === 'unavailable' || updateStatus === 'unsupported'}
                  onClick={() => { void onCheckForUpdates() }}
                >
                  {t('Check now')}
                </button>
                {updateStatus === 'available' ? (
                  <button
                    type="button"
                    className="refresh-devices-button"
                    disabled={!isDesktopApp}
                    onClick={() => { void onInstallUpdate() }}
                  >
                    {t('Install update')}
                  </button>
                ) : null}
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  )
}
