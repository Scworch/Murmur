import { Icon } from '../components/Icon'
import { StatusChip, type StatusTone } from '../components/StatusChip'
import type {
  AudioDevice,
  AudioMeter,
  AudioSegment,
  AudioStatus,
  AsrStatus,
  CapabilityStatus,
  LoadStatus,
  RuntimeStatus,
  TranscriptUpdate,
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
  audioSegments: AudioSegment[]
  audioError: string | null
  audioDeviceStatus: LoadStatus
  audioDevices: AudioDevice[]
  onStartCapture: () => Promise<void>
  onStopCapture: () => Promise<void>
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
    <div className={`watch-row tone-${tone}`} data-debug-name={`${label} diagnostic row`}>
      <dt>{label}</dt>
      <dd><span className="watch-dot" aria-hidden="true" />{value}</dd>
    </div>
  )
}

function PipelineStep({ label, value, tone }: { label: string; value: string; tone: StatusTone }) {
  return (
    <li className={`pipeline-step tone-${tone}`} data-debug-name={`${label} pipeline step`}>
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
  asrStatus,
  asrStatusState,
  transcripts,
  asrError,
  isDesktopApp,
  audioStatus,
  audioMeter,
  audioSegments,
  audioError,
  audioDeviceStatus,
  audioDevices,
  onStartCapture,
  onStopCapture,
}: HomePageProps) {
  const capturing = audioStatus.state === 'capturing'
  const microphoneDetail = capturing
    ? `${audioStatus.deviceName ?? 'Microphone'} · ${audioStatus.inputSampleRate ?? 0} Hz`
    : audioStatus.state === 'error'
      ? audioStatus.detail
      : audioDeviceStatus === 'loading'
        ? 'Checking input devices'
        : audioDevices.length > 0
          ? `${audioDevices.length} input device${audioDevices.length === 1 ? '' : 's'} available`
          : isDesktopApp
            ? 'No input devices found'
            : 'Desktop app required'
  const asrDetail = asrStatusState === 'loading' ? 'Checking Whisper runtime' : asrStatus.detail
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
    <div className="page home-page" data-debug-name="Capture page">
      <header className="page-heading">
        <div>
          <h1>Capture</h1>
          <p className="page-description">Local voice notes for development sessions.</p>
        </div>
        <StatusChip
          label="Microphone input"
          detail={microphoneDetail}
          tone={micTone}
        />
      </header>

      <div className="home-grid">
        <section className="trace-inspector" data-debug-name="Capture trace" aria-labelledby="trace-title">
          <header className="trace-header">
            <h2 id="trace-title">Capture trace</h2>
            <span className="trace-session-state">{capturing ? 'CAPTURE ACTIVE' : 'NO ACTIVE SESSION'}</span>
          </header>

          <ol className="pipeline-list" aria-label="Capture pipeline status">
            <PipelineStep
              label="Audio input"
              value={microphoneDetail}
              tone={micTone}
            />
            <PipelineStep
              label="Local session"
              value={databaseLabel(databaseStatus)}
              tone={databaseTone}
            />
            <PipelineStep
              label="Whisper ASR"
              value={asrDetail}
              tone={asrTone}
            />
          </ol>

          <section className="transcript-region" data-debug-name="Transcript" aria-labelledby="transcript-title">
            <div className="transcript-region-heading">
              <h3 id="transcript-title">Transcript</h3>
              <span>
                {asrStatus.modelLoaded
                  ? asrStatus.state === 'transcribing'
                    ? 'TRANSCRIBING'
                    : `LOCAL · ${asrStatus.backend?.toUpperCase() ?? 'READY'}`
                  : asrStatus.modelDownloaded
                    ? 'MODEL READY TO LOAD'
                    : 'MODEL NOT DOWNLOADED'}
              </span>
            </div>
            {transcripts.length === 0 ? (
              <div className="transcript-empty" role="status">
                <div className="trace-gutter" aria-hidden="true"><span /></div>
                <div>
                  <h3>No transcript segments</h3>
                  <p>
                    {asrStatus.modelLoaded
                      ? capturing
                        ? 'Speak into the selected microphone. Whisper will show preliminary text while it processes each speech segment.'
                        : 'Start microphone capture to create a local transcript.'
                      : 'Download and load Whisper from Settings to enable local transcription.'}
                  </p>
                </div>
              </div>
            ) : (
              <ol className="transcript-list" aria-label="Recognized speech" aria-live="polite" aria-relevant="additions text">
                {transcripts.map((transcript) => (
                  <li
                    className={`transcript-entry${transcript.isFinal ? ' is-final' : ' is-preliminary'}`}
                    data-debug-name="Transcript entry"
                    key={transcript.segmentId}
                  >
                    <time className="transcript-entry-time">{formatClock(transcript.startMs)}</time>
                    <p>{transcript.text || 'Recognizing…'}</p>
                    <span className="transcript-entry-state">
                      {transcript.isFinal
                        ? transcript.language?.toUpperCase() ?? 'FINAL'
                        : 'PRELIMINARY'}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </section>

          <section className="audio-diagnostics" data-debug-name="VAD segment diagnostics" aria-labelledby="audio-diagnostics-title">
            <header className="audio-diagnostics-heading">
              <h3 id="audio-diagnostics-title">VAD segments</h3>
              <span>{audioSegments.length.toString().padStart(2, '0')} DETECTED</span>
            </header>
            {audioSegments.length === 0 ? (
              <p className="audio-diagnostics-empty">
                {capturing && audioMeter?.vadEnabled
                  ? 'Waiting for speech activity.'
                  : capturing
                    ? 'Capture is active; VAD is disabled.'
                    : 'Start capture to inspect speech boundaries.'}
              </p>
            ) : (
              <ol className="audio-segment-list" aria-label="Detected speech segments">
                {audioSegments.slice(0, 5).map((segment) => (
                  <li className="audio-segment" data-debug-name="VAD audio segment" key={segment.id}>
                    <span className="audio-segment-time">{formatClock(segment.startMs)}</span>
                    <div className="audio-waveform" aria-hidden="true">
                      {segment.waveform.map((amplitude, index) => (
                        <span
                          key={`${segment.id}-${index}`}
                          style={{ height: `${Math.max(3, Math.round(amplitude * 24))}px` }}
                        />
                      ))}
                    </div>
                    <span className="audio-segment-duration">{(segment.durationMs / 1000).toFixed(1)} s</span>
                  </li>
                ))}
              </ol>
            )}
          </section>

          {audioError ? <p className="inline-error audio-inline-error" role="alert">{audioError}</p> : null}
          {asrError ? <p className="inline-error audio-inline-error" role="alert">{asrError}</p> : null}

          <footer className="recording-controls">
            <button
              type="button"
              className={`record-button${capturing ? ' is-recording' : ''}`}
              disabled={!capturing && !canStart}
              onClick={toggleCapture}
              title={capturing ? 'Stop microphone capture' : 'Start microphone capture'}
            >
              <Icon name={capturing ? 'stop' : 'record'} size={18} />
              <span>{capturing ? 'Stop capture' : 'Start capture'}</span>
            </button>
            <div className="record-meta">
              <strong>{capturing ? 'Capture active' : canStart ? 'Ready to capture' : 'Input unavailable'}</strong>
              <span>
                {capturing
                  ? 'Audio remains local and is not written to disk.'
                  : isDesktopApp
                    ? microphoneDetail
                    : 'Run Murmur as a desktop app to use the microphone.'}
              </span>
            </div>
          </footer>
        </section>

        <aside className="runtime-column">
          <section className="inspector-panel audio-monitor" data-debug-name="Microphone input monitor" aria-labelledby="audio-monitor-title">
            <header className="inspector-heading">
              <h2 id="audio-monitor-title">Input monitor</h2>
              <span className={`runtime-label ${capturing ? 'tone-ready' : ''}`}>
                {capturing ? 'LIVE' : audioStatus.state.toUpperCase()}
              </span>
            </header>
            <div className="meter-readout">
              <div
                className="audio-level-track"
                role="progressbar"
                aria-label="Microphone input level"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(level * 100)}
              >
                <span style={{ width: `${Math.round(level * 100)}%` }} />
              </div>
              <div className="meter-level-meta">
                <span>PEAK {((audioMeter?.peak ?? 0) * 100).toFixed(0)}%</span>
                <span>RMS {((audioMeter?.rms ?? 0) * 100).toFixed(1)}%</span>
              </div>
            </div>
            <dl className="watch-list">
              <WatchRow
                label="vad.state"
                value={!capturing ? 'Idle' : audioMeter?.vadEnabled ? audioMeter.speechActive ? 'Speech detected' : 'Listening' : 'Disabled'}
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

          <section className="inspector-panel" data-debug-name="Runtime watch" aria-labelledby="runtime-title">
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
