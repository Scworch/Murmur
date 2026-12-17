import { useEffect, useState } from 'react'
import { Icon } from '../components/Icon'
import { generateThoughtPrompt } from '../commands/llm'
import { createProject, listProjects, saveThought, selectProject, type ProjectRecord } from '../database/client'
import { scanProjectIndex } from '../commands/projectIndex'
import { StatusChip, type StatusTone } from '../components/StatusChip'
import { useInterfaceLanguage, useTranslate } from '../i18n'
import type {
  AudioDevice,
  AudioMeter,
  AudioStatus,
  AppSettings,
  AsrProviderKind,
  AsrStatus,
  CapabilityStatus,
  LoadStatus,
  RuntimeStatus,
  TranscriptUpdate,
  ProjectIndexResult,
} from '../types'

interface HomePageProps {
  databaseStatus: LoadStatus
  databaseError: string | null
  runtimeStatusState: LoadStatus
  runtimeStatus: RuntimeStatus | null
  runtimeError: string | null
  asrStatus: AsrStatus
  asrStatusState: LoadStatus
  transcripts: TranscriptUpdate[]
  asrError: string | null
  isDesktopApp: boolean
  audioStatus: AudioStatus
  audioMeter: AudioMeter | null
  audioError: string | null
  audioDeviceStatus: LoadStatus
  audioDevices: AudioDevice[]
  onStartCapture: () => Promise<void>
  onStopCapture: () => Promise<void>
  recordingMode: AppSettings['recordingMode']
  asrProvider: AsrProviderKind
  onRecordingModeChange: (mode: AppSettings['recordingMode']) => void
  onAsrProviderChange: (provider: AsrProviderKind) => void
  llmProvider: AppSettings['llmProvider']
  llmBaseUrl: string
  llmModel: string
  llmTemperature: number
  llmMaxContextTokens: number
}

function capabilityDetail(
  capability: CapabilityStatus | undefined,
  loadStatus: LoadStatus,
  unavailableDetail: string,
  translate: (message: string) => string,
): string {
  if (capability) return translate(capability.detail)
  if (loadStatus === 'loading') return translate('Checking desktop runtime')
  if (loadStatus === 'unavailable') return translate(unavailableDetail)
  return translate('Status unavailable')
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

function capabilityTone(capability: CapabilityStatus | undefined, loadStatus: LoadStatus): StatusTone {
  if (loadStatus === 'loading') return 'loading'
  if (loadStatus === 'error') return 'error'
  if (capability?.state === 'ready') return 'ready'
  if (capability) return 'warning'
  return 'muted'
}

function audioTone(status: AudioStatus, deviceStatus: LoadStatus): StatusTone {
  if (status.state === 'capturing') return 'ready'
  if (status.state === 'starting' || deviceStatus === 'loading') return 'loading'
  if (status.state === 'error' || deviceStatus === 'error') return 'error'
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
  runtimeStatusState,
  runtimeStatus,
  runtimeError,
  asrStatus,
  asrStatusState,
  transcripts,
  asrError,
  isDesktopApp,
  audioStatus,
  audioMeter,
  audioError,
  audioDeviceStatus,
  audioDevices,
  onStartCapture,
  onStopCapture,
  recordingMode,
  asrProvider,
  onRecordingModeChange,
  onAsrProviderChange,
  llmProvider,
  llmBaseUrl,
  llmModel,
  llmTemperature,
  llmMaxContextTokens,
}: HomePageProps) {
  const t = useTranslate()
  const language = useInterfaceLanguage()
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [selectedProjectId, setSelectedProjectId] = useState<number | null>(null)
  const [thoughtText, setThoughtText] = useState('')
  const [promptResult, setPromptResult] = useState<Awaited<ReturnType<typeof generateThoughtPrompt>> | null>(null)
  const [processing, setProcessing] = useState(false)
  const [promptError, setPromptError] = useState<string | null>(null)
  const [projectIndex, setProjectIndex] = useState<ProjectIndexResult | null>(null)
  const [indexing, setIndexing] = useState(false)

  useEffect(() => {
    if (!isDesktopApp) return
    void listProjects().then((items) => {
      setProjects(items)
      setSelectedProjectId(items.find((item) => item.active === 1)?.id ?? null)
    }).catch(() => undefined)
  }, [isDesktopApp])
  const capturing = audioStatus.state === 'capturing'
  const microphoneDetail = capturing
    ? `${audioStatus.deviceName ?? t('Microphone')} · ${audioStatus.inputSampleRate ?? 0} Hz`
    : audioStatus.state === 'error'
      ? t(audioStatus.detail)
      : audioDeviceStatus === 'loading'
        ? t('Checking input devices')
        : audioDevices.length > 0
          ? language === 'ru'
            ? `Доступно ${audioDevices.length} ${audioDevices.length === 1 ? 'устройство ввода' : 'устройств ввода'}`
            : `${audioDevices.length} input device${audioDevices.length === 1 ? '' : 's'} available`
          : isDesktopApp
            ? t('No input devices found')
            : t('Desktop app required')
  const asrDetail = asrStatusState === 'loading' ? t('Checking local ASR runtime') : t(asrStatus.detail)
  const asrLabel = asrStatus.provider === 'qwen3' ? 'Qwen3-ASR' : 'Whisper ASR'
  const databaseTone = loadTone(databaseStatus)
  const micTone = audioTone(audioStatus, audioDeviceStatus)
  const asrTone: StatusTone = asrStatusState === 'loading'
    ? 'loading'
    : asrStatusState === 'error' || asrStatus.state === 'error'
      ? 'error'
      : asrStatus.modelLoaded
        ? 'ready'
        : 'warning'
  const level = Math.min(1, Math.max(0, audioMeter?.peak ?? 0))
  const canStart = isDesktopApp && audioDeviceStatus !== 'loading' && audioDevices.length > 0
  const toggleCapture = () => {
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

          <section
            className="thought-workspace"
            data-debug-name="Page / Home / Thought-to-prompt workspace"
            aria-labelledby="thought-workspace-title"
          >
            <header className="thought-workspace-heading">
              <h3 id="thought-workspace-title">{t('Thought to prompt')}</h3>
              <div className="thought-project-controls">
                <select
                  aria-label={t('Active project')}
                  value={selectedProjectId ?? ''}
                  onChange={(event) => {
                    const id = Number(event.currentTarget.value)
                    setSelectedProjectId(Number.isFinite(id) && id > 0 ? id : null)
                    if (Number.isFinite(id) && id > 0) void selectProject(id)
                  }}
                >
                  <option value="">{t('No project')}</option>
                  {projects.map((project) => (
                    <option value={project.id} key={project.id}>{project.name}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => {
                    const name = window.prompt(t('Project name'))?.trim()
                    if (!name) return
                    const rootPath = window.prompt(t('Project root directory'))?.trim() || null
                    void createProject(name, rootPath).then((id) => {
                      setSelectedProjectId(id)
                      void listProjects().then(setProjects)
                    })
                  }}
                >
                  {t('New project')}
                </button>
                {selectedProjectId ? (
                  <button
                    type="button"
                    disabled={indexing}
                    onClick={() => {
                      const project = projects.find((item) => item.id === selectedProjectId)
                      if (!project?.root_path) {
                        window.prompt(t('Project root directory'))
                        return
                      }
                      setIndexing(true)
                      void scanProjectIndex(project.root_path)
                        .then(setProjectIndex)
                        .catch((reason: unknown) => setPromptError(reason instanceof Error ? reason.message : String(reason)))
                        .finally(() => setIndexing(false))
                    }}
                  >
                    {indexing ? t('Indexing…') : t('Index project')}
                  </button>
                ) : null}
              </div>
            </header>
            {projectIndex ? (
              <div className="project-index-summary" data-debug-name="Page / Home / Project index summary">
                <strong>{projectIndex.languages.join(', ') || t('No languages detected')}</strong>
                <span>{projectIndex.scannedFiles} {t('files')} · {projectIndex.terms.slice(0, 12).join(', ')}</span>
              </div>
            ) : null}
            <div className="thought-workspace-grid">
              <label>
                <span>{t('Original transcript')}</span>
                <textarea
                  value={thoughtText}
                  onChange={(event) => setThoughtText(event.currentTarget.value)}
                  placeholder={t('Type or paste a transcript')}
                />
              </label>
              <label>
                <span>{t('Cleaned thought')}</span>
                <textarea
                  value={promptResult?.cleanedThought ?? ''}
                  readOnly
                  placeholder={t('Generated locally')}
                />
              </label>
              <label>
                <span>{t('Generated prompt')}</span>
                <textarea
                  value={promptResult?.generatedPrompt ?? ''}
                  onChange={(event) => setPromptResult((current) => current
                    ? { ...current, generatedPrompt: event.currentTarget.value }
                    : current)}
                  placeholder={t('Prompt will appear here')}
                />
              </label>
            </div>
            {promptError ? <p className="inline-error" role="alert">{promptError}</p> : null}
            {promptResult?.clarificationQuestions.length ? (
              <div className="clarification-list">
                {promptResult.clarificationQuestions.map((question, index) => (
                  <div key={`${question.question}-${index}`}>
                    <strong>{t(question.uncertainty)}</strong>
                    <p>{t(question.question)}</p>
                    {question.options.map((option) => (
                      <button
                        type="button"
                        key={option}
                        onClick={() => setThoughtText((current) =>
                          `${current}\n${question.question} ${option}`.trim())}
                      >
                        {option}
                      </button>
                    ))}
                    {question.allowCustom ? (
                      <input
                        aria-label={t('Custom answer')}
                        placeholder={t('Custom answer')}
                        onBlur={(event) => {
                          const answer = event.currentTarget.value.trim()
                          if (answer) setThoughtText((current) =>
                            `${current}\n${question.question} ${answer}`.trim())
                        }}
                      />
                    ) : null}
                  </div>
                ))}
              </div>
            ) : null}
            <div className="thought-actions">
              <button
                type="button"
                disabled={processing || !llmModel || !thoughtText.trim()}
                onClick={() => {
                  setProcessing(true)
                  setPromptError(null)
                  void generateThoughtPrompt({
                    provider: llmProvider,
                    baseUrl: llmBaseUrl,
                    model: llmModel,
                    transcript: thoughtText,
                    temperature: llmTemperature,
                    maxContextTokens: llmMaxContextTokens,
                  }).then((result) => {
                    setPromptResult(result)
                    return saveThought(
                      selectedProjectId,
                      null,
                      result.originalTranscript,
                      result.cleanedThought,
                      result.generatedPrompt,
                      llmProvider,
                      llmModel,
                      '',
                    )
                  }).catch((reason: unknown) => {
                    setPromptError(reason instanceof Error ? reason.message : String(reason))
                  }).finally(() => setProcessing(false))
                }}
              >
                {processing ? t('Processing…') : t('Generate prompt')}
              </button>
              {promptResult?.generatedPrompt ? (
                <button
                  type="button"
                  onClick={() => void navigator.clipboard.writeText(promptResult.generatedPrompt)}
                >
                  {t('Copy prompt')}
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => setThoughtText(transcripts.map((item) => item.text).filter(Boolean).join('\n'))}
                disabled={transcripts.length === 0}
              >
                {t('Use transcript')}
              </button>
            </div>
          </section>

          {audioError ? <p className="inline-error audio-inline-error" role="alert">{t(audioError)}</p> : null}
          {asrError ? <p className="inline-error audio-inline-error" role="alert">{t(asrError)}</p> : null}

          <footer className="recording-controls">
            <button
              type="button"
              className={`record-button${capturing ? ' is-recording' : ''}`}
              disabled={!capturing && !canStart}
              onClick={toggleCapture}
              title={t(capturing ? 'Stop microphone capture' : 'Start microphone capture')}
              data-debug-name="Page / Home / Capture control"
            >
              <Icon name={capturing ? 'stop' : 'record'} size={18} />
              <span>{t(capturing ? 'Stop capture' : 'Start capture')}</span>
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
              <strong>{t(capturing ? 'Capture active' : canStart ? 'Ready to capture' : 'Input unavailable')}</strong>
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
            data-debug-name="Page / Home / Runtime status watch"
            aria-labelledby="runtime-title"
          >
            <header className="inspector-heading">
              <h2 id="runtime-title">{t('Runtime watch')}</h2>
              <span className="runtime-label">
                {t(runtimeStatusState === 'ready' ? 'CONNECTED' : runtimeStatusState.toUpperCase())}
              </span>
            </header>
            <dl className="watch-list">
              <WatchRow
                label="ai.runtime"
                value={capabilityDetail(runtimeStatus?.aiRuntime, runtimeStatusState, 'AI runtime not implemented', t)}
                tone={capabilityTone(runtimeStatus?.aiRuntime, runtimeStatusState)}
              />
              <WatchRow
                label="system.tray"
                value={capabilityDetail(runtimeStatus?.tray, runtimeStatusState, 'Desktop app required', t)}
                tone={capabilityTone(runtimeStatus?.tray, runtimeStatusState)}
              />
              <WatchRow
                label="global.shortcut"
                value={capabilityDetail(runtimeStatus?.globalShortcut, runtimeStatusState, 'Desktop app required', t)}
                tone={capabilityTone(runtimeStatus?.globalShortcut, runtimeStatusState)}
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
