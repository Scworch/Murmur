export type Page = 'home' | 'sessions' | 'settings'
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
  llmProvider: LlmProviderKind
  llmBaseUrl: string
  llmModel: string
  llmTemperature: number
  llmMaxContextTokens: number
  asrProvider: AsrProviderKind
  asrBackend: AsrBackend
  interfaceMode: 'Dark' | 'Light'
  modelDirectory: string
  performanceMode: 'Balanced' | 'Efficiency' | 'Quality'
  startMinimized: boolean
  globalShortcut: string
}

export interface AudioDevice {
  id: string
  name: string
  isDefault: boolean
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
  gpuMemoryBytes: number | null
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

export type LlmProviderKind = 'ollama' | 'llamaCpp' | 'strata'

export interface LlmModelInfo {
  id: string
  name: string
  provider: LlmProviderKind
  sizeBytes: number | null
  parameterCount: string | null
  quantization: string | null
  contextLength: number | null
}

export interface LlmStatus {
  provider: LlmProviderKind
  available: boolean
  baseUrl: string
  detail: string
  loadedModel: string | null
}

export interface ClarificationQuestion {
  uncertainty: string
  question: string
  options: string[]
  allowCustom: boolean
}

export interface ThoughtPromptResult {
  originalTranscript: string
  cleanedThought: string
  generatedPrompt: string
  clarificationQuestions: ClarificationQuestion[]
}

export interface ProjectIndexResult {
  projectRoot: string
  status: string
  scannedFiles: number
  excludedEntries: number
  languages: string[]
  terms: string[]
  projectSummary: string
  architectureSummary: string
  indexUpdatedAt: string
}

export interface LocalGgufModel {
  id: string
  path: string
  name: string
  sizeBytes: number
  quantization: string | null
  provider: 'llama.cpp'
}
