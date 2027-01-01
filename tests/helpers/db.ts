/**
 * Offline test database: a throwaway SQLite file created per test run, with
 * the same DDL drizzle-kit push would produce from src/db/schema.ts.
 */
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createClient, type Client } from "@libsql/client";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";

export type TestDb = LibSQLDatabase<Record<string, never>>;

const DDL = [
  `CREATE TABLE IF NOT EXISTS analyses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    package_name TEXT NOT NULL,
    version TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    result_json TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS shares (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    analysis_id INTEGER NOT NULL REFERENCES analyses(id),
    slug TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS waitlist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`,
];

export interface TestDbHandle {
  db: TestDb;
  client: Client;
  filePath: string;
  destroy: () => void;
}

export async function createTestDb(): Promise<TestDbHandle> {
  const dir = mkdtempSync(path.join(os.tmpdir(), `unbundler-test-${randomBytes(3).toString("hex")}-`));
  const filePath = path.join(dir, "test.db");
  const client = createClient({ url: `file:${filePath}` });
  for (const statement of DDL) {
    await client.execute(statement);
  }
  return {
    db: drizzle(client),
    client,
    filePath,
    destroy: () => {
      client.close();
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        /* best effort cleanup */
      }
    },
  };
}
