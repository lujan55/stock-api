import type { Db, Queryable } from "../db/client.js";
import { conflict, notFound } from "../errors.js";
import type { Static } from "typebox";
import type { StockMovement } from "../schemas.js";

export const PRODUCT_COLUMNS = /* sql */ `
  p.id, p.sku, p.name, p.description,
  p.price_cents AS "priceCents", p.stock,
  p.low_stock_threshold AS "lowStockThreshold",
  (p.stock <= p.low_stock_threshold) AS "lowStock",
  p.active, p.created_at AS "createdAt", p.updated_at AS "updatedAt"
`;

export interface Product {
  id: number;
  sku: string;
  name: string;
  description: string;
  priceCents: number;
  stock: number;
  lowStockThreshold: number;
  lowStock: boolean;
  active: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProductFilters {
  q?: string;
  lowStock?: boolean;
  includeInactive?: boolean;
  page: number;
  limit: number;
}

export async function listProducts(db: Queryable, f: ProductFilters) {
  const where: string[] = [];
  const params: unknown[] = [];
  if (!f.includeInactive) where.push("p.active");
  if (f.lowStock) where.push("p.stock <= p.low_stock_threshold");
  if (f.q) {
    params.push(`%${f.q}%`);
    where.push(`(p.name ILIKE $${params.length} OR p.sku ILIKE $${params.length})`);
  }
  params.push(f.limit, (f.page - 1) * f.limit);

  const { rows } = await db.query<Product & { total: number }>(
    `SELECT ${PRODUCT_COLUMNS}, count(*) OVER ()::int AS total
       FROM products p
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY p.name
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const total = rows[0]?.total ?? 0;
  return { data: rows.map(({ total: _, ...p }) => p), total, page: f.page, limit: f.limit };
}

export async function getProduct(db: Queryable, id: number) {
  const { rows } = await db.query<Product>(`SELECT ${PRODUCT_COLUMNS} FROM products p WHERE p.id = $1`, [id]);
  const product = rows[0];
  if (!product) throw notFound("Producto");

  const movements = await db.query<Static<typeof StockMovement>>(
    `SELECT m.id, m.delta, m.reason, m.order_id AS "orderId", m.note, m.created_at AS "createdAt",
            u.name AS "userName"
       FROM stock_movements m
       LEFT JOIN users u ON u.id = m.user_id
      WHERE m.product_id = $1
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT 20`,
    [id],
  );
  return { ...product, movements: movements.rows };
}

export interface ProductInput {
  sku: string;
  name: string;
  description?: string;
  priceCents: number;
  stock?: number;
  lowStockThreshold?: number;
}

function isUniqueViolation(err: unknown) {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505";
}

export async function createProduct(db: Db, input: ProductInput, userId: number) {
  try {
    return await db.transaction(async (tx) => {
      const { rows } = await tx.query<{ id: number }>(
        `INSERT INTO products (sku, name, description, price_cents, stock, low_stock_threshold)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [
          input.sku.trim().toUpperCase(),
          input.name.trim(),
          input.description?.trim() ?? "",
          input.priceCents,
          input.stock ?? 0,
          input.lowStockThreshold ?? 5,
        ],
      );
      const id = rows[0]!.id;
      if (input.stock) {
        await tx.query(
          `INSERT INTO stock_movements (product_id, delta, reason, user_id, note)
           VALUES ($1, $2, 'initial', $3, 'Stock inicial')`,
          [id, input.stock, userId],
        );
      }
      return id;
    }).then((id) => getProduct(db, id));
  } catch (err) {
    if (isUniqueViolation(err)) throw conflict(`Ya existe un producto con el SKU ${input.sku.toUpperCase()}`);
    throw err;
  }
}

export type ProductPatch = Partial<Omit<ProductInput, "stock">> & { active?: boolean };

const PATCH_COLUMNS: Record<keyof ProductPatch, string> = {
  sku: "sku",
  name: "name",
  description: "description",
  priceCents: "price_cents",
  lowStockThreshold: "low_stock_threshold",
  active: "active",
};

/** El stock NO se edita acá: solo con movimientos (pedidos o ajustes), para no perder trazabilidad. */
export async function updateProduct(db: Db, id: number, patch: ProductPatch) {
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const [key, column] of Object.entries(PATCH_COLUMNS) as [keyof ProductPatch, string][]) {
    let value = patch[key];
    if (value === undefined) continue;
    if (key === "sku" && typeof value === "string") value = value.trim().toUpperCase();
    params.push(value);
    sets.push(`${column} = $${params.length}`);
  }
  if (sets.length) {
    params.push(id);
    try {
      const { rows } = await db.query(
        `UPDATE products SET ${sets.join(", ")}, updated_at = now() WHERE id = $${params.length} RETURNING id`,
        params,
      );
      if (!rows.length) throw notFound("Producto");
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict(`Ya existe un producto con el SKU ${patch.sku}`);
      throw err;
    }
  }
  return getProduct(db, id);
}

export async function adjustStock(
  db: Db,
  id: number,
  input: { delta: number; reason: "restock" | "adjustment"; note?: string },
  userId: number,
) {
  await db.transaction(async (tx) => {
    // Un solo UPDATE condicional: es atómico, no hace falta leer antes y escribir después.
    const { rows } = await tx.query(
      `UPDATE products SET stock = stock + $2, updated_at = now()
        WHERE id = $1 AND stock + $2 >= 0
        RETURNING id`,
      [id, input.delta],
    );
    if (!rows.length) {
      const current = await tx.query<{ stock: number }>("SELECT stock FROM products WHERE id = $1", [id]);
      if (!current.rows[0]) throw notFound("Producto");
      throw conflict("El ajuste dejaría el stock en negativo", { stock: current.rows[0].stock, delta: input.delta });
    }
    await tx.query(
      `INSERT INTO stock_movements (product_id, delta, reason, user_id, note) VALUES ($1, $2, $3, $4, $5)`,
      [id, input.delta, input.reason, userId, input.note?.trim() ?? ""],
    );
  });
  return getProduct(db, id);
}
