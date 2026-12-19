import { useCallback, useEffect, useMemo, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import {
  chooseModelDirectory,
  deleteLlmModel,
  discoverLlmModels,
  downloadGgufModel,
  getLlmModelDetails,
  getModelStorageStatus,
  getLlmRuntimeStatus,
  installLlmRuntime,
  startLlmRuntime,
  getModelManagerStatus,
  loadLlmModel,
  pullLlmModel,
  unloadLlmModel,
  type LlmProgressPayload,
  type RuntimeInstallStatus,
  type RuntimeInstallProgress,
} from '../commands/llm'
import { getModelDisplayName, MODEL_CATALOG } from '../data/modelCatalog'
import type {
  AppSettings,
  LlmDownloadProgress,
  LlmModel,
  LlmProviderKind,
  ModelManagerStatus,
  ModelStorageStatus,
} from '../types'
import { useTranslate } from '../i18n'

interface LlmSettingsSectionProps {
  isDesktopApp: boolean
  settings: AppSettings
  onSettingsChange: (updates: Partial<AppSettings>) => void
  gpuMemoryTotalBytes: number | null
}

function bytesLabel(bytes: number): string {
  if (bytes >= 1_073_741_824) return `${(bytes / 1_073_741_824).toFixed(1)} GB`
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(0)} MB`
  return `${bytes} B`
}

function capacityBytesLabel(bytes: number): string {
  return `${Math.round(bytes / 1_073_741_824)} GB`
}

function catalogMemoryLabel(gibibytes: number): string {
  return `${(gibibytes * 1.073741824).toFixed(1)} GB`
}

function modelStorageType(model: LlmModel): string {
  if (model.source === 'ollama') return 'Ollama'
  if (model.source === 'gguf') return 'GGUF file'
  return `llama.cpp · ${model.source}`
}

export function LlmSettingsSection({
  isDesktopApp,
  settings,
  onSettingsChange,
  gpuMemoryTotalBytes,
}: LlmSettingsSectionProps) {
  const t = useTranslate()
  const [discovery, setDiscovery] = useState<{
    runtimeAvailable: boolean
    runtimeDetail: string
    models: LlmModel[]
    scanErrors: string[]
  } | null>(null)
  const [storage, setStorage] = useState<ModelStorageStatus | null>(null)
  const [busyModel, setBusyModel] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [modelDetails, setModelDetails] = useState<{ id: string; value: unknown } | null>(null)
  const [downloadProgresses, setDownloadProgresses] = useState<Record<string, LlmDownloadProgress>>({})
  const [downloadingModels, setDownloadingModels] = useState<Set<string>>(() => new Set())
  const [runtimeStatuses, setRuntimeStatuses] = useState<Record<LlmProviderKind, RuntimeInstallStatus | null>>({
    ollama: null,
    llamaCpp: null,
  })
  const [runtimeInstallProgress, setRuntimeInstallProgress] = useState<RuntimeInstallProgress | null>(null)
  const [installingRuntime, setInstallingRuntime] = useState<LlmProviderKind | null>(null)
  const [modelManagerStatus, setModelManagerStatus] = useState<ModelManagerStatus | null>(null)
  const [newSearchDirectory, setNewSearchDirectory] = useState('')
  const [showCatalog, setShowCatalog] = useState(false)

  const searchDirectories = useMemo(
    () => [...new Set([settings.modelDirectory, ...settings.modelSearchDirectories].filter(Boolean))],
    [settings.modelDirectory, settings.modelSearchDirectories],
  )

  const refreshModels = useCallback(async () => {
    if (!isDesktopApp) return
    setError(null)
    setRefreshing(true)
    try {
      const result = await discoverLlmModels(
        settings.llmProvider,
        settings.llmEndpoint,
        searchDirectories,
      )
      setDiscovery(result)
    } catch (reason) {
      setDiscovery(null)
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setRefreshing(false)
    }
  }, [isDesktopApp, searchDirectories, settings.llmEndpoint, settings.llmProvider])

  const refreshRuntimeStatuses = useCallback(async () => {
    if (!isDesktopApp) return
    setError(null)
    try {
      const [ollama, llamaCpp] = await Promise.all([
        getLlmRuntimeStatus('ollama', 'http://127.0.0.1:11434'),
        getLlmRuntimeStatus('llamaCpp', 'http://127.0.0.1:8080'),
      ])
      setRuntimeStatuses({ ollama, llamaCpp })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }, [isDesktopApp])

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    void Promise.all([
      getLlmRuntimeStatus('ollama', 'http://127.0.0.1:11434'),
      getLlmRuntimeStatus('llamaCpp', 'http://127.0.0.1:8080'),
    ]).then(([ollama, llamaCpp]) => {
      if (active) setRuntimeStatuses({ ollama, llamaCpp })
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => {
      active = false
    }
  }, [isDesktopApp, refreshRuntimeStatuses])

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    const refresh = () => {
      void getModelManagerStatus()
        .then((status) => {
          if (active) setModelManagerStatus(status)
        })
        .catch(() => undefined)
    }
    refresh()
    const timer = window.setInterval(refresh, 3000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [isDesktopApp])

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    let unlisten: (() => void) | undefined
    void listen<RuntimeInstallProgress>('llm-runtime-install-progress', (event) => {
      if (active) setRuntimeInstallProgress(event.payload)
    }).then((stopListening) => {
      if (active) unlisten = stopListening
      else stopListening()
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => {
      active = false
      unlisten?.()
    }
  }, [isDesktopApp])

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    void discoverLlmModels(settings.llmProvider, settings.llmEndpoint, searchDirectories)
      .then((result) => {
        if (active) setDiscovery(result)
      })
      .catch((reason: unknown) => {
        if (!active) return
        setDiscovery(null)
        setError(reason instanceof Error ? reason.message : String(reason))
      })
      .finally(() => {
        if (active) setRefreshing(false)
      })
    return () => {
      active = false
    }
  }, [isDesktopApp, searchDirectories, settings.llmEndpoint, settings.llmProvider])

  useEffect(() => {
    if (!isDesktopApp || !settings.modelDirectory) return
    let active = true
    void getModelStorageStatus(settings.modelDirectory)
      .then((status) => {
        if (active) setStorage(status)
      })
      .catch((reason: unknown) => {
        if (active) {
          setStorage(null)
          setError(reason instanceof Error ? reason.message : String(reason))
        }
      })
    return () => {
      active = false
    }
  }, [isDesktopApp, settings.modelDirectory])

  useEffect(() => {
    if (!showCatalog) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShowCatalog(false)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => window.removeEventListener('keydown', closeOnEscape)
  }, [showCatalog])

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    let unlisten: (() => void) | undefined
    void listen<LlmProgressPayload>('llm-download-progress', (event) => {
      const key = `${event.payload.provider}:${event.payload.model}`
      setDownloadProgresses((current) => ({ ...current, [key]: event.payload }))
      if (['completed', 'error'].includes(String(event.payload.progress.status))) {
        window.setTimeout(() => {
          setDownloadProgresses((current) => {
            const progress = current[key]
            if (!progress || !['completed', 'error'].includes(String(progress.progress.status))) return current
            const next = { ...current }
            delete next[key]
            return next
          })
        }, 1500)
      }
    }).then((stopListening) => {
      if (active) unlisten = stopListening
      else stopListening()
    }).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : String(reason))
    })
    return () => {
      active = false
      unlisten?.()
    }
  }, [isDesktopApp, settings.llmProvider])

  const runModelOperation = useCallback(async (
    model: LlmModel,
    operation: 'load' | 'unload' | 'delete',
  ) => {
    setBusyModel(model.id)
    setError(null)
    try {
      if (operation === 'delete') {
        if (!window.confirm(t('Delete this model using its external runtime?'))) return
        await deleteLlmModel(settings.llmProvider, settings.llmEndpoint, model.id)
        if (settings.llmModel === model.id) onSettingsChange({ llmModel: '' })
      } else if (operation === 'load') {
        await loadLlmModel(settings.llmProvider, settings.llmEndpoint, model.id)
        onSettingsChange({ llmModel: model.id })
      } else {
        await unloadLlmModel(settings.llmProvider, settings.llmEndpoint, model.id)
      }
      await refreshModels()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusyModel(null)
    }
  }, [
    onSettingsChange,
    refreshModels,
    settings.llmEndpoint,
    settings.llmModel,
    settings.llmProvider,
    t,
  ])

  const pullOllamaModel = useCallback(async (model: string) => {
    const key = `ollama:${model}`
    setDownloadingModels((current) => new Set(current).add(key))
    setError(null)
    try {
      await pullLlmModel('ollama', settings.llmEndpoint, model)
      await refreshModels()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setDownloadingModels((current) => {
        const next = new Set(current)
        next.delete(key)
        return next
      })
    }
  }, [refreshModels, settings.llmEndpoint])

  const downloadGguf = useCallback(async (modelId: string) => {
    if (!settings.modelDirectory) {
      setError(t('Choose a GGUF library directory before downloading.'))
      return
    }
    const key = `llamaCpp:${modelId}`
    setDownloadingModels((current) => new Set(current).add(key))
    setError(null)
    try {
      await downloadGgufModel(modelId, settings.modelDirectory)
      await refreshModels()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setDownloadingModels((current) => {
        const next = new Set(current)
        next.delete(key)
        return next
      })
    }
  }, [refreshModels, settings.modelDirectory, t])

  const showModelDetails = useCallback(async (model: LlmModel) => {
    setError(null)
    try {
      const value = await getLlmModelDetails(settings.llmProvider, settings.llmEndpoint, model.id)
      setModelDetails({ id: model.id, value })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }, [settings.llmEndpoint, settings.llmProvider])

  const chooseDirectory = useCallback(async (target: 'library' | 'search') => {
    setError(null)
    try {
      const directory = await chooseModelDirectory()
      if (!directory) return
      if (target === 'library') {
        onSettingsChange({ modelDirectory: directory })
      } else {
        onSettingsChange({
          modelSearchDirectories: [...new Set([...settings.modelSearchDirectories, directory])],
        })
      }
      setNewSearchDirectory('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    }
  }, [onSettingsChange, settings.modelSearchDirectories])

  const addSearchDirectory = useCallback(() => {
    const directory = newSearchDirectory.trim()
    if (!directory) return
    onSettingsChange({
      modelSearchDirectories: [...new Set([...settings.modelSearchDirectories, directory])],
    })
    setNewSearchDirectory('')
  }, [newSearchDirectory, onSettingsChange, settings.modelSearchDirectories])

  const installRuntime = useCallback(async (provider: LlmProviderKind) => {
    setInstallingRuntime(provider)
    setRuntimeInstallProgress(null)
    setError(null)
    try {
      const status = await installLlmRuntime(provider)
      setRuntimeStatuses((current) => ({ ...current, [provider]: status }))
      await refreshRuntimeStatuses()
      await refreshModels()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setInstallingRuntime(null)
    }
  }, [refreshModels, refreshRuntimeStatuses])

  const startRuntime = useCallback(async (provider: LlmProviderKind) => {
    setInstallingRuntime(provider)
    setError(null)
    try {
      const status = await startLlmRuntime(provider, settings.llmEndpoint, searchDirectories)
      setRuntimeStatuses((current) => ({ ...current, [provider]: status }))
      await refreshModels()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setInstallingRuntime(null)
    }
  }, [refreshModels, searchDirectories, settings.llmEndpoint])

  const models = discovery?.models ?? []
  const selectedModelPresent = models.some((model) => model.id === settings.llmModel)
  return (
    <section className="settings-section llm-settings" data-debug-name="Page / Settings / LLM providers">
      <header className="settings-section-heading">
        <h2>{t('Language models')}</h2>
        <p>{t('Connect local runtimes, inspect installed models, and choose a memory-aware recommendation.')}</p>
      </header>

      {error ? <p className="inline-error" role="alert">{t(error)}</p> : null}
      {!isDesktopApp ? (
        <p className="llm-runtime-message">{t('Run Murmur as a desktop app to connect local model runtimes.')}</p>
      ) : (
        <>
          <div className="llm-provider-controls">
            <label>
              <span>{t('Provider')}</span>
              <select
                aria-label={t('LLM provider')}
                value={settings.llmProvider}
                onChange={(event) => {
                  const provider: LlmProviderKind = event.currentTarget.value === 'llamaCpp'
                    ? 'llamaCpp'
                    : 'ollama'
                  onSettingsChange({
                    llmProvider: provider,
                    llmEndpoint: settings.llmEndpoint === (
                      settings.llmProvider === 'ollama'
                        ? 'http://127.0.0.1:11434'
                        : 'http://127.0.0.1:8080'
                    )
                      ? provider === 'ollama'
                        ? 'http://127.0.0.1:11434'
                        : 'http://127.0.0.1:8080'
                      : settings.llmEndpoint,
                    llmModel: '',
                  })
                  setDiscovery(null)
                }}
              >
                <option value="ollama">Ollama</option>
                <option value="llamaCpp">llama.cpp server</option>
              </select>
            </label>
            <label className="llm-endpoint-field">
              <span>{t('Local runtime address')}</span>
              <input
                aria-label={t('Local runtime address')}
                value={settings.llmEndpoint}
                spellCheck={false}
                onChange={(event) => onSettingsChange({ llmEndpoint: event.currentTarget.value })}
              />
            </label>
            <button
              className="refresh-devices-button"
              type="button"
              disabled={refreshing}
              onClick={() => { void refreshModels() }}
            >
              {t(refreshing ? 'Scanning…' : 'Refresh models')}
            </button>
          </div>

          <header className="settings-section-heading settings-subsection-heading">
            <h2>{t('Install local runtimes')}</h2>
            <p>{t('Install Ollama or llama.cpp directly through Murmur. Downloads use official providers and stay on this device.')}</p>
          </header>
          <div className="llm-runtime-install-grid">
            {(['ollama', 'llamaCpp'] as LlmProviderKind[]).map((provider) => {
              const status = runtimeStatuses[provider]
              const providerName = provider === 'ollama' ? 'Ollama' : 'llama.cpp'
              const isInstalling = installingRuntime === provider
              const progress = runtimeInstallProgress?.provider === provider ? runtimeInstallProgress : null
              const progressPercent = progress?.total
                ? Math.min(100, Math.round(progress.completed / progress.total * 100))
                : null
              return (
                <article className="llm-runtime-install-card" key={provider}>
                  <div className="llm-runtime-install-heading">
                    <div>
                      <span className={`llm-status-dot${status?.running ? ' is-ready' : status?.installed ? ' is-warning' : ''}`} />
                      <strong>{providerName}</strong>
                    </div>
                    <span className={status?.running ? 'llm-runtime-installed is-running' : status?.installed ? 'llm-runtime-installed' : 'llm-runtime-installed is-missing'}>
                      {t(status?.running ? 'Running' : status?.installed ? 'Installed' : 'Not installed')}
                    </span>
                  </div>
                  <p>{t(status?.detail ?? 'Checking local runtime')}</p>
                  {progress ? (
                    <div className="llm-progress llm-runtime-progress">
                      <span>{t(
                        progress.status === 'verifying'
                          ? 'Verifying download'
                          : progress.status === 'launching'
                            ? 'Launching official installer'
                            : progress.status === 'error'
                              ? 'Installation failed'
                              : progress.status === 'installed'
                                ? 'Runtime installed'
                                : 'Downloading runtime',
                      )}{progressPercent === null ? '' : ` · ${progressPercent}%`}</span>
                      {progress.status !== 'launching' && progress.status !== 'installed' && progress.status !== 'error' ? (
                        <progress
                          max={progress.total ?? 100}
                          value={progress.completed}
                          aria-label={t('Runtime installation progress')}
                        />
                      ) : null}
                    </div>
                  ) : null}
                  <div className="llm-runtime-install-actions">
                    {provider === 'llamaCpp' && status?.installed && !status.running ? (
                      <button
                        type="button"
                        className="retry-button"
                        disabled={isInstalling || installingRuntime !== null || searchDirectories.length === 0}
                        onClick={() => { void startRuntime(provider) }}
                      >
                        {t(isInstalling ? 'Starting…' : 'Start server')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="retry-button"
                      disabled={isInstalling || installingRuntime !== null}
                      onClick={() => { void installRuntime(provider) }}
                    >
                      {t(isInstalling ? 'Installing…' : status?.installed ? 'Reinstall / repair' : 'Install')}
                    </button>
                    <button
                      type="button"
                      className="refresh-devices-button"
                      disabled={isInstalling}
                      onClick={() => { void refreshRuntimeStatuses() }}
                    >
                      {t('Check status')}
                    </button>
                  </div>
                  {provider === 'llamaCpp' && status?.installed && !status.running && searchDirectories.length === 0 ? (
                    <small className="llm-runtime-start-hint">
                      {t('Choose a folder containing GGUF models to start llama.cpp.')}
                    </small>
                  ) : null}
                </article>
              )
            })}
          </div>

          {modelManagerStatus ? (
            <div className="llm-model-manager-status" role="status">
              <div>
                <span>{t('Active model')}</span>
                <strong>{t(modelManagerStatus.activeModel === 'none'
                  ? 'No active model'
                  : modelManagerStatus.activeModel === 'asr'
                    ? 'ASR active'
                    : 'LLM active')}</strong>
              </div>
              <div><span>{t('Operation queue')}</span><strong>{modelManagerStatus.queueLength}</strong></div>
              <div><span>{t('Available RAM')}</span><strong>{bytesLabel(modelManagerStatus.ramAvailableBytes)} / {capacityBytesLabel(modelManagerStatus.ramTotalBytes)}</strong></div>
              <div><span>{t('GPU memory')}</span><strong>{gpuMemoryTotalBytes ? bytesLabel(gpuMemoryTotalBytes) : t('Unavailable')}</strong></div>
              <small>{t(modelManagerStatus.detail)}</small>
            </div>
          ) : null}

          <div className={`llm-runtime-message ${discovery?.runtimeAvailable ? 'is-ready' : 'is-warning'}`} role="status">
            <span className="llm-status-dot" aria-hidden="true" />
            <span>
              {discovery?.runtimeAvailable
                ? t(discovery.runtimeDetail)
                : discovery
                  ? t(settings.llmProvider === 'llamaCpp'
                    ? 'llama.cpp is not responding. Start the installed server to list and load GGUF models.'
                    : 'The selected local model provider is not responding. Start it and refresh the model list.')
                  : t('Checking local runtime')}
            </span>
          </div>
          {discovery && !discovery.runtimeAvailable ? (
            <details className="llm-runtime-diagnostics">
              <summary>{t('Connection details')}</summary>
              <code>{discovery.runtimeDetail}</code>
              {settings.llmProvider === 'llamaCpp' ? (
                <small>{t('Ollama-managed models are only listed with Ollama selected; llama.cpp uses GGUF models.')}</small>
              ) : null}
            </details>
          ) : null}
          {discovery?.scanErrors.map((scanError) => (
            <p className="inline-error" role="alert" key={scanError}>{t(scanError)}</p>
          ))}

          <div className="settings-controls llm-selection">
            <div className="settings-control-row">
              <div className="settings-control-copy">
                <strong>{t('Active model')}</strong>
                <small>{t('Choose a model supported by this runtime. Model formats are not interchangeable.')}</small>
              </div>
              <div className="settings-control-input">
                <select
                  aria-label={t('Active language model')}
                  value={settings.llmModel}
                  onChange={(event) => onSettingsChange({ llmModel: event.currentTarget.value })}
                >
                  <option value="">{t('No model selected')}</option>
                  {!selectedModelPresent && settings.llmModel ? (
                    <option value={settings.llmModel}>{getModelDisplayName(settings.llmModel)} · {t('not found')}</option>
                  ) : null}
                  {models.filter((model) => model.compatible).map((model) => (
                    <option value={model.id} key={`${model.provider}:${model.id}`}>{getModelDisplayName(model.id)}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <section className="model-catalog-launcher">
            <div>
              <h2>{t('Recommended models')}</h2>
              <p>{t('Memory estimates include weights, KV cache at the suggested context, and inference-engine overhead.')}</p>
            </div>
            <button type="button" className="retry-button" onClick={() => setShowCatalog(true)}>
              {t('Open model downloads')}
            </button>
          </section>
          {showCatalog ? (
            <div
              className="model-catalog-backdrop"
              onMouseDown={(event) => {
                if (event.currentTarget === event.target) setShowCatalog(false)
              }}
            >
              <section
                className="model-catalog-dialog"
                role="dialog"
                aria-modal="true"
                aria-labelledby="model-catalog-title"
              >
                <header>
                  <div>
                    <h2 id="model-catalog-title">{t('Recommended models')}</h2>
                    <p>{t('Memory estimates include weights, KV cache at the suggested context, and inference-engine overhead.')}</p>
                  </div>
                  <button
                    type="button"
                    className="refresh-devices-button"
                    aria-label={t('Close')}
                    onClick={() => setShowCatalog(false)}
                  >
                    {t('Close')}
                  </button>
                </header>
                <div className="llm-catalog-grid">
                  {MODEL_CATALOG.map((model) => {
                    const isOllamaInstalled = models.some((item) => item.source === 'ollama' && item.id === model.ollamaModel)
                    const isGgufInstalled = models.some((item) =>
                      item.source === 'gguf' && item.name.toLowerCase().includes(model.ggufFilenameToken),
                    )
                    const ollamaKey = `ollama:${model.ollamaModel}`
                    const ggufKey = `llamaCpp:${model.id}`
                    const isOllamaBusy = busyModel === model.ollamaModel || downloadingModels.has(ollamaKey)
                    const isGgufBusy = busyModel === model.id || downloadingModels.has(ggufKey)
                    const progressEntries = [
                      { key: ollamaKey, progress: downloadProgresses[ollamaKey] },
                      { key: ggufKey, progress: downloadProgresses[ggufKey] },
                    ].filter((entry) => entry.progress)
                    return (
                      <article className="llm-catalog-card" key={model.id}>
                        <div className="llm-catalog-topline">
                          <span className="llm-catalog-tier">{t(model.vramTier)}</span>
                          <span className={`model-install-state${isOllamaInstalled || isGgufInstalled ? ' is-installed' : ''}`}>
                            {t(isOllamaInstalled || isGgufInstalled ? 'Installed' : 'Not installed')}
                          </span>
                          <span className="llm-catalog-memory">~{catalogMemoryLabel(model.estimatedMemoryGiB)}</span>
                        </div>
                        <h3>{t(model.name)}</h3>
                        <p>{t(model.purpose)}</p>
                        <dl>
                          <div><dt>{t('Parameters')}</dt><dd>{model.parameters}</dd></div>
                          <div><dt>{t('Quantization')}</dt><dd>{model.quantization}</dd></div>
                          <div><dt>{t('Weights')}</dt><dd>{bytesLabel(model.weightBytes)}</dd></div>
                          <div><dt>{t('Suggested context')}</dt><dd>{model.recommendedContext.toLocaleString()}</dd></div>
                          <div><dt>{t('KV cache')}</dt><dd>~{catalogMemoryLabel(model.kvCacheGiB)}</dd></div>
                          <div><dt>{t('Runtime overhead')}</dt><dd>~{catalogMemoryLabel(model.runtimeGiB)}</dd></div>
                        </dl>
                        <div className="llm-catalog-actions">
                          {isOllamaInstalled ? (
                            <span className="llm-installed-label">{t('Installed')}</span>
                          ) : (
                            <button
                              type="button"
                              className="refresh-devices-button"
                              disabled={!runtimeStatuses.ollama?.running || isOllamaBusy}
                              onClick={() => { void pullOllamaModel(model.ollamaModel) }}
                            >
                              {t(isOllamaBusy ? 'Downloading…' : 'Pull with Ollama')}
                            </button>
                          )}
                          <button
                            type="button"
                            className="refresh-devices-button"
                            disabled={isGgufBusy || !settings.modelDirectory || isGgufInstalled}
                            onClick={() => { void downloadGguf(model.id) }}
                          >
                            {t(isGgufInstalled ? 'GGUF downloaded' : isGgufBusy ? 'Downloading…' : 'Download from Hugging Face')}
                          </button>
                        </div>
                        {progressEntries.map(({ key, progress: item }) => {
                          const progress = item?.progress
                          const total = typeof progress?.total === 'number' ? progress.total : null
                          const completed = typeof progress?.completed === 'number' ? progress.completed : null
                          const percent = total && completed !== null
                            ? Math.min(100, Math.round(completed / total * 100))
                            : null
                          return (
                            <div className="llm-progress" key={key}>
                              <span>{t(progress?.status ?? 'Downloading…')}{percent === null ? '' : ` · ${percent}%`}</span>
                              <progress
                                max={total ?? 100}
                                value={completed ?? 0}
                                aria-label={t('Model download progress')}
                              />
                            </div>
                          )
                        })}
                      </article>
                    )
                  })}
                </div>
                {!settings.modelDirectory ? (
                  <div className="model-catalog-hint-row">
                    <p className="model-catalog-hint">{t('Choose a GGUF library directory before downloading.')}</p>
                    <button
                      type="button"
                      className="refresh-devices-button"
                      onClick={() => { void chooseDirectory('library') }}
                    >
                      {t('Choose folder')}
                    </button>
                  </div>
                ) : null}
              </section>
            </div>
          ) : null}

          <header className="settings-section-heading settings-subsection-heading">
            <h2>{t('Local model library')}</h2>
            <p>{t('Choose where Murmur downloads GGUF files and add other folders to scan.')}</p>
          </header>
          <div className="settings-controls">
            <div className="settings-control-row">
              <div className="settings-control-copy">
                <strong>{t('GGUF download directory')}</strong>
                <small>{t('Murmur checks available space and verifies each download before saving.')}</small>
              </div>
              <div className="settings-control-input llm-path-control">
                <code className="settings-model-path">{settings.modelDirectory || t('No directory selected')}</code>
                <button
                  className="refresh-devices-button"
                  type="button"
                  onClick={() => { void chooseDirectory('library') }}
                >
                  {t('Choose folder')}
                </button>
                {storage?.directory === settings.modelDirectory ? (
                  <small>
                    {t(storage.directoryExists ? 'Free space: {space}' : 'Available in parent: {space}')
                      .replace('{space}', bytesLabel(storage.freeBytes))}
                  </small>
                ) : null}
              </div>
            </div>
            <div className="settings-control-row">
              <div className="settings-control-copy">
                <strong>{t('Additional search folders')}</strong>
                <small>{t('Scan multiple user folders for GGUF files; duplicate paths are merged.')}</small>
              </div>
              <div className="settings-control-input llm-search-folders">
                {settings.modelSearchDirectories.map((directory) => (
                  <div className="llm-search-folder" key={directory}>
                    <code>{directory}</code>
                    <button
                      type="button"
                      className="refresh-devices-button"
                      aria-label={`${t('Remove folder')} ${directory}`}
                      onClick={() => onSettingsChange({
                        modelSearchDirectories: settings.modelSearchDirectories.filter((item) => item !== directory),
                      })}
                    >
                      {t('Remove')}
                    </button>
                  </div>
                ))}
                <div className="llm-add-folder">
                  <input
                    aria-label={t('Search directory path')}
                    placeholder={t('Paste a folder path')}
                    value={newSearchDirectory}
                    onChange={(event) => setNewSearchDirectory(event.currentTarget.value)}
                  />
                  <button
                    type="button"
                    className="refresh-devices-button"
                    disabled={!newSearchDirectory.trim()}
                    onClick={addSearchDirectory}
                  >
                    {t('Add path')}
                  </button>
                  <button
                    type="button"
                    className="refresh-devices-button"
                    onClick={() => { void chooseDirectory('search') }}
                  >
                    {t('Browse')}
                  </button>
                </div>
              </div>
            </div>
          </div>
          <p className="llm-external-storage-note">
            {t('Ollama and llama.cpp manage their own model caches. Murmur never moves or deletes their files; runtime actions use the provider API.')}
          </p>

          {models.length > 0 ? (
            <details className="llm-detected-models" open>
              <summary>
                <strong>{t('Detected models')}</strong>
                <span>{t('{count} models found').replace('{count}', String(models.length))}</span>
              </summary>
              <div className="llm-model-list">
                {models.map((model) => (
                  <article className="llm-model-row" key={`${model.provider}:${model.id}`}>
                    <div className="llm-model-copy">
                      <div className="llm-model-heading">
                        <strong>{getModelDisplayName(model.id)}</strong>
                        <span className={`llm-model-state${model.loaded ? ' is-loaded' : ''}`}>
                          {t(model.loaded
                            ? 'Loaded'
                            : model.source === 'gguf' && !discovery?.runtimeAvailable
                              ? 'Server stopped'
                              : model.compatible ? 'Available' : 'Not indexed')}
                        </span>
                      </div>
                      <small>
                        {[
                          modelStorageType(model),
                          model.parameterSize,
                          model.quantization,
                          model.sizeBytes === null ? null : bytesLabel(model.sizeBytes),
                          model.contextLength ? `${model.contextLength.toLocaleString()} ${t('context')}` : null,
                        ].filter(Boolean).join(' · ')}
                      </small>
                      {!model.compatible || (model.source === 'gguf' && !discovery?.runtimeAvailable)
                        ? <small>{t(model.compatibilityDetail)}</small>
                        : null}
                    </div>
                    <div className="llm-model-actions">
                      <button
                        type="button"
                        className="refresh-devices-button"
                        onClick={() => { void showModelDetails(model) }}
                      >
                        {t('Details')}
                      </button>
                      {model.compatible && model.lifecycleManaged && !model.loaded && model.source !== 'gguf' ? (
                        <button
                          type="button"
                          className="refresh-devices-button"
                          disabled={busyModel !== null}
                          onClick={() => { void runModelOperation(model, 'load') }}
                        >
                          {t(busyModel === model.id ? 'Loading…' : 'Load')}
                        </button>
                      ) : null}
                      {model.lifecycleManaged && model.loaded ? (
                        <button
                          type="button"
                          className="refresh-devices-button"
                          disabled={busyModel !== null}
                          onClick={() => { void runModelOperation(model, 'unload') }}
                        >
                          {t('Unload')}
                        </button>
                      ) : null}
                      {model.source === 'ollama' || model.source === 'cache' ? (
                        <button
                          type="button"
                          className="refresh-devices-button llm-delete-button"
                          disabled={busyModel !== null}
                          onClick={() => { void runModelOperation(model, 'delete') }}
                        >
                          {t('Delete')}
                        </button>
                      ) : null}
                    </div>
                  </article>
                ))}
              </div>
            </details>
          ) : null}

          {modelDetails ? (
            <details className="llm-model-details" open>
              <summary>{t('Model details')} · {modelDetails.id}</summary>
              <pre>{JSON.stringify(modelDetails.value, null, 2)}</pre>
            </details>
          ) : null}

          <details className="llm-advanced-settings">
            <summary>{t('Advanced generation settings')}</summary>
            <p>{t('Recommended defaults are tuned for following user instructions. Most users do not need to change these values.')}</p>
            <p>{t('Context length is applied by Ollama. For llama.cpp, configure the context size in the server.')}</p>
            <div className="llm-advanced-controls">
              <label>
                <span>{t('Temperature')}</span>
                <input
                  type="number"
                  min="0"
                  max="2"
                  step="0.05"
                  value={settings.llmTemperature}
                  onChange={(event) => onSettingsChange({ llmTemperature: Number(event.currentTarget.value) })}
                />
              </label>
              <label>
                <span>{t('Top-p')}</span>
                <input
                  type="number"
                  min="0.1"
                  max="1"
                  step="0.05"
                  value={settings.llmTopP}
                  onChange={(event) => onSettingsChange({ llmTopP: Number(event.currentTarget.value) })}
                />
              </label>
              <label>
                <span>{t('Context length')}</span>
                <select
                  value={settings.llmContextLength}
                  onChange={(event) => onSettingsChange({ llmContextLength: Number(event.currentTarget.value) })}
                >
                  {[2048, 4096, 8192, 16384, 32768].map((contextLength) => (
                    <option key={contextLength} value={contextLength}>{contextLength.toLocaleString()}</option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                className="refresh-devices-button"
                onClick={() => onSettingsChange({
                  llmTemperature: 0.2,
                  llmTopP: 0.9,
                  llmContextLength: 4096,
                })}
              >
                {t('Reset recommended values')}
              </button>
            </div>
          </details>
        </>
      )}
    </section>
  )
}
