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
    <div className="page sessions-page" data-debug-name="Sessions page">
      <header className="page-heading">
        <div>
          <h1>Sessions</h1>
          <p className="page-description">Saved locally on this device.</p>
        </div>
        {state.status === 'empty' ? <span className="count-pill">0 sessions</span> : null}
        {state.status === 'data' ? <span className="count-pill">{state.sessions.length} sessions</span> : null}
      </header>

      {state.status === 'loading' ? (
        <section className="state-panel sessions-loading" role="status" aria-live="polite">
          <div className="loading-copy">
            <strong>Loading sessions</strong>
            <span>Reading saved sessions from the local database.</span>
          </div>
          <div className="loading-rows" aria-hidden="true">
            <div className="skeleton-row"><span /><span /><span /></div>
            <div className="skeleton-row"><span /><span /><span /></div>
            <div className="skeleton-row"><span /><span /><span /></div>
          </div>
        </section>
      ) : null}
      {state.status === 'unavailable' ? (
        <section className="state-panel tone-warning" role="status">
          <span className="state-mark" aria-hidden="true" />
          <h2>Desktop app required</h2>
          <p>Session history uses Murmur’s local SQLite database. This browser preview does not have desktop storage access.</p>
        </section>
      ) : null}
      {state.status === 'empty' ? (
        <section className="state-panel empty-sessions" role="status">
          <div className="trace-gutter" aria-hidden="true"><span /></div>
          <h2>No saved sessions</h2>
          <p>Session records will appear here when audio capture is implemented.</p>
        </section>
      ) : (
        state.status === 'data' ? (
          <table className="sessions-table" data-debug-name="Session history table">
            <caption className="sr-only">Sessions saved in the local database</caption>
            <thead>
              <tr>
                <th scope="col">Session</th>
                <th scope="col">Started</th>
                <th scope="col">Status</th>
                <th scope="col">Duration</th>
              </tr>
            </thead>
            <tbody>
              {state.sessions.map((session) => {
                const startedAt = new Date(session.started_at)
                const startedLabel = Number.isNaN(startedAt.getTime())
                  ? session.started_at
                  : startedAt.toLocaleString()

                return (
                  <tr data-debug-name="Saved session row" key={session.id}>
                    <td><strong>{session.title}</strong></td>
                    <td><span className="session-cell-label">Started</span><time dateTime={session.started_at}>{startedLabel}</time></td>
                    <td><span className="session-cell-label">Status</span><span className="session-status">{session.status}</span></td>
                    <td><span className="session-cell-label">Duration</span>{session.duration_seconds}s</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        ) : null
      )}
      {state.status === 'error' ? (
        <section className="state-panel session-error" role="alert">
          <span className="state-mark" aria-hidden="true" />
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
