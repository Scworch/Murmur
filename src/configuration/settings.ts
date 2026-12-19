import { Store } from '@tauri-apps/plugin-store'
import type { AppSettings } from '../types'

export const DEFAULT_SETTINGS: AppSettings = {
  interfaceLanguage: 'en',
  microphone: 'default',
  vadEnabled: true,
  vadThreshold: 0.5,
  vadSilenceDurationMs: 600,
  vadPreRollMs: 240,
  vadPostRollMs: 120,
  recordingMode: 'Always Listening',
  pushToTalkToggle: false,
  asrProvider: 'whisper',
  asrModelDirectory: '',
  asrBackend: 'auto',
  llmProvider: 'ollama',
  llmEndpoint: 'http://127.0.0.1:11434',
  llmModel: '',
  modelSearchDirectories: [],
  llmTemperature: 0.2,
  llmTopP: 0.9,
  llmContextLength: 4096,
  activeProjectId: null,
  interfaceMode: 'Dark',
  modelDirectory: '',
  performanceMode: 'Balanced',
  sequentialModelLoading: true,
  simultaneousLoadingAllowed: false,
  modelUnloadDelaySeconds: 3,
  maxLlmRamPercent: 75,
  startMinimized: false,
  startAtLogin: false,
  closeToTray: true,
  minimizeToTray: false,
  globalShortcut: 'Control+Shift+Space',
}

class SettingsStore {
  private store: Store | null = null

  async load(): Promise<Partial<AppSettings> & { startWithWindows?: boolean }> {
    this.store = await Store.load('murmur-settings.json')
    const value = await this.store.get<AppSettings & { startWithWindows?: boolean }>('settings')
    return value ?? {}
  }

  async save(settings: AppSettings): Promise<void> {
    if (!this.store) {
      this.store = await Store.load('murmur-settings.json')
    }
    await this.store.set('settings', settings)
    await this.store.save()
  }
}

export const settingsStore = new SettingsStore()
