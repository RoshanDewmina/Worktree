import { Database } from 'bun:sqlite'

export function createDatabase(databasePath: string) {
  const db = new Database(databasePath, { create: true })
  db.exec('PRAGMA journal_mode = WAL;')
  db.exec('PRAGMA synchronous = NORMAL;')
  db.exec('PRAGMA foreign_keys = ON;')
  return db
}
