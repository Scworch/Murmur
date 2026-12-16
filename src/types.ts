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

export interface AppSettings {
  microphone: string
  recordingMode: 'Continuous' | 'Push to talk'
  asrProvider: 'Local (not configured)'
  interfaceMode: 'Dark' | 'Light'
  modelDirectory: string
  performanceMode: 'Balanced' | 'Efficiency' | 'Quality'
  startMinimized: boolean
  globalShortcut: string
}

export interface SessionRecord {
  id: number
  title: string
  started_at: string
  ended_at: string | null
  duration_seconds: number
  status: string
  created_at: string
  updated_at: string
}
