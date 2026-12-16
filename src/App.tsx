import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import './App.css'
import { Sidebar } from './components/Sidebar'
import { HomePage } from './pages/HomePage'
import { SessionsPage } from './pages/SessionsPage'
import { SettingsPage } from './pages/SettingsPage'
import { initializeDatabase } from './database/client'
import { getRuntimeStatus } from './commands/runtime'
import { settingsStore } from './configuration/settings'
import type { LoadStatus, Page, RuntimeStatus } from './types'

function App() {
  const [page, setPage] = useState<Page>('home')
  const [isDesktopApp] = useState(() => isTauri())
  const [databaseStatus, setDatabaseStatus] = useState<LoadStatus>(isDesktopApp ? 'loading' : 'unavailable')
  const [databaseError, setDatabaseError] = useState<string | null>(null)
  const [preferencesStatus, setPreferencesStatus] = useState<LoadStatus>(isDesktopApp ? 'loading' : 'unavailable')
  const [preferencesError, setPreferencesError] = useState<string | null>(null)
  const [runtimeStatusState, setRuntimeStatusState] = useState<LoadStatus>(isDesktopApp ? 'loading' : 'unavailable')
  const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatus | null>(null)
  const [runtimeError, setRuntimeError] = useState<string | null>(null)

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

    void settingsStore.load()
      .then(() => {
        if (active) setPreferencesStatus('ready')
      })
      .catch((reason: unknown) => {
        if (!active) return
        setPreferencesStatus('error')
        setPreferencesError(reason instanceof Error ? reason.message : 'Unexpected preferences storage error.')
      })

    void getRuntimeStatus()
      .then((status) => {
        if (!active) return
        setRuntimeStatus(status)
        setRuntimeStatusState('ready')
      })
      .catch((reason: unknown) => {
        if (!active) return
        setRuntimeStatusState('error')
        setRuntimeError(reason instanceof Error ? reason.message : 'Unexpected runtime status error.')
      })

    return () => {
      active = false
    }
  }, [isDesktopApp])

  return (
    <main className="app-shell">
      <Sidebar page={page} onNavigate={setPage} runtimeStatusState={runtimeStatusState} />
      <section className="workspace">
        {page === 'home' ? (
          <HomePage
            databaseStatus={databaseStatus}
            databaseError={databaseError}
            runtimeStatusState={runtimeStatusState}
            runtimeStatus={runtimeStatus}
            runtimeError={runtimeError}
          />
        ) : null}
        {page === 'sessions' ? <SessionsPage /> : null}
        {page === 'settings' ? (
          <SettingsPage
            preferencesStatus={preferencesStatus}
            preferencesError={preferencesError}
            runtimeStatusState={runtimeStatusState}
            runtimeStatus={runtimeStatus}
            runtimeError={runtimeError}
          />
        ) : null}
      </section>
    </main>
  )
}

export default App
