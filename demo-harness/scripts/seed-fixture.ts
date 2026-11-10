// Data-only seed fixture. No imports: safe to load from seed.ts, tests and scripts.

export interface SeedProduct {
  id: string;
  name: string;
  price: number;
  stock: number;
}

export const SEEDED_PRODUCTS: readonly SeedProduct[] = [
  { id: "prod-001", name: "Widget", price: 9.99, stock: 100 },
  { id: "prod-002", name: "Gadget", price: 19.5, stock: 50 },
  { id: "prod-003", name: "Gizmo", price: 4.25, stock: 200 },
  { id: "prod-004", name: "Doohickey", price: 49, stock: 10 },
  { id: "prod-005", name: "Thingamajig", price: 129.99, stock: 0 },
  { id: "prod-006", name: "Whatchamacallit", price: 2.75, stock: 500 },
];
