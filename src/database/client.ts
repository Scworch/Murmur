import { isTauri } from '@tauri-apps/api/core'
import Database from '@tauri-apps/plugin-sql'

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
    'SELECT id, title, started_at, ended_at, duration_seconds, status, recording_mode, asr_provider, asr_backend, active, created_at, updated_at FROM sessions ORDER BY created_at DESC',
  )
}

export async function createRecordingSession(
  title: string,
  recordingMode: 'Always Listening' | 'Push to talk',
  asrProvider: 'whisper' | 'qwen3',
  asrBackend: string | null,
): Promise<number> {
  const db = await initializeDatabase()
  await db.execute(
    'UPDATE sessions SET active = 0, status = CASE WHEN status = ? THEN ? ELSE status END, updated_at = datetime(?) WHERE active = 1',
    ['recording', 'interrupted', new Date().toISOString()],
  )
  const result = await db.execute(
    'INSERT INTO sessions (title, started_at, duration_seconds, status, recording_mode, asr_provider, asr_backend, active) VALUES (?, ?, 0, ?, ?, ?, ?, 1)',
    [title, new Date().toISOString(), 'recording', recordingMode, asrProvider, asrBackend],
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

export interface ProjectRecord {
  id: number
  name: string
  description: string
  root_path: string | null
  active: number
  index_status: string
  index_updated_at: string | null
  created_at: string
  updated_at: string
}

export async function listProjects(): Promise<ProjectRecord[]> {
  const db = await initializeDatabase()
  return db.select<ProjectRecord[]>(
    'SELECT id, name, description, root_path, active, index_status, index_updated_at, created_at, updated_at FROM projects ORDER BY active DESC, name ASC',
  )
}

export async function createProject(name: string, rootPath: string | null = null): Promise<number> {
  const db = await initializeDatabase()
  await db.execute('UPDATE projects SET active = 0', [])
  const result = await db.execute(
    'INSERT INTO projects (name, description, root_path, active) VALUES (?, ?, ?, 1)',
    [name, '', rootPath],
  )
  return Number(result.lastInsertId)
}

export async function selectProject(projectId: number): Promise<void> {
  const db = await initializeDatabase()
  await db.execute('UPDATE projects SET active = 0', [])
  await db.execute(
    'UPDATE projects SET active = 1, updated_at = ? WHERE id = ?',
    [new Date().toISOString(), projectId],
  )
}

export async function saveThought(
  projectId: number | null,
  sessionId: number | null,
  originalTranscript: string,
  cleanedThought: string,
  generatedPrompt: string,
  provider: 'ollama' | 'llamaCpp' | 'strata',
  model: string,
  clarificationHistory: string,
): Promise<number> {
  const db = await initializeDatabase()
  const result = await db.execute(
    `INSERT INTO thoughts
     (project_id, session_id, original_transcript, cleaned_thought, generated_prompt, status, llm_provider, llm_model, clarification_history)
     VALUES (?, ?, ?, ?, ?, 'generated', ?, ?, ?)`,
    [
      projectId,
      sessionId,
      originalTranscript,
      cleanedThought,
      generatedPrompt,
      provider,
      model,
      clarificationHistory,
    ],
  )
  return Number(result.lastInsertId)
}
