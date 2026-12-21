import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setup, type Ctx } from "./helpers.js";

let ctx: Ctx;
let cafe: number;
let taza: number;

beforeEach(async () => {
  ctx = await setup();
  cafe = (await ctx.createProduct({ sku: "CAF", name: "Café", priceCents: 650000, stock: 10 })).id;
  taza = (await ctx.createProduct({ sku: "TAZ", name: "Taza", priceCents: 850000, stock: 3 })).id;
});
afterEach(() => ctx.teardown());

const order = (items: { productId: number; quantity: number }[], customerName = "Cliente") => ({ customerName, items });

describe("pedidos", () => {
  it("crea el pedido, descuenta stock y calcula el total con el precio del momento", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/orders",
      headers: ctx.staff,
      payload: order([{ productId: cafe, quantity: 2 }, { productId: taza, quantity: 1 }]),
    });
    expect(res.statusCode).toBe(201);
    const o = res.json();
    expect(o).toMatchObject({ status: "pending", totalCents: 2 * 650000 + 850000, createdBy: "Vendedor" });
    expect(o.items).toHaveLength(2);
    expect(await ctx.stockOf(cafe)).toBe(8);
    expect(await ctx.stockOf(taza)).toBe(2);

    // Cambiar el precio después no altera el pedido ya hecho
    await ctx.app.inject({ method: "PATCH", url: `/products/${cafe}`, headers: ctx.admin, payload: { priceCents: 1 } });
    const again = (await ctx.app.inject({ method: "GET", url: `/orders/${o.id}`, headers: ctx.staff })).json();
    expect(again.totalCents).toBe(o.totalCents);
  });

  it("si falta stock de un producto no se toca NINGUNO (todo o nada)", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/orders",
      headers: ctx.staff,
      payload: order([{ productId: cafe, quantity: 2 }, { productId: taza, quantity: 5 }]),
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().details.items).toEqual([{ productId: taza, name: "Taza", requested: 5, available: 3 }]);
    expect(await ctx.stockOf(cafe)).toBe(10);
    expect(await ctx.stockOf(taza)).toBe(3);
    const list = (await ctx.app.inject({ method: "GET", url: "/orders", headers: ctx.staff })).json();
    expect(list.total).toBe(0);
  });

  it("suma cantidades si el mismo producto aparece dos veces", async () => {
    const res = await ctx.app.inject({
      method: "POST",
      url: "/orders",
      headers: ctx.staff,
      payload: order([{ productId: taza, quantity: 2 }, { productId: taza, quantity: 2 }]),
    });
    expect(res.statusCode).toBe(409); // 4 > 3 disponibles
    expect(res.json().details.items[0].requested).toBe(4);
  });

  it("rechaza productos inexistentes o dados de baja", async () => {
    await ctx.app.inject({ method: "PATCH", url: `/products/${taza}`, headers: ctx.admin, payload: { active: false } });
    const res = await ctx.app.inject({
      method: "POST",
      url: "/orders",
      headers: ctx.staff,
      payload: order([{ productId: taza, quantity: 1 }, { productId: 9999, quantity: 1 }]),
    });
    expect(res.statusCode).toBe(422);
    expect(res.json().details.productIds).toEqual([taza, 9999]);
  });

  it("pedidos simultáneos nunca venden más stock del que hay", async () => {
    // 10 pedidos de 1 taza al mismo tiempo, con solo 3 en stock
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        ctx.app.inject({ method: "POST", url: "/orders", headers: ctx.staff, payload: order([{ productId: taza, quantity: 1 }], `C${i}`) }),
      ),
    );
    const codes = results.map((r) => r.statusCode);
    expect(codes.filter((c) => c === 201)).toHaveLength(3);
    expect(codes.filter((c) => c === 409)).toHaveLength(7);
    expect(await ctx.stockOf(taza)).toBe(0);
  });

  it("máquina de estados y devolución de stock al cancelar", async () => {
    const o = (
      await ctx.app.inject({ method: "POST", url: "/orders", headers: ctx.staff, payload: order([{ productId: cafe, quantity: 4 }]) })
    ).json();
    const setStatus = (status: string) =>
      ctx.app.inject({ method: "PATCH", url: `/orders/${o.id}/status`, headers: ctx.staff, payload: { status } });

    expect((await setStatus("shipped")).statusCode).toBe(409); // pending → shipped no se permite
    expect((await setStatus("paid")).json().status).toBe("paid");
    expect(await ctx.stockOf(cafe)).toBe(6);

    expect((await setStatus("cancelled")).json().status).toBe("cancelled");
    expect(await ctx.stockOf(cafe)).toBe(10); // stock devuelto

    const res = await setStatus("paid"); // un cancelado ya no cambia
    expect(res.statusCode).toBe(409);
    expect(res.json().details).toEqual({ current: "cancelled", allowed: [] });

    // El kardex muestra: inicial +10, pedido -4, cancelación +4
    const detail = (await ctx.app.inject({ method: "GET", url: `/products/${cafe}`, headers: ctx.admin })).json();
    expect(detail.movements.map((m: { reason: string; delta: number }) => [m.reason, m.delta])).toEqual([
      ["cancellation", 4],
      ["order", -4],
      ["initial", 10],
    ]);
  });

  it("lista y filtra por estado", async () => {
    for (let i = 0; i < 3; i++) {
      await ctx.app.inject({ method: "POST", url: "/orders", headers: ctx.staff, payload: order([{ productId: cafe, quantity: 1 }]) });
    }
    await ctx.app.inject({ method: "PATCH", url: "/orders/1/status", headers: ctx.staff, payload: { status: "paid" } });
    const paid = (await ctx.app.inject({ method: "GET", url: "/orders?status=paid", headers: ctx.staff })).json();
    expect(paid.total).toBe(1);
    expect(paid.data[0]).toMatchObject({ id: 1, itemCount: 1 });
    expect((await ctx.app.inject({ method: "GET", url: "/orders?status=otro", headers: ctx.staff })).statusCode).toBe(400);
  });
});

describe("reportes", () => {
  it("resumen de ventas: solo cuenta pagados/enviados", async () => {
    const mk = async (qty: number) =>
      (await ctx.app.inject({ method: "POST", url: "/orders", headers: ctx.staff, payload: order([{ productId: cafe, quantity: qty }]) })).json().id;
    const a = await mk(1);
    const b = await mk(2);
    await mk(3); // queda pendiente
    await ctx.app.inject({ method: "PATCH", url: `/orders/${a}/status`, headers: ctx.staff, payload: { status: "paid" } });
    await ctx.app.inject({ method: "PATCH", url: `/orders/${b}/status`, headers: ctx.staff, payload: { status: "paid" } });
    await ctx.app.inject({ method: "PATCH", url: `/orders/${b}/status`, headers: ctx.staff, payload: { status: "shipped" } });

    const r = (await ctx.app.inject({ method: "GET", url: "/reports/sales", headers: ctx.admin })).json();
    expect(r).toMatchObject({ orders: 2, revenueCents: 3 * 650000, averageOrderCents: 975000 });
    expect(r.byStatus).toEqual({ paid: 1, shipped: 1, pending: 1 });
    expect(r.topProducts[0]).toMatchObject({ sku: "CAF", units: 3 });
    expect(r.daily).toHaveLength(1);

    const bad = await ctx.app.inject({ method: "GET", url: "/reports/sales?from=2026-12-10&to=2026-12-01", headers: ctx.admin });
    expect(bad.statusCode).toBe(422);
  });

  it("stock bajo ordenado por urgencia", async () => {
    await ctx.app.inject({ method: "POST", url: "/orders", headers: ctx.staff, payload: order([{ productId: taza, quantity: 3 }]) });
    const low = (await ctx.app.inject({ method: "GET", url: "/reports/low-stock", headers: ctx.staff })).json();
    expect(low.map((p: { sku: string; stock: number }) => [p.sku, p.stock])).toEqual([["TAZ", 0]]);
  });
});
