// The part of the `better-sqlite3` API TypeORM calls, over node:sqlite, so a test runs real SQL in memory.
import { createRequire } from 'node:module'

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite')

export class SqliteDatabase {
  private readonly db = new DatabaseSync(':memory:')
  exec(sql: string) {
    this.db.exec(sql)
  }
  pragma(source: string) {
    return this.db.prepare(`PRAGMA ${source}`).all()
  }
  prepare(sql: string) {
    const statement = this.db.prepare(sql)
    const bind = (values: unknown[]) => values.map((value) => (typeof value === 'boolean' ? Number(value) : value)) as any[]
    return {
      reader: statement.columns().length > 0,
      all: (...values: unknown[]) => statement.all(...bind(values)).map((row) => ({ ...row })),
      run: (...values: unknown[]) => statement.run(...bind(values)),
    }
  }
  close() {
    this.db.close()
  }
}
