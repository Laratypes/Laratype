import type { Container } from "@laratype/core";
import { DataSource } from "@laratype/database";
import { SqliteDatabase } from "../../../../packages/auth/__tests__/fixtures/sqlite";
import Admin from "../../app/models/Admin";
import GoogleAccount from "../../app/models/GoogleAccount";
import GoogleLoginAttempt from "../../app/models/GoogleLoginAttempt";
import PersonalAccessToken from "../../app/models/PersonalAccessToken";
import Post from "../../app/models/Post";
import User from "../../app/models/User";

/** SQLite has no `utf8mb4_bin`; its default collation already compares bytes, so the clause is dropped. */
const portable = (sql: string) => sql.replaceAll(/ COLLATE \(?utf8mb4_bin\)?/g, "");

class Database extends SqliteDatabase {
  override exec(sql: string) {
    super.exec(portable(sql));
  }
  override prepare(sql: string) {
    return super.prepare(portable(sql));
  }
}

/** A real SQL store (node:sqlite, in memory) as the app container's `DataSource`. */
export const useSqlite = async (app: Container): Promise<DataSource> => {
  const dataSource = new DataSource({
    type: "better-sqlite3",
    database: ":memory:",
    driver: Database,
    synchronize: true,
    entities: [Admin, User, Post, PersonalAccessToken, GoogleAccount, GoogleLoginAttempt],
  });
  await dataSource.initialize();
  app.instance(DataSource, dataSource);
  return dataSource;
};
