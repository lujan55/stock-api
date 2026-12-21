import type { Db, Queryable } from "../db/client.js";
import { conflict, notFound, unprocessable } from "../errors.js";
import type { Static } from "typebox";
import type { Order, OrderItem, OrderList } from "../schemas.js";

type OrderRow = Omit<Static<typeof Order>, "items">;
type OrderListRow = Static<typeof OrderList>["data"][number];

export type OrderStatus = "pending" | "paid" | "shipped" | "cancelled";

/** Máquina de estados: qué transiciones están permitidas desde cada estado. */
export const TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  pending: ["paid", "cancelled"],
  paid: ["shipped", "cancelled"],
  shipped: [],
  cancelled: [],
};

const ORDER_COLUMNS = /* sql */ `
  o.id, o.customer_name AS "customerName", o.customer_email AS "customerEmail",
  o.status, o.total_cents AS "totalCents", o.notes,
  o.created_at AS "createdAt", o.updated_at AS "updatedAt",
  u.name AS "createdBy"
`;

export interface OrderInput {
  customerName: string;
  customerEmail?: string;
  notes?: string;
  items: { productId: number; quantity: number }[];
}

export async function getOrder(db: Queryable, id: number) {
  const { rows } = await db.query<OrderRow>(
    `SELECT ${ORDER_COLUMNS} FROM orders o JOIN users u ON u.id = o.created_by WHERE o.id = $1`,
    [id],
  );
  if (!rows[0]) throw notFound("Pedido");
  const items = await db.query<Static<typeof OrderItem>>(
    `SELECT i.product_id AS "productId", p.sku, p.name, i.quantity,
            i.unit_price_cents AS "unitPriceCents",
            (i.quantity * i.unit_price_cents) AS "subtotalCents"
       FROM order_items i JOIN products p ON p.id = i.product_id
      WHERE i.order_id = $1
      ORDER BY p.name`,
    [id],
  );
  return { ...rows[0], items: items.rows };
}

export async function listOrders(db: Queryable, f: { status?: OrderStatus; page: number; limit: number }) {
  const params: unknown[] = [];
  let where = "";
  if (f.status) {
    params.push(f.status);
    where = `WHERE o.status = $1`;
  }
  params.push(f.limit, (f.page - 1) * f.limit);
  const { rows } = await db.query<OrderListRow & { total: number }>(
    `SELECT ${ORDER_COLUMNS},
            (SELECT count(*)::int FROM order_items i WHERE i.order_id = o.id) AS "itemCount",
            count(*) OVER ()::int AS total
       FROM orders o JOIN users u ON u.id = o.created_by
      ${where}
      ORDER BY o.created_at DESC, o.id DESC
      LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const total = rows[0]?.total ?? 0;
  return { data: rows.map(({ total: _, ...o }) => o), total, page: f.page, limit: f.limit };
}

/**
 * Crea un pedido descontando stock de forma atómica.
 *
 * 1. Bloquea las filas de los productos (SELECT ... FOR UPDATE, siempre en el mismo orden
 *    para evitar deadlocks) así otro pedido simultáneo espera en vez de vender el mismo stock.
 * 2. Valida TODO antes de escribir y devuelve la lista completa de problemas.
 * 3. Descuenta stock, guarda el pedido con el precio del momento y registra los movimientos.
 * Si cualquier paso falla, la transacción entera se deshace.
 */
export async function createOrder(db: Db, input: OrderInput, userId: number) {
  // Si el mismo producto viene dos veces, se suman las cantidades.
  const wanted = new Map<number, number>();
  for (const { productId, quantity } of input.items) {
    wanted.set(productId, (wanted.get(productId) ?? 0) + quantity);
  }
  const ids = [...wanted.keys()].sort((a, b) => a - b);

  const orderId = await db.transaction(async (tx) => {
    const { rows: products } = await tx.query<{
      id: number;
      name: string;
      stock: number;
      priceCents: number;
      active: boolean;
    }>(
      `SELECT id, name, stock, price_cents AS "priceCents", active
         FROM products WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`,
      [ids],
    );
    const byId = new Map(products.map((p) => [p.id, p]));

    const missing = ids.filter((id) => !byId.get(id)?.active);
    if (missing.length) throw unprocessable("Hay productos inexistentes o dados de baja", { productIds: missing });

    const insufficient = ids
      .map((id) => ({ product: byId.get(id)!, requested: wanted.get(id)! }))
      .filter(({ product, requested }) => product.stock < requested)
      .map(({ product, requested }) => ({
        productId: product.id,
        name: product.name,
        requested,
        available: product.stock,
      }));
    if (insufficient.length) throw conflict("Stock insuficiente", { items: insufficient });

    const total = ids.reduce((sum, id) => sum + byId.get(id)!.priceCents * wanted.get(id)!, 0);
    const { rows } = await tx.query<{ id: number }>(
      `INSERT INTO orders (customer_name, customer_email, notes, total_cents, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [input.customerName.trim(), input.customerEmail?.trim() || null, input.notes?.trim() ?? "", total, userId],
    );
    const id = rows[0]!.id;

    for (const productId of ids) {
      const quantity = wanted.get(productId)!;
      const product = byId.get(productId)!;
      await tx.query(`UPDATE products SET stock = stock - $2, updated_at = now() WHERE id = $1`, [productId, quantity]);
      await tx.query(
        `INSERT INTO order_items (order_id, product_id, quantity, unit_price_cents) VALUES ($1, $2, $3, $4)`,
        [id, productId, quantity, product.priceCents],
      );
      await tx.query(
        `INSERT INTO stock_movements (product_id, delta, reason, order_id, user_id) VALUES ($1, $2, 'order', $3, $4)`,
        [productId, -quantity, id, userId],
      );
    }
    return id;
  });

  return getOrder(db, orderId);
}

/** Cambia el estado respetando la máquina de estados. Cancelar devuelve el stock. */
export async function changeStatus(db: Db, id: number, next: OrderStatus, userId: number) {
  await db.transaction(async (tx) => {
    const { rows } = await tx.query<{ status: OrderStatus }>(
      "SELECT status FROM orders WHERE id = $1 FOR UPDATE",
      [id],
    );
    const current = rows[0]?.status;
    if (!current) throw notFound("Pedido");
    if (!TRANSITIONS[current].includes(next)) {
      throw conflict(`No se puede pasar un pedido de "${current}" a "${next}"`, {
        current,
        allowed: TRANSITIONS[current],
      });
    }

    await tx.query("UPDATE orders SET status = $2, updated_at = now() WHERE id = $1", [id, next]);

    if (next === "cancelled") {
      const { rows: items } = await tx.query<{ productId: number; quantity: number }>(
        `SELECT product_id AS "productId", quantity FROM order_items WHERE order_id = $1 ORDER BY product_id`,
        [id],
      );
      for (const item of items) {
        await tx.query("UPDATE products SET stock = stock + $2, updated_at = now() WHERE id = $1", [
          item.productId,
          item.quantity,
        ]);
        await tx.query(
          `INSERT INTO stock_movements (product_id, delta, reason, order_id, user_id)
           VALUES ($1, $2, 'cancellation', $3, $4)`,
          [item.productId, item.quantity, id, userId],
        );
      }
    }
  });
  return getOrder(db, id);
}
