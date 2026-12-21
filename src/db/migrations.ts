import type { Db } from "./client.js";

/**
 * Migraciones versionadas. Cada una corre una sola vez y queda registrada en
 * `schema_migrations`. Nunca se editan las ya publicadas: se agrega una nueva.
 */
const MIGRATIONS: { version: number; name: string; sql: string }[] = [
  {
    version: 1,
    name: "init",
    sql: /* sql */ `
      CREATE TABLE users (
        id            serial PRIMARY KEY,
        email         text NOT NULL UNIQUE,
        name          text NOT NULL,
        password_hash text NOT NULL,
        role          text NOT NULL CHECK (role IN ('admin', 'staff')),
        created_at    timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE products (
        id                  serial PRIMARY KEY,
        sku                 text NOT NULL UNIQUE,
        name                text NOT NULL,
        description         text NOT NULL DEFAULT '',
        price_cents         integer NOT NULL CHECK (price_cents >= 0),
        stock               integer NOT NULL DEFAULT 0 CHECK (stock >= 0),
        low_stock_threshold integer NOT NULL DEFAULT 5 CHECK (low_stock_threshold >= 0),
        active              boolean NOT NULL DEFAULT true,
        created_at          timestamptz NOT NULL DEFAULT now(),
        updated_at          timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE orders (
        id             serial PRIMARY KEY,
        customer_name  text NOT NULL,
        customer_email text,
        status         text NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending', 'paid', 'shipped', 'cancelled')),
        total_cents    integer NOT NULL CHECK (total_cents >= 0),
        notes          text NOT NULL DEFAULT '',
        created_by     integer NOT NULL REFERENCES users(id),
        created_at     timestamptz NOT NULL DEFAULT now(),
        updated_at     timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX orders_created_at_idx ON orders (created_at);
      CREATE INDEX orders_status_idx ON orders (status);

      CREATE TABLE order_items (
        id               serial PRIMARY KEY,
        order_id         integer NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        product_id       integer NOT NULL REFERENCES products(id),
        quantity         integer NOT NULL CHECK (quantity > 0),
        unit_price_cents integer NOT NULL CHECK (unit_price_cents >= 0),
        UNIQUE (order_id, product_id)
      );

      -- Kardex: cada cambio de stock queda registrado con su motivo.
      CREATE TABLE stock_movements (
        id         serial PRIMARY KEY,
        product_id integer NOT NULL REFERENCES products(id),
        delta      integer NOT NULL CHECK (delta <> 0),
        reason     text NOT NULL CHECK (reason IN ('initial', 'order', 'cancellation', 'restock', 'adjustment')),
        order_id   integer REFERENCES orders(id),
        user_id    integer REFERENCES users(id),
        note       text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX stock_movements_product_idx ON stock_movements (product_id, created_at DESC);
    `,
  },
];

export async function migrate(db: Db): Promise<number[]> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version    integer PRIMARY KEY,
      name       text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  const { rows } = await db.query<{ version: number }>("SELECT version FROM schema_migrations");
  const applied = new Set(rows.map((r) => r.version));
  const ran: number[] = [];

  for (const m of MIGRATIONS) {
    if (applied.has(m.version)) continue;
    await db.transaction(async (tx) => {
      // Las migraciones tienen varias sentencias; se separan por ";" fuera de comentarios.
      for (const statement of splitSql(m.sql)) await tx.query(statement);
      await tx.query("INSERT INTO schema_migrations (version, name) VALUES ($1, $2)", [m.version, m.name]);
    });
    ran.push(m.version);
  }
  return ran;
}

function splitSql(sql: string): string[] {
  return sql
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean);
}
