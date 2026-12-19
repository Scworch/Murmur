import { useEffect, useState } from 'react'
import { emitTo, listen } from '@tauri-apps/api/event'
import { LoaderCircle, Mic, Square, X } from 'lucide-react'
import { closeCaptureOverlay } from '../commands/runtime'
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
    ]).then((stops) => {
      if (active) unlisteners.push(...stops)
      else stops.forEach((stop) => stop())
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
        disabled={captureStarting || audioStatus.state === 'starting'}
        onClick={toggleCapture}
      >
        {captureStarting || audioStatus.state === 'starting'
          ? <LoaderCircle size={16} className="capture-overlay-spinner" aria-hidden="true" />
          : capturing
            ? <Square size={14} aria-hidden="true" />
            : <Mic size={16} aria-hidden="true" />}
        <span>
          {captureStarting
            ? t('Loading speech model…')
            : audioStatus.state === 'starting'
              ? t('Starting…')
              : t(capturing ? 'Stop capture' : 'Start capture')}
        </span>
      </button>
      {error || preferenceError ? (
        <p className="capture-overlay-error" role="alert">{t(error ?? preferenceError ?? '')}</p>
      ) : null}
    </div>
  )
}

export function CaptureOverlay() {
  const [language, setLanguage] = useState<InterfaceLanguage>('en')
  const [preferenceError, setPreferenceError] = useState<string | null>(null)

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
    <InterfaceLanguageProvider language={language}>
      <CaptureOverlayContent preferenceError={preferenceError} />
    </InterfaceLanguageProvider>
  )
}
