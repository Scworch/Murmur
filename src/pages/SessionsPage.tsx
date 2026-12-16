import { useEffect, useState } from 'react'
import { listSessions } from '../database/client'
import type { SessionRecord } from '../types'

export function SessionsPage() {
  const [sessions, setSessions] = useState<SessionRecord[]>([])
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    void listSessions()
      .then(setSessions)
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'Could not load sessions'))
  }, [])

  return (
    <div className="page">
      <header className="page-heading">
        <div>
          <p className="eyebrow">LIBRARY</p>
          <h1>Sessions</h1>
        </div>
        <span className="count-pill">{sessions.length} records</span>
      </header>

      {error ? <div className="inline-error" role="alert">{error}</div> : null}
      {sessions.length === 0 && !error ? (
        <section className="empty-state panel">
          <div className="empty-state-mark">M</div>
          <h2>No sessions yet</h2>
          <p>Completed capture sessions will be listed here.</p>
        </section>
      ) : (
        <section className="sessions-table panel">
          <div className="table-head"><span>Session</span><span>Started</span><span>Status</span><span>Duration</span></div>
          {sessions.map((session) => (
            <div className="table-row" key={session.id}>
              <strong>{session.title}</strong>
              <span>{new Date(session.started_at).toLocaleString()}</span>
              <span>{session.status}</span>
              <span>{session.duration_seconds}s</span>
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
