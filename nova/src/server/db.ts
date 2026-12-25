import { PrismaClient } from "@prisma/client";
import { getRuntimeDatabaseUrl } from "../../server/runtime-config.mjs";

const globalForPrisma = globalThis as unknown as { __novaPrismaClient?: PrismaClient };

/**
 * Single PrismaClient per Node process (shared via globalThis with the custom
 * server's WebSocket modules). In development Next.js hot reload reuses the
 * same client instead of opening new connection pools per reload.
 */
function createPrismaClient(): PrismaClient {
  const datasourceUrl = getRuntimeDatabaseUrl(process.env.DATABASE_URL);
  return new PrismaClient({
    datasourceUrl,
    log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
    errorFormat: "minimal",
  });
}

export const prisma = globalForPrisma.__novaPrismaClient ?? createPrismaClient();

globalForPrisma.__novaPrismaClient = prisma;
