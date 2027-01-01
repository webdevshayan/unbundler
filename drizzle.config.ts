import { defineConfig } from "drizzle-kit";

// Local dev: DATABASE_URL=file:local.db (auth token not needed for file: URLs).
// Turso prod: DATABASE_URL=libsql://... + DATABASE_AUTH_TOKEN=...
export default defineConfig({
  dialect: "turso",
  schema: "./src/db/schema.ts",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "file:local.db",
    authToken: process.env.DATABASE_AUTH_TOKEN,
  },
});
