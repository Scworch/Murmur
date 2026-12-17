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
  llmProvider: 'ollama',
  llmBaseUrl: 'http://127.0.0.1:11434',
  llmModel: '',
  llmTemperature: 0.15,
  llmMaxContextTokens: 8192,
  asrProvider: 'whisper',
  asrBackend: 'auto',
  interfaceMode: 'Dark',
  modelDirectory: '',
  performanceMode: 'Balanced',
  startMinimized: false,
  globalShortcut: 'Control+Shift+Space',
}

class SettingsStore {
  private store: Store | null = null

  async load(): Promise<Partial<AppSettings>> {
    this.store = await Store.load('murmur-settings.json')
    const value = await this.store.get<AppSettings>('settings')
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
