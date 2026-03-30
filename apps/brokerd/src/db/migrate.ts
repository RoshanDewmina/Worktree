import type { Database } from 'bun:sqlite'
import path from 'node:path'
import { nowIso } from '@worktree/shared'

export async function runMigrations(db: Database) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL);'
  )

  const migrationsDir = path.join(import.meta.dir, 'migrations')
  const applied = new Set(
    db
      .query<{ id: string }, []>('SELECT id FROM schema_migrations ORDER BY id')
      .all()
      .map((row) => row.id)
  )

  const migrationFiles = await Array.fromAsync(new Bun.Glob('*.sql').scan({ cwd: migrationsDir }))
  migrationFiles.sort()

  for (const fileName of migrationFiles) {
    if (applied.has(fileName)) {
      continue
    }

    const sql = await Bun.file(path.join(migrationsDir, fileName)).text()
    db.exec('BEGIN')

    try {
      db.exec(sql)
      db.query('INSERT INTO schema_migrations (id, applied_at) VALUES (?, ?)').run(
        fileName,
        nowIso()
      )
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}
