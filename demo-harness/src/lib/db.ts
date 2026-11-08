import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../generated/prisma/client.js";

// Module-scope singleton: warm Lambda invocations reuse one client and one pg pool.
// Never call $disconnect() per request; the Lambda process lifecycle owns the connection.
const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL!, // Supabase transaction pooler
  max: 1, // one connection per warm Lambda container
  connectionTimeoutMillis: 2000, // 2 s to acquire a connection
  query_timeout: 2000, // 2 s per query
});

export const prisma = new PrismaClient({ adapter });
