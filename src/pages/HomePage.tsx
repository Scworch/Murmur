import { Icon } from '../components/Icon'
import { LoaderCircle } from 'lucide-react'
import { getModelDisplayName } from '../data/modelCatalog'
import { useEffect, useState } from 'react'
import { listProjects, listThoughtRecords } from '../database/client'
import { StatusChip, type StatusTone } from '../components/StatusChip'
import { useTranslate } from '../i18n'
import type {
  AudioDevice,
  AudioMeter,
  AudioStatus,
  AppSettings,
  AsrProviderKind,
  AsrStatus,
  ProjectRecord,
  ThoughtRecord,
  LoadStatus,
  LlmModelRuntimeStatus,
  ModelManagerStatus,
  TranscriptUpdate,
} from '../types'

interface HomePageProps {
  databaseStatus: LoadStatus
  databaseError: string | null
  runtimeError: string | null
  asrStatus: AsrStatus
  asrStatusState: LoadStatus
  modelManagerStatus: ModelManagerStatus | null
  llmModel: string
  llmModelStatus: LlmModelRuntimeStatus | null
  transcripts: TranscriptUpdate[]
  asrError: string | null
  isDesktopApp: boolean
  audioStatus: AudioStatus
  audioMeter: AudioMeter | null
  audioError: string | null
  audioDeviceStatus: LoadStatus
  audioDevices: AudioDevice[]
  microphone: AppSettings['microphone']
  onStartCapture: () => Promise<void>
  onStopCapture: () => Promise<void>
  onCancelCapturePreparation: () => Promise<void>
  captureStarting: boolean
  onOpenCaptureOverlay: () => Promise<void>
  recordingMode: AppSettings['recordingMode']
  asrProvider: AsrProviderKind
  onRecordingModeChange: (mode: AppSettings['recordingMode']) => void
  onAsrProviderChange: (provider: AsrProviderKind) => void
  activeProjectId: number | null
  onActiveProjectChange: (projectId: number | null) => void
  onOpenThoughts: () => void
}

function databaseLabel(status: LoadStatus, translate: (message: string) => string): string {
  switch (status) {
    case 'loading': return translate('Checking…')
    case 'ready': return translate('Connected')
    case 'error': return translate('Unavailable')
    case 'unavailable': return translate('Desktop app required')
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

function audioTone(status: AudioStatus, deviceStatus: LoadStatus, microphoneSelected: boolean): StatusTone {
  if (status.state === 'capturing') return 'ready'
  if (status.state === 'starting' || deviceStatus === 'loading') return 'loading'
  if (status.state === 'error' || deviceStatus === 'error') return 'error'
  if (microphoneSelected) return 'ready'
  if (deviceStatus === 'ready') return 'warning'
  return 'muted'
}

function formatClock(milliseconds: number): string {
  const totalSeconds = Math.floor(milliseconds / 1000)
  return `${Math.floor(totalSeconds / 60).toString().padStart(2, '0')}:${(totalSeconds % 60).toString().padStart(2, '0')}`
}

function WatchRow({ label, value, tone }: { label: string; value: string; tone: StatusTone }) {
  return (
    <div className={`watch-row tone-${tone}`} data-debug-name={`Page / Home / Input monitor / Metric / ${label}`}>
      <dt>{label}</dt>
      <dd><span className="watch-dot" aria-hidden="true" />{value}</dd>
    </div>
  )
}

function PipelineStep({ label, value, tone }: { label: string; value: string; tone: StatusTone }) {
  const t = useTranslate()
  return (
    <li className={`pipeline-step tone-${tone}`} data-debug-name={`Page / Home / Capture pipeline / ${label}`}>
      <span className="pipeline-marker" aria-hidden="true" />
      <div>
        <strong>{t(label)}</strong>
        <span>{value}</span>
      </div>
    </li>
  )
}

export function HomePage({
  databaseStatus,
  databaseError,
  runtimeError,
  asrStatus,
  asrStatusState,
  modelManagerStatus,
  llmModel,
  llmModelStatus,
  transcripts,
  asrError,
  isDesktopApp,
  audioStatus,
  audioMeter,
  audioError,
  audioDeviceStatus,
  audioDevices,
  microphone,
  onStartCapture,
  onStopCapture,
  onCancelCapturePreparation,
  captureStarting,
  onOpenCaptureOverlay,
  recordingMode,
  asrProvider,
  onRecordingModeChange,
  onAsrProviderChange,
  activeProjectId,
  onActiveProjectChange,
  onOpenThoughts,
}: HomePageProps) {
  const t = useTranslate()
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [latestThought, setLatestThought] = useState<ThoughtRecord | null>(null)
  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    void Promise.all([listProjects(), listThoughtRecords(20)])
      .then(([nextProjects, nextThoughts]) => {
        if (!active) return
        setProjects(nextProjects)
        setLatestThought(nextThoughts.find((thought) =>
          activeProjectId === null
            ? thought.project_id === null
            : thought.project_id === activeProjectId,
        ) ?? null)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [activeProjectId, isDesktopApp])
  const capturing = audioStatus.state === 'capturing'
  const selectedMicrophone = microphone === 'default'
    ? audioDevices.find((device) => device.isDefault)
    : audioDevices.find((device) => device.id === microphone)
  const microphoneDetail = capturing
    ? audioStatus.deviceName ?? t('Microphone')
    : audioStatus.state === 'error'
      ? t(audioStatus.detail)
      : audioDeviceStatus === 'loading'
        ? t('Checking input devices')
        : selectedMicrophone?.name
          ?? (!isDesktopApp
            ? t('Desktop app required')
            : microphone === 'default'
              ? t('System default microphone unavailable')
              : t('Selected microphone unavailable'))
  const asrDetail = asrStatusState === 'loading' ? t('Checking local ASR runtime') : t(asrStatus.detail)
  const asrLabel = asrStatus.provider === 'qwen3' ? 'Qwen3-ASR' : 'Whisper ASR'
  const databaseTone = loadTone(databaseStatus)
  const micTone = audioTone(audioStatus, audioDeviceStatus, selectedMicrophone !== undefined)
  const asrTone: StatusTone = asrStatusState === 'loading'
    ? 'loading'
    : asrStatusState === 'error' || asrStatus.state === 'error'
      ? 'error'
      : asrStatus.modelLoaded
        ? 'ready'
        : 'warning'
  const asrModelLabel = asrStatus.state === 'error'
    ? 'Status unavailable'
    : asrStatus.state === 'downloading'
    ? 'Downloading…'
    : asrStatus.state === 'loading'
      ? 'Loading…'
      : asrStatus.state === 'transcribing'
        ? 'Working'
    : asrStatus.modelLoaded
      ? modelManagerStatus?.activeModel === 'asr' ? 'Working' : 'Loaded · idle'
      : asrStatus.modelDownloaded ? 'Downloaded · not loaded' : 'Not installed'
  const llmModelLabel = !llmModel
    ? 'No model selected'
    : modelManagerStatus?.activeModel === 'llm'
      ? 'Working'
      : llmModelStatus?.loaded
        ? 'Loaded · idle'
        : llmModelStatus?.available
          ? 'Available · idle'
          : 'Status unavailable'
  const level = Math.min(1, Math.max(0, audioMeter?.peak ?? 0))
  const canStart = isDesktopApp && audioDeviceStatus !== 'loading' && audioDevices.length > 0
  const toggleCapture = () => {
    if (captureStarting) {
      void onCancelCapturePreparation()
        .catch(() => undefined)
      return
    }
    void (capturing ? onStopCapture() : onStartCapture()).catch(() => undefined)
  }

  return (
    <div className="page home-page" data-debug-name="Page / Home / Workspace">
      <header className="page-heading" data-debug-name="Page / Home / Header">
        <div>
          <h1>{t('Capture')}</h1>
          <p className="page-description">{t('Local voice notes for development sessions.')}</p>
        </div>
        <StatusChip
          label={t('Microphone input')}
          detail={microphoneDetail}
          tone={micTone}
        />
      </header>

      <section className="workspace-project-strip" aria-label={t('Unified workspace')}>
        <label>
          <span>{t('Active project')}</span>
          <select
            value={activeProjectId ?? ''}
            onChange={(event) => onActiveProjectChange(event.currentTarget.value ? Number(event.currentTarget.value) : null)}
          >
            <option value="">{t('No project')}</option>
            {projects.map((project) => (
              <option key={project.id} value={project.id}>{project.name}</option>
            ))}
          </select>
        </label>
        <div className="workspace-project-status">
          <span>{t('Current project')}</span>
          <strong>{projects.find((project) => project.id === activeProjectId)?.name ?? t('No project')}</strong>
        </div>
        <button type="button" className="refresh-devices-button" onClick={onOpenThoughts}>
          {t('Open thought workspace')}
        </button>
      </section>

      {latestThought ? (
        <section className="unified-thought-preview" aria-label={t('Latest thought transformation')}>
          <div>
            <span>{t('Original transcript')}</span>
            <p>{latestThought.original_transcript}</p>
          </div>
          <div>
            <span>{t('Cleaned thought')}</span>
            <p>{latestThought.cleaned_thought}</p>
          </div>
          <div>
            <span>{t('Generated prompt')}</span>
            <p>{latestThought.user_corrections || latestThought.generated_prompt || latestThought.clarification_question || t('Awaiting clarification')}</p>
          </div>
          <button type="button" className="retry-button" onClick={onOpenThoughts}>
            {t('Continue transformation')}
          </button>
        </section>
      ) : null}

      <div className="home-grid">
        <section
          className="trace-inspector"
          data-debug-name="Page / Home / Capture trace"
          aria-labelledby="trace-title"
        >
          <header className="trace-header">
            <h2 id="trace-title">{t('Capture trace')}</h2>
            <span className="trace-session-state">{t(capturing ? 'CAPTURE ACTIVE' : 'NO ACTIVE SESSION')}</span>
          </header>

          <ol className="pipeline-list" aria-label={t('Capture pipeline status')}>
            <PipelineStep
              label="Audio input"
              value={microphoneDetail}
              tone={micTone}
            />
            <PipelineStep
              label="Local session"
              value={databaseLabel(databaseStatus, t)}
              tone={databaseTone}
            />
            <PipelineStep
              label={asrLabel}
              value={asrDetail}
              tone={asrTone}
            />
          </ol>

          <section
            className="transcript-region"
            data-debug-name="Page / Home / Transcript"
            aria-labelledby="transcript-title"
          >
            <div className="transcript-region-heading">
              <h3 id="transcript-title">{t('Transcript')}</h3>
              <span>
                {asrStatus.modelLoaded
                  ? asrStatus.state === 'transcribing'
                    ? t('TRANSCRIBING')
                    : `${t('LOCAL')} · ${t(asrStatus.backend?.toUpperCase() ?? 'READY')}`
                  : asrStatus.modelDownloaded
                    ? t('MODEL READY TO LOAD')
                    : t('MODEL NOT DOWNLOADED')}
              </span>
            </div>
            {transcripts.length === 0 ? (
              <div className="transcript-empty" role="status">
                <div className="trace-gutter" aria-hidden="true"><span /></div>
                <div>
                  <h3>{t('No transcript segments')}</h3>
                  <p>
                    {asrStatus.modelLoaded
                      ? capturing
                        ? t('Speak into the selected microphone. The active ASR provider processes each speech segment locally.')
                        : t('Start microphone capture to create a local transcript.')
                      : t('Download and load the selected ASR model from Settings to enable local transcription.')}
                  </p>
                </div>
              </div>
            ) : (
              <ol className="transcript-list" aria-label={t('Recognized speech')} aria-live="polite" aria-relevant="additions text">
                {transcripts.map((transcript) => (
                  <li
                    className={`transcript-entry${transcript.isFinal ? ' is-final' : ' is-preliminary'}`}
                    data-debug-name="Page / Home / Transcript / Segment"
                    key={transcript.segmentId}
                  >
                    <time className="transcript-entry-time">{formatClock(transcript.startMs)}</time>
                    <p>{transcript.text || t('Recognizing…')}</p>
                    <span className="transcript-entry-state">
                      {transcript.isFinal
                        ? transcript.language?.toUpperCase() ?? t('FINAL')
                        : t('PRELIMINARY')}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>

          {audioError ? <p className="inline-error audio-inline-error" role="alert">{t(audioError)}</p> : null}
          {asrError ? <p className="inline-error audio-inline-error" role="alert">{t(asrError)}</p> : null}

          <footer className="recording-controls">
            <button
              type="button"
              className={`record-button${capturing ? ' is-recording' : ''}`}
              disabled={!captureStarting && !capturing && !canStart}
              onClick={toggleCapture}
              title={t(captureStarting ? 'Cancel capture preparation' : capturing ? 'Stop microphone capture' : 'Start microphone capture')}
              data-debug-name="Page / Home / Capture control"
            >
              {captureStarting
                ? <LoaderCircle className="capture-start-spinner" size={18} aria-hidden="true" />
                : <Icon name={capturing ? 'stop' : 'record'} size={18} />}
              <span>
                {captureStarting
                  ? t('Cancel preparation')
                  : t(capturing ? 'Stop capture' : 'Start capture')}
              </span>
            </button>
            <button
              type="button"
              className="overlay-launch-button"
              disabled={!isDesktopApp}
              onClick={() => { void onOpenCaptureOverlay() }}
              title={t('Toggle the always-on-top capture control')}
            >
              {t('Overlay')}
            </button>
            <div className="record-options">
              <label>
                <span>{t('Mode')}</span>
                <select
                  value={recordingMode}
                  disabled={capturing}
                  onChange={(event) => onRecordingModeChange(
                    event.currentTarget.value === 'Push to talk' ? 'Push to talk' : 'Always Listening',
                  )}
                >
                  <option value="Always Listening">{t('Always Listening')}</option>
                  <option value="Push to talk">{t('Push to talk')}</option>
                </select>
              </label>
              <label>
                <span>{t('ASR provider')}</span>
                <select
                  value={asrProvider}
                  disabled={capturing}
                  onChange={(event) => onAsrProviderChange(
                    event.currentTarget.value === 'qwen3' ? 'qwen3' : 'whisper',
                  )}
                >
                  <option value="whisper">{t('Whisper.cpp')}</option>
                  <option value="qwen3">{t('Qwen3-ASR')}</option>
                </select>
              </label>
            </div>
            <div className="record-meta">
              <strong>{t(captureStarting ? 'Preparing capture' : capturing ? 'Capture active' : canStart ? 'Ready to capture' : 'Input unavailable')}</strong>
              <span>
                {capturing
                  ? t('Audio remains local and is not written to disk.')
                  : isDesktopApp
                    ? microphoneDetail
                    : t('Run Murmur as a desktop app to use the microphone.')}
              </span>
            </div>
          </footer>
        </section>

        <aside className="runtime-column">
          <section
            className="inspector-panel audio-monitor"
            data-debug-name="Page / Home / Input monitor"
            aria-labelledby="audio-monitor-title"
          >
            <header className="inspector-heading">
              <h2 id="audio-monitor-title">{t('Input monitor')}</h2>
              <span className={`runtime-label ${capturing ? 'tone-ready' : ''}`}>
                {t(capturing
                  ? 'LIVE'
                  : audioStatus.state === 'starting'
                    ? 'Starting'
                    : audioStatus.state === 'error'
                      ? 'Error'
                      : 'STOPPED')}
              </span>
            </header>
            <div className="meter-readout">
              <div
                className="audio-level-track"
                role="progressbar"
                aria-label={t('Microphone input level')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(level * 100)}
              >
                <span style={{ width: `${Math.round(level * 100)}%` }} />
              </div>
              <div className="meter-level-meta">
                <span>{t('PEAK')} {((audioMeter?.peak ?? 0) * 100).toFixed(0)}%</span>
                <span>{t('RMS')} {((audioMeter?.rms ?? 0) * 100).toFixed(1)}%</span>
              </div>
            </div>
            <dl className="watch-list">
              <WatchRow
                label="vad.state"
                value={t(!capturing ? 'Idle' : audioMeter?.vadEnabled ? audioMeter.speechActive ? 'Speech detected' : 'Listening' : 'Disabled')}
                tone={capturing && audioMeter?.speechActive ? 'ready' : capturing ? 'loading' : 'muted'}
              />
              <WatchRow
                label="vad.probability"
                value={audioMeter?.vadEnabled ? `${((audioMeter.speechProbability ?? 0) * 100).toFixed(1)}%` : '—'}
                tone={audioMeter?.speechActive ? 'ready' : 'muted'}
              />
              <WatchRow
                label="pipeline.latency"
                value={audioMeter ? `≈ ${audioMeter.pipelineLatencyMs.toFixed(1)} ms` : '—'}
                tone={audioMeter && audioMeter.pipelineLatencyMs < 100 ? 'ready' : 'muted'}
              />
              <WatchRow
                label="queue.dropped"
                value={audioMeter?.droppedSamples.toLocaleString() ?? '0'}
                tone={audioMeter && audioMeter.droppedSamples > 0 ? 'warning' : 'muted'}
              />
              <WatchRow
                label="capture.discontinuities"
                value={audioMeter?.bufferDiscontinuities.toLocaleString() ?? '0'}
                tone={audioMeter && audioMeter.bufferDiscontinuities > 0 ? 'warning' : 'muted'}
              />
            </dl>
          </section>

          <section
            className="inspector-panel"
            data-debug-name="Page / Home / Selected model status"
            aria-labelledby="runtime-title"
          >
            <header className="inspector-heading">
              <h2 id="runtime-title">{t('Selected model status')}</h2>
              <span className="runtime-label">
                {t(modelManagerStatus?.activeModel === 'none' || !modelManagerStatus ? 'Idle' : 'Working')}
              </span>
            </header>
            <dl className="watch-list">
              <WatchRow
                label={t('Speech model')}
                value={`${asrStatus.provider === 'qwen3' ? 'Qwen3-ASR' : 'Whisper'} · ${t(asrModelLabel)}`}
                tone={asrStatus.modelLoaded
                  ? modelManagerStatus?.activeModel === 'asr' ? 'ready' : 'muted'
                  : asrStatus.state === 'downloading' ? 'loading' : 'muted'}
              />
              <WatchRow
                label={t('Language model')}
                value={`${llmModel ? getModelDisplayName(llmModel) : t('No model selected')} · ${t(llmModelLabel)}`}
                tone={modelManagerStatus?.activeModel === 'llm' || llmModelStatus?.loaded ? 'ready' : 'muted'}
              />
            </dl>
            {databaseError ? <p className="inline-error" role="alert">{t('Database unavailable')}: {t(databaseError)}</p> : null}
            {runtimeError ? <p className="inline-error" role="alert">{t('Runtime status unavailable')}: {t(runtimeError)}</p> : null}
          </section>
        </aside>
      </div>
    </div>
  )
}
