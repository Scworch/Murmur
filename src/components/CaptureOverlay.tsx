import { Component, useEffect, useState, type ErrorInfo, type ReactNode } from 'react'
import { emitTo, listen } from '@tauri-apps/api/event'
import { LoaderCircle, Mic, Square, X } from 'lucide-react'
import { closeCaptureOverlay, writeOverlayDiagnostic } from '../commands/runtime'
import { getAudioStatus } from '../commands/audio'
import { settingsStore } from '../configuration/settings'
import { InterfaceLanguageProvider } from './InterfaceLanguageProvider'
import type { AudioStatus } from '../types'
import type { InterfaceLanguage } from '../i18n'
import { useTranslate } from '../i18n'

const INITIAL_AUDIO_STATUS: AudioStatus = {
  state: 'stopped',
  deviceName: null,
  detail: 'Capture stopped',
  inputSampleRate: null,
  channels: null,
}

interface CaptureOverlayState {
  audioStatus: AudioStatus
  captureStarting: boolean
}

function CaptureOverlayContent({ preferenceError }: { preferenceError: string | null }) {
  const t = useTranslate()
  const [audioStatus, setAudioStatus] = useState(INITIAL_AUDIO_STATUS)
  const [captureStarting, setCaptureStarting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    const unlisteners: Array<() => void> = []
    void Promise.all([
      listen<AudioStatus>('audio-status', (event) => {
        if (active) setAudioStatus(event.payload)
      }),
      listen<boolean>('capture-starting', (event) => {
        if (active) setCaptureStarting(event.payload)
      }),
      listen<string>('capture-control-error', (event) => {
        if (active) setError(event.payload)
      }),
      listen<CaptureOverlayState>('capture-overlay-state', (event) => {
        if (!active) return
        setAudioStatus(event.payload.audioStatus)
        setCaptureStarting(event.payload.captureStarting)
      }),
    ]).then((stops) => {
      if (active) {
        unlisteners.push(...stops)
        void emitTo('main', 'capture-overlay-state-request').catch((reason: unknown) => {
          setError(reason instanceof Error ? reason.message : String(reason))
        })
      } else {
        stops.forEach((stop) => stop())
      }
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason))
    })
    void getAudioStatus()
      .then((status) => {
        if (active) setAudioStatus(status)
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => {
      active = false
      unlisteners.forEach((stop) => stop())
    }
  }, [])

  const capturing = audioStatus.state === 'capturing'
  const toggleCapture = () => {
    setError(null)
    void emitTo('main', 'capture-overlay-toggle').catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : String(reason))
    })
  }

  return (
    <div className="capture-overlay-root">
      <header className="capture-overlay-heading">
        <span className={`capture-overlay-indicator${capturing ? ' is-live' : ''}`} aria-hidden="true" />
        <strong data-tauri-drag-region>{t(capturing ? 'Capture active' : captureStarting ? 'Preparing capture' : 'Capture stopped')}</strong>
        <button
          type="button"
          className="capture-overlay-close"
          aria-label={t('Close overlay')}
          title={t('Close overlay')}
          onClick={() => { void closeCaptureOverlay().catch((reason: unknown) => {
            setError(reason instanceof Error ? reason.message : String(reason))
          }) }}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </header>
      <button
        type="button"
        className={`capture-overlay-toggle${capturing ? ' is-live' : ''}`}
        onClick={toggleCapture}
      >
        {captureStarting || audioStatus.state === 'starting'
          ? <LoaderCircle size={16} className="capture-overlay-spinner" aria-hidden="true" />
          : capturing
            ? <Square size={14} aria-hidden="true" />
            : <Mic size={16} aria-hidden="true" />}
        <span>
          {captureStarting
            ? t('Cancel preparation')
            : audioStatus.state === 'starting'
              ? t('Starting…')
              : t(capturing ? 'Stop capture' : 'Start capture')}
        </span>
      </button>
      <p className="capture-overlay-input">
        <span>{t('Microphone')}</span>
        <strong>{audioStatus.deviceName ?? t(captureStarting ? 'Waiting for microphone' : 'Not active')}</strong>
      </p>
      {error || preferenceError ? (
        <p className="capture-overlay-error" role="alert">{t(error ?? preferenceError ?? '')}</p>
      ) : null}
    </div>
  )
}

/**
 * Shows render failures inside the overlay instead of leaving the window blank,
 * and records them in the persistent log so empty-overlay reports stay diagnosable.
 */
class OverlayErrorBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state: { error: string | null } = { error: null }

  static getDerivedStateFromError(error: unknown): { error: string } {
    return { error: error instanceof Error ? error.message : String(error) }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Capture overlay failed to render:', error, info.componentStack)
    writeOverlayDiagnostic(`overlay render error: ${error.message}`)
  }

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <div className="capture-overlay-root">
          <p className="capture-overlay-error" role="alert">
            {this.state.error}
          </p>
        </div>
      )
    }
    return this.props.children
  }
}

export function CaptureOverlay() {
  const [language, setLanguage] = useState<InterfaceLanguage>('en')
  const [preferenceError, setPreferenceError] = useState<string | null>(null)

  useEffect(() => {
    writeOverlayDiagnostic('overlay UI mounted')
  }, [])

  useEffect(() => {
    let active = true
    void settingsStore.load()
      .then((settings) => {
        if (active && (settings.interfaceLanguage === 'en' || settings.interfaceLanguage === 'ru')) {
          setLanguage(settings.interfaceLanguage)
        }
      })
      .catch((reason: unknown) => {
        const detail = reason instanceof Error ? reason.message : String(reason)
        setPreferenceError(`Could not load overlay language preference: ${detail}`)
      })
    return () => {
      active = false
    }
  }, [])

  return (
    <OverlayErrorBoundary>
      <InterfaceLanguageProvider language={language}>
        <CaptureOverlayContent preferenceError={preferenceError} />
      </InterfaceLanguageProvider>
    </OverlayErrorBoundary>
  )
}
