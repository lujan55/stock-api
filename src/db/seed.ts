import { pathToFileURL } from "node:url";
import { loadConfig } from "../config.js";
import { createOrder, changeStatus } from "../services/orders.js";
import { createProduct } from "../services/products.js";
import { createUser } from "../services/users.js";
import { createDb, type Db } from "./client.js";
import { migrate } from "./migrations.js";

const PRODUCTS = [
  { sku: "CAF-250", name: "Café en grano 250 g", priceCents: 650000, stock: 40, lowStockThreshold: 10 },
  { sku: "CAF-1K", name: "Café en grano 1 kg", priceCents: 2200000, stock: 12, lowStockThreshold: 5 },
  { sku: "YER-500", name: "Yerba mate 500 g", priceCents: 320000, stock: 60, lowStockThreshold: 15 },
  { sku: "TAZ-CER", name: "Taza de cerámica", priceCents: 850000, stock: 4, lowStockThreshold: 5 },
  { sku: "MAT-ALG", name: "Mate de algarrobo", priceCents: 1200000, stock: 9, lowStockThreshold: 3 },
  { sku: "FIL-V60", name: "Filtros de papel x100", priceCents: 450000, stock: 2, lowStockThreshold: 6 },
  { sku: "PRE-FR", name: "Prensa francesa 600 ml", priceCents: 2500000, stock: 7, lowStockThreshold: 2 },
];

/** Carga datos de ejemplo si la base está vacía. Devuelve false si ya había datos. */
export async function seedDemo(db: Db): Promise<boolean> {
  const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM users");
  if (rows[0]!.n > 0) return false;

  const admin = await createUser(db, { email: "admin@demo.com", name: "Admin Demo", password: "demo1234", role: "admin" });
  const staff = await createUser(db, { email: "staff@demo.com", name: "Vendedor Demo", password: "demo1234", role: "staff" });

  const ids: number[] = [];
  for (const p of PRODUCTS) ids.push((await createProduct(db, p, admin.id)).id);
  const [cafe, cafeKg, yerba, taza, mate] = ids as [number, number, number, number, number];

  const o1 = await createOrder(db, { customerName: "Bar La Esquina", items: [{ productId: cafeKg, quantity: 3 }] }, staff.id);
  await changeStatus(db, o1.id, "paid", staff.id);
  await changeStatus(db, o1.id, "shipped", staff.id);

  const o2 = await createOrder(
    db,
    { customerName: "María López", customerEmail: "maria@example.com", items: [{ productId: mate, quantity: 1 }, { productId: yerba, quantity: 2 }] },
    staff.id,
  );
  await changeStatus(db, o2.id, "paid", staff.id);

  await createOrder(db, { customerName: "Juan Pérez", items: [{ productId: cafe, quantity: 2 }, { productId: taza, quantity: 2 }] }, staff.id);

  const o4 = await createOrder(db, { customerName: "Cliente arrepentido", items: [{ productId: cafe, quantity: 5 }] }, staff.id);
  await changeStatus(db, o4.id, "cancelled", admin.id);
  return true;
}

// `npm run seed`: migra y carga datos de ejemplo en la base configurada.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const config = loadConfig();
  const db = createDb(config.databaseUrl);
  await migrate(db);
  console.log((await seedDemo(db)) ? "Datos de ejemplo cargados" : "La base ya tenía datos: no se cargó nada");
  await db.close();
}
