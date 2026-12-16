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
  return db.select<Array<{
    id: number
    title: string
    started_at: string
    ended_at: string | null
    duration_seconds: number
    status: string
    created_at: string
    updated_at: string
  }>>(
    'SELECT id, title, started_at, ended_at, duration_seconds, status, created_at, updated_at FROM sessions ORDER BY created_at DESC',
  )
}
