import { defineConfig } from "prisma/config";

// Keep connection details on the server or in CI secrets. Never expose them
// through a NEXT_PUBLIC variable or a browser configuration object.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: process.env.DATABASE_URL,
  },
});
