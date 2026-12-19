import { invoke, isTauri } from '@tauri-apps/api/core'
import Database from '@tauri-apps/plugin-sql'
import type { ProjectRecord, ProjectTask, ProjectTerm, TaskHistoryEntry, ThoughtGenerationResult, ThoughtRecord } from '../types'

let database: Database | null = null

export async function initializeDatabase(): Promise<Database> {
  if (!isTauri()) {
    throw new Error('SQLite is available only in the Murmur desktop app.')
  }

  if (!database) {
    database = await Database.load('sqlite:murmur.db')
  }
  return database
}

export async function listSessions() {
  const db = await initializeDatabase()
  return db.select<Array<import('../types').SessionRecord>>(
    'SELECT sessions.id, sessions.title, sessions.started_at, sessions.ended_at, sessions.duration_seconds, sessions.status, sessions.recording_mode, sessions.asr_provider, sessions.asr_backend, sessions.active, sessions.created_at, sessions.updated_at, sessions.project_id, projects.name AS project_name FROM sessions LEFT JOIN projects ON projects.id = sessions.project_id ORDER BY sessions.created_at DESC',
  )
}

export async function createRecordingSession(
  title: string,
  recordingMode: 'Always Listening' | 'Push to talk',
  asrProvider: 'whisper' | 'qwen3',
  asrBackend: string | null,
  projectId: number | null,
): Promise<number> {
  const db = await initializeDatabase()
  await db.execute(
    'UPDATE sessions SET active = 0, status = CASE WHEN status = ? THEN ? ELSE status END, updated_at = datetime(?) WHERE active = 1',
    ['recording', 'interrupted', new Date().toISOString()],
  )
  const result = await db.execute(
    'INSERT INTO sessions (title, started_at, duration_seconds, status, recording_mode, asr_provider, asr_backend, active, project_id) VALUES (?, ?, 0, ?, ?, ?, ?, 1, ?)',
    [title, new Date().toISOString(), 'recording', recordingMode, asrProvider, asrBackend, projectId],
  )
  return Number(result.lastInsertId)
}

export async function finishRecordingSession(sessionId: number, durationSeconds: number): Promise<void> {
  const db = await initializeDatabase()
  await db.execute(
    'UPDATE sessions SET ended_at = ?, duration_seconds = ?, status = ?, active = 0, updated_at = ? WHERE id = ?',
    [new Date().toISOString(), durationSeconds, 'completed', new Date().toISOString(), sessionId],
  )
}

export async function renameSession(sessionId: number, title: string): Promise<void> {
  const db = await initializeDatabase()
  await db.execute(
    'UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?',
    [title, new Date().toISOString(), sessionId],
  )
}

export async function deleteSession(sessionId: number): Promise<void> {
  const db = await initializeDatabase()
  await db.execute('DELETE FROM sessions WHERE id = ?', [sessionId])
}


export async function listProjects(): Promise<ProjectRecord[]> {
  const db = await initializeDatabase()
  const projects = await db.select<Array<Omit<ProjectRecord, 'excluded_directories'> & { excluded_directories: string }>>(
    'SELECT * FROM projects ORDER BY updated_at DESC, name COLLATE NOCASE',
  )
  return projects.map((project) => {
    let excludedDirectories: string[]
    try {
      const parsed: unknown = JSON.parse(project.excluded_directories)
      excludedDirectories = Array.isArray(parsed)
        ? parsed.filter((directory): directory is string => typeof directory === 'string')
        : []
    } catch (reason) {
      throw new Error(`Project ${project.name} has invalid exclusion settings: ${String(reason)}`)
    }
    return { ...project, excluded_directories: excludedDirectories }
  })
}

export async function createProject(name: string, repositoryPath: string): Promise<number> {
  const db = await initializeDatabase()
  const result = await db.execute(
    'INSERT INTO projects (name, repository_path) VALUES (?, ?)',
    [name.trim(), repositoryPath.trim()],
  )
  return Number(result.lastInsertId)
}

export async function updateProject(
  projectId: number,
  updates: Pick<ProjectRecord, 'name' | 'repository_path' | 'description' | 'excluded_directories'>,
): Promise<void> {
  const db = await initializeDatabase()
  await db.execute(
    'UPDATE projects SET name = ?, repository_path = ?, description = ?, excluded_directories = ?, updated_at = ? WHERE id = ?',
    [
      updates.name.trim(),
      updates.repository_path.trim(),
      updates.description.trim(),
      JSON.stringify(updates.excluded_directories),
      new Date().toISOString(),
      projectId,
    ],
  )
}

export async function deleteProject(projectId: number): Promise<void> {
  const db = await initializeDatabase()
  await db.execute('DELETE FROM projects WHERE id = ?', [projectId])
}

export async function updateProjectIndexStatus(
  projectId: number,
  status: ProjectRecord['index_status'],
  indexedAt: string | null,
  fileCount: number,
): Promise<void> {
  const db = await initializeDatabase()
  await db.execute(
    'UPDATE projects SET index_status = ?, last_indexed_at = ?, file_count = ?, updated_at = ? WHERE id = ?',
    [status, indexedAt, fileCount, new Date().toISOString(), projectId],
  )
}

export async function listProjectSessions(projectId: number): Promise<Array<import('../types').SessionRecord>> {
  const db = await initializeDatabase()
  return db.select<Array<import('../types').SessionRecord>>(
    'SELECT sessions.id, sessions.title, sessions.started_at, sessions.ended_at, sessions.duration_seconds, sessions.status, sessions.recording_mode, sessions.asr_provider, sessions.asr_backend, sessions.active, sessions.created_at, sessions.updated_at, sessions.project_id, projects.name AS project_name FROM sessions LEFT JOIN projects ON projects.id = sessions.project_id WHERE sessions.project_id = ? ORDER BY sessions.created_at DESC',
    [projectId],
  )
}

export async function listUnassignedSessions(): Promise<Array<import('../types').SessionRecord>> {
  const db = await initializeDatabase()
  return db.select<Array<import('../types').SessionRecord>>(
    'SELECT sessions.id, sessions.title, sessions.started_at, sessions.ended_at, sessions.duration_seconds, sessions.status, sessions.recording_mode, sessions.asr_provider, sessions.asr_backend, sessions.active, sessions.created_at, sessions.updated_at, sessions.project_id, NULL AS project_name FROM sessions WHERE sessions.project_id IS NULL ORDER BY sessions.created_at DESC',
  )
}

export async function writeProjectTerms(
  projectId: number,
  repositoryPath: string,
  terms: ProjectTerm[],
): Promise<void> {
  if (!isTauri()) throw new Error('Project indexing is only available in the Murmur desktop app.')
  await invoke('write_project_terms', { projectId, repositoryPath, terms })
}

export async function readProjectTerms(
  projectId: number,
  repositoryPath: string,
): Promise<ProjectTerm[]> {
  if (!isTauri()) throw new Error('Project indexing is only available in the Murmur desktop app.')
  return invoke('read_project_terms', { projectId, repositoryPath })
}

export async function indexProject(
  project: ProjectRecord,
  fullReindex: boolean,
): Promise<import('../types').ProjectIndexResult> {
  if (!isTauri()) throw new Error('Project indexing is only available in the Murmur desktop app.')
  return invoke('index_project', {
    projectId: project.id,
    repositoryPath: project.repository_path,
    excludedDirectories: project.excluded_directories,
    projectDescription: project.description,
    fullReindex,
  })
}

export async function moveSessionToProject(sessionId: number, projectId: number | null): Promise<void> {
  const db = await initializeDatabase()
  await db.execute(
    'UPDATE sessions SET project_id = ?, updated_at = ? WHERE id = ?',
    [projectId, new Date().toISOString(), sessionId],
  )
}

export async function listThoughtRecords(limit = 30): Promise<ThoughtRecord[]> {
  const db = await initializeDatabase()
  return db.select<ThoughtRecord[]>(
    'SELECT thoughts.*, projects.name AS project_name FROM thoughts LEFT JOIN projects ON projects.id = thoughts.project_id ORDER BY thoughts.created_at DESC, thoughts.id DESC LIMIT ?',
    [Math.min(100, Math.max(1, Math.trunc(limit)))],
  )
}

export async function createThoughtRecord(
  originalTranscript: string,
  result: ThoughtGenerationResult,
  projectId: number | null,
  sessionId: number | null,
  clarificationHistory: ClarificationEntry[] = [],
): Promise<number> {
  const db = await initializeDatabase()
  const status = result.clarificationNeeded ? 'clarification_needed' : 'ready'
  const saved = await db.execute(
    'INSERT INTO thoughts (original_transcript, cleaned_thought, intent, requirements, constraints, generated_prompt, clarification_question, clarification_summary, clarification_options, clarification_history, status, project_id, session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [
      originalTranscript,
      result.cleanedThought,
      result.intent,
      JSON.stringify(result.requirements),
      JSON.stringify(result.constraints),
      result.generatedPrompt,
      result.clarificationQuestion,
      result.clarificationSummary,
      JSON.stringify(result.clarificationOptions),
      JSON.stringify(clarificationHistory),
      status,
      projectId,
      sessionId,
    ],
  )
  return Number(saved.lastInsertId)
}

export async function updateThoughtCorrection(thoughtId: number, correction: string): Promise<void> {
  const db = await initializeDatabase()
  await db.execute(
    'UPDATE thoughts SET user_corrections = ?, updated_at = datetime(?) WHERE id = ?',
    [correction, new Date().toISOString(), thoughtId],
  )
}

export interface ClarificationEntry {
  question: string
  answer: string
  createdAt: string
}

export async function appendThoughtClarification(
  thoughtId: number,
  question: string,
  answer: string,
): Promise<ClarificationEntry[]> {
  const db = await initializeDatabase()
  const rows = await db.select<Array<{ clarification_history: string }>>(
    'SELECT clarification_history FROM thoughts WHERE id = ?',
    [thoughtId],
  )
  if (!rows[0]) throw new Error('The thought record no longer exists.')
  let history: ClarificationEntry[]
  try {
    const parsed: unknown = JSON.parse(rows[0].clarification_history)
    if (!Array.isArray(parsed)) throw new Error('expected a list')
    if (!parsed.every(isClarificationEntry)) {
      throw new Error('one or more entries have an invalid shape')
    }
    history = parsed
  } catch (reason) {
    throw new Error(`The clarification history is invalid: ${String(reason)}`)
  }
  history.push({ question, answer, createdAt: new Date().toISOString() })
  await db.execute(
    'UPDATE thoughts SET clarification_history = ?, updated_at = datetime(?) WHERE id = ?',
    [JSON.stringify(history), new Date().toISOString(), thoughtId],
  )
  return history
}

export async function cancelThoughtClarification(thoughtId: number): Promise<void> {
  const db = await initializeDatabase()
  await db.execute(
    'UPDATE thoughts SET clarification_cancelled = 1, status = ?, updated_at = ? WHERE id = ?',
    ['cancelled', new Date().toISOString(), thoughtId],
  )
}

export async function listProjectTasks(projectId: number | null): Promise<ProjectTask[]> {
  const db = await initializeDatabase()
  if (projectId === null) {
    return db.select<ProjectTask[]>(
      'SELECT tasks.*, projects.name AS project_name FROM tasks LEFT JOIN projects ON projects.id = tasks.project_id ORDER BY tasks.updated_at DESC',
    )
  }
  return db.select<ProjectTask[]>(
    'SELECT tasks.*, projects.name AS project_name FROM tasks LEFT JOIN projects ON projects.id = tasks.project_id WHERE tasks.project_id = ? ORDER BY tasks.updated_at DESC',
    [projectId],
  )
}

export async function createProjectTask(
  title: string,
  description: string,
  prompt: string,
  projectId: number | null,
  sourceThoughtId: number | null,
  sourceSessionId: number | null,
  preventDuplicate = true,
): Promise<number> {
  const db = await initializeDatabase()
  if (preventDuplicate && sourceThoughtId !== null) {
    const existing = await db.select<Array<{ task_id: number }>>(
      'SELECT task_id FROM task_thought_links WHERE thought_id = ? AND relation = ? LIMIT 1',
      [sourceThoughtId, 'source'],
    )
    if (existing[0]) return existing[0].task_id
  }
  const result = await db.execute(
    'INSERT INTO tasks (title, description, prompt, project_id, source_thought_id, source_session_id) VALUES (?, ?, ?, ?, ?, ?)',
    [title.trim(), description.trim(), prompt.trim(), projectId, sourceThoughtId, sourceSessionId],
  )
  const taskId = Number(result.lastInsertId)
  await recordTaskHistory(taskId, 'created', title.trim())
  if (sourceThoughtId !== null) {
    await db.execute(
      'INSERT OR IGNORE INTO task_thought_links (task_id, thought_id, relation) VALUES (?, ?, ?)',
      [taskId, sourceThoughtId, 'source'],
    )
  }
  return taskId
}

export async function updateProjectTask(
  taskId: number,
  updates: Pick<ProjectTask, 'title' | 'description' | 'prompt' | 'status' | 'project_id'>,
  changeDetail: string,
): Promise<void> {
  const db = await initializeDatabase()
  await db.execute(
    'UPDATE tasks SET title = ?, description = ?, prompt = ?, status = ?, project_id = ?, updated_at = ? WHERE id = ?',
    [
      updates.title.trim(),
      updates.description.trim(),
      updates.prompt.trim(),
      updates.status,
      updates.project_id,
      new Date().toISOString(),
      taskId,
    ],
  )
  await recordTaskHistory(taskId, 'updated', changeDetail)
}

export async function deleteProjectTask(taskId: number): Promise<void> {
  const db = await initializeDatabase()
  await db.execute('DELETE FROM tasks WHERE id = ?', [taskId])
}

export async function mergeThoughtIntoTask(taskId: number, thoughtId: number): Promise<void> {
  const db = await initializeDatabase()
  await db.execute(
    'INSERT OR REPLACE INTO task_thought_links (task_id, thought_id, relation) VALUES (?, ?, ?)',
    [taskId, thoughtId, 'merged'],
  )
  await recordTaskHistory(taskId, 'merged_thought', `Thought ${thoughtId}`)
}

export async function listTaskHistory(taskId: number): Promise<TaskHistoryEntry[]> {
  const db = await initializeDatabase()
  return db.select<TaskHistoryEntry[]>(
    'SELECT * FROM task_history WHERE task_id = ? ORDER BY created_at DESC, id DESC',
    [taskId],
  )
}

async function recordTaskHistory(taskId: number, action: string, details: string): Promise<void> {
  const db = await initializeDatabase()
  await db.execute(
    'INSERT INTO task_history (task_id, action, details) VALUES (?, ?, ?)',
    [taskId, action, details],
  )
}

function isClarificationEntry(value: unknown): value is ClarificationEntry {
  return typeof value === 'object'
    && value !== null
    && 'question' in value
    && 'answer' in value
    && 'createdAt' in value
    && typeof value.question === 'string'
    && typeof value.answer === 'string'
    && typeof value.createdAt === 'string'
}

export async function upsertTranscriptSegment(
  sessionId: number,
  update: import('../types').TranscriptUpdate,
): Promise<void> {
  const db = await initializeDatabase()
  const existing = await db.select<Array<{ id: number }>>(
    'SELECT id FROM transcript_segments WHERE session_id = ? AND segment_id = ? LIMIT 1',
    [sessionId, update.segmentId],
  )
  if (existing.length > 0) {
    await db.execute(
      'UPDATE transcript_segments SET text = CASE WHEN corrected_text IS NULL THEN ? ELSE text END, original_text = COALESCE(original_text, ?), language = ?, end_ms = ?, is_final = CASE WHEN ? = 1 THEN 1 ELSE is_final END, updated_at = datetime(?) WHERE id = ?',
      [update.text, update.text, update.language, update.endMs, update.isFinal ? 1 : 0, new Date().toISOString(), existing[0].id],
    )
  } else if (update.isFinal) {
    await db.execute(
      'INSERT INTO transcript_segments (session_id, segment_id, start_ms, end_ms, text, original_text, corrected_text, language, is_final) VALUES (?, ?, ?, ?, ?, ?, NULL, ?, 1)',
      [sessionId, update.segmentId, update.startMs, update.endMs, update.text, update.text, update.language],
    )
  }
}

export async function listSessionTranscript(sessionId: number) {
  const db = await initializeDatabase()
  return db.select<Array<import('../types').SessionTranscriptSegment>>(
    'SELECT id, session_id, segment_id, start_ms, end_ms, text, original_text, corrected_text, confidence, language, is_final, created_at FROM transcript_segments WHERE session_id = ? ORDER BY start_ms ASC, id ASC',
    [sessionId],
  )
}

export async function editTranscriptSegment(segmentId: number, correctedText: string): Promise<void> {
  const db = await initializeDatabase()
  await db.execute(
    'UPDATE transcript_segments SET corrected_text = ?, text = ?, updated_at = datetime(?) WHERE id = ?',
    [correctedText, correctedText, new Date().toISOString(), segmentId],
  )
}

export async function deleteTranscriptSegment(segmentId: number): Promise<void> {
  const db = await initializeDatabase()
  await db.execute('DELETE FROM transcript_segments WHERE id = ?', [segmentId])
}
