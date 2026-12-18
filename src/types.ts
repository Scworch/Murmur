export type Page = 'home' | 'sessions' | 'thoughts' | 'projects' | 'settings'
export type LoadStatus = 'loading' | 'ready' | 'error' | 'unavailable'

export type CapabilityState = 'ready' | 'notImplemented' | 'notConfigured'

export interface CapabilityStatus {
  state: CapabilityState
  detail: string
}

export interface RuntimeStatus {
  microphone: CapabilityStatus
  tray: CapabilityStatus
  globalShortcut: CapabilityStatus
  asr: CapabilityStatus
  aiRuntime: CapabilityStatus
}

export type AsrBackend = 'auto' | 'cuda' | 'cpu'
export type AsrProviderKind = 'whisper' | 'qwen3'
export type LlmProviderKind = 'ollama' | 'llamaCpp'
export type AsrState = 'idle' | 'downloading' | 'loading' | 'loaded' | 'transcribing' | 'error'

export interface AsrCapabilities {
  modelName: string
  modelSizeBytes: number
  supportedLanguages: string[]
  automaticLanguageDetection: boolean
  cudaCompiled: boolean
  cudaDriverAvailable: boolean
  cudaRuntimeAvailable: boolean
}

export interface AsrStatus {
  provider: AsrProviderKind
  state: AsrState
  modelPath: string
  modelDownloaded: boolean
  modelLoaded: boolean
  backend: Exclude<AsrBackend, 'auto'> | null
  detail: string
  downloadedBytes: number
  totalBytes: number | null
  error: string | null
}

export interface AsrStorageStatus {
  directory: string
  freeBytes: number
}

export interface TranscriptUpdate {
  segmentId: number
  startMs: number
  endMs: number
  text: string
  language: string | null
  isFinal: boolean
}

export interface AppSettings {
  interfaceLanguage: 'en' | 'ru'
  microphone: string
  vadEnabled: boolean
  vadThreshold: number
  vadSilenceDurationMs: number
  vadPreRollMs: number
  vadPostRollMs: number
  recordingMode: 'Always Listening' | 'Push to talk'
  pushToTalkToggle: boolean
  asrProvider: AsrProviderKind
  asrModelDirectory: string
  asrBackend: AsrBackend
  llmProvider: LlmProviderKind
  llmEndpoint: string
  llmModel: string
  modelSearchDirectories: string[]
  llmTemperature: number
  llmTopP: number
  llmContextLength: number
  activeProjectId: number | null
  interfaceMode: 'Dark' | 'Light'
  modelDirectory: string
  performanceMode: 'Balanced' | 'Efficiency' | 'Quality'
  sequentialModelLoading: boolean
  simultaneousLoadingAllowed: boolean
  modelUnloadDelaySeconds: number
  maxLlmRamPercent: number
  startMinimized: boolean
  startWithWindows: boolean
  closeToTray: boolean
  minimizeToTray: boolean
  globalShortcut: string
}

export interface AudioDevice {
  id: string
  name: string
  isDefault: boolean
}

export interface LlmModel {
  id: string
  name: string
  provider: LlmProviderKind
  source: string
  path: string | null
  sizeBytes: number | null
  format: string | null
  family: string | null
  parameterSize: string | null
  quantization: string | null
  contextLength: number | null
  loaded: boolean
  lifecycleManaged: boolean
  compatible: boolean
  compatibilityDetail: string
  supportsChat: boolean
  supportsEmbeddings: boolean
}

export interface LlmDiscovery {
  runtimeAvailable: boolean
  runtimeDetail: string
  models: LlmModel[]
  scanErrors: string[]
}

export interface LlmModelRuntimeStatus {
  available: boolean
  loaded: boolean
}

export interface ModelStorageStatus {
  directory: string
  directoryExists: boolean
  freeBytes: number
}

export interface LlmDownloadProgress {
  provider: LlmProviderKind
  model: string
  progress: {
    status?: string
    total?: number
    completed?: number
    digest?: string
    [key: string]: unknown
  }
}

export interface RuntimeInstallStatus {
  provider: LlmProviderKind
  installed: boolean
  running: boolean
  executablePath: string | null
  detail: string
}

export interface RuntimeInstallProgress {
  provider: LlmProviderKind
  status: 'downloading' | 'verifying' | 'launching' | 'installed' | 'error'
  completed: number
  total: number | null
  error: string | null
}

export interface LlmGenerationOptions {
  temperature: number
  topP: number
  contextLength: number
}

export type ManagedModelKind = 'none' | 'asr' | 'llm'

export interface ModelManagerStatus {
  activeModel: ManagedModelKind
  queueLength: number
  ramTotalBytes: number
  ramAvailableBytes: number
  gpuMemoryDetected: boolean
  gpuMemoryBytes: number | null
  gpuMemoryUsedBytes: number | null
  detail: string
}

export interface AudioStatus {
  state: 'stopped' | 'starting' | 'capturing' | 'error'
  deviceName: string | null
  detail: string
  inputSampleRate: number | null
  channels: number | null
}

export interface AudioMeter {
  rms: number
  peak: number
  speechProbability: number
  speechActive: boolean
  vadEnabled: boolean
  queueLatencyMs: number
  pipelineLatencyMs: number
  processingMs: number
  droppedSamples: number
  bufferDiscontinuities: number
  inputSampleRate: number
  channels: number
  captureMs: number
}

export interface AudioSegment {
  id: number
  startMs: number
  endMs: number
  durationMs: number
  speechProbability: number
  waveform: number[]
  completedAtUnixMs: number
}

export interface ResourceMetrics {
  cpuPercent: number
  gpuPercent: number | null
  ramBytes: number
  ramTotalBytes: number
  gpuMemoryBytes: number | null
  gpuMemoryTotalBytes: number | null
  processCount: number
  processes: ProcessResourceMetrics[]
  updatedAtUnixMs: number
}

export interface ProcessResourceMetrics {
  pid: number
  name: string
  processType: string | null
  parentPid: number | null
  cpuPercent: number
  gpuPercent: number | null
  ramBytes: number
  gpuMemoryBytes: number | null
}

export interface BuildInfo {
  version: string
  buildId: string
  profile: string
  builtAtUnixSeconds: number | null
  executablePath: string
}

export interface SessionRecord {
  id: number
  title: string
  started_at: string
  ended_at: string | null
  duration_seconds: number
  status: string
  recording_mode: 'Always Listening' | 'Push to talk'
  asr_provider: 'whisper' | 'qwen3'
  asr_backend: string | null
  active: number
  created_at: string
  updated_at: string
  project_id: number | null
  project_name: string | null
}

export interface ProjectRecord {
  id: number
  name: string
  repository_path: string
  description: string
  excluded_directories: string[]
  index_status: 'never' | 'indexing' | 'ready' | 'error'
  last_indexed_at: string | null
  file_count: number
  created_at: string
  updated_at: string
}

export interface ProjectTerm {
  term: string
  aliases: string[]
  description: string
  manual: boolean
}

export interface ProjectIndexResult {
  status: 'ready'
  indexedAt: string
  fileCount: number
  changedFiles: number
  removedFiles: number
  terms: ProjectTerm[]
  languages: string[]
  technologies: string[]
}

export interface ProjectIndexProgress {
  projectId: number
  stage: 'scanning' | 'reading' | 'analyzing' | 'writing' | 'complete'
  completedFiles: number
  totalFiles: number
  percent: number | null
  elapsedSeconds: number
}

export interface SessionTranscriptSegment {
  id: number
  session_id: number
  segment_id: number | null
  start_ms: number
  end_ms: number
  text: string
  original_text: string | null
  corrected_text: string | null
  confidence: number | null
  language: string | null
  is_final: number
  created_at: string
}

export interface ThoughtGenerationResult {
  cleanedThought: string
  intent: string
  requirements: string[]
  constraints: string[]
  clarificationNeeded: boolean
  clarificationQuestion: string | null
  clarificationSummary: string | null
  clarificationOptions: string[]
  generatedPrompt: string
}

export interface ThoughtRecord {
  id: number
  session_id: number | null
  project_id: number | null
  project_name: string | null
  original_transcript: string
  cleaned_thought: string
  intent: string
  requirements: string
  constraints: string
  generated_prompt: string
  user_corrections: string
  clarification_history: string
  clarification_question: string | null
  clarification_summary: string | null
  clarification_options: string
  clarification_cancelled: number
  status: 'ready' | 'clarification_needed' | 'cancelled'
  created_at: string
  updated_at: string
}

export interface ProjectTask {
  id: number
  project_id: number | null
  project_name: string | null
  title: string
  description: string
  prompt: string
  status: 'open' | 'in_progress' | 'done' | 'cancelled'
  source_thought_id: number | null
  source_session_id: number | null
  created_at: string
  updated_at: string
}

export interface TaskHistoryEntry {
  id: number
  task_id: number
  action: string
  details: string
  created_at: string
}
