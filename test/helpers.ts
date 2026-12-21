import { buildApp } from "../src/app.js";
import { createPgliteDb } from "../src/db/client.js";
import { migrate } from "../src/db/migrations.js";
import { createUser } from "../src/services/users.js";

export const SECRET = "test-secret-that-is-long-enough-for-hs256";

/** App con un PostgreSQL embebido nuevo, un admin y un vendedor. */
export async function setup() {
  const db = createPgliteDb();
  await migrate(db);
  await createUser(db, { email: "admin@test.com", name: "Admin", password: "password123", role: "admin" });
  await createUser(db, { email: "staff@test.com", name: "Vendedor", password: "password123", role: "staff" });
  const app = await buildApp({ db, jwtSecret: SECRET });

  const login = async (email: string) => {
    const res = await app.inject({ method: "POST", url: "/auth/login", payload: { email, password: "password123" } });
    return { authorization: `Bearer ${res.json().token}` };
  };
  const admin = await login("admin@test.com");
  const staff = await login("staff@test.com");

  const createProduct = async (body: Record<string, unknown>) => {
    const res = await app.inject({ method: "POST", url: "/products", headers: admin, payload: body });
    if (res.statusCode !== 201) throw new Error(res.body);
    return res.json() as { id: number; stock: number };
  };

  const stockOf = async (id: number) =>
    (await app.inject({ method: "GET", url: `/products/${id}`, headers: admin })).json().stock as number;

  const teardown = async () => {
    await app.close();
    await db.close();
  };

  return { app, db, admin, staff, createProduct, stockOf, teardown };
}

export type Ctx = Awaited<ReturnType<typeof setup>>;
