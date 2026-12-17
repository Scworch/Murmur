import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { listSessions } from '../database/client'
import { useInterfaceLanguage, useTranslate } from '../i18n'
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
  const t = useTranslate()
  const language = useInterfaceLanguage()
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
    <div className="page sessions-page" data-debug-name="Page / Sessions / Workspace">
      <header className="page-heading" data-debug-name="Page / Sessions / Header">
        <div>
          <h1>{t('Sessions')}</h1>
          <p className="page-description">{t('Saved locally on this device.')}</p>
        </div>
        {state.status === 'empty' ? <span className="count-pill">{t('{count} sessions').replace('{count}', '0')}</span> : null}
        {state.status === 'data' ? (
          <span className="count-pill">{t('{count} sessions').replace('{count}', String(state.sessions.length))}</span>
        ) : null}
      </header>

      {state.status === 'loading' ? (
        <section
          className="state-panel sessions-loading"
          role="status"
          aria-live="polite"
          data-debug-name="Page / Sessions / Loading state"
        >
          <div className="loading-copy">
            <strong>{t('Loading sessions')}</strong>
            <span>{t('Reading saved sessions from the local database.')}</span>
          </div>
          <div className="loading-rows" aria-hidden="true">
            <div className="skeleton-row"><span /><span /><span /></div>
            <div className="skeleton-row"><span /><span /><span /></div>
            <div className="skeleton-row"><span /><span /><span /></div>
          </div>
        </section>
      ) : null}
      {state.status === 'unavailable' ? (
        <section
          className="state-panel tone-warning"
          role="status"
          data-debug-name="Page / Sessions / Storage unavailable state"
        >
          <span className="state-mark" aria-hidden="true" />
          <h2>{t('Desktop app required')}</h2>
          <p>{t('Session history uses Murmur’s local SQLite database. This browser preview does not have desktop storage access.')}</p>
        </section>
      ) : null}
      {state.status === 'empty' ? (
        <section
          className="state-panel empty-sessions"
          role="status"
          data-debug-name="Page / Sessions / Empty state"
        >
          <div className="trace-gutter" aria-hidden="true"><span /></div>
          <h2>{t('No saved sessions')}</h2>
          <p>{t('Session records will appear here when audio capture is implemented.')}</p>
        </section>
      ) : (
        state.status === 'data' ? (
          <table className="sessions-table" data-debug-name="Page / Sessions / History table">
            <caption className="sr-only">{t('Sessions saved in the local database')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('Session')}</th>
                <th scope="col">{t('Started')}</th>
                <th scope="col">{t('Status')}</th>
                <th scope="col">{t('Duration')}</th>
              </tr>
            </thead>
            <tbody>
              {state.sessions.map((session) => {
                const startedAt = new Date(session.started_at)
                const startedLabel = Number.isNaN(startedAt.getTime())
                  ? session.started_at
                  : startedAt.toLocaleString(language === 'ru' ? 'ru-RU' : 'en-US')

                return (
                  <tr data-debug-name="Page / Sessions / History table / Session row" key={session.id}>
                    <td><strong>{session.title}</strong></td>
                    <td><span className="session-cell-label">{t('Started')}</span><time dateTime={session.started_at}>{startedLabel}</time></td>
                    <td><span className="session-cell-label">{t('Status')}</span><span className="session-status">{t(session.status)}</span></td>
                    <td><span className="session-cell-label">{t('Duration')}</span>{session.duration_seconds} {language === 'ru' ? 'с' : 's'}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        ) : null
      )}
      {state.status === 'error' ? (
        <section
          className="state-panel session-error"
          role="alert"
          data-debug-name="Page / Sessions / Load error"
        >
          <span className="state-mark" aria-hidden="true" />
          <h2>{t('Couldn’t load sessions')}</h2>
          <p>{t(state.message)}</p>
          <button
            type="button"
            className="retry-button"
            onClick={retrySessions}
            data-debug-name="Page / Sessions / Retry loading"
          >
            {t('Try again')}
          </button>
        </section>
      ) : null}
    </div>
  )
}
