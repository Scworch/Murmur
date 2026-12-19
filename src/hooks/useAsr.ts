import { useCallback, useEffect, useRef, useState } from 'react'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import {
  downloadAsrModel,
  cancelAsrModelDownload,
  getAsrCapabilities,
  getAsrStatus,
  loadAsrModel,
  selectAsrProvider,
  unloadAsrModel,
} from '../commands/asr'
import type {
  AsrBackend,
  AsrCapabilities,
  AsrProviderKind,
  AsrStatus,
  LoadStatus,
  TranscriptUpdate,
} from '../types'
import { upsertTranscriptSegment } from '../database/client'

const INITIAL_STATUS: AsrStatus = {
  provider: 'whisper',
  state: 'idle',
  modelPath: '',
  modelDownloaded: false,
  modelLoaded: false,
  backend: null,
  detail: 'ASR model status unavailable.',
  downloadedBytes: 0,
  totalBytes: null,
  error: null,
}

export function useAsr(
  isDesktopApp: boolean,
  activeSessionRef: { current: number | null },
) {
  const [status, setStatus] = useState(INITIAL_STATUS)
  const [statusState, setStatusState] = useState<LoadStatus>(isDesktopApp ? 'loading' : 'unavailable')
  const [capabilities, setCapabilities] = useState<AsrCapabilities | null>(null)
  const [capabilitiesState, setCapabilitiesState] = useState<LoadStatus>(isDesktopApp ? 'loading' : 'unavailable')
  const [transcripts, setTranscripts] = useState<TranscriptUpdate[]>([])
  const [error, setError] = useState<string | null>(null)
  const transcriptsRef = useRef<TranscriptUpdate[]>([])
  const transcriptWritesRef = useRef<Promise<void>>(Promise.resolve())
  const transcriptWriteErrorRef = useRef<string | null>(null)

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    let unlistenFunctions: UnlistenFn[] = []

    void Promise.all([
      listen<AsrStatus>('asr-status', (event) => {
        if (active) {
          setStatus(event.payload)
          setStatusState('ready')
          setError(event.payload.error)
        }
      }),
      listen<TranscriptUpdate>('asr-transcript-update', (event) => {
        if (!active) return
        const next = transcriptsRef.current
          .filter((entry) => entry.segmentId !== event.payload.segmentId)
        next.push(event.payload)
        next.sort((left, right) => right.startMs - left.startMs || right.segmentId - left.segmentId)
        transcriptsRef.current = next.slice(0, 50)
        setTranscripts(transcriptsRef.current)
        const sessionId = activeSessionRef.current
        if (sessionId !== null) {
          transcriptWritesRef.current = transcriptWritesRef.current
            .then(() => upsertTranscriptSegment(sessionId, event.payload))
            .catch((reason: unknown) => {
              const message = reason instanceof Error ? reason.message : 'Could not save transcript segment.'
              transcriptWriteErrorRef.current = message
              setError(message)
            })
        }
      }),
      listen<string>('asr-error', (event) => {
        if (active) setError(event.payload)
      }),
    ])
      .then((unlisteners) => {
        if (active) {
          unlistenFunctions = unlisteners
        } else {
          unlisteners.forEach((unlistenEvent) => unlistenEvent())
        }
      })
      .catch((reason: unknown) => {
        if (active) {
          setError(reason instanceof Error ? reason.message : 'Could not subscribe to ASR events.')
        }
      })

    void Promise.all([getAsrStatus(), getAsrCapabilities()])
      .then(([currentStatus, currentCapabilities]) => {
        if (!active) return
        setStatus(currentStatus)
        setStatusState('ready')
        setCapabilities(currentCapabilities)
        setCapabilitiesState('ready')
      })
      .catch((reason: unknown) => {
        if (!active) return
        const message = reason instanceof Error ? reason.message : 'Could not read ASR runtime status.'
        setStatusState('error')
        setCapabilitiesState('error')
        setError(message)
      })

    return () => {
      active = false
      unlistenFunctions.forEach((unlistenEvent) => unlistenEvent())
    }
  }, [activeSessionRef, isDesktopApp])

  const clearTranscripts = useCallback(() => {
    transcriptsRef.current = []
    transcriptWriteErrorRef.current = null
    setTranscripts([])
  }, [])

  const flushTranscriptWrites = useCallback(async () => {
    await transcriptWritesRef.current
    if (transcriptWriteErrorRef.current) {
      throw new Error(transcriptWriteErrorRef.current)
    }
  }, [])

  const finalTranscript = useCallback(
    () => transcriptsRef.current
      .filter((entry) => entry.isFinal && entry.text.trim())
      .slice()
      .sort((left, right) => left.startMs - right.startMs || left.segmentId - right.segmentId)
      .map((entry) => entry.text)
      .join('\n'),
    [],
  )

  const download = useCallback(async () => {
    setError(null)
    try {
      const next = await downloadAsrModel()
      setStatus(next)
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      setError(message)
      throw reason
    }
  }, [])

  const load = useCallback(async (backend: AsrBackend) => {
    setError(null)
    try {
      setStatus(await loadAsrModel(backend))
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      setError(message)
      throw reason
    }
  }, [])

  const selectProvider = useCallback(async (provider: AsrProviderKind) => {
    setError(null)
    try {
      setStatus(await selectAsrProvider(provider))
      setCapabilities(await getAsrCapabilities())
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      setError(message)
      throw reason
    }
  }, [])

  const unload = useCallback(async () => {
    setError(null)
    try {
      setStatus(await unloadAsrModel())
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      setError(message)
      throw reason
    }
  }, [])

  const cancelDownload = useCallback(async () => {
    setError(null)
    try {
      setStatus(await cancelAsrModelDownload())
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason)
      setError(message)
      throw reason
    }
  }, [])

  return {
    status,
    statusState,
    capabilities,
    capabilitiesState,
    transcripts,
    clearTranscripts,
    flushTranscriptWrites,
    finalTranscript,
    error,
    download,
    load,
    selectProvider,
    unload,
    cancelDownload,
  }
}
