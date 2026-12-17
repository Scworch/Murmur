import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import {
  deleteSession,
  deleteTranscriptSegment,
  editTranscriptSegment,
  listSessions,
  listSessionTranscript,
  renameSession,
} from '../database/client'
import { useInterfaceLanguage, useTranslate } from '../i18n'
import type { SessionRecord, SessionTranscriptSegment } from '../types'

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
  const [selected, setSelected] = useState<SessionRecord | null>(null)
  const [segments, setSegments] = useState<SessionTranscriptSegment[]>([])
  const [editing, setEditing] = useState<number | null>(null)

  const refresh = () => {
    setState({ status: 'loading' })
    void fetchSessionsState().then(setState)
  }

  useEffect(() => {
    if (!isTauri()) return
    let active = true
    void fetchSessionsState().then((next) => {
      if (active) setState(next)
    })
    return () => { active = false }
  }, [])

  const openSession = async (session: SessionRecord) => {
    setSelected(session)
    setSegments(await listSessionTranscript(session.id))
  }

  const rename = async (session: SessionRecord) => {
    const title = window.prompt(t('Rename session'), session.title)?.trim()
    if (!title) return
    await renameSession(session.id, title)
    refresh()
  }

  const remove = async (session: SessionRecord) => {
    if (!window.confirm(t('Delete this session and all transcript segments?'))) return
    await deleteSession(session.id)
    if (selected?.id === session.id) setSelected(null)
    refresh()
  }

  return (
    <div className="page sessions-page" data-debug-name="Page / Sessions / Workspace">
      <header className="page-heading" data-debug-name="Page / Sessions / Header">
        <div>
          <h1>{t('Sessions')}</h1>
          <p className="page-description">{t('Saved locally on this device.')}</p>
        </div>
        {state.status === 'data' ? (
          <span className="count-pill">{t('{count} sessions').replace('{count}', String(state.sessions.length))}</span>
        ) : state.status === 'empty' ? (
          <span className="count-pill">{t('{count} sessions').replace('{count}', '0')}</span>
        ) : null}
      </header>

      {state.status === 'loading' ? (
        <section className="state-panel sessions-loading" role="status" data-debug-name="Page / Sessions / Loading state">
          <strong>{t('Loading sessions')}</strong>
        </section>
      ) : null}
      {state.status === 'unavailable' ? (
        <section className="state-panel tone-warning" role="status">
          <h2>{t('Desktop app required')}</h2>
          <p>{t('Session history uses Murmur’s local SQLite database. This browser preview does not have desktop storage access.')}</p>
        </section>
      ) : null}
      {state.status === 'empty' ? (
        <section className="state-panel empty-sessions" role="status">
          <h2>{t('No saved sessions')}</h2>
          <p>{t('Completed recordings will appear here and remain available after restart.')}</p>
        </section>
      ) : null}
      {state.status === 'error' ? (
        <section className="state-panel session-error" role="alert">
          <h2>{t('Couldn’t load sessions')}</h2>
          <p>{t(state.message)}</p>
          <button type="button" className="retry-button" onClick={refresh}>{t('Try again')}</button>
        </section>
      ) : null}

      {state.status === 'data' ? (
        <div className="sessions-layout" data-debug-name="Page / Sessions / Session workspace">
          <table className="sessions-table" data-debug-name="Page / Sessions / History table">
            <caption className="sr-only">{t('Sessions saved in the local database')}</caption>
            <thead>
              <tr>
                <th scope="col">{t('Session')}</th>
                <th scope="col">{t('Started')}</th>
                <th scope="col">{t('Status')}</th>
                <th scope="col">{t('Duration')}</th>
                <th scope="col">{t('Actions')}</th>
              </tr>
            </thead>
            <tbody>
              {state.sessions.map((session) => {
                const startedAt = new Date(session.started_at)
                const startedLabel = Number.isNaN(startedAt.getTime())
                  ? session.started_at
                  : startedAt.toLocaleString(language === 'ru' ? 'ru-RU' : 'en-US')
                return (
                  <tr key={session.id} data-debug-name="Page / Sessions / History table / Session row">
                    <td><button type="button" className="session-open-button" onClick={() => void openSession(session)}>{session.title}</button></td>
                    <td><time dateTime={session.started_at}>{startedLabel}</time></td>
                    <td><span className="session-status">{t(session.status)}</span></td>
                    <td>{session.duration_seconds} {language === 'ru' ? 'с' : 's'}</td>
                    <td>
                      <button type="button" className="retry-button" onClick={() => void rename(session)}>{t('Rename')}</button>
                      <button type="button" className="retry-button" onClick={() => void remove(session)}>{t('Delete')}</button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>

          {selected ? (
            <section className="session-detail" data-debug-name="Page / Sessions / Opened session detail">
              <header>
                <h2>{selected.title}</h2>
                <button type="button" className="retry-button" onClick={() => setSelected(null)}>{t('Close')}</button>
              </header>
              <p>{t(selected.recording_mode)} · {selected.asr_provider === 'qwen3' ? 'Qwen3-ASR' : 'Whisper'} · {selected.asr_backend ?? t('Automatic')}</p>
              {segments.length === 0 ? <p>{t('No transcript segments')}</p> : (
                <ol className="session-transcript-list">
                  {segments.map((segment) => (
                    <li key={segment.id} data-debug-name="Page / Sessions / Transcript segment">
                      <time>{formatSessionClock(segment.start_ms)}</time>
                      {editing === segment.id ? (
                        <input
                          defaultValue={segment.corrected_text ?? segment.text}
                          aria-label={t('Edit transcript segment')}
                          onBlur={(event) => {
                            const value = event.currentTarget.value.trim()
                            setEditing(null)
                            if (value) {
                              void editTranscriptSegment(segment.id, value).then(() => openSession(selected))
                            }
                          }}
                        />
                      ) : (
                        <p>{segment.corrected_text ?? segment.text}</p>
                      )}
                      <button type="button" onClick={() => setEditing(segment.id)}>{t('Edit')}</button>
                      <button type="button" onClick={() => {
                        void deleteTranscriptSegment(segment.id).then(() => openSession(selected))
                      }}>{t('Delete')}</button>
                    </li>
                  ))}
                </ol>
              )}
            </section>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function formatSessionClock(milliseconds: number): string {
  const seconds = Math.floor(milliseconds / 1000)
  return `${Math.floor(seconds / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`
}
