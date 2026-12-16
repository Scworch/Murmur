import { useEffect, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import './App.css'
import { Sidebar } from './components/Sidebar'
import { TitleBar } from './components/TitleBar'
import { HomePage } from './pages/HomePage'
import { SessionsPage } from './pages/SessionsPage'
import { SettingsPage } from './pages/SettingsPage'
import { initializeDatabase } from './database/client'
import { settingsStore } from './configuration/settings'
import type { AppSettings, Page } from './types'

const defaultSettings: AppSettings = {
  microphone: 'System default',
  recordingMode: 'Continuous',
  asrProvider: 'Local (not configured)',
  interfaceMode: 'Dark',
  modelDirectory: '',
  performanceMode: 'Balanced',
  startMinimized: false,
  globalShortcut: 'Ctrl+Shift+Space',
}

function App() {
  const [page, setPage] = useState<Page>('home')
  const [settings, setSettings] = useState<AppSettings>(defaultSettings)
  const [databaseReady, setDatabaseReady] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void Promise.all([initializeDatabase(), settingsStore.load()])
      .then(([, saved]) => {
        setSettings({ ...defaultSettings, ...saved })
        setDatabaseReady(true)
      })
      .catch((reason: unknown) => {
        setError(reason instanceof Error ? reason.message : 'Failed to initialize Murmur')
      })

    const unlisten = getCurrentWindow().onCloseRequested((event) => {
      event.preventDefault()
      void getCurrentWindow().hide()
    })
    return () => {
      void unlisten.then((dispose) => dispose())
    }
  }, [])

  const updateSettings = (next: AppSettings) => {
    setSettings(next)
    void settingsStore.save(next).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : 'Failed to save settings')
    })
  }

  return (
    <main className="app-shell">
      <TitleBar />
      <Sidebar page={page} onNavigate={setPage} />
      <section className="workspace">
        {error ? (
          <div className="startup-error" role="alert">
            <strong>Initialization error</strong>
            <span>{error}</span>
          </div>
        ) : null}
        {page === 'home' ? <HomePage databaseReady={databaseReady} /> : null}
        {page === 'sessions' ? <SessionsPage /> : null}
        {page === 'settings' ? (
          <SettingsPage settings={settings} onChange={updateSettings} />
        ) : null}
      </section>
    </main>
  )
}

export default App
