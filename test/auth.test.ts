import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup, type Ctx } from "./helpers.js";

let ctx: Ctx;
beforeEach(async () => (ctx = await setup()));
afterEach(() => ctx.teardown());

describe("auth", () => {
  it("login correcto devuelve token y usuario sin hash", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: "ADMIN@test.com", password: "password123" },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.token).toEqual(expect.any(String));
    expect(body.user).toMatchObject({ email: "admin@test.com", role: "admin" });
    expect(JSON.stringify(body)).not.toContain("password");
  });

  it("mismo error para email inexistente y contraseña mala", async () => {
    const bad = await ctx.app.inject({ method: "POST", url: "/auth/login", payload: { email: "admin@test.com", password: "nope" } });
    const none = await ctx.app.inject({ method: "POST", url: "/auth/login", payload: { email: "x@test.com", password: "nope" } });
    expect(bad.statusCode).toBe(401);
    expect(none.statusCode).toBe(401);
    expect(bad.json()).toEqual(none.json());
  });

  it("rutas protegidas exigen token válido", async () => {
    expect((await ctx.app.inject({ method: "GET", url: "/products" })).statusCode).toBe(401);
    const res = await ctx.app.inject({ method: "GET", url: "/products", headers: { authorization: "Bearer basura" } });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe("Unauthorized");
  });

  it("los roles se respetan: staff no puede crear productos, usuarios ni ver ventas", async () => {
    const product = { sku: "X-1", name: "X", priceCents: 100 };
    expect((await ctx.app.inject({ method: "POST", url: "/products", headers: ctx.staff, payload: product })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: "GET", url: "/users", headers: ctx.staff })).statusCode).toBe(403);
    expect((await ctx.app.inject({ method: "GET", url: "/reports/sales", headers: ctx.staff })).statusCode).toBe(403);
    // ...pero sí puede ver productos y el reporte de stock bajo
    expect((await ctx.app.inject({ method: "GET", url: "/products", headers: ctx.staff })).statusCode).toBe(200);
    expect((await ctx.app.inject({ method: "GET", url: "/reports/low-stock", headers: ctx.staff })).statusCode).toBe(200);
  });

  it("admin crea usuarios y no se repiten emails", async () => {
    const payload = { email: "nuevo@test.com", name: "Nuevo", password: "password123", role: "staff" };
    expect((await ctx.app.inject({ method: "POST", url: "/users", headers: ctx.admin, payload })).statusCode).toBe(201);
    expect((await ctx.app.inject({ method: "POST", url: "/users", headers: ctx.admin, payload })).statusCode).toBe(409);
  });
});
