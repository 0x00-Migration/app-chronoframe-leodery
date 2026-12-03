import { mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import { dirname } from 'node:path'
import { Database } from 'bun:sqlite'
import { drizzle } from 'drizzle-orm/bun-sqlite'
import * as schema from './schema.ts'
import { backfillAlbumSlugs } from './album-slugs.ts'

export const tables = schema
export type AppDatabase = ReturnType<typeof drizzle<typeof schema>>
export type User = typeof schema.users.$inferSelect
export type Photo = typeof schema.photos.$inferSelect
export type PipelineQueueItem = typeof schema.pipelineQueue.$inferSelect
export type NewPipelineQueueItem = typeof schema.pipelineQueue.$inferInsert
export type PhotoReaction = typeof schema.photoReactions.$inferSelect
export type Album = typeof schema.albums.$inferSelect
export type NewAlbum = typeof schema.albums.$inferInsert
export type AlbumPhoto = typeof schema.albumPhotos.$inferSelect
export type NewAlbumPhoto = typeof schema.albumPhotos.$inferInsert
export type AlbumWithPhotos = Album & { photos: Photo[] }

export interface DatabaseLogger {
  info(message: string): void
  warn(message: string, error?: unknown): void
}

export interface DatabaseOptions {
  filename: string
  migrationsFolder?: string
  verbose?: (message: string) => void
  logger?: DatabaseLogger
}

/** Open one explicitly configured SQLite connection; the caller owns its lifetime. */
export function openDatabase(options: DatabaseOptions) {
  if (options.filename !== ':memory:')
    mkdirSync(dirname(options.filename), { recursive: true })
  // bun:sqlite 没有 better-sqlite3 的 verbose 回调；SQL 日志改由调用方的 logger 承担
  void options.verbose
  const sqlite = new Database(options.filename, { create: true })
  try {
    sqlite.exec('PRAGMA journal_mode = WAL')
    sqlite.exec('PRAGMA foreign_keys = ON')
    sqlite.exec('PRAGMA busy_timeout = 5000')
    sqlite.exec('PRAGMA synchronous = NORMAL')
    sqlite.exec('PRAGMA cache_size = 1000')
    sqlite.exec('PRAGMA temp_store = MEMORY')
    const db = drizzle(sqlite, { schema })
    const logger = options.logger ?? {
      info: (message: string) => console.info(message),
      warn: (message: string, error?: unknown) => console.warn(message, error),
    }
    if (options.migrationsFolder) {
      migrateDatabase(db, options.migrationsFolder, options.filename)
      const slugTable = db.get<{ present: number }>(
        sql`SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='album_slugs'`,
      )
      if (slugTable) {
        try {
          const count = backfillAlbumSlugs(db)
          if (count) logger.info(`Backfilled album slugs for ${count} album(s)`)
        } catch (error) {
          logger.warn(
            'Album slug backfill failed; albums will fall back to numeric URLs',
            error,
          )
        }
      } else {
        const albumTable = db.get<{ present: number }>(
          sql`SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='albums'`,
        )
        if (
          albumTable &&
          columnValue<number>(
            db.get<{ count: number }>(sql`SELECT COUNT(*) AS count FROM albums`),
            'count',
          )
        )
          throw new Error(
            'album_slugs table is missing for existing albums; check DATABASE_MIGRATIONS',
          )
      }
    }
    return {
      db,
      /** SQLite backup includes committed WAL data and does not mutate the source. */
      backup: async (filename: string) => {
        // bun:sqlite 无 backup()，用 serialize() 拿到完整库镜像后落盘
        await Bun.write(filename, sqlite.serialize())
      },
      close: () => {
        // bun:sqlite 的 close 不幂等，重复调用会抛错
        try {
          sqlite.close()
        } catch {}
      },
    }
  } catch (error) {
    sqlite.close()
    throw error
  }
}

/** Stable persistence categories without exposing driver messages to clients. */
export function persistenceErrorCode(error: unknown) {
  const code = (error as { code?: string } | null)?.code ?? ''
  if (
    code.startsWith('SQLITE_CONSTRAINT_UNIQUE') ||
    code === 'SQLITE_CONSTRAINT_PRIMARYKEY'
  )
    return 'conflict'
  if (code.startsWith('SQLITE_CONSTRAINT')) return 'invalid-relation'
  if (code.startsWith('SQLITE_BUSY') || code.startsWith('SQLITE_LOCKED'))
    return 'retryable'
  return 'internal'
}

/**
 * drizzle 的 get() 在不同驱动下返回结构不同：better-sqlite3 返回按字段名索引的对象，
 * bun:sqlite 返回按列顺序排列的数组，直接取 `.field` 会得到 undefined。
 * 迁移判定依赖这个值，取错会把「已执行」误判成「未执行」而重跑建表语句，
 * 表现为重启后 `table photos already exists` 崩溃。这里统一两种形态。
 */
function columnValue<T>(row: unknown, key: string, index = 0): T | undefined {
  if (row == null) return undefined
  if (Array.isArray(row)) return row[index] as T
  return (row as Record<string, unknown>)[key] as T
}

/** Back up existing files before an unapplied migration; validate relations before committing. */
export function migrateDatabase(
  db: AppDatabase,
  migrationsFolder: string,
  filename?: string,
) {
  const journal = db.get<{ present: number }>(
    sql`SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='__drizzle_migrations'`,
  )
  const applied = journal
    ? (columnValue<number>(
        db.get<{ timestamp: number }>(
          sql`SELECT max(created_at) AS timestamp FROM __drizzle_migrations`,
        ),
        'timestamp',
      ) ?? 0)
    : 0
  const pending = readMigrationFiles({ migrationsFolder }).some(
    (m) => m.folderMillis > applied,
  )
  const existing = db.get<{ present: number }>(
    sql`SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='photos'`,
  )
  if (pending && existing && filename && filename !== ':memory:') {
    const backup = `${filename}.pre-migration-${Date.now()}-${randomUUID()}.sqlite3`
    db.run(sql`VACUUM INTO ${backup}`)
  }
  if (!pending) return
  db.run(sql`PRAGMA foreign_keys = OFF`)
  try {
    db.transaction(() => {
      db.run(
        sql`CREATE TABLE IF NOT EXISTS __drizzle_migrations (id SERIAL PRIMARY KEY, hash TEXT NOT NULL, created_at NUMERIC)`,
      )
      for (const migration of readMigrationFiles({ migrationsFolder })) {
        if (migration.folderMillis <= applied) continue
        for (const statement of migration.sql)
          if (statement.trim()) db.run(sql.raw(statement))
        db.run(
          sql`INSERT INTO __drizzle_migrations(hash,created_at) VALUES (${migration.hash},${migration.folderMillis})`,
        )
      }
      if (db.all(sql`PRAGMA foreign_key_check`).length)
        throw new Error(
          'Migration violates database relations; restore the pre-migration backup',
        )
    })
  } finally {
    db.run(sql`PRAGMA foreign_keys = ON`)
  }
}
