import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.js";
import { SEEDED_PRODUCTS } from "../scripts/seed-fixture.js";

// Own client on the direct/session connection (DIRECT_URL), not the runtime pooler.
const connectionString = process.env.DIRECT_URL;
if (!connectionString) {
  console.error("Seed failed: DIRECT_URL is not set");
  process.exit(1);
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
});

const products = SEEDED_PRODUCTS;

// Orders reference fixture products by position; id and totalPrice come from the fixture.
const orderSpecs = [
  { productIndex: 0, quantity: 1 },
  { productIndex: 0, quantity: 3 },
  { productIndex: 1, quantity: 2 },
  { productIndex: 1, quantity: 1 },
  { productIndex: 2, quantity: 4 },
  { productIndex: 2, quantity: 10 },
  { productIndex: 3, quantity: 1 },
  { productIndex: 4, quantity: 2 },
  { productIndex: 5, quantity: 6 },
  { productIndex: 5, quantity: 12 },
  { productIndex: 3, quantity: 3 },
  { productIndex: 0, quantity: 5 },
];

const round2 = (n: number): number => Math.round(n * 100) / 100;

const orders = orderSpecs.map((spec, i) => {
  const product = products[spec.productIndex];
  if (!product) {
    throw new Error(`Order references unknown product index ${spec.productIndex}`);
  }
  return {
    id: `order-${String(i + 1).padStart(3, "0")}`,
    productId: product.id,
    quantity: spec.quantity,
    totalPrice: round2(product.price * spec.quantity),
  };
});

async function main(): Promise<void> {
  let productsWritten = 0;
  for (const { id, name, price, stock } of products) {
    await prisma.product.upsert({
      where: { id },
      update: { name, price, stock },
      create: { id, name, price, stock },
    });
    productsWritten++;
  }

  let ordersWritten = 0;
  for (const { id, productId, quantity, totalPrice } of orders) {
    await prisma.order.upsert({
      where: { id },
      update: { productId, quantity, totalPrice },
      create: { id, productId, quantity, totalPrice },
    });
    ordersWritten++;
  }

  console.log(`Seeded ${productsWritten} products, ${ordersWritten} orders`);
}

main()
  .then(async () => {
    await prisma.$disconnect();
  })
  .catch(async (err: unknown) => {
    console.error("Seed failed:", err instanceof Error ? err.message : err);
    await prisma.$disconnect().catch(() => undefined);
    process.exit(1);
  });
