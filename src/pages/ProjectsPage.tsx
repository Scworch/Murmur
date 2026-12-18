import { useCallback, useEffect, useMemo, useState } from 'react'
import { listen } from '@tauri-apps/api/event'
import { open } from '@tauri-apps/plugin-dialog'
import { generateLlmText } from '../commands/llm'
import {
  createProject,
  deleteProject,
  indexProject,
  listProjectSessions,
  listProjects,
  listUnassignedSessions,
  moveSessionToProject,
  readProjectTerms,
  updateProject,
  updateProjectIndexStatus,
  writeProjectTerms,
} from '../database/client'
import { useInterfaceLanguage, useTranslate } from '../i18n'
import type {
  AppSettings,
  ProjectIndexProgress,
  ProjectIndexResult,
  ProjectRecord,
  ProjectTerm,
  SessionRecord,
} from '../types'

interface ProjectsPageProps {
  activeProjectId: number | null
  onActiveProjectChange: (id: number | null) => void
  isDesktopApp: boolean
  settings: AppSettings
}

function selectedTermSuggestions(response: string, candidates: ProjectTerm[]): ProjectTerm[] {
  const fencedJson = response.match(/```(?:json)?\s*([\s\S]*?)```/i)?.[1]
  let parsed: unknown
  try {
    parsed = JSON.parse(fencedJson ?? response)
  } catch {
    throw new Error('The local model returned invalid term suggestions.')
  }
  if (!parsed || typeof parsed !== 'object' || !('selected_terms' in parsed)) {
    throw new Error('The local model returned invalid term suggestions.')
  }
  const selected = (parsed as { selected_terms?: unknown }).selected_terms
  if (!Array.isArray(selected) || selected.some((term) => typeof term !== 'string')) {
    throw new Error('The local model returned invalid term suggestions.')
  }
  const byName = new Map(candidates.map((term) => [term.term.trim().toLocaleLowerCase(), term]))
  const uniqueTerms = new Set(selected.map((term: string) => term.trim().toLocaleLowerCase()))
  const result = [...uniqueTerms]
    .map((term) => byName.get(term))
    .filter((term): term is ProjectTerm => term !== undefined)
  if (result.length === 0) {
    throw new Error('The local model did not select any project-specific terms.')
  }
  return result
}

function elapsedLabel(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  const remainingSeconds = seconds % 60
  return minutes > 0
    ? `${minutes}:${remainingSeconds.toString().padStart(2, '0')}`
    : `${remainingSeconds}s`
}

export function ProjectsPage({
  activeProjectId,
  onActiveProjectChange,
  isDesktopApp,
  settings,
}: ProjectsPageProps) {
  const t = useTranslate()
  const language = useInterfaceLanguage()
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [selectedId, setSelectedId] = useState<number | null>(activeProjectId)
  const [sessions, setSessions] = useState<SessionRecord[]>([])
  const [unassigned, setUnassigned] = useState<SessionRecord[]>([])
  const [terms, setTerms] = useState<ProjectTerm[]>([])
  const [newName, setNewName] = useState('')
  const [newPath, setNewPath] = useState('')
  const [termDraft, setTermDraft] = useState({ term: '', aliases: '', description: '' })
  const [editing, setEditing] = useState<ProjectRecord | null>(null)
  const [indexResult, setIndexResult] = useState<ProjectIndexResult | null>(null)
  const [indexProgress, setIndexProgress] = useState<ProjectIndexProgress | null>(null)
  const [indexStartedAt, setIndexStartedAt] = useState<number | null>(null)
  const [progressClock, setProgressClock] = useState(0)
  const [refiningTerms, setRefiningTerms] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const selectedProject = useMemo(
    () => projects.find((project) => project.id === selectedId) ?? null,
    [projects, selectedId],
  )

  const refreshProjects = useCallback(async (): Promise<ProjectRecord[]> => {
    const nextProjects = await listProjects()
    setProjects(nextProjects)
    if (selectedId !== null && !nextProjects.some((project) => project.id === selectedId)) {
      setSelectedId(nextProjects[0]?.id ?? null)
    }
    return nextProjects
  }, [selectedId])

  const refreshProjectData = useCallback(async (project: ProjectRecord) => {
    const [projectSessions, freeSessions, projectTerms] = await Promise.all([
      listProjectSessions(project.id),
      listUnassignedSessions(),
      readProjectTerms(project.id, project.repository_path),
    ])
    setSessions(projectSessions)
    setUnassigned(freeSessions)
    setTerms(projectTerms)
  }, [])

  const selectProject = useCallback(async (project: ProjectRecord | null) => {
    setSelectedId(project?.id ?? null)
    setEditing(project ? { ...project, excluded_directories: [...project.excluded_directories] } : null)
    setError(null)
    setIndexResult(null)
    setIndexProgress(null)
    setIndexStartedAt(null)
    if (project) {
      try {
        await refreshProjectData(project)
      } catch (reason) {
        setIndexProgress(null)
        setError(errorMessage(reason))
      }
    } else {
      setSessions([])
      setTerms([])
      try {
        setUnassigned(await listUnassignedSessions())
      } catch (reason) {
        setError(errorMessage(reason))
      }
    }
  }, [refreshProjectData])

  useEffect(() => {
    if (!isDesktopApp) return
    let active = true
    void listProjects()
      .then(async (nextProjects) => {
        if (!active) return
        setProjects(nextProjects)
        const selected = nextProjects.find((project) => project.id === activeProjectId)
          ?? nextProjects[0]
        setSelectedId(selected?.id ?? null)
        if (selected) {
          setEditing({
            ...selected,
            excluded_directories: [...selected.excluded_directories],
          })
          const [projectSessions, freeSessions, projectTerms] = await Promise.all([
            listProjectSessions(selected.id),
            listUnassignedSessions(),
            readProjectTerms(selected.id, selected.repository_path),
          ])
          if (!active) return
          setSessions(projectSessions)
          setUnassigned(freeSessions)
          setTerms(projectTerms)
        } else {
          const freeSessions = await listUnassignedSessions()
          if (active) setUnassigned(freeSessions)
        }
      })
      .catch((reason: unknown) => {
        if (active) setError(errorMessage(reason))
      })
    return () => { active = false }
  }, [activeProjectId, isDesktopApp])

  useEffect(() => {
    if (!isDesktopApp || selectedId === null) return
    let active = true
    let unlisten: (() => void) | undefined
    void listen<ProjectIndexProgress>('project-index-progress', (event) => {
      if (active && event.payload.projectId === selectedId) {
        setIndexProgress(event.payload)
      }
    }).then((stop) => {
      if (active) unlisten = stop
      else stop()
    }).catch((reason: unknown) => {
      if (active) setError(errorMessage(reason))
    })
    return () => {
      active = false
      unlisten?.()
    }
  }, [isDesktopApp, selectedId])

  useEffect(() => {
    if (indexStartedAt === null) return
    const timer = window.setInterval(() => setProgressClock(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [indexStartedAt])

  const chooseRepository = async () => {
    setError(null)
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: t('Choose project repository'),
      })
      if (typeof selected === 'string') setNewPath(selected)
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  const addProject = async () => {
    if (!newName.trim() || !newPath.trim()) {
      setError(t('Enter a project name and choose its repository directory.'))
      return
    }
    setBusy(true)
    setError(null)
    try {
      const id = await createProject(newName, newPath)
      const next = await listProjects()
      setProjects(next)
      const created = next.find((project) => project.id === id)
      if (created) await selectProject(created)
      onActiveProjectChange(id)
      setNewName('')
      setNewPath('')
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setIndexStartedAt(null)
      setBusy(false)
    }
  }

  const refineTermsWithModel = async () => {
    if (!selectedProject || !settings.llmModel || terms.length === 0) return
    setBusy(true)
    setRefiningTerms(true)
    setError(null)
    try {
      const candidates = terms.map((term) => term.term)
      const prompt = [
        'Curate a compact glossary for this software project.',
        'Select only terms from the candidate list that are distinctive project components, domain vocabulary, technical abbreviations, or names useful for coding tasks and speech recognition.',
        'Exclude generic programming words, common technologies, ordinary documentation vocabulary, and incidental symbols.',
        'Do not invent, rename, or add terms. Return only valid JSON with this shape: {"selected_terms":["exact candidate term"]}.',
        `Project: ${selectedProject.name}`,
        `Description: ${selectedProject.description || 'Not provided'}`,
        `Candidates: ${JSON.stringify(candidates)}`,
      ].join('\n')
      const response = await generateLlmText(
        settings.llmProvider,
        settings.llmEndpoint,
        settings.llmModel,
        prompt,
        {
          temperature: 0.1,
          topP: 0.8,
          contextLength: Math.min(settings.llmContextLength, 8192),
        },
      )
      setTerms(selectedTermSuggestions(response, terms))
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setRefiningTerms(false)
      setBusy(false)
    }
  }

  const saveProject = async () => {
    if (!editing) return
    setBusy(true)
    setError(null)
    try {
      await updateProject(editing.id, editing)
      await refreshProjects()
      setEditing({ ...editing, excluded_directories: [...editing.excluded_directories] })
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const removeProject = async () => {
    if (!selectedProject || !window.confirm(t('Delete this project record? Its repository and local index files will not be deleted.'))) return
    setBusy(true)
    setError(null)
    try {
      await deleteProject(selectedProject.id)
      const next = await listProjects()
      setProjects(next)
      const nextId = next[0]?.id ?? null
      const nextProject = next.find((project) => project.id === nextId)
      await selectProject(nextProject ?? null)
      if (activeProjectId === selectedProject.id) onActiveProjectChange(null)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const runIndex = async (fullReindex: boolean) => {
    if (!selectedProject) return
    setBusy(true)
    setError(null)
    setIndexResult(null)
    setIndexStartedAt(Date.now())
    setProgressClock(Date.now())
    setIndexProgress({
      projectId: selectedProject.id,
      stage: 'scanning',
      completedFiles: 0,
      totalFiles: 0,
      percent: null,
      elapsedSeconds: 0,
    })
    setEditing((current) => current && current.id === selectedProject.id
      ? { ...current, index_status: 'indexing' }
      : current)
    try {
      await updateProjectIndexStatus(
        selectedProject.id,
        'indexing',
        selectedProject.last_indexed_at,
        selectedProject.file_count,
      )
      const result = await indexProject(selectedProject, fullReindex)
      setIndexResult(result)
      await updateProjectIndexStatus(selectedProject.id, 'ready', result.indexedAt, result.fileCount)
      const nextProjects = await refreshProjects()
      const updatedProject = nextProjects.find((project) => project.id === selectedProject.id)
      if (updatedProject) {
        setEditing((current) => current && current.id === updatedProject.id
          ? {
            ...current,
            index_status: updatedProject.index_status,
            last_indexed_at: updatedProject.last_indexed_at,
            file_count: updatedProject.file_count,
          }
          : current)
      }
      setTerms(result.terms)
    } catch (reason) {
      setError(errorMessage(reason))
      try {
        await updateProjectIndexStatus(selectedProject.id, 'error', selectedProject.last_indexed_at, selectedProject.file_count)
        const nextProjects = await refreshProjects()
        const updatedProject = nextProjects.find((project) => project.id === selectedProject.id)
        if (updatedProject) {
          setEditing((current) => current && current.id === updatedProject.id
            ? { ...current, index_status: updatedProject.index_status }
            : current)
        }
      } catch (statusReason) {
        setError(`${errorMessage(reason)} ${t('Could not update project status:')} ${errorMessage(statusReason)}`)
      }
    } finally {
      setBusy(false)
    }
  }

  const saveTerms = async () => {
    if (!selectedProject) return
    setBusy(true)
    setError(null)
    try {
      await writeProjectTerms(selectedProject.id, selectedProject.repository_path, terms)
      const saved = await readProjectTerms(selectedProject.id, selectedProject.repository_path)
      setTerms(saved)
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const addTerm = () => {
    const term = termDraft.term.trim()
    if (!term) return
    setTerms((current) => [
      ...current.filter((item) => item.term.toLowerCase() !== term.toLowerCase()),
      {
        term,
        aliases: termDraft.aliases.split(',').map((alias) => alias.trim()).filter(Boolean),
        description: termDraft.description.trim(),
        manual: true,
      },
    ])
    setTermDraft({ term: '', aliases: '', description: '' })
  }

  const editTerm = (index: number, patch: Partial<ProjectTerm>) => {
    setTerms((current) => current.map((term, itemIndex) => (
      itemIndex === index
        ? { ...term, ...patch, manual: true }
        : term
    )))
  }

  const changeSessionProject = async (sessionId: number, projectId: number | null) => {
    setError(null)
    try {
      await moveSessionToProject(sessionId, projectId)
      if (selectedProject) await refreshProjectData(selectedProject)
      else setUnassigned(await listUnassignedSessions())
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  if (!isDesktopApp) {
    return (
      <div className="page projects-page">
        <header className="page-heading"><div><h1>{t('Projects')}</h1></div></header>
        <section className="state-panel tone-warning"><p>{t('Open Murmur desktop to manage local projects and repository indexes.')}</p></section>
      </div>
    )
  }

  return (
    <div className="page projects-page" data-debug-name="Page / Projects">
      <header className="page-heading">
        <div>
          <h1>{t('Projects')}</h1>
          <p className="page-description">{t('Keep project history and codebase knowledge separate on this device.')}</p>
        </div>
        <label className="project-active-picker">
          <span>{t('Active project')}</span>
          <select
            value={activeProjectId ?? ''}
            onChange={(event) => onActiveProjectChange(event.currentTarget.value ? Number(event.currentTarget.value) : null)}
          >
            <option value="">{t('No project')}</option>
            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </label>
      </header>

      {error ? <p className="inline-error" role="alert">{t(error)}</p> : null}
      <section className="project-create-panel">
        <h2>{t('Add project')}</h2>
        <div className="project-create-controls">
          <label><span>{t('Project name')}</span><input value={newName} onChange={(event) => setNewName(event.currentTarget.value)} /></label>
          <label className="project-path-field"><span>{t('Repository directory')}</span><input value={newPath} onChange={(event) => setNewPath(event.currentTarget.value)} /></label>
          <button type="button" className="refresh-devices-button" onClick={() => void chooseRepository()}>{t('Browse')}</button>
          <button type="button" className="retry-button" disabled={busy} onClick={() => void addProject()}>{t('Create project')}</button>
        </div>
      </section>

      <div className="projects-layout">
        <nav className="project-list" aria-label={t('Projects')}>
          <h2>{t('Your projects')}</h2>
          {projects.length === 0 ? <p>{t('No projects yet')}</p> : null}
          {projects.map((project) => (
            <button
              type="button"
              key={project.id}
              className={`project-list-item${project.id === selectedId ? ' is-selected' : ''}`}
              onClick={() => { void selectProject(project) }}
            >
              <strong>{project.name}</strong>
              <small>{project.repository_path}</small>
              <span>{t(project.index_status)} · {project.file_count} {t('files indexed')}</span>
            </button>
          ))}
          <button type="button" className="project-no-selection" onClick={() => { void selectProject(null) }}>{t('Unassigned sessions')}</button>
        </nav>

        <section className="project-workspace">
          {editing ? (
            <>
              <header className="project-detail-heading">
                <div><h2>{editing.name}</h2><p>{editing.repository_path}</p></div>
                <div className="project-header-actions">
                  <button type="button" className="retry-button" onClick={() => onActiveProjectChange(editing.id)}>
                    {activeProjectId === editing.id ? t('Active project') : t('Set active')}
                  </button>
                  <button type="button" className="refresh-devices-button project-delete-button" disabled={busy} onClick={() => void removeProject()}>{t('Delete project')}</button>
                </div>
              </header>
              <div className="project-edit-grid">
                <label><span>{t('Project name')}</span><input value={editing.name} onChange={(event) => setEditing({ ...editing, name: event.currentTarget.value })} /></label>
                <label><span>{t('Repository directory')}</span><input value={editing.repository_path} onChange={(event) => setEditing({ ...editing, repository_path: event.currentTarget.value })} /></label>
                <label className="project-wide-field"><span>{t('Project description')}</span><textarea rows={2} value={editing.description} onChange={(event) => setEditing({ ...editing, description: event.currentTarget.value })} /></label>
                <label className="project-wide-field"><span>{t('Excluded directories or patterns')}</span><textarea rows={2} value={editing.excluded_directories.join('\n')} onChange={(event) => setEditing({
                  ...editing,
                  excluded_directories: event.currentTarget.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean),
                })} /></label>
                <button type="button" className="retry-button" disabled={busy} onClick={() => void saveProject()}>{t('Save project settings')}</button>
              </div>

              <section className="project-index-panel">
                <header><div><h3>{t('Codebase index')}</h3><p>{t('Manual local analysis; source files are not copied into the index.')}</p></div>
                  <span className={`project-index-state is-${editing.index_status}`}>{t(editing.index_status)}</span>
                </header>
                <p>{t('Last updated')}: {formatDate(editing.last_indexed_at, language)}</p>
                <div className="project-index-actions">
                  <button type="button" className="retry-button" disabled={busy} onClick={() => void runIndex(false)}>{t('Update index')}</button>
                  <button type="button" className="refresh-devices-button" disabled={busy} onClick={() => void runIndex(true)}>{t('Rebuild index')}</button>
                </div>
                {indexProgress ? (
                  <div className="project-index-progress" role="status" aria-live="polite">
                    <div className="project-index-progress-heading">
                      <strong>{t({
                        scanning: 'Scanning repository…',
                        reading: 'Reading project files…',
                        analyzing: 'Analyzing project files…',
                        writing: 'Saving project index…',
                        complete: 'Indexing complete',
                      }[indexProgress.stage])}</strong>
                      <span>{elapsedLabel(Math.max(
                        indexProgress.elapsedSeconds,
                        indexStartedAt === null ? 0 : Math.floor((progressClock - indexStartedAt) / 1000),
                      ))}</span>
                    </div>
                    {indexProgress.percent === null ? (
                      <div className="project-index-progress-track is-indeterminate"><span /></div>
                    ) : (
                      <div
                        className="project-index-progress-track"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={indexProgress.percent}
                        aria-label={t('Approximate index progress')}
                      >
                        <span style={{ width: `${indexProgress.percent}%` }} />
                      </div>
                    )}
                    <small>
                      {indexProgress.stage === 'scanning'
                        ? t('Scanning {count} paths so far…').replace('{count}', String(indexProgress.completedFiles))
                        : indexProgress.totalFiles > 0
                          ? t('{done} of {total} files').replace('{done}', String(indexProgress.completedFiles)).replace('{total}', String(indexProgress.totalFiles))
                          : t('Preparing index details…')}
                      {indexProgress.percent === null ? '' : ` · ~${indexProgress.percent}%`}
                    </small>
                  </div>
                ) : null}
                {indexResult ? (
                  <p role="status">{t('Indexed {count} files; {changed} changed and {removed} removed.')
                    .replace('{count}', String(indexResult.fileCount))
                    .replace('{changed}', String(indexResult.changedFiles))
                    .replace('{removed}', String(indexResult.removedFiles))}</p>
                ) : null}
              </section>

              <section className="project-terms-panel">
                <header><div><h3>{t('Project terms')}</h3><p>{t('Add names, acronyms, and ASR variants unique to this project.')}</p></div>
                  <div className="project-term-actions">
                    <button type="button" className="refresh-devices-button" disabled={busy || !settings.llmModel || terms.length === 0} onClick={() => void refineTermsWithModel()}>
                      {t(refiningTerms ? 'Reviewing terms…' : 'Review terms with local model')}
                    </button>
                    <button type="button" className="refresh-devices-button" disabled={busy} onClick={() => void saveTerms()}>{t('Save terms')}</button>
                  </div>
                </header>
                <div className="project-term-add">
                  <label><span>{t('Term')}</span><input value={termDraft.term} onChange={(event) => setTermDraft({ ...termDraft, term: event.currentTarget.value })} /></label>
                  <label><span>{t('ASR aliases, comma-separated')}</span><input value={termDraft.aliases} onChange={(event) => setTermDraft({ ...termDraft, aliases: event.currentTarget.value })} /></label>
                  <label><span>{t('Meaning')}</span><input value={termDraft.description} onChange={(event) => setTermDraft({ ...termDraft, description: event.currentTarget.value })} /></label>
                  <button type="button" className="retry-button" onClick={addTerm}>{t('Add term')}</button>
                </div>
                <ul className="project-term-list">
                  {terms.map((term, index) => (
                    <li key={`${term.term}:${index}`}>
                      <input aria-label={t('Term')} value={term.term} onChange={(event) => editTerm(index, { term: event.currentTarget.value })} />
                      <input aria-label={t('ASR aliases, comma-separated')} value={term.aliases.join(', ')} onChange={(event) => editTerm(index, { aliases: event.currentTarget.value.split(',').map((alias) => alias.trim()).filter(Boolean) })} />
                      <input aria-label={t('Meaning')} value={term.description} onChange={(event) => editTerm(index, { description: event.currentTarget.value })} />
                      <button type="button" className="refresh-devices-button" aria-label={`${t('Remove')} ${term.term}`} onClick={() => setTerms((current) => current.filter((_, itemIndex) => itemIndex !== index))}>{t('Remove')}</button>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          ) : (
            <section className="project-session-history">
              <h2>{t('Unassigned sessions')}</h2>
              {renderSessions(unassigned, projects, t, (id, projectId) => void changeSessionProject(id, projectId))}
            </section>
          )}

          {editing ? (
            <section className="project-session-history">
              <h3>{t('Project history')}</h3>
              {renderSessions(sessions, projects, t, (id, projectId) => void changeSessionProject(id, projectId))}
            </section>
          ) : null}
        </section>
      </div>
    </div>
  )
}

function renderSessions(
  sessions: SessionRecord[],
  projects: ProjectRecord[],
  t: (message: string) => string,
  onMove: (sessionId: number, projectId: number | null) => void,
) {
  if (sessions.length === 0) return <p>{t('No sessions in this group.')}</p>
  return (
    <ul className="project-session-list">
      {sessions.map((session) => (
        <li key={session.id}>
          <div><strong>{session.title}</strong><small>{session.started_at} · {session.status}</small></div>
          <select aria-label={`${t('Move session')} ${session.title}`} value={session.project_id ?? ''} onChange={(event) => onMove(session.id, event.currentTarget.value ? Number(event.currentTarget.value) : null)}>
            <option value="">{t('No project')}</option>
            {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
          </select>
        </li>
      ))}
    </ul>
  )
}

function formatDate(value: string | null, language: 'en' | 'ru'): string {
  if (!value) return '—'
  const numeric = Number(value)
  const date = Number.isFinite(numeric) ? new Date(numeric * 1000) : new Date(value)
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString(language === 'ru' ? 'ru-RU' : 'en-US')
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason)
}
