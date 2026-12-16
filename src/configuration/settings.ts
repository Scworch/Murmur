import { Store } from '@tauri-apps/plugin-store'
import type { AppSettings } from '../types'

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
