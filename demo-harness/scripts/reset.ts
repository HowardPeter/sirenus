import "dotenv/config";
import { fileURLToPath } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.js";
import { SEEDED_PRODUCTS, type SeedProduct } from "./seed-fixture.js";

export interface StockChange {
  id: string;
  from: number; // current stock in the database
  to: number; // Seed_Fixture stock
}
export interface ResetPlan {
  ordersToDelete: number;
  stockChanges: StockChange[];
}
export interface ResetResult {
  ordersDeleted: number;
  productsRestored: number;
}

const USAGE = "Usage: npm run reset [-- --yes]\n  (no argument) dry run, changes nothing\n  --yes         apply the reset";

// ---- Pure helpers (no I/O) ----

export function parseArgs(
  argv: readonly string[],
): { ok: true; yes: boolean } | { ok: false; error: string } {
  if (argv.length === 0) return { ok: true, yes: false };
  if (argv.length === 1 && argv[0] === "--yes") return { ok: true, yes: true };
  return { ok: false, error: "Unsupported argument. Only --yes is accepted." };
}

export function hostOf(connectionString: string): string | null {
  try {
    const host = new URL(connectionString).hostname;
    return host === "" ? null : host;
  } catch {
    return null;
  }
}

export function diffStock(
  fixture: readonly SeedProduct[],
  current: ReadonlyArray<{ id: string; stock: number }>,
): StockChange[] {
  const byId = new Map(current.map((p) => [p.id, p.stock]));
  const changes: StockChange[] = [];
  for (const { id, stock } of fixture) {
    const from = byId.get(id);
    if (from !== undefined && from !== stock) changes.push({ id, from, to: stock });
  }
  return changes;
}

// ---- Database access ----

// Read-only.
export async function planReset(
  prisma: PrismaClient,
  fixture: readonly SeedProduct[],
): Promise<ResetPlan> {
  const ordersToDelete = await prisma.order.count();
  const current = await prisma.product.findMany({
    where: { id: { in: fixture.map((p) => p.id) } },
    select: { id: true, stock: true },
  });
  return { ordersToDelete, stockChanges: diffStock(fixture, current) };
}

// Writes: one transaction, only `stock` is written.
export async function applyReset(
  prisma: PrismaClient,
  fixture: readonly SeedProduct[],
): Promise<ResetResult> {
  return prisma.$transaction(async (tx) => {
    const deleted = await tx.order.deleteMany({});
    let productsRestored = 0;
    for (const { id, stock } of fixture) {
      const res = await tx.product.updateMany({
        where: { id, NOT: { stock } },
        data: { stock },
      });
      productsRestored += res.count;
    }
    return { ordersDeleted: deleted.count, productsRestored };
  });
}

// ---- Main ----

async function main(): Promise<number> {
  // 1. Arguments
  const args = parseArgs(process.argv.slice(2));
  if (!args.ok) {
    console.error(args.error);
    console.error(USAGE);
    return 1;
  }

  // 2. DIRECT_URL only (never DATABASE_URL)
  const connectionString = process.env.DIRECT_URL;
  if (!connectionString) {
    console.error("Reset failed: DIRECT_URL is not set");
    return 1;
  }

  // 3. Host for display; never print the string itself
  const host = hostOf(connectionString);
  if (host === null) {
    console.error("Reset failed: DIRECT_URL is not a valid connection string");
    return 1;
  }

  // 4. Only now create a database client
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    if (!args.yes) {
      const plan = await planReset(prisma, SEEDED_PRODUCTS);
      console.log("DRY RUN: no changes made.");
      console.log(`Database host: ${host}`);
      console.log(`Orders that would be deleted: ${plan.ordersToDelete}`);
      console.log(`Products whose stock would be reset: ${plan.stockChanges.length}`);
      for (const c of plan.stockChanges) console.log(`  ${c.id}: ${c.from} -> ${c.to}`);
      console.log("Run again with --yes to apply.");
    } else {
      const result = await applyReset(prisma, SEEDED_PRODUCTS);
      console.log(`Database host: ${host}`);
      console.log(
        `Deleted ${result.ordersDeleted} orders, restored stock on ${result.productsRestored} products`,
      );
    }
    return 0;
  } catch (err: unknown) {
    console.error("Reset failed:", err instanceof Error ? err.message : "unknown error");
    return 1;
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }
}

// Run only when executed directly, not when imported.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((code) => {
    process.exit(code);
  });
}
