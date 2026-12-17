import { useEffect, useState, type ReactNode } from 'react'
import { getLlmStatus, listLlmModels } from '../commands/llm'
import { scanGgufModels } from '../commands/projectIndex'
import type {
  AppSettings,
  AsrCapabilities,
  AsrProviderKind,
  AsrStatus,
  AudioDevice,
  AudioStatus,
  BuildInfo,
  CapabilityStatus,
  LoadStatus,
  LlmModelInfo,
  LlmStatus,
  LocalGgufModel,
  RuntimeStatus,
} from '../types'
import { StatusChip, type StatusTone } from '../components/StatusChip'
import { useTranslate } from '../i18n'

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
  onSelectAsrProvider: (provider: AsrProviderKind) => void
  onCancelAsrModelDownload: () => Promise<void>
}

function statusDetail(
  status: CapabilityStatus | undefined,
  loadStatus: LoadStatus,
  unavailableDetail: string,
  translate: (message: string) => string,
): string {
  if (status) return translate(status.detail)
  if (loadStatus === 'loading') return translate('Checking desktop runtime')
  if (loadStatus === 'unavailable') return translate(unavailableDetail)
  return translate('Status unavailable')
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
  onSelectAsrProvider,
  onCancelAsrModelDownload,
}: SettingsPageProps) {
  const t = useTranslate()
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
    : asrStatus.provider === 'qwen3' ? '4.37 GiB' : '1.51 GiB'
  const modelSizeLabel = t('about {size}').replace('{size}', modelSize)
  const [llmModels, setLlmModels] = useState<LlmModelInfo[]>([])
  const [llmStatus, setLlmStatus] = useState<LlmStatus | null>(null)
  const [llmStatusState, setLlmStatusState] = useState<LoadStatus>(isDesktopApp ? 'loading' : 'unavailable')
  const [ggufModels, setGgufModels] = useState<LocalGgufModel[]>([])
  const [modelDirectories, setModelDirectories] = useState<string[]>([])
  const recommendedModels = [
    { name: 'Qwen3 Coder 7B 4-bit', vram: '6–8 GB', context: '16K', disk: '~5 GB', className: 'Weak–medium PC' },
    { name: 'Qwen3 Coder 14B 4-bit', vram: '10–12 GB', context: '16–32K', disk: '~9 GB', className: 'Medium–strong PC' },
    { name: 'Qwen3 Coder 30B-A3B 4-bit', vram: '12–16 GB', context: '32K', disk: '~18 GB', className: 'Strong workstation' },
  ]

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    void Promise.all([
      getLlmStatus(settings.llmProvider, settings.llmBaseUrl),
      listLlmModels(settings.llmProvider, settings.llmBaseUrl),
    ]).then(([status, models]) => {
      if (!active) return
      setLlmStatus(status)
      setLlmModels(models)
      setLlmStatusState(status.available ? 'ready' : 'error')
    }).catch(() => {
      if (active) setLlmStatusState('error')
    })
    return () => { active = false }
  }, [isDesktopApp, settings.llmProvider, settings.llmBaseUrl])

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    void scanGgufModels(modelDirectories).then((models) => {
      if (active) setGgufModels(models)
    }).catch(() => undefined)
    return () => { active = false }
  }, [isDesktopApp, modelDirectories])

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
                label="Download"
                detail={t(asrStatus.detail)}
              >
                <div className="asr-model-actions">
                  <button
                    type="button"
                    className="refresh-devices-button"
                    disabled={!isDesktopApp || asrBusy || asrStatus.modelDownloaded}
                    onClick={() => { void onDownloadAsrModel().catch(() => undefined) }}
                  >
                    {asrStatus.state === 'downloading'
                      ? asrStatus.provider === 'qwen3'
                        ? t('Preparing runtime and downloading…')
                        : t('Downloading · {percent}%').replace('{percent}', String(downloadPercent))
                      : asrStatus.modelDownloaded
                        ? t('Model downloaded')
                        : t('Download model · {size}').replace('{size}', modelSizeLabel)}
                  </button>
                  {asrStatus.state === 'downloading' && asrStatus.provider === 'whisper' ? (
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
        </div>

        <section
          className="settings-section"
          data-debug-name="Page / Settings / Local LLM providers"
        >
          <header className="settings-section-heading">
            <h2>{t('Local LLM')}</h2>
            <p>{t('Thought-to-prompt provider and model')}</p>
          </header>
          <div className="settings-controls">
            <AudioSettingRow
              label="LLM provider"
              detail={llmStatus?.detail ?? t('Checking local LLM provider')}
            >
              <select
                aria-label={t('LLM provider')}
                value={settings.llmProvider}
                onChange={(event) => {
                  const provider = event.currentTarget.value as AppSettings['llmProvider']
                  const url = provider === 'ollama'
                    ? 'http://127.0.0.1:11434'
                    : 'http://127.0.0.1:8080'
                  onSettingsChange({ llmProvider: provider, llmBaseUrl: url, llmModel: '' })
                }}
              >
                <option value="ollama">Ollama</option>
                <option value="llamaCpp">llama.cpp</option>
                <option value="strata">Strata</option>
              </select>
            </AudioSettingRow>
            <AudioSettingRow
              label="Provider address"
              detail={t('Local HTTP address; no cloud API is used')}
            >
              <input
                className="settings-text-input"
                value={settings.llmBaseUrl}
                onChange={(event) => onSettingsChange({ llmBaseUrl: event.currentTarget.value })}
                aria-label={t('LLM provider address')}
              />
            </AudioSettingRow>
            <AudioSettingRow
              label="LLM model"
              detail={llmStatusState === 'loading'
                ? t('Discovering models')
                : t('{count} models discovered').replace('{count}', String(llmModels.length))}
            >
              <select
                aria-label={t('LLM model')}
                value={settings.llmModel}
                onChange={(event) => onSettingsChange({ llmModel: event.currentTarget.value })}
              >
                <option value="">{t('Select model')}</option>
                {llmModels.map((model) => (
                  <option value={model.id} key={model.id}>{model.name}</option>
                ))}
              </select>
            </AudioSettingRow>
            <AudioSettingRow label="Temperature" detail="Automatic recommended value; advanced users may override it.">
              <div className="range-control">
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.05"
                  value={settings.llmTemperature}
                  onChange={(event) => onSettingsChange({ llmTemperature: Number(event.currentTarget.value) })}
                />
                <output>{settings.llmTemperature.toFixed(2)}</output>
              </div>
            </AudioSettingRow>
            <AudioSettingRow label="Context limit" detail="Maximum input context reserved for prompt processing.">
              <input
                className="settings-number-input"
                type="number"
                min="512"
                max="32768"
                step="512"
                value={settings.llmMaxContextTokens}
                onChange={(event) => onSettingsChange({
                  llmMaxContextTokens: Math.min(32768, Math.max(512, Number(event.currentTarget.value))),
                })}
              />
            </AudioSettingRow>
            <AudioSettingRow label="GGUF model directories" detail={`${ggufModels.length} ${t('local GGUF models found')}`}>
              <div className="asr-model-actions">
                <button
                  type="button"
                  className="refresh-devices-button"
                  onClick={() => {
                    const directory = window.prompt(t('Add model directory'))?.trim()
                    if (directory && !modelDirectories.includes(directory)) {
                      setModelDirectories((current) => [...current, directory])
                    }
                  }}
                >
                  {t('Add directory')}
                </button>
                <button
                  type="button"
                  className="refresh-devices-button"
                  onClick={() => { void scanGgufModels(modelDirectories).then(setGgufModels) }}
                >
                  {t('Rescan')}
                </button>
              </div>
            </AudioSettingRow>
            {ggufModels.length > 0 ? (
              <AudioSettingRow label="Detected GGUF models" detail="Deduplicated local llama.cpp-compatible files.">
                <select
                  aria-label={t('Detected GGUF models')}
                  value={settings.llmModel}
                  onChange={(event) => onSettingsChange({ llmModel: event.currentTarget.value })}
                >
                  <option value="">{t('Select model')}</option>
                  {ggufModels.map((model) => (
                    <option value={model.path} key={model.id}>
                      {model.name}{model.quantization ? ` · ${model.quantization}` : ''} · {(model.sizeBytes / 1_073_741_824).toFixed(2)} GiB
                    </option>
                  ))}
                </select>
              </AudioSettingRow>
            ) : null}
            <AudioSettingRow label="Recommended coding models" detail="Conservative VRAM guidance; final fit depends on quantization and KV cache.">
              <div className="llm-model-catalog">
                {recommendedModels.map((model) => (
                  <div key={model.name}>
                    <strong>{model.name}</strong>
                    <span>{model.className} · VRAM {model.vram} · {model.context} · disk {model.disk}</span>
                  </div>
                ))}
              </div>
            </AudioSettingRow>
          </div>
        </section>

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
          </div>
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
              value={statusDetail(runtimeStatus?.globalShortcut, runtimeStatusState, 'Desktop app required', t)}
              tone={capabilityTone(runtimeStatus?.globalShortcut, runtimeStatusState)}
            />
          </dl>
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
        </section>
      </div>
    </div>
  )
}
