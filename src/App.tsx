import { useCallback, useEffect, useRef, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { check } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'
import { emit, emitTo, listen } from '@tauri-apps/api/event'
import './App.css'
import { Sidebar } from './components/Sidebar'
import { HomePage } from './pages/HomePage'
import { SessionsPage } from './pages/SessionsPage'
import { ThoughtsPage } from './pages/ThoughtsPage'
import { SettingsPage } from './pages/SettingsPage'
import { ProjectsPage } from './pages/ProjectsPage'
import { ResourceStatusBar } from './components/ResourceStatusBar'
import { InterfaceLanguageProvider } from './components/InterfaceLanguageProvider'
import {
  createRecordingSession,
  finishRecordingSession,
  initializeDatabase,
} from './database/client'
import {
  configureWindowBehavior,
  getAutoUpdateSupport,
  getBuildInfo,
  toggleCaptureOverlay,
} from './commands/runtime'
import { getAsrStatus, setAsrModelDirectory, waitForAsrIdle } from './commands/asr'
import {
  getLlmModelRuntimeStatus,
  getModelManagerStatus,
  setModelManagerActive,
  type LlmProgressPayload,
} from './commands/llm'
import { configureRecordingHotkey, getAudioStatus } from './commands/audio'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { DEFAULT_SETTINGS, settingsStore } from './configuration/settings'
import { useAudioEngine } from './hooks/useAudioEngine'
import { useAsr } from './hooks/useAsr'
import { useResourceMetrics } from './hooks/useResourceMetrics'
import { useElementPicker } from './hooks/useElementPicker'
import { CaptureOverlay } from './components/CaptureOverlay'
import { createCaptureCancellation } from './captureCancellation'
import type {
  BuildInfo,
  LoadStatus,
  LlmModelRuntimeStatus,
  ModelManagerStatus,
  Page,
  RuntimeInstallProgress,
} from './types'

function MainApp() {
  const [page, setPage] = useState<Page>('home')
  const [isDesktopApp] = useState(() => isTauri())
  const [appSettings, setAppSettings] = useState(DEFAULT_SETTINGS)
  const [settingsLoaded, setSettingsLoaded] = useState(false)
  const initialAsrProviderSelected = useRef(false)
  const [databaseStatus, setDatabaseStatus] = useState<LoadStatus>(isDesktopApp ? 'loading' : 'unavailable')
  const [databaseError, setDatabaseError] = useState<string | null>(null)
  const [preferencesStatus, setPreferencesStatus] = useState<LoadStatus>(isDesktopApp ? 'loading' : 'unavailable')
  const [preferencesError, setPreferencesError] = useState<string | null>(null)
  const [runtimeError, setRuntimeError] = useState<string | null>(null)
  const [captureStarting, setCaptureStarting] = useState(false)
  const [modelManagerStatus, setModelManagerStatus] = useState<ModelManagerStatus | null>(null)
  const [llmModelStatus, setLlmModelStatus] = useState<LlmModelRuntimeStatus | null>(null)
  const [llmDownloadProgress, setLlmDownloadProgress] = useState<Record<string, LlmProgressPayload>>({})
  const [runtimeInstallProgress, setRuntimeInstallProgress] = useState<RuntimeInstallProgress | null>(null)
  const [buildInfoStatus, setBuildInfoStatus] = useState<LoadStatus>(isDesktopApp ? 'loading' : 'unavailable')
  const [buildInfo, setBuildInfo] = useState<BuildInfo | null>(null)
  const [buildInfoError, setBuildInfoError] = useState<string | null>(null)
  const [updateStatus, setUpdateStatus] = useState<'checking' | 'up-to-date' | 'available' | 'installing' | 'unavailable' | 'unsupported' | 'error'>(
    isDesktopApp && !import.meta.env.DEV ? 'checking' : 'unavailable',
  )
  const [updateVersion, setUpdateVersion] = useState<string | null>(null)
  const [updateProgress, setUpdateProgress] = useState<number | null>(null)
  const [updateError, setUpdateError] = useState<string | null>(null)
  const availableUpdateRef = useRef<Awaited<ReturnType<typeof check>> | null>(null)
  const activeSessionRef = useRef<number | null>(null)
  const recordingStartedAt = useRef<number | null>(null)
  const captureStartingRef = useRef(false)
  const captureStartCancelledRef = useRef(false)
  const captureStartCancellationRef = useRef<(() => void) | null>(null)
  const audio = useAudioEngine(isDesktopApp, appSettings)
  const asr = useAsr(isDesktopApp, activeSessionRef)
  const asrStatusRef = useRef(asr.status)
  useEffect(() => {
    asrStatusRef.current = asr.status
  }, [asr.status])
  const { clearTranscripts, flushTranscriptWrites, finalTranscript } = asr
  const loadAsrModel = asr.load
  const unloadAsrModel = asr.unload
  const startAudioCapture = audio.start
  const stopAudioCapture = audio.stop
  const resourceMetrics = useResourceMetrics(isDesktopApp)
  const elementPicker = useElementPicker(page, appSettings.interfaceLanguage)
  const selectAsrProvider = asr.selectProvider

  const cancelCapturePreparation = useCallback(() => {
    captureStartCancelledRef.current = true
    captureStartCancellationRef.current?.()
  }, [])

  const updateSettings = useCallback((updates: Partial<typeof DEFAULT_SETTINGS>) => {
    setAppSettings((current) => ({ ...current, ...updates }))
  }, [])

  const checkForUpdates = useCallback(async () => {
    if (!isDesktopApp) return
    if (import.meta.env.DEV) {
      setUpdateStatus('unavailable')
      return
    }

    setUpdateStatus('checking')
    setUpdateError(null)
    try {
      if (!await getAutoUpdateSupport()) {
        setUpdateStatus('unsupported')
        return
      }
      const update = await check()
      availableUpdateRef.current = update
      setUpdateVersion(update?.version ?? null)
      setUpdateStatus(update ? 'available' : 'up-to-date')
    } catch (reason) {
      setUpdateStatus('error')
      setUpdateError(reason instanceof Error ? reason.message : String(reason))
    }
  }, [isDesktopApp])

  const installAvailableUpdate = useCallback(async () => {
    if (import.meta.env.DEV) return
    setUpdateStatus('installing')
    setUpdateProgress(0)
    setUpdateError(null)
    try {
      const update = availableUpdateRef.current ?? await check()
      if (!update) {
        setUpdateVersion(null)
        setUpdateStatus('up-to-date')
        return
      }

      availableUpdateRef.current = update
      let downloaded = 0
      let total = 0
      await update.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength ?? 0
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength
          setUpdateProgress(total > 0 ? Math.min(100, Math.round(downloaded / total * 100)) : null)
        } else if (event.event === 'Finished') {
          setUpdateProgress(100)
        }
      })
      await relaunch()
    } catch (reason) {
      setUpdateStatus('error')
      setUpdateError(reason instanceof Error ? reason.message : String(reason))
    }
  }, [])

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void checkForUpdates()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [checkForUpdates])

  useEffect(() => {
    if (!isDesktopApp) return

    let active = true

    void initializeDatabase()
      .then(() => {
        if (active) setDatabaseStatus('ready')
      })
      .catch((reason: unknown) => {
        if (!active) return
        setDatabaseStatus('error')
        setDatabaseError(reason instanceof Error ? reason.message : 'Unexpected SQLite initialization error.')
      })

    void getBuildInfo()
      .then((info) => {
        if (!active) return
        setBuildInfo(info)
        setBuildInfoStatus('ready')
      })
      .catch((reason: unknown) => {
        if (!active) return
        setBuildInfoStatus('error')
        setBuildInfoError(reason instanceof Error ? reason.message : 'Unexpected build information error.')
      })

    void settingsStore.load()
      .then((savedSettings) => {
        if (!active) return
        const { startWithWindows: legacyStartWithWindows, ...storedSettings } = savedSettings
        const mergedSettings = { ...DEFAULT_SETTINGS, ...storedSettings }
        setAppSettings({
          ...mergedSettings,
          interfaceLanguage: mergedSettings.interfaceLanguage === 'ru' ? 'ru' : 'en',
          microphone: mergedSettings.microphone || 'default',
          asrProvider: mergedSettings.asrProvider === 'qwen3' ? 'qwen3' : 'whisper',
          asrModelDirectory: typeof mergedSettings.asrModelDirectory === 'string'
            ? mergedSettings.asrModelDirectory
            : '',
          llmProvider: mergedSettings.llmProvider === 'llamaCpp' ? 'llamaCpp' : 'ollama',
          llmEndpoint: typeof mergedSettings.llmEndpoint === 'string' && mergedSettings.llmEndpoint
            ? mergedSettings.llmEndpoint
            : DEFAULT_SETTINGS.llmEndpoint,
          llmModel: typeof mergedSettings.llmModel === 'string' ? mergedSettings.llmModel : '',
          modelDirectory: typeof mergedSettings.modelDirectory === 'string' ? mergedSettings.modelDirectory : '',
          modelSearchDirectories: Array.isArray(mergedSettings.modelSearchDirectories)
            ? mergedSettings.modelSearchDirectories.filter((directory): directory is string => typeof directory === 'string')
            : [],
          llmTemperature: Number.isFinite(mergedSettings.llmTemperature)
            ? Math.min(2, Math.max(0, mergedSettings.llmTemperature))
            : DEFAULT_SETTINGS.llmTemperature,
          llmTopP: Number.isFinite(mergedSettings.llmTopP)
            ? Math.min(1, Math.max(0.1, mergedSettings.llmTopP))
            : DEFAULT_SETTINGS.llmTopP,
          llmContextLength: [2048, 4096, 8192, 16384, 32768].includes(mergedSettings.llmContextLength)
            ? mergedSettings.llmContextLength
            : DEFAULT_SETTINGS.llmContextLength,
          activeProjectId: typeof mergedSettings.activeProjectId === 'number' && Number.isSafeInteger(mergedSettings.activeProjectId)
            ? mergedSettings.activeProjectId
            : null,
          recordingMode: mergedSettings.recordingMode === 'Push to talk'
            ? 'Push to talk'
            : 'Always Listening',
          pushToTalkToggle: mergedSettings.pushToTalkToggle === true,
          asrBackend: ['auto', 'cuda', 'cpu'].includes(mergedSettings.asrBackend)
            ? mergedSettings.asrBackend
            : DEFAULT_SETTINGS.asrBackend,
          vadThreshold: Number.isFinite(mergedSettings.vadThreshold)
            ? Math.min(0.9, Math.max(0.1, mergedSettings.vadThreshold))
            : DEFAULT_SETTINGS.vadThreshold,
          vadSilenceDurationMs: Math.min(3000, Math.max(100, mergedSettings.vadSilenceDurationMs)),
          vadPreRollMs: Math.min(1000, Math.max(0, mergedSettings.vadPreRollMs)),
          vadPostRollMs: Math.min(1000, Math.max(0, mergedSettings.vadPostRollMs)),
          startMinimized: typeof mergedSettings.startMinimized === 'boolean'
            ? mergedSettings.startMinimized
            : DEFAULT_SETTINGS.startMinimized,
          startAtLogin: typeof mergedSettings.startAtLogin === 'boolean'
            ? mergedSettings.startAtLogin
            : typeof legacyStartWithWindows === 'boolean'
              ? legacyStartWithWindows
              : DEFAULT_SETTINGS.startAtLogin,
          closeToTray: typeof mergedSettings.closeToTray === 'boolean'
            ? mergedSettings.closeToTray
            : DEFAULT_SETTINGS.closeToTray,
          minimizeToTray: typeof mergedSettings.minimizeToTray === 'boolean'
            ? mergedSettings.minimizeToTray
            : DEFAULT_SETTINGS.minimizeToTray,
          performanceMode: ['Balanced', 'Efficiency', 'Quality'].includes(mergedSettings.performanceMode)
            ? mergedSettings.performanceMode
            : DEFAULT_SETTINGS.performanceMode,
          sequentialModelLoading: typeof mergedSettings.sequentialModelLoading === 'boolean'
            ? mergedSettings.sequentialModelLoading
            : DEFAULT_SETTINGS.sequentialModelLoading,
          simultaneousLoadingAllowed: typeof mergedSettings.simultaneousLoadingAllowed === 'boolean'
            ? mergedSettings.simultaneousLoadingAllowed
            : DEFAULT_SETTINGS.simultaneousLoadingAllowed,
          modelUnloadDelaySeconds: Number.isFinite(mergedSettings.modelUnloadDelaySeconds)
            ? Math.min(60, Math.max(0, mergedSettings.modelUnloadDelaySeconds))
            : DEFAULT_SETTINGS.modelUnloadDelaySeconds,
          maxLlmRamPercent: Number.isFinite(mergedSettings.maxLlmRamPercent)
            ? Math.min(100, Math.max(25, mergedSettings.maxLlmRamPercent))
            : DEFAULT_SETTINGS.maxLlmRamPercent,
        })
        setSettingsLoaded(true)
        setPreferencesStatus('ready')
      })
      .catch((reason: unknown) => {
        if (!active) return
        setPreferencesStatus('error')
        setPreferencesError(reason instanceof Error ? reason.message : 'Unexpected preferences storage error.')
      })

    return () => {
      active = false
    }
  }, [isDesktopApp])

  useEffect(() => {
    if (!isDesktopApp || !settingsLoaded || initialAsrProviderSelected.current) return
    initialAsrProviderSelected.current = true
    void selectAsrProvider(appSettings.asrProvider)
      .then(() => setAsrModelDirectory(appSettings.asrModelDirectory || null))
      .catch((reason: unknown) => {
        setRuntimeError(reason instanceof Error ? reason.message : String(reason))
      })
  }, [
    appSettings.asrModelDirectory,
    appSettings.asrProvider,
    isDesktopApp,
    selectAsrProvider,
    settingsLoaded,
  ])

  useEffect(() => {
    if (!isDesktopApp || !settingsLoaded) return
    const timer = window.setTimeout(() => {
      void settingsStore.save(appSettings)
        .then(() => {
          setPreferencesStatus('ready')
          setPreferencesError(null)
        })
        .catch((reason: unknown) => {
          setPreferencesStatus('error')
          setPreferencesError(reason instanceof Error ? reason.message : 'Unexpected preferences storage error.')
        })
    }, 300)
    return () => window.clearTimeout(timer)
  }, [appSettings, isDesktopApp, settingsLoaded])

  useEffect(() => {
    if (!isDesktopApp || !settingsLoaded) return
    void configureRecordingHotkey(appSettings).catch((reason: unknown) => {
      setRuntimeError(reason instanceof Error ? reason.message : String(reason))
    })
  }, [appSettings, isDesktopApp, settingsLoaded])

  useEffect(() => {
    if (!isDesktopApp || !settingsLoaded) return
    if (appSettings.startMinimized) {
      void getCurrentWindow().hide().catch(() => undefined)
    }
  }, [appSettings.startMinimized, isDesktopApp, settingsLoaded])

  useEffect(() => {
    if (!isDesktopApp || !settingsLoaded) return
    void configureWindowBehavior(appSettings.closeToTray, appSettings.minimizeToTray)
      .catch(() => undefined)
  }, [
    appSettings.closeToTray,
    appSettings.minimizeToTray,
    isDesktopApp,
    settingsLoaded,
  ])

  useEffect(() => {
    if (!isDesktopApp || !settingsLoaded || !appSettings.minimizeToTray) return
    let active = true
    let unlisten: (() => void) | null = null
    const currentWindow = getCurrentWindow()
    void currentWindow.onResized(() => {
      if (!active) return
      void currentWindow.isMinimized()
        .then((minimized) => {
          if (minimized) void currentWindow.hide().catch(() => undefined)
        })
        .catch(() => undefined)
    }).then((stopListening) => {
      if (active) unlisten = stopListening
      else stopListening()
    })
    return () => {
      active = false
      unlisten?.()
    }
  }, [appSettings.minimizeToTray, isDesktopApp, settingsLoaded])

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    const refresh = () => {
      void getModelManagerStatus()
        .then((status) => {
          if (active) setModelManagerStatus(status)
        })
        .catch((reason: unknown) => {
          if (active) setRuntimeError(reason instanceof Error ? reason.message : String(reason))
        })
    }
    refresh()
    const timer = window.setInterval(refresh, 4000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [isDesktopApp])

  useEffect(() => {
    if (!isDesktopApp || !settingsLoaded || !appSettings.llmModel) return
    let active = true
    const refresh = () => {
      void getLlmModelRuntimeStatus(
        appSettings.llmProvider,
        appSettings.llmEndpoint,
        appSettings.llmModel,
      )
        .then((status) => {
          if (active) setLlmModelStatus(status)
        })
        .catch(() => {
          if (active) setLlmModelStatus(null)
        })
    }
    refresh()
    const timer = window.setInterval(refresh, 6000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [
    appSettings.llmEndpoint,
    appSettings.llmModel,
    appSettings.llmProvider,
    isDesktopApp,
    settingsLoaded,
  ])

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    let unlisten: Array<() => void> = []
    void Promise.all([
      listen<LlmProgressPayload>('llm-download-progress', (event) => {
        if (!active) return
        const key = `${event.payload.provider}:${event.payload.model}`
        setLlmDownloadProgress((current) => ({ ...current, [key]: event.payload }))
        const status = event.payload.progress.status
        if (status === 'completed' || status === 'error') {
          window.setTimeout(() => {
            setLlmDownloadProgress((current) => {
              const progress = current[key]
              if (!progress || !['completed', 'error'].includes(String(progress.progress.status))) return current
              const next = { ...current }
              delete next[key]
              return next
            })
          }, 1200)
        }
      }),
      listen<RuntimeInstallProgress>('llm-runtime-install-progress', (event) => {
        if (!active) return
        setRuntimeInstallProgress(event.payload)
        if (['installed', 'launching', 'error'].includes(event.payload.status)) {
          window.setTimeout(() => {
            setRuntimeInstallProgress((current) => (
              current?.provider === event.payload.provider
                && ['installed', 'launching', 'error'].includes(current.status)
                ? null
                : current
            ))
          }, 1500)
        }
      }),
    ])
      .then((stopListening) => {
        if (active) unlisten = stopListening
        else stopListening.forEach((stop) => stop())
      })
      .catch((reason: unknown) => {
        if (active) setRuntimeError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => {
      active = false
      unlisten.forEach((stop) => stop())
    }
  }, [isDesktopApp])

  const startRecording = useCallback(async () => {
    if (activeSessionRef.current !== null || captureStartingRef.current) return
    captureStartingRef.current = true
    captureStartCancelledRef.current = false
    const cancellationController = createCaptureCancellation()
    const cancellation = cancellationController.signal
    captureStartCancellationRef.current = cancellationController.cancel
    setCaptureStarting(true)
    setRuntimeError(null)
    clearTranscripts()
    let sessionId: number | null = null
    let audioStarted = false
    try {
      const initialResult = await Promise.race([
        getAsrStatus().then((status) => ({ status })),
        cancellation.then(() => ({ cancelled: true as const })),
      ])
      if ('cancelled' in initialResult) return
      const initialAsrStatus = initialResult.status
      if (!initialAsrStatus.modelLoaded) {
        if (!appSettings.sequentialModelLoading || !initialAsrStatus.modelDownloaded) {
          throw new Error('Load the selected speech model in Settings before starting capture.')
        }

        let loadRequestError: unknown = null
        if (initialAsrStatus.state !== 'loading') {
          void loadAsrModel(appSettings.asrBackend).catch((reason: unknown) => {
            loadRequestError = reason
          })
        }

        const deadline = Date.now() + 3 * 60 * 1000
        let modelLoaded = false
        while (Date.now() < deadline && !captureStartCancelledRef.current) {
          if (loadRequestError) throw loadRequestError
          const result = await Promise.race([
            getAsrStatus().then((status) => ({ status })),
            cancellation.then(() => ({ cancelled: true as const })),
          ])
          if ('cancelled' in result) return
          const current = result.status
          if (current.modelLoaded) {
            modelLoaded = true
            break
          }
          if (current.state === 'error' || current.error) {
            throw new Error(current.error || current.detail)
          }
          await Promise.race([
            new Promise<void>((resolve) => window.setTimeout(resolve, 350)),
            cancellation,
          ])
        }
        if (captureStartCancelledRef.current) return
        if (!modelLoaded) {
          throw new Error('Speech model loading did not finish within 3 minutes.')
        }
      }
      if (captureStartCancelledRef.current) return

      const title = `Recording ${new Date().toLocaleString(appSettings.interfaceLanguage === 'ru' ? 'ru-RU' : 'en-US')}`
      sessionId = await createRecordingSession(
        title,
        appSettings.recordingMode,
        appSettings.asrProvider,
        appSettings.asrBackend,
        appSettings.activeProjectId,
      )
      activeSessionRef.current = sessionId
      if (captureStartCancelledRef.current) {
        await finishRecordingSession(sessionId, 0)
        activeSessionRef.current = null
        sessionId = null
        return
      }
      await startAudioCapture()
      audioStarted = true
      if (captureStartCancelledRef.current) {
        await stopAudioCapture()
        audioStarted = false
        await finishRecordingSession(sessionId, 0)
        activeSessionRef.current = null
        sessionId = null
        return
      }
      await setModelManagerActive('asr')
      recordingStartedAt.current = Date.now()
      if (captureStartCancelledRef.current) {
        await stopAudioCapture()
        await waitForAsrIdle()
        await flushTranscriptWrites()
        await finishRecordingSession(sessionId, 0)
        activeSessionRef.current = null
        await setModelManagerActive('none')
        recordingStartedAt.current = null
      }
    } catch (reason) {
      if (audioStarted) await stopAudioCapture().catch((stopError: unknown) => {
        console.error('Could not stop audio after capture startup failed.', stopError)
      })
      let transcriptSaveError: string | null = null
      if (sessionId !== null) {
        try {
          await waitForAsrIdle()
          await new Promise<void>((resolve) => window.setTimeout(resolve, 100))
          await flushTranscriptWrites()
        } catch (saveError) {
          transcriptSaveError = saveError instanceof Error ? saveError.message : String(saveError)
        }
        activeSessionRef.current = null
        await finishRecordingSession(sessionId, 0).catch((finishError: unknown) => {
          console.error('Could not close the failed recording session.', finishError)
        })
      }
      await setModelManagerActive('none').catch((managerError: unknown) => {
        console.error('Could not reset the model manager after capture startup failed.', managerError)
      })
      const message = reason instanceof Error ? reason.message : String(reason)
      setRuntimeError(transcriptSaveError
        ? `${message} Transcript save also failed: ${transcriptSaveError}`
        : message)
      throw reason
    } finally {
      captureStartingRef.current = false
      captureStartCancelledRef.current = false
      captureStartCancellationRef.current = null
      setCaptureStarting(false)
    }
  }, [
    appSettings,
    clearTranscripts,
    flushTranscriptWrites,
    loadAsrModel,
    startAudioCapture,
    stopAudioCapture,
  ])

  const stopRecording = useCallback(async () => {
    if (captureStartingRef.current) {
      cancelCapturePreparation()
      return
    }
    await stopAudioCapture()
    const sessionId = activeSessionRef.current
    let transcriptionError: unknown = null
    if (sessionId !== null) {
      const durationSeconds = recordingStartedAt.current
        ? Math.max(1, Math.round((Date.now() - recordingStartedAt.current) / 1000))
        : 0
      try {
        await waitForAsrIdle()
        await new Promise<void>((resolve) => window.setTimeout(resolve, 100))
        await flushTranscriptWrites()
      } catch (reason) {
        transcriptionError = reason
        setRuntimeError(reason instanceof Error ? reason.message : String(reason))
      }
      await finishRecordingSession(sessionId, durationSeconds)
      activeSessionRef.current = null
      recordingStartedAt.current = null
    }
    await setModelManagerActive('none')
    if (appSettings.sequentialModelLoading) {
      window.setTimeout(() => {
        if (asrStatusRef.current.modelLoaded) {
          void unloadAsrModel().catch(() => undefined)
        }
      }, appSettings.modelUnloadDelaySeconds * 1000)
    }
    if (transcriptionError) throw transcriptionError
  }, [appSettings, cancelCapturePreparation, flushTranscriptWrites, stopAudioCapture, unloadAsrModel])

  useEffect(() => {
    void emit('capture-starting', captureStarting).catch((reason: unknown) => {
      setRuntimeError(reason instanceof Error ? reason.message : String(reason))
    })
  }, [captureStarting])

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    let unlisten: Array<() => void> = []
    void Promise.all([
      listen('capture-overlay-toggle', () => {
        if (captureStartingRef.current) {
          cancelCapturePreparation()
          return
        }
        const recording = activeSessionRef.current !== null || audio.status.state === 'capturing'
        const action = recording ? stopRecording : startRecording
        void action().catch((reason: unknown) => {
          const message = reason instanceof Error ? reason.message : String(reason)
          setRuntimeError(message)
          void emit('capture-control-error', message).catch((emitError: unknown) => {
            console.error('Could not send the capture error to the overlay.', emitError)
          })
        })
      }),
      listen('capture-overlay-state-request', () => {
        void getAudioStatus()
          .then((audioStatus) => emitTo('capture-overlay', 'capture-overlay-state', {
            audioStatus,
            captureStarting: captureStartingRef.current,
          }))
          .catch((reason: unknown) => {
            const message = reason instanceof Error ? reason.message : String(reason)
            void emitTo('capture-overlay', 'capture-control-error', message).catch((emitError: unknown) => {
              console.error('Could not send the overlay status error.', emitError)
            })
          })
      }),
    ]).then((stops) => {
      if (active) unlisten = stops
      else stops.forEach((stop) => stop())
    }).catch((reason: unknown) => {
      if (active) setRuntimeError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => {
      active = false
      unlisten.forEach((stop) => stop())
    }
  }, [audio.status.state, cancelCapturePreparation, isDesktopApp, startRecording, stopRecording])

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    let unlisten: (() => void) | undefined
    void listen<'start' | 'stop' | 'toggle'>('capture-hotkey-action', (event) => {
      if (event.payload === 'toggle') {
        if (captureStartingRef.current) {
          cancelCapturePreparation()
          return
        }
        const recording = activeSessionRef.current !== null || audio.status.state === 'capturing'
        const action = recording ? stopRecording : startRecording
        void action().catch((reason: unknown) => {
          if (active) setRuntimeError(reason instanceof Error ? reason.message : String(reason))
        })
      } else if (event.payload === 'start') {
        void startRecording().catch((reason: unknown) => {
          if (active) setRuntimeError(reason instanceof Error ? reason.message : String(reason))
        })
      } else if (captureStartingRef.current) {
        cancelCapturePreparation()
      } else {
        void stopRecording().catch((reason: unknown) => {
          if (active) setRuntimeError(reason instanceof Error ? reason.message : String(reason))
        })
      }
    }).then((stop) => {
      if (active) unlisten = stop
      else stop()
    }).catch((reason: unknown) => {
      if (active) setRuntimeError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => {
      active = false
      unlisten?.()
    }
  }, [audio.status.state, cancelCapturePreparation, isDesktopApp, startRecording, stopRecording])

  const showCaptureOverlay = useCallback(async () => {
    setRuntimeError(null)
    try {
      await toggleCaptureOverlay()
    } catch (reason) {
      setRuntimeError(reason instanceof Error ? reason.message : String(reason))
    }
  }, [])

  return (
    <InterfaceLanguageProvider language={appSettings.interfaceLanguage}>
      <main
        className={`app-shell${elementPicker.active ? ' element-picker-active' : ''}`}
        data-debug-name="Layout / Application shell"
        lang={appSettings.interfaceLanguage}
        onPointerMove={elementPicker.active ? elementPicker.onPointerMove : undefined}
        onPointerLeave={elementPicker.active ? elementPicker.onPointerLeave : undefined}
        onClickCapture={elementPicker.active ? elementPicker.onClickCapture : undefined}
      >
        <Sidebar
          page={page}
          onNavigate={setPage}
          asrStatus={asr.status}
          llmProvider={appSettings.llmProvider}
          llmModel={appSettings.llmModel}
          llmModelStatus={llmModelStatus}
          modelManagerStatus={modelManagerStatus}
        />
        {elementPicker.hovered ? (
          <div
            className="element-picker-highlight"
            data-picker-control
            aria-hidden="true"
            style={{
              top: elementPicker.hovered.bounds.top,
              left: elementPicker.hovered.bounds.left,
              width: elementPicker.hovered.bounds.width,
              height: elementPicker.hovered.bounds.height,
            }}
          >
            <span>{elementPicker.hovered.label}</span>
          </div>
        ) : null}
        <div className="workspace-shell" data-debug-name="Layout / Workspace and status bar">
          <section className="workspace" data-debug-name="Layout / Scrollable content">
            {page === 'home' ? (
              <HomePage
                databaseStatus={databaseStatus}
                databaseError={databaseError}
                runtimeError={runtimeError}
                asrStatus={asr.status}
                asrStatusState={asr.statusState}
                modelManagerStatus={modelManagerStatus}
                llmModel={appSettings.llmModel}
                llmModelStatus={llmModelStatus}
                transcripts={asr.transcripts}
                asrError={asr.error}
                isDesktopApp={isDesktopApp}
                audioStatus={audio.status}
                audioMeter={audio.meter}
                audioError={audio.error}
                audioDeviceStatus={audio.deviceStatus}
                audioDevices={audio.devices}
                microphone={appSettings.microphone}
                recordingMode={appSettings.recordingMode}
                asrProvider={appSettings.asrProvider}
                onRecordingModeChange={(recordingMode) => updateSettings({ recordingMode })}
                activeProjectId={appSettings.activeProjectId}
                onActiveProjectChange={(activeProjectId) => updateSettings({ activeProjectId })}
                onOpenThoughts={() => setPage('thoughts')}
                onAsrProviderChange={(provider) => {
                  void asr.selectProvider(provider)
                    .then(() => updateSettings({ asrProvider: provider }))
                    .catch(() => undefined)
                }}
                onStartCapture={startRecording}
                onStopCapture={stopRecording}
                onCancelCapturePreparation={stopRecording}
                captureStarting={captureStarting}
                onOpenCaptureOverlay={showCaptureOverlay}
              />
            ) : null}
            {page === 'sessions' ? <SessionsPage /> : null}
            {page === 'thoughts' ? (
              <ThoughtsPage
                activeProjectId={appSettings.activeProjectId}
                settings={appSettings}
                settingsLoaded={settingsLoaded}
                isDesktopApp={isDesktopApp}
                onStartVoiceAnswer={startRecording}
                onStopVoiceAnswer={async () => {
                  await stopRecording()
                  return finalTranscript()
                }}
              />
            ) : null}
            {page === 'projects' ? (
              <ProjectsPage
                activeProjectId={appSettings.activeProjectId}
                onActiveProjectChange={(activeProjectId) => updateSettings({ activeProjectId })}
                isDesktopApp={isDesktopApp}
                settings={appSettings}
              />
            ) : null}
            {page === 'settings' ? (
              <SettingsPage
                preferencesStatus={preferencesStatus}
                preferencesError={preferencesError}
                runtimeError={runtimeError}
                buildInfoStatus={buildInfoStatus}
                buildInfo={buildInfo}
                buildInfoError={buildInfoError}
                updateStatus={updateStatus}
                updateVersion={updateVersion}
                updateProgress={updateProgress}
                updateError={updateError}
                onCheckForUpdates={checkForUpdates}
                onInstallUpdate={installAvailableUpdate}
                asrStatus={asr.status}
                asrStatusState={asr.statusState}
                asrCapabilities={asr.capabilities}
                asrError={asr.error}
                isDesktopApp={isDesktopApp}
                settings={appSettings}
                onSettingsChange={updateSettings}
                audioDevices={audio.devices}
                audioDeviceStatus={audio.deviceStatus}
                audioStatus={audio.status}
                audioError={audio.error}
                onRefreshAudioDevices={audio.refreshDevices}
                onDownloadAsrModel={asr.download}
                onLoadAsrModel={asr.load}
                onUnloadAsrModel={asr.unload}
                onCancelAsrModelDownload={asr.cancelDownload}
                onSelectAsrProvider={(provider) => {
                  void asr.selectProvider(provider)
                    .then(() => updateSettings({ asrProvider: provider }))
                    .catch(() => undefined)
                }}
                gpuMemoryTotalBytes={resourceMetrics?.gpuMemoryTotalBytes ?? null}
              />
            ) : null}
          </section>
          <ResourceStatusBar
            metrics={resourceMetrics}
            isDesktopApp={isDesktopApp}
            elementPicker={elementPicker}
            asrStatus={asr.status}
            onCancelAsrDownload={asr.cancelDownload}
            llmDownloadProgress={llmDownloadProgress}
            runtimeInstallProgress={runtimeInstallProgress}
          />
        </div>
      </main>
    </InterfaceLanguageProvider>
  )
}

function App() {
  useEffect(() => {
    const preventContextMenu = (event: MouseEvent) => event.preventDefault()
    window.addEventListener('contextmenu', preventContextMenu)
    return () => window.removeEventListener('contextmenu', preventContextMenu)
  }, [])
  if (
    new URLSearchParams(window.location.search).has('capture-overlay')
    || (isTauri() && getCurrentWindow().label === 'capture-overlay')
  ) {
    return <CaptureOverlay />
  }
  return <MainApp />
}

export default App
