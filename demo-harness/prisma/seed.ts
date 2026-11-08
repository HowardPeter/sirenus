import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client.js";

// Own client on the direct/session connection (DIRECT_URL), not the runtime pooler.
const connectionString = process.env.DIRECT_URL;
if (!connectionString) {
  console.error("Seed failed: DIRECT_URL is not set");
  process.exit(1);
}

const prisma = new PrismaClient({
  adapter: new PrismaPg({ connectionString }),
});

const products = [
  { id: "prod-001", name: "Widget", price: 9.99, stock: 100 },
  { id: "prod-002", name: "Gadget", price: 19.5, stock: 50 },
  { id: "prod-003", name: "Gizmo", price: 4.25, stock: 200 },
  { id: "prod-004", name: "Doohickey", price: 49, stock: 10 },
  { id: "prod-005", name: "Thingamajig", price: 129.99, stock: 0 },
  { id: "prod-006", name: "Whatchamacallit", price: 2.75, stock: 500 },
];

// Orders reference products by id; totalPrice is computed from product data.
const orderSpecs = [
  { productId: "prod-001", quantity: 1 },
  { productId: "prod-001", quantity: 3 },
  { productId: "prod-002", quantity: 2 },
  { productId: "prod-002", quantity: 1 },
  { productId: "prod-003", quantity: 4 },
  { productId: "prod-003", quantity: 10 },
  { productId: "prod-004", quantity: 1 },
  { productId: "prod-005", quantity: 2 },
  { productId: "prod-006", quantity: 6 },
  { productId: "prod-006", quantity: 12 },
  { productId: "prod-004", quantity: 3 },
  { productId: "prod-001", quantity: 5 },
];

const round2 = (n: number): number => Math.round(n * 100) / 100;

const orders = orderSpecs.map((spec, i) => {
  const product = products.find((p) => p.id === spec.productId);
  if (!product) {
    throw new Error(`Order references unknown product ${spec.productId}`);
  }
  return {
    id: `order-${String(i + 1).padStart(3, "0")}`,
    productId: spec.productId,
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
