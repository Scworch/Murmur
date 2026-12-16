import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { listSessions } from '../database/client'
import type { SessionRecord } from '../types'

type SessionsState =
  | { status: 'loading' }
  | { status: 'unavailable' }
  | { status: 'empty' }
  | { status: 'data'; sessions: SessionRecord[] }
  | { status: 'error'; message: string }

async function fetchSessionsState(): Promise<SessionsState> {
  try {
    const sessions = await listSessions()
    return sessions.length === 0 ? { status: 'empty' } : { status: 'data', sessions }
  } catch (reason: unknown) {
    return {
      status: 'error',
      message: reason instanceof Error ? reason.message : 'Unexpected error while loading sessions.',
    }
  }
}

export function SessionsPage() {
  const [state, setState] = useState<SessionsState>(() =>
    isTauri() ? { status: 'loading' } : { status: 'unavailable' },
  )

  useEffect(() => {
    if (!isTauri()) return
    let active = true
    void fetchSessionsState().then((nextState) => {
      if (active) setState(nextState)
    })
    return () => {
      active = false
    }
  }, [])

  const retrySessions = () => {
    setState({ status: 'loading' })
    void fetchSessionsState().then(setState)
  }

  return (
    <div className="page">
      <header className="page-heading">
        <div>
          <h1>Sessions</h1>
        </div>
        {state.status === 'empty' ? <span className="count-pill">0 records</span> : null}
        {state.status === 'data' ? <span className="count-pill">{state.sessions.length} records</span> : null}
      </header>

      {state.status === 'loading' ? (
        <section className="state-panel panel" role="status" aria-live="polite">
          <span className="state-mark" aria-hidden="true" />
          <h2>Loading sessions</h2>
          <p>Reading saved sessions from the local database.</p>
        </section>
      ) : null}
      {state.status === 'unavailable' ? (
        <section className="state-panel panel" role="status">
          <div className="empty-state-mark">M</div>
          <h2>Desktop app required</h2>
          <p>Session history is stored in Murmur’s local SQLite database and isn’t available in browser preview.</p>
        </section>
      ) : null}
      {state.status === 'empty' ? (
        <section className="empty-state panel">
          <div className="empty-state-mark">M</div>
          <h2>No sessions yet</h2>
          <p>Session history will appear here when audio recording is implemented.</p>
        </section>
      ) : (
        state.status === 'data' ? (
          <section className="sessions-table panel">
            <div className="table-head"><span>Session</span><span>Started</span><span>Status</span><span>Duration</span></div>
            {state.sessions.map((session) => (
              <div className="table-row" key={session.id}>
                <strong>{session.title}</strong>
                <span>{new Date(session.started_at).toLocaleString()}</span>
                <span>{session.status}</span>
                <span>{session.duration_seconds}s</span>
              </div>
            ))}
          </section>
        ) : null
      )}
      {state.status === 'error' ? (
        <section className="state-panel panel session-error" role="alert">
          <h2>Couldn’t load sessions</h2>
          <p>{state.message}</p>
          <button type="button" className="retry-button" onClick={retrySessions}>
            Try again
          </button>
        </section>
      ) : null}
    </div>
  )
}
