import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import BetterSqlite3 from 'better-sqlite3'
import { drizzle as sqliteOrm } from 'drizzle-orm/better-sqlite3'
import { drizzle as pgOrm } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { createDatabase } from '../client'
import { tablesInCopyOrder } from '../copy'
import type { Database, Dialect } from '../types'

/** A table as stored, one object per row, keyed by the names the columns have in SQL. */
export interface StoredTable {
  table: string
  rows: Record<string, unknown>[]
}

export interface ScratchDatabase {
  dialect: Dialect
  db: Database
  /** Every table of the schema, so a table added later is read without anyone listing it. */
  readTables(): Promise<StoredTable[]>
  /** Closes the database and removes it. */
  dispose(): Promise<void>
}

type Rows = Record<string, unknown>[]

/** Rows keyed by SQL column name. Booleans and timestamps read the same from both dialects. */
const bySqlName = (rows: Rows, columns: readonly { key: string; sqlName: string }[]) =>
  rows.map((row) => Object.fromEntries(columns.map((c) => [c.sqlName, row[c.key]])))

async function sqliteScratch(): Promise<ScratchDatabase> {
  const directory = await mkdtemp(join(tmpdir(), 'seotools-scratch-'))
  const file = join(directory, 'scratch.db')
  const db = await createDatabase({ url: `file:${file}`, dialect: 'sqlite' })
  await db.migrate()
  return {
    dialect: 'sqlite',
    db,
    async readTables() {
      const client = new BetterSqlite3(file, { readonly: true })
      try {
        const orm = sqliteOrm(client)
        return tablesInCopyOrder().map((pair) => ({
          table: pair.name,
          rows: bySqlName(orm.select().from(pair.sqlite).all() as Rows, pair.columns),
        }))
      } finally {
        client.close()
      }
    },
    async dispose() {
      await db.close()
      await rm(directory, { recursive: true, force: true })
    },
  }
}

/**
 * A database of its own on the server `serverUrl` points to, so that it never shares tables with
 * the contract tests, which wipe that one while other test files run.
 */
async function postgresScratch(serverUrl: string): Promise<ScratchDatabase> {
  const name = `seotools_scratch_${randomUUID().replaceAll('-', '')}`
  const url = new URL(serverUrl)
  url.pathname = `/${name}`
  const admin = postgres(serverUrl, { max: 1, onnotice: () => {} })
  const drop = async () => {
    await admin.unsafe(`drop database if exists ${name} with (force)`)
    await admin.end()
  }
  await admin.unsafe(`create database ${name}`)
  let db: Database
  try {
    db = await createDatabase({ url: url.toString(), dialect: 'pg' })
    await db.migrate()
  } catch (error) {
    await drop()
    throw error
  }
  return {
    dialect: 'pg',
    db,
    async readTables() {
      const client = postgres(url.toString(), { max: 1, onnotice: () => {} })
      try {
        const orm = pgOrm(client)
        const tables: StoredTable[] = []
        for (const pair of tablesInCopyOrder()) {
          const rows = (await orm.select().from(pair.pg)) as Rows
          tables.push({ table: pair.name, rows: bySqlName(rows, pair.columns) })
        }
        return tables
      } finally {
        await client.end()
      }
    },
    async dispose() {
      try {
        await db.close()
      } finally {
        await drop()
      }
    },
  }
}

/**
 * For tests that compare what is stored: a migrated database in a file of its own (SQLite) or, with
 * the URL of a PostgreSQL server, in a new database there.
 */
export const createScratchDatabase = (postgresUrl?: string) =>
  postgresUrl ? postgresScratch(postgresUrl) : sqliteScratch()
