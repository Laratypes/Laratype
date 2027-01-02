// The part of `node:sqlite` that sqlite.ts calls: the repository's Node types do not declare the module
declare module 'node:sqlite' {
  type Value = null | number | bigint | string | Uint8Array

  export class StatementSync {
    columns(): unknown[]
    all(...values: Value[]): Record<string, Value>[]
    run(...values: Value[]): { changes: number | bigint; lastInsertRowid: number | bigint }
  }

  export class DatabaseSync {
    constructor(path: string)
    exec(sql: string): void
    prepare(sql: string): StatementSync
    close(): void
  }
}
