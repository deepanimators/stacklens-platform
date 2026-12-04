import "dotenv/config"; // load .env so `pnpm db:push` targets Postgres when DATABASE_URL is set there
import { defineConfig } from "drizzle-kit";

const isPostgres = !!process.env.DATABASE_URL;

export default defineConfig({
  schema: isPostgres
    ? "./packages/shared/src/postgres-schema.ts"
    : "./packages/shared/src/sqlite-schema.ts",
  out: "./drizzle",
  dialect: isPostgres ? "postgresql" : "sqlite",
  dbCredentials: isPostgres
    ? { url: process.env.DATABASE_URL! }
    : { url: "./data/database/stacklens.db" },
  verbose: true,
  strict: true,
});
