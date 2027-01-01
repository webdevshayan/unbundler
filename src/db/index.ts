/**
 * Lazy DB singleton. Nothing connects at import/build time: the client is
 * created on first use inside a request (all routes touching the DB are
 * force-dynamic). DATABASE_URL=file:local.db locally; libsql:// (Turso) in
 * production, optionally with DATABASE_AUTH_TOKEN.
 */
import { createClient, type Client } from "@libsql/client";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";

export type UnbundlerDb = LibSQLDatabase<Record<string, never>>;

export function makeDb(client: Client): UnbundlerDb {
  return drizzle(client);
}

let cachedDb: UnbundlerDb | null = null;

export function getDb(): UnbundlerDb {
  if (cachedDb) return cachedDb;
  const url = process.env.DATABASE_URL?.trim() || "file:local.db";
  const authToken = process.env.DATABASE_AUTH_TOKEN?.trim() || undefined;
  const client = createClient({ url, authToken });
  cachedDb = makeDb(client);
  return cachedDb;
}

export function makeClient(url?: string, authToken?: string): Client {
  return createClient({
    url: url?.trim() || process.env.DATABASE_URL?.trim() || "file:local.db",
    authToken: authToken?.trim() || process.env.DATABASE_AUTH_TOKEN?.trim() || undefined,
  });
}
