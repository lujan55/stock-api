import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup, type Ctx } from "./helpers.js";

let ctx: Ctx;
beforeEach(async () => (ctx = await setup()));
afterEach(() => ctx.teardown());

describe("productos", () => {
  it("crea con stock inicial y registra el movimiento", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/products",
      headers: ctx.admin,
      payload: { sku: "caf-250", name: "Café", priceCents: 650000, stock: 10 },
    });
    expect(res.statusCode).toBe(201);
    const p = res.json();
    expect(p).toMatchObject({ sku: "CAF-250", stock: 10, lowStock: false });
    expect(p.movements).toHaveLength(1);
    expect(p.movements[0]).toMatchObject({ delta: 10, reason: "initial", userName: "Admin" });
  });

  it("SKU único (sin importar mayúsculas)", async () => {
    await ctx.createProduct({ sku: "A-1", name: "A", priceCents: 100 });
    const res = await ctx.app.inject({ method: "POST", url: "/products", headers: ctx.admin, payload: { sku: "a-1", name: "B", priceCents: 1 } });
    expect(res.statusCode).toBe(409);
  });

  it("valida entradas", async () => {
    const bad = [
      { sku: "A 1", name: "A", priceCents: 1 }, // espacio en SKU
      { sku: "A1", name: "A", priceCents: -1 }, // precio negativo
      { sku: "A1", name: "A", priceCents: 1.5 }, // centavos no enteros
      { sku: "A1", priceCents: 1 }, // falta name
    ];
    for (const payload of bad) {
      const res = await ctx.app.inject({ method: "POST", url: "/products", headers: ctx.admin, payload });
      expect(res.statusCode, JSON.stringify(payload)).toBe(400);
    }
  });

  it("busca, filtra stock bajo y pagina", async () => {
    await ctx.createProduct({ sku: "CAF-1", name: "Café molido", priceCents: 100, stock: 50 });
    await ctx.createProduct({ sku: "CAF-2", name: "Café en grano", priceCents: 100, stock: 1, lowStockThreshold: 5 });
    await ctx.createProduct({ sku: "TE-1", name: "Té verde", priceCents: 100, stock: 30 });

    const search = (await ctx.app.inject({ method: "GET", url: "/products?q=café", headers: ctx.staff })).json();
    expect(search.total).toBe(2);

    const low = (await ctx.app.inject({ method: "GET", url: "/products?lowStock=true", headers: ctx.staff })).json();
    expect(low.data.map((p: { sku: string }) => p.sku)).toEqual(["CAF-2"]);

    const page = (await ctx.app.inject({ method: "GET", url: "/products?limit=2&page=2", headers: ctx.staff })).json();
    expect(page).toMatchObject({ total: 3, page: 2, limit: 2 });
    expect(page.data).toHaveLength(1);
  });

  it("ajustes de stock: suma, resta y nunca queda negativo", async () => {
    const { id } = await ctx.createProduct({ sku: "A-1", name: "A", priceCents: 100, stock: 5 });
    const url = `/products/${id}/stock`;

    let res = await ctx.app.inject({ method: "POST", url, headers: ctx.staff, payload: { delta: 10, reason: "restock" } });
    expect(res.json().stock).toBe(15);

    res = await ctx.app.inject({ method: "POST", url, headers: ctx.staff, payload: { delta: -20, reason: "adjustment" } });
    expect(res.statusCode).toBe(409);
    expect(res.json().details).toEqual({ stock: 15, delta: -20 });
    expect(await ctx.stockOf(id)).toBe(15);

    res = await ctx.app.inject({ method: "POST", url, headers: ctx.staff, payload: { delta: 0, reason: "adjustment" } });
    expect(res.statusCode).toBe(400);
  });

  it("PATCH edita datos pero no el stock; dar de baja oculta el producto", async () => {
    const { id } = await ctx.createProduct({ sku: "A-1", name: "A", priceCents: 100, stock: 5 });

    let res = await ctx.app.inject({ method: "PATCH", url: `/products/${id}`, headers: ctx.admin, payload: { stock: 999 } });
    expect(res.statusCode).toBe(400); // propiedad no permitida

    res = await ctx.app.inject({ method: "PATCH", url: `/products/${id}`, headers: ctx.admin, payload: { priceCents: 250, active: false } });
    expect(res.json()).toMatchObject({ priceCents: 250, active: false, stock: 5 });

    const list = (await ctx.app.inject({ method: "GET", url: "/products", headers: ctx.admin })).json();
    expect(list.total).toBe(0);
    const all = (await ctx.app.inject({ method: "GET", url: "/products?includeInactive=true", headers: ctx.admin })).json();
    expect(all.total).toBe(1);
  });

  it("404 para producto inexistente", async () => {
    const res = await ctx.app.inject({ method: "GET", url: "/products/9999", headers: ctx.admin });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: "Not Found", message: "Producto no encontrado" });
  });
});
