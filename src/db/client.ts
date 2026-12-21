import { PGlite } from "@electric-sql/pglite";
import pg from "pg";

/** Lo mínimo que necesitan los servicios: ejecutar SQL parametrizado. */
export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface Db extends Queryable {
  /** Ejecuta `fn` dentro de una transacción: COMMIT si termina bien, ROLLBACK si lanza. */
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  /** SQL con varias sentencias (migraciones). */
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

/** PostgreSQL real (producción). */
export function createPgDb(connectionString: string): Db {
  const needsSsl = !/localhost|127\.0\.0\.1/.test(connectionString) && !connectionString.includes("sslmode=disable");
  const pool = new pg.Pool({
    connectionString,
    ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
    max: 10,
  });

  return {
    query: (sql, params) => pool.query(sql, params) as never,
    async exec(sql) {
      await pool.query(sql);
    },
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn({ query: (sql, params) => client.query(sql, params) as never });
        await client.query("COMMIT");
        return result;
      } catch (err) {
        await client.query("ROLLBACK");
        throw err;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

/**
 * PostgreSQL embebido (PGlite, compilado a WebAssembly).
 * Sin `dataDir` vive en memoria: ideal para tests y para probar la API sin instalar nada.
 */
export function createPgliteDb(dataDir?: string): Db {
  const db = new PGlite(dataDir);
  return {
    query: (sql, params) => db.query(sql, params) as never,
    async exec(sql) {
      await db.exec(sql);
    },
    transaction: (fn) => db.transaction((tx) => fn({ query: (sql, params) => tx.query(sql, params) as never })),
    close: () => db.close(),
  };
}

export function createDb(databaseUrl?: string): Db {
  if (!databaseUrl || databaseUrl === "memory") return createPgliteDb();
  if (databaseUrl.startsWith("pglite:")) return createPgliteDb(databaseUrl.slice("pglite:".length));
  return createPgDb(databaseUrl);
}
