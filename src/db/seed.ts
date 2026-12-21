import { pathToFileURL } from "node:url";
import { loadConfig } from "../config.js";
import { changeStatus, createOrder, type OrderStatus } from "../services/orders.js";
import { createProduct } from "../services/products.js";
import { createUser } from "../services/users.js";
import { createDb, type Db } from "./client.js";
import { migrate } from "./migrations.js";

const PRODUCTS = [
  { sku: "CAF-250", name: "Café en grano 250 g", priceCents: 650000, stock: 90, lowStockThreshold: 10 },
  { sku: "CAF-1K", name: "Café en grano 1 kg", priceCents: 2200000, stock: 30, lowStockThreshold: 5 },
  { sku: "YER-500", name: "Yerba mate 500 g", priceCents: 320000, stock: 110, lowStockThreshold: 15 },
  { sku: "TAZ-CER", name: "Taza de cerámica", priceCents: 850000, stock: 22, lowStockThreshold: 5 },
  { sku: "MAT-ALG", name: "Mate de algarrobo", priceCents: 1200000, stock: 24, lowStockThreshold: 3 },
  { sku: "FIL-V60", name: "Filtros de papel x100", priceCents: 450000, stock: 16, lowStockThreshold: 6 },
  { sku: "PRE-FR", name: "Prensa francesa 600 ml", priceCents: 2500000, stock: 14, lowStockThreshold: 2 },
  { sku: "BOM-ACE", name: "Bombilla de acero", priceCents: 380000, stock: 40, lowStockThreshold: 8 },
];

const CUSTOMERS = [
  "Bar La Esquina",
  "María López",
  "Café del Centro",
  "Juan Pérez",
  "Almacén Don Luis",
  "Sofía Herrera",
  "Hotel Aconquija",
  "Martín Gómez",
  "Panadería San Martín",
  "Lucía Fernández",
];

/** Generador pseudoaleatorio con semilla fija: la demo es siempre la misma. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const daysAgo = (n: number, hour: number) => {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - n);
  d.setUTCHours(hour, Math.floor((hour * 37) % 60), 0, 0);
  return d;
};

/** Cambia la fecha de un pedido y de sus movimientos de stock (los servicios siempre usan now()). */
async function backdate(db: Db, orderId: number, when: Date) {
  await db.query("UPDATE orders SET created_at = $2, updated_at = $2 WHERE id = $1", [orderId, when]);
  await db.query("UPDATE stock_movements SET created_at = $2 WHERE order_id = $1", [orderId, when]);
}

/** Carga datos de ejemplo si la base está vacía. Devuelve false si ya había datos. */
export async function seedDemo(db: Db): Promise<boolean> {
  const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM users");
  if (rows[0]!.n > 0) return false;

  const admin = await createUser(db, { email: "admin@demo.com", name: "Admin Demo", password: "demo1234", role: "admin" });
  const staff = await createUser(db, { email: "staff@demo.com", name: "Vendedor Demo", password: "demo1234", role: "staff" });

  const ids: number[] = [];
  for (const p of PRODUCTS) ids.push((await createProduct(db, p, admin.id)).id);
  const opened = daysAgo(35, 12);
  await db.query("UPDATE products SET created_at = $1, updated_at = $1", [opened]);
  await db.query("UPDATE stock_movements SET created_at = $1", [opened]);

  // Un mes de historial: 0 a 3 pedidos por día, la mayoría ya enviados.
  const rnd = random(20261221);
  const pick = <T>(list: T[]) => list[Math.floor(rnd() * list.length)]!;
  for (let day = 29; day >= 1; day--) {
    const count = Math.floor(rnd() * 4);
    for (let i = 0; i < count; i++) {
      const lines = new Map<number, number>();
      const n = 1 + Math.floor(rnd() * 3);
      for (let j = 0; j < n; j++) lines.set(pick(ids), 1 + Math.floor(rnd() * 2));
      // Solo lo que hay en stock: la API rechazaría el pedido entero si falta algo.
      const { rows: stock } = await db.query<{ id: number; stock: number }>("SELECT id, stock FROM products");
      const available = new Map(stock.map((r) => [r.id, r.stock]));
      for (const [productId, quantity] of lines) if ((available.get(productId) ?? 0) < quantity) lines.delete(productId);
      if (!lines.size) continue;
      const order = await createOrder(
        db,
        { customerName: pick(CUSTOMERS), items: [...lines].map(([productId, quantity]) => ({ productId, quantity })) },
        pick([admin.id, staff.id, staff.id]),
      );
      const r = rnd();
      const path: OrderStatus[] =
        day <= 2 ? (r < 0.5 ? ["paid"] : []) : r < 0.08 ? ["cancelled"] : r < 0.18 ? ["paid"] : ["paid", "shipped"];
      for (const status of path) await changeStatus(db, order.id, status, staff.id);
      await backdate(db, order.id, daysAgo(day, 10 + Math.floor(rnd() * 9)));
    }
  }

  // Pedidos de hoy, con casos para probar: uno enviado, uno pagado, uno pendiente y uno cancelado.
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
