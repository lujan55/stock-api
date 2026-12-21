import type { Queryable } from "../db/client.js";
import type { Static } from "typebox";
import type { SalesSummary } from "../schemas.js";
import { PRODUCT_COLUMNS, type Product } from "./products.js";

type Summary = Static<typeof SalesSummary>;

/** Ventas = pedidos pagados o enviados (los pendientes y cancelados no cuentan como ingreso). */
const SOLD = "o.status IN ('paid', 'shipped')";

export async function salesSummary(db: Queryable, range: { from: string; to: string }): Promise<Summary> {
  // `to` es inclusivo: se compara contra el día siguiente.
  const params = [range.from, range.to];
  const window = `o.created_at >= $1::date AND o.created_at < ($2::date + 1)`;

  const totals = await db.query<{ orders: number; revenueCents: number; averageOrderCents: number }>(
    `SELECT count(*)::int AS orders,
            coalesce(sum(o.total_cents), 0)::int AS "revenueCents",
            coalesce(round(avg(o.total_cents)), 0)::int AS "averageOrderCents"
       FROM orders o WHERE ${window} AND ${SOLD}`,
    params,
  );

  const byStatus = await db.query<{ status: string; count: number }>(
    `SELECT o.status, count(*)::int AS count FROM orders o WHERE ${window} GROUP BY o.status`,
    params,
  );

  const topProducts = await db.query<Summary["topProducts"][number]>(
    `SELECT p.id AS "productId", p.sku, p.name,
            sum(i.quantity)::int AS units,
            sum(i.quantity * i.unit_price_cents)::int AS "revenueCents"
       FROM order_items i
       JOIN orders o ON o.id = i.order_id
       JOIN products p ON p.id = i.product_id
      WHERE ${window} AND ${SOLD}
      GROUP BY p.id, p.sku, p.name
      ORDER BY "revenueCents" DESC, units DESC
      LIMIT 5`,
    params,
  );

  const daily = await db.query<Summary["daily"][number]>(
    `SELECT to_char(date_trunc('day', o.created_at), 'YYYY-MM-DD') AS day,
            count(*)::int AS orders,
            sum(o.total_cents)::int AS "revenueCents"
       FROM orders o WHERE ${window} AND ${SOLD}
      GROUP BY 1 ORDER BY 1`,
    params,
  );

  return {
    from: range.from,
    to: range.to,
    ...totals.rows[0]!,
    byStatus: Object.fromEntries(byStatus.rows.map((r) => [r.status, r.count])),
    topProducts: topProducts.rows,
    daily: daily.rows,
  };
}

export async function lowStock(db: Queryable) {
  const { rows } = await db.query<Product>(
    `SELECT ${PRODUCT_COLUMNS} FROM products p
      WHERE p.active AND p.stock <= p.low_stock_threshold
      ORDER BY p.stock ASC, p.name`,
  );
  return rows;
}
