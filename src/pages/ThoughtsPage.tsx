import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import {
  appendThoughtClarification,
  createThoughtRecord,
  listProjects,
  listSessions,
  listSessionTranscript,
  listThoughtRecords,
  updateThoughtCorrection,
  cancelThoughtClarification,
  createProjectTask,
  deleteProjectTask,
  listProjectTasks,
  listTaskHistory,
  mergeThoughtIntoTask,
  updateProjectTask,
} from '../database/client'
import { cancelThoughtGeneration, processThought } from '../commands/thought'
import { getModelDisplayName } from '../data/modelCatalog'
import { useInterfaceLanguage, useTranslate } from '../i18n'
import type {
  AppSettings,
  ProjectRecord,
  SessionRecord,
  SessionTranscriptSegment,
  ProjectTask,
  TaskHistoryEntry,
  ThoughtGenerationResult,
  ThoughtRecord,
} from '../types'

interface ThoughtsPageProps {
  activeProjectId: number | null
  settings: AppSettings
  settingsLoaded: boolean
  isDesktopApp: boolean
  onStartVoiceAnswer: () => Promise<void>
  onStopVoiceAnswer: () => Promise<string>
}

type ProcessingState = 'idle' | 'preparing' | 'generating' | 'cancelling'

export function ThoughtsPage({
  activeProjectId,
  settings,
  settingsLoaded,
  isDesktopApp,
  onStartVoiceAnswer,
  onStopVoiceAnswer,
}: ThoughtsPageProps) {
  const t = useTranslate()
  const language = useInterfaceLanguage()
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [sessions, setSessions] = useState<SessionRecord[]>([])
  const [history, setHistory] = useState<ThoughtRecord[]>([])
  const [original, setOriginal] = useState('')
  const [sessionId, setSessionId] = useState<number | null>(null)
  const [selectedRecord, setSelectedRecord] = useState<ThoughtRecord | null>(null)
  const [result, setResult] = useState<ThoughtGenerationResult | null>(null)
  const [promptDraft, setPromptDraft] = useState('')
  const [clarificationAnswer, setClarificationAnswer] = useState('')
  const [processingState, setProcessingState] = useState<ProcessingState>('idle')
  const [isLoading, setIsLoading] = useState(isDesktopApp)
  const [isSaving, setIsSaving] = useState(false)
  const [copied, setCopied] = useState(false)
  const [voiceRecording, setVoiceRecording] = useState(false)
  const [tasks, setTasks] = useState<ProjectTask[]>([])
  const [taskHistory, setTaskHistory] = useState<TaskHistoryEntry[]>([])
  const [selectedTaskId, setSelectedTaskId] = useState<number | null>(null)
  const [taskDraft, setTaskDraft] = useState({ title: '', description: '', prompt: '' })
  const [notice, setNotice] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const cancellationId = useRef<string | null>(null)
  const cancelRequested = useRef(false)

  useEffect(() => () => {
    const requestId = cancellationId.current
    if (requestId) {
      void cancelThoughtGeneration(requestId).catch((reason: unknown) => {
        console.error('Could not cancel thought generation after leaving the page:', reason)
      })
    }
  }, [])

  const activeProject = useMemo(
    () => projects.find((project) => project.id === activeProjectId) ?? null,
    [activeProjectId, projects],
  )

  const refreshHistory = useCallback(async () => {
    const records = await listThoughtRecords()
    setHistory(records)
    return records
  }, [])

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    void Promise.all([
      listProjects(),
      listSessions(),
      listThoughtRecords(),
      listProjectTasks(activeProjectId),
    ])
      .then(([nextProjects, nextSessions, nextHistory, nextTasks]) => {
        if (!active) return
        setProjects(nextProjects)
        setSessions(nextSessions)
        setHistory(nextHistory)
        setTasks(nextTasks)
      })
      .catch((reason: unknown) => {
        if (active) setError(errorMessage(reason))
      })
      .finally(() => {
        if (active) setIsLoading(false)
      })
    return () => { active = false }
  }, [activeProjectId, isDesktopApp])

  const recentTasks = useMemo(
    () => history
      .filter((record) => record.project_id === activeProjectId)
      .map((record) => record.user_corrections || record.generated_prompt || record.cleaned_thought)
      .filter(Boolean)
      .slice(0, 5),
    [activeProjectId, history],
  )

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    let unlisten: (() => void) | null = null
    void listen<{ requestId: string; phase: string }>('thought-processing-progress', (event) => {
      if (event.payload.requestId !== cancellationId.current) return
      if (event.payload.phase === 'preparing') setProcessingState('preparing')
      if (event.payload.phase === 'generating') setProcessingState('generating')
    }).then((stopListening) => {
      if (active) unlisten = stopListening
      else stopListening()
    }).catch((reason: unknown) => {
      if (active) setError(errorMessage(reason))
    })
    return () => {
      active = false
      unlisten?.()
    }
  }, [isDesktopApp])

  const importSessionTranscript = async (value: string) => {
    const selectedSessionId = value ? Number(value) : null
    setSessionId(selectedSessionId)
    setSelectedRecord(null)
    setResult(null)
    setError(null)
    if (selectedSessionId === null) return
    setOriginal('')
    try {
      const transcript: SessionTranscriptSegment[] = await listSessionTranscript(selectedSessionId)
      setOriginal(transcript
        .map((segment) => segment.original_text ?? segment.text)
        .filter((text) => text.trim())
        .join('\n'))
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  const generate = async () => {
    if (!original.trim() || processingState !== 'idle') return
    setError(null)
    setNotice(null)
    setResult(null)
    setSelectedRecord(null)
    setProcessingState('preparing')
    cancelRequested.current = false
    const requestId = window.crypto.randomUUID()
    cancellationId.current = requestId
    try {
      const generated = await processThought(
        original,
        requestId,
        settings,
        activeProject?.id ?? null,
        activeProject?.repository_path ?? null,
        recentTasks,
        [],
      )
      setResult(generated)
      setPromptDraft(generated.generatedPrompt)
      try {
        const thoughtId = await createThoughtRecord(
          original,
          generated,
          activeProject?.id ?? null,
          sessionId,
        )
        const nextHistory = await listThoughtRecords()
        setHistory(nextHistory)
        setSelectedRecord(nextHistory.find((record) => record.id === thoughtId) ?? null)
      } catch (reason) {
        setError(`${t('The result was generated but could not be saved to history:')} ${errorMessage(reason)}`)
      }
    } catch (reason) {
      const message = errorMessage(reason)
      if (cancelRequested.current || message.includes('cancelled')) {
        setNotice(t('Generation cancelled. Your original transcript was kept.'))
      } else {
        setError(message)
      }
    } finally {
      cancellationId.current = null
      cancelRequested.current = false
      setProcessingState('idle')
    }
  }

  const cancel = async () => {
    const requestId = cancellationId.current
    if (!requestId) return
    cancelRequested.current = true
    setProcessingState('cancelling')
    try {
      const cancelled = await cancelThoughtGeneration(requestId)
      if (!cancelled) {
        cancelRequested.current = false
        setProcessingState('generating')
        setNotice(t('The generation has already finished.'))
      }
    } catch (reason) {
      cancelRequested.current = false
      setProcessingState('generating')
      setError(errorMessage(reason))
    }
  }

  const openHistoryRecord = (record: ThoughtRecord) => {
    let loadedResult: ThoughtGenerationResult
    try {
      loadedResult = {
        cleanedThought: record.cleaned_thought,
        intent: record.intent,
        requirements: parseStringList(record.requirements),
        constraints: parseStringList(record.constraints),
        clarificationNeeded: record.status === 'clarification_needed',
        clarificationQuestion: record.clarification_question,
        clarificationSummary: record.clarification_summary,
        clarificationOptions: parseStringList(record.clarification_options),
        generatedPrompt: record.generated_prompt,
      }
    } catch (reason) {
      setError(errorMessage(reason))
      return
    }
    setSelectedRecord(record)
    setResult(loadedResult)
    setOriginal(record.original_transcript)
    setSessionId(record.session_id)
    setPromptDraft(record.user_corrections || record.generated_prompt)
    setError(null)
    setNotice(null)
  }

  const saveCorrection = async () => {
    if (!selectedRecord) return
    setIsSaving(true)
    setError(null)
    try {
      await updateThoughtCorrection(selectedRecord.id, promptDraft.trim())
      const nextHistory = await listThoughtRecords()
      setHistory(nextHistory)
      setSelectedRecord(nextHistory.find((record) => record.id === selectedRecord.id) ?? null)
      setNotice(t('Your correction was saved separately from the generated prompt.'))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setIsSaving(false)
    }
  }

  const createTaskFromThought = async () => {
    if (!selectedRecord) return
    const title = result?.intent.trim() || selectedRecord.cleaned_thought.trim()
    setIsSaving(true)
    setError(null)
    try {
      await createProjectTask(
        title || t('Untitled task'),
        result?.requirements.join('\n') ?? '',
        promptDraft.trim(),
        selectedRecord.project_id ?? activeProject?.id ?? null,
        selectedRecord.id,
        selectedRecord.session_id,
      )
      setTasks(await listProjectTasks(activeProject?.id ?? null))
      setNotice(t('Task created in the active project.'))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setIsSaving(false)
    }
  }

  const splitRequirementsIntoTasks = async () => {
    if (!selectedRecord) return
    const requirements = result?.requirements ?? []
    if (requirements.length < 2) {
      setNotice(t('No independent requirements to split.'))
      return
    }
    setIsSaving(true)
    setError(null)
    try {
      for (const requirement of requirements) {
        await createProjectTask(
          requirement,
          requirement,
          requirement,
          selectedRecord.project_id ?? activeProject?.id ?? null,
          selectedRecord.id,
          selectedRecord.session_id,
          false,
        )
      }
      setTasks(await listProjectTasks(activeProject?.id ?? null))
      setNotice(t('Independent requirements created as separate tasks.'))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setIsSaving(false)
    }
  }

  const openTask = async (task: ProjectTask) => {
    setSelectedTaskId(task.id)
    setTaskDraft({
      title: task.title,
      description: task.description,
      prompt: task.prompt,
    })
    setTaskHistory(await listTaskHistory(task.id))
  }

  const saveTask = async () => {
    if (selectedTaskId === null) return
    const task = tasks.find((item) => item.id === selectedTaskId)
    if (!task) return
    setIsSaving(true)
    setError(null)
    try {
      await updateProjectTask(
        task.id,
        {
          title: taskDraft.title,
          description: taskDraft.description,
          prompt: taskDraft.prompt,
          status: task.status,
          project_id: task.project_id,
        },
        'Edited title, description, or prompt',
      )
      setTasks(await listProjectTasks(activeProject?.id ?? null))
      setTaskHistory(await listTaskHistory(task.id))
      setNotice(t('Task changes saved.'))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setIsSaving(false)
    }
  }

  const deleteTask = async () => {
    if (selectedTaskId === null) return
    if (!window.confirm(t('Delete this task and its history?'))) return
    setIsSaving(true)
    setError(null)
    try {
      await deleteProjectTask(selectedTaskId)
      setTasks(await listProjectTasks(activeProject?.id ?? null))
      setSelectedTaskId(null)
      setTaskHistory([])
      setTaskDraft({ title: '', description: '', prompt: '' })
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setIsSaving(false)
    }
  }

  const moveTask = async (projectId: number | null) => {
    if (selectedTaskId === null) return
    const task = tasks.find((item) => item.id === selectedTaskId)
    if (!task) return
    await updateProjectTask(
      task.id,
      { ...task, project_id: projectId },
      projectId === null ? 'Moved to no project' : `Moved to project ${projectId}`,
    )
    setTasks(await listProjectTasks(activeProject?.id ?? null))
  }

  const mergeSelectedThought = async (taskId: number) => {
    if (!selectedRecord) return
    setIsSaving(true)
    setError(null)
    try {
      await mergeThoughtIntoTask(taskId, selectedRecord.id)
      setTaskHistory(await listTaskHistory(taskId))
      setNotice(t('Current thought linked to this task.'))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setIsSaving(false)
    }
  }

  const restoreGeneratedPrompt = async () => {
    if (!selectedRecord) return
    setIsSaving(true)
    setError(null)
    try {
      await updateThoughtCorrection(selectedRecord.id, '')
      const nextHistory = await refreshHistory()
      const updatedRecord = nextHistory.find((record) => record.id === selectedRecord.id) ?? null
      setSelectedRecord(updatedRecord)
      setPromptDraft(updatedRecord?.generated_prompt ?? selectedRecord.generated_prompt)
      setNotice(t('Showing the original generated prompt.'))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setIsSaving(false)
    }
  }

  const copyPrompt = async () => {
    const prompt = promptDraft.trim()
    if (!prompt) return
    try {
      await navigator.clipboard.writeText(prompt)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch (reason) {
      setError(`${t('Could not copy the prompt:')} ${errorMessage(reason)}`)
    }
  }

  const toggleVoiceClarification = async () => {
    if (voiceRecording) {
      setVoiceRecording(false)
      try {
        const transcript = (await onStopVoiceAnswer()).trim()
        if (transcript) {
          setClarificationAnswer(transcript)
        } else {
          setError(t('No speech was recognized for the voice answer.'))
        }
      } catch (reason) {
        setError(errorMessage(reason))
      }
    } else {
      setClarificationAnswer('')
      setVoiceRecording(true)
      try {
        await onStartVoiceAnswer()
      } catch (reason) {
        setVoiceRecording(false)
        setError(errorMessage(reason))
      }
    }
  }

  const answerClarification = async (answer: string) => {
    if (!selectedRecord || !result?.clarificationQuestion) return
    const cleanedAnswer = answer.trim()
    if (!cleanedAnswer) return
    setIsSaving(true)
    setError(null)
    setNotice(null)
    try {
      const savedClarifications = await appendThoughtClarification(
        selectedRecord.id,
        result.clarificationQuestion,
        cleanedAnswer,
      )
      const clarificationHistory = savedClarifications.flatMap((entry) => [
        `Question: ${entry.question}`,
        `Answer: ${entry.answer}`,
      ])
      const projectId = selectedRecord.project_id ?? activeProject?.id ?? null
      const thoughtProject = projects.find((project) => project.id === projectId) ?? null
      const thoughtRecentTasks = history
        .filter((record) => record.project_id === projectId)
        .map((record) => record.user_corrections || record.generated_prompt || record.cleaned_thought)
        .filter(Boolean)
        .slice(0, 5)
      const combinedInput = `${selectedRecord.original_transcript}\n\nClarifications:\n${clarificationHistory.join('\n')}`
      const generated = await processThought(
        combinedInput,
        window.crypto.randomUUID(),
        settings,
        projectId,
        thoughtProject?.repository_path ?? null,
        thoughtRecentTasks,
        clarificationHistory,
      )
      setResult(generated)
      setPromptDraft(generated.generatedPrompt)
      const thoughtId = await createThoughtRecord(
        selectedRecord.original_transcript,
        generated,
        projectId,
        selectedRecord.session_id,
        savedClarifications,
      )
      const nextHistory = await refreshHistory()
      setSelectedRecord(nextHistory.find((record) => record.id === thoughtId) ?? null)
      setNotice(t('Clarification answer applied. The prompt preview was rebuilt.'))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setIsSaving(false)
    }
  }

  const cancelClarification = async () => {
    if (!selectedRecord) return
    setIsSaving(true)
    setError(null)
    try {
      await cancelThoughtClarification(selectedRecord.id)
      await refreshHistory()
      setSelectedRecord({ ...selectedRecord, clarification_cancelled: 1 })
      setNotice(t('Clarification cancelled.'))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setIsSaving(false)
    }
  }

  if (!isDesktopApp) {
    return (
      <div className="page thoughts-page">
        <header className="page-heading"><div><h1>{t('Thoughts')}</h1></div></header>
        <section className="state-panel tone-warning">
          <p>{t('Open the Murmur desktop app to process thoughts with your local model.')}</p>
        </section>
      </div>
    )
  }

  const ready = settingsLoaded && settings.llmModel.trim().length > 0
  const progressLabel = processingState === 'preparing'
    ? t('Preparing project context…')
    : processingState === 'cancelling'
      ? t('Cancelling generation…')
      : t('Generating a coding task with your local model…')

  return (
    <div className="page thoughts-page" data-debug-name="Page / Thoughts">
      <header className="page-heading thoughts-heading">
        <div>
          <p className="thoughts-kicker">{t('SPEECH → INTENT → TASK')}</p>
          <h1>{t('Thoughts')}</h1>
          <p className="page-description">{t('Turn a spoken idea into a compact task without losing its original meaning.')}</p>
        </div>
        <div className="thought-model-badge">
          <span>{t('Local model')}</span>
          <strong>{settings.llmModel ? getModelDisplayName(settings.llmModel) : t('No model selected')}</strong>
          {activeProject ? <small>{t('Project context')}: {activeProject.name}</small> : <small>{t('No active project context')}</small>}
        </div>
      </header>

      {error ? <p className="inline-error" role="alert">{t(error)}</p> : null}
      {notice ? <p className="thought-notice" role="status">{notice}</p> : null}
      {isLoading ? <section className="state-panel" role="status">{t('Loading thought history…')}</section> : null}

      <div className="thoughts-layout">
        <div className="thoughts-main">
          <section className="thought-source-panel">
            <header className="thought-section-heading">
              <div><span className="thought-step">{t('01 / SOURCE')}</span><h2>{t('Original thought')}</h2></div>
              <label className="thought-session-picker">
                <span>{t('Import from a session')}</span>
                <select
                  value={sessionId ?? ''}
                  disabled={processingState !== 'idle'}
                  onChange={(event) => void importSessionTranscript(event.currentTarget.value)}
                >
                  <option value="">{t('Write or paste text')}</option>
                  {sessions
                    .filter((session) => session.project_id === activeProjectId)
                    .map((session) => (
                    <option key={session.id} value={session.id}>
                      {session.title}{session.project_name ? ` · ${session.project_name}` : ''}
                    </option>
                    ))}
                </select>
              </label>
            </header>
            <textarea
              className="thought-original-input"
              value={original}
              disabled={processingState !== 'idle'}
              onChange={(event) => {
                setOriginal(event.currentTarget.value)
                setSelectedRecord(null)
                setResult(null)
              }}
              placeholder={t('Paste a transcript or describe your idea as you would say it out loud…')}
              aria-label={t('Original thought')}
              maxLength={20_000}
            />
            <footer className="thought-source-footer">
              <span>{t('Original transcript is kept unchanged.')}</span>
              <span>{original.length.toLocaleString(language === 'ru' ? 'ru-RU' : 'en-US')} / 20,000</span>
            </footer>
            <div className="thought-actions">
              <button
                type="button"
                className="retry-button thought-generate-button"
                disabled={!ready || !original.trim() || processingState !== 'idle'}
                onClick={() => void generate()}
              >
                {processingState === 'idle' ? t('Create coding task') : progressLabel}
              </button>
              {processingState !== 'idle' ? (
                <button
                  type="button"
                  className="refresh-devices-button"
                  disabled={processingState === 'cancelling'}
                  onClick={() => void cancel()}
                >
                  {processingState === 'cancelling' ? t('Cancelling generation…') : t('Cancel')}
                </button>
              ) : null}
              {!ready ? <small>{t('Choose a local LLM model in Settings to begin.')}</small> : null}
            </div>
            {processingState !== 'idle' ? (
              <div className="thought-progress" role="status">
                <span className="thought-progress-indicator" />
                <span>{progressLabel}</span>
              </div>
            ) : null}
          </section>

          {result ? (
            <section className="thought-result-panel">
              <header className="thought-section-heading">
                <div><span className="thought-step">{t('02 / RESULT')}</span><h2>{t('Structured task')}</h2></div>
                {result.clarificationNeeded ? (
                  <span className="thought-result-status is-clarification">{t('Needs clarification')}</span>
                ) : (
                  <span className="thought-result-status">{t('Ready to use')}</span>
                )}
              </header>

              <div className="thought-comparison">
                <article className="thought-original-card">
                  <h3>{t('Original transcript')}</h3>
                  <p>{selectedRecord?.original_transcript ?? original}</p>
                </article>
                <article className="thought-cleaned-card">
                  <h3>{t('Cleaned thought')}</h3>
                  <p>{result.cleanedThought}</p>
                  {result.intent ? <small>{t('Intent')}: {result.intent}</small> : null}
                </article>
              </div>

              {result.requirements.length || result.constraints.length ? (
                <div className="thought-requirements">
                  {result.requirements.length ? (
                    <div><h3>{t('Requirements')}</h3><ul>{result.requirements.map((item, index) => <li key={`${index}:${item}`}>{item}</li>)}</ul></div>
                  ) : null}
                  {result.constraints.length ? (
                    <div><h3>{t('Constraints')}</h3><ul>{result.constraints.map((item, index) => <li key={`${index}:${item}`}>{item}</li>)}</ul></div>
                  ) : null}
                </div>
              ) : null}

              {result.clarificationNeeded ? (
                <div className="thought-clarification-panel">
                  <h3>{t(result.clarificationSummary ?? 'One detail is still unclear')}</h3>
                  <p>{result.clarificationQuestion}</p>
                  {selectedRecord ? (
                    <>
                      {result.clarificationOptions.length > 0 ? (
                        <div className="thought-clarification-options">
                          {result.clarificationOptions.map((option) => (
                            <button
                              type="button"
                              key={option}
                              disabled={isSaving}
                              onClick={() => void answerClarification(option)}
                            >
                              {option}
                            </button>
                          ))}
                        </div>
                      ) : null}
                      <label>
                        <span>{t('Record an answer for this clarification')}</span>
                        <textarea
                          rows={2}
                          value={clarificationAnswer}
                          onChange={(event) => setClarificationAnswer(event.currentTarget.value)}
                        />
                      </label>
                      <div className="thought-clarification-actions">
                        <button
                          type="button"
                          className="retry-button"
                          disabled={isSaving || !clarificationAnswer.trim()}
                          onClick={() => void answerClarification(clarificationAnswer)}
                        >
                          {t('Use my answer')}
                        </button>
                        <button
                          type="button"
                          className={`refresh-devices-button${voiceRecording ? ' is-recording' : ''}`}
                          disabled={isSaving}
                          onClick={() => void toggleVoiceClarification()}
                        >
                          {t(voiceRecording ? 'Stop voice answer' : 'Record voice answer')}
                        </button>
                        <button
                          type="button"
                          className="refresh-devices-button"
                          disabled={isSaving}
                          onClick={() => void cancelClarification()}
                        >
                          {t('Cancel clarification')}
                        </button>
                      </div>
                      <ClarificationHistory record={selectedRecord} t={t} />
                    </>
                  ) : null}
                </div>
              ) : (
                <div className="thought-prompt-editor">
                  <header><h3>{t('Generated prompt')}</h3><span>{t('Edit freely; your correction is stored separately.')}</span></header>
                  <textarea
                    value={promptDraft}
                    disabled={isSaving}
                    onChange={(event) => setPromptDraft(event.currentTarget.value)}
                    aria-label={t('Generated prompt')}
                    rows={Math.min(16, Math.max(4, promptDraft.split('\n').length + 1))}
                  />
                  <footer>
                    <button
                      type="button"
                      className="retry-button"
                      disabled={!selectedRecord || isSaving || !promptDraft.trim()}
                      onClick={() => void saveCorrection()}
                    >
                      {t('Save correction')}
                    </button>
                    <button type="button" className="refresh-devices-button" disabled={!promptDraft.trim()} onClick={() => void copyPrompt()}>
                      {copied ? t('Copied') : t('Copy prompt')}
                    </button>
                    <button
                      type="button"
                      className="refresh-devices-button"
                      disabled={!selectedRecord || isSaving || !promptDraft.trim()}
                      onClick={() => void createTaskFromThought()}
                    >
                      {t('Create task')}
                    </button>
                    <button
                      type="button"
                      className="refresh-devices-button"
                      disabled={!selectedRecord || isSaving}
                      onClick={() => void splitRequirementsIntoTasks()}
                    >
                      {t('Split requirements')}
                    </button>
                    {selectedRecord?.user_corrections ? (
                      <button
                        type="button"
                        className="refresh-devices-button"
                        disabled={isSaving}
                        onClick={() => void restoreGeneratedPrompt()}
                      >
                        {t('Restore generated prompt')}
                      </button>
                    ) : null}
                  </footer>
                </div>
              )}
            </section>
          ) : null}
        </div>

        <aside className="thought-history-panel">
          <header><span className="thought-step">{t('LOCAL HISTORY')}</span><h2>{t('Recent tasks')}</h2></header>
          {history.length === 0 ? <p className="thought-history-empty">{t('Your processed thoughts will appear here.')}</p> : (
            <ol>
              {history.map((record) => (
                <li key={record.id}>
                  <button
                    type="button"
                    className={selectedRecord?.id === record.id ? 'thought-history-item is-selected' : 'thought-history-item'}
                    onClick={() => openHistoryRecord(record)}
                  >
                    <span className={`thought-history-dot is-${record.status}`} />
                    <strong>{record.user_corrections || record.generated_prompt || record.clarification_question || record.cleaned_thought}</strong>
                    <small>
                      {formatHistoryDate(record.created_at, language)}
                      {record.project_name ? ` · ${record.project_name}` : ''}
                    </small>
                  </button>
                </li>
              ))}
            </ol>
          )}
          <section className="thought-task-list">
            <header><span className="thought-step">{t('PROJECT TASKS')}</span><h3>{t('Tasks')}</h3></header>
            {tasks.length === 0 ? (
              <p className="thought-history-empty">{t('Create a task from a ready prompt.')}</p>
            ) : (
              <ol>
                {tasks.map((task) => (
                  <li key={task.id}>
                    <button type="button" onClick={() => void openTask(task)}>
                      <strong>{task.title}</strong>
                      <small>{t(task.status)}</small>
                    </button>
                  </li>
                ))}
              </ol>
            )}
            {selectedTaskId !== null ? (
              <div className="thought-task-editor">
                <label><span>{t('Task title')}</span><input value={taskDraft.title} onChange={(event) => setTaskDraft({ ...taskDraft, title: event.currentTarget.value })} /></label>
                <label><span>{t('Description')}</span><textarea rows={3} value={taskDraft.description} onChange={(event) => setTaskDraft({ ...taskDraft, description: event.currentTarget.value })} /></label>
                <label><span>{t('Prompt')}</span><textarea rows={5} value={taskDraft.prompt} onChange={(event) => setTaskDraft({ ...taskDraft, prompt: event.currentTarget.value })} /></label>
                <label><span>{t('Move to project')}</span>
                  <select
                    value={tasks.find((task) => task.id === selectedTaskId)?.project_id ?? ''}
                    onChange={(event) => void moveTask(event.currentTarget.value ? Number(event.currentTarget.value) : null)}
                  >
                    <option value="">{t('No project')}</option>
                    {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
                  </select>
                </label>
                <div className="thought-task-actions">
                  <button type="button" className="retry-button" disabled={isSaving} onClick={() => void saveTask()}>{t('Save task')}</button>
                  <button type="button" className="refresh-devices-button" disabled={isSaving} onClick={() => void deleteTask()}>{t('Delete task')}</button>
                  {selectedRecord ? (
                    <button
                      type="button"
                      className="refresh-devices-button"
                      disabled={isSaving}
                      onClick={() => void mergeSelectedThought(selectedTaskId)}
                    >
                      {t('Merge current thought')}
                    </button>
                  ) : null}
                </div>
                {taskHistory.length > 0 ? (
                  <ol className="thought-task-history">
                    {taskHistory.map((entry) => (
                      <li key={entry.id}><strong>{t(entry.action)}</strong><small>{entry.details}</small></li>
                    ))}
                  </ol>
                ) : null}
              </div>
            ) : null}
          </section>
        </aside>
      </div>
    </div>
  )
}

function ClarificationHistory({
  record,
  t,
}: {
  record: ThoughtRecord
  t: (message: string) => string
}) {
  let entries: Array<{ question: string; answer: string; createdAt: string }> = []
  try {
    const parsed: unknown = JSON.parse(record.clarification_history)
    if (!Array.isArray(parsed) || !parsed.every(isClarificationEntry)) {
      throw new Error('Invalid clarification entries')
    }
    entries = parsed
  } catch {
    return <p className="inline-error">{t('Could not read the clarification history.')}</p>
  }
  if (entries.length === 0) return null
  return (
    <ol className="thought-clarification-history">
      {entries.map((entry, index) => (
        <li key={`${entry.createdAt}:${index}`}><strong>{entry.question}</strong><p>{entry.answer}</p></li>
      ))}
    </ol>
  )
}

function parseStringList(value: string): string[] {
  const parsed: unknown = JSON.parse(value)
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) {
    throw new Error('The saved thought contains invalid requirement data.')
  }
  return parsed
}

function isClarificationEntry(
  value: unknown,
): value is { question: string; answer: string; createdAt: string } {
  return typeof value === 'object'
    && value !== null
    && 'question' in value
    && 'answer' in value
    && 'createdAt' in value
    && typeof value.question === 'string'
    && typeof value.answer === 'string'
    && typeof value.createdAt === 'string'
}

function formatHistoryDate(value: string, language: 'en' | 'ru'): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString(language === 'ru' ? 'ru-RU' : 'en-US', {
      dateStyle: 'short',
      timeStyle: 'short',
    })
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}
