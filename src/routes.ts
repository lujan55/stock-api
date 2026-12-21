import type { FastifyPluginAsyncTypebox } from "@fastify/type-provider-typebox";
import { Type } from "typebox";
import type { Db } from "./db/client.js";
import { HttpError } from "./errors.js";
import * as S from "./schemas.js";
import * as orders from "./services/orders.js";
import * as products from "./services/products.js";
import * as reports from "./services/reports.js";
import * as users from "./services/users.js";

const bearer = [{ bearerAuth: [] }];
const errors = { 400: S.ErrorResponse, 401: S.ErrorResponse, 403: S.ErrorResponse, 404: S.ErrorResponse, 409: S.ErrorResponse, 422: S.ErrorResponse };

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export const routes: FastifyPluginAsyncTypebox<{ db: Db }> = async (app, { db }) => {
  const anyUser = { onRequest: [app.authenticate] };
  const adminOnly = { onRequest: [app.requireRole("admin")] };

  // ---------- Auth ----------

  app.post(
    "/auth/login",
    {
      schema: { tags: ["auth"], summary: "Iniciar sesión", body: S.LoginBody, response: { 200: S.LoginResponse, 401: S.ErrorResponse } },
    },
    async (req) => {
      const user = await users.verifyCredentials(db, req.body.email, req.body.password);
      if (!user) throw new HttpError(401, "Email o contraseña incorrectos");
      const token = app.jwt.sign({ sub: user.id, role: user.role, name: user.name });
      return { token, user };
    },
  );

  app.get(
    "/auth/me",
    { ...anyUser, schema: { tags: ["auth"], summary: "Usuario autenticado", security: bearer, response: { 200: S.User, ...errors } } },
    async (req) => {
      const user = await users.getUser(db, req.user.sub);
      if (!user) throw new HttpError(401, "Token inválido o vencido");
      return user;
    },
  );

  app.get(
    "/users",
    { ...adminOnly, schema: { tags: ["users"], summary: "Listar usuarios (admin)", security: bearer, response: { 200: Type.Array(S.User), ...errors } } },
    async () => users.listUsers(db),
  );

  app.post(
    "/users",
    { ...adminOnly, schema: { tags: ["users"], summary: "Crear usuario (admin)", security: bearer, body: S.CreateUserBody, response: { 201: S.User, ...errors } } },
    async (req, reply) => reply.code(201).send(await users.createUser(db, req.body)),
  );

  // ---------- Productos ----------

  app.get(
    "/products",
    { ...anyUser, schema: { tags: ["products"], summary: "Listar y buscar productos", security: bearer, querystring: S.ProductQuery, response: { 200: S.ProductList, ...errors } } },
    async (req) => products.listProducts(db, req.query),
  );

  app.get(
    "/products/:id",
    { ...anyUser, schema: { tags: ["products"], summary: "Detalle con los últimos movimientos de stock", security: bearer, params: S.IdParams, response: { 200: S.ProductDetail, ...errors } } },
    async (req) => products.getProduct(db, req.params.id),
  );

  app.post(
    "/products",
    { ...adminOnly, schema: { tags: ["products"], summary: "Crear producto (admin)", security: bearer, body: S.CreateProductBody, response: { 201: S.ProductDetail, ...errors } } },
    async (req, reply) => reply.code(201).send(await products.createProduct(db, req.body, req.user.sub)),
  );

  app.patch(
    "/products/:id",
    {
      ...adminOnly,
      schema: {
        tags: ["products"],
        summary: "Editar producto (admin)",
        description: "El stock no se edita acá: usá `POST /products/{id}/stock` para que quede registrado el movimiento.",
        security: bearer,
        params: S.IdParams,
        body: S.UpdateProductBody,
        response: { 200: S.ProductDetail, ...errors },
      },
    },
    async (req) => products.updateProduct(db, req.params.id, req.body),
  );

  app.post(
    "/products/:id/stock",
    {
      ...anyUser,
      schema: {
        tags: ["products"],
        summary: "Ingresar o ajustar stock",
        description: "Suma o resta unidades y deja el movimiento registrado. Nunca permite stock negativo.",
        security: bearer,
        params: S.IdParams,
        body: S.StockAdjustmentBody,
        response: { 200: S.ProductDetail, ...errors },
      },
    },
    async (req) => products.adjustStock(db, req.params.id, req.body, req.user.sub),
  );

  // ---------- Pedidos ----------

  app.get(
    "/orders",
    { ...anyUser, schema: { tags: ["orders"], summary: "Listar pedidos", security: bearer, querystring: S.OrderQuery, response: { 200: S.OrderList, ...errors } } },
    async (req) => orders.listOrders(db, req.query),
  );

  app.get(
    "/orders/:id",
    { ...anyUser, schema: { tags: ["orders"], summary: "Detalle del pedido", security: bearer, params: S.IdParams, response: { 200: S.Order, ...errors } } },
    async (req) => orders.getOrder(db, req.params.id),
  );

  app.post(
    "/orders",
    {
      ...anyUser,
      schema: {
        tags: ["orders"],
        summary: "Crear pedido",
        description:
          "Descuenta stock en una transacción. Si falta stock de algún producto responde `409` con el detalle de cada uno y no modifica nada.",
        security: bearer,
        body: S.CreateOrderBody,
        response: { 201: S.Order, ...errors },
      },
    },
    async (req, reply) => reply.code(201).send(await orders.createOrder(db, req.body, req.user.sub)),
  );

  app.patch(
    "/orders/:id/status",
    {
      ...anyUser,
      schema: {
        tags: ["orders"],
        summary: "Cambiar estado",
        description: "Transiciones válidas: pending → paid | cancelled, paid → shipped | cancelled. Cancelar devuelve el stock.",
        security: bearer,
        params: S.IdParams,
        body: S.ChangeStatusBody,
        response: { 200: S.Order, ...errors },
      },
    },
    async (req) => orders.changeStatus(db, req.params.id, req.body.status, req.user.sub),
  );

  // ---------- Reportes ----------

  app.get(
    "/reports/sales",
    {
      ...adminOnly,
      schema: {
        tags: ["reports"],
        summary: "Resumen de ventas (admin)",
        description: "Por defecto, los últimos 30 días. Solo cuentan pedidos pagados o enviados.",
        security: bearer,
        querystring: S.ReportQuery,
        response: { 200: S.SalesSummary, ...errors },
      },
    },
    async (req) => {
      const to = req.query.to ?? isoDay(new Date());
      const from = req.query.from ?? isoDay(new Date(Date.parse(to) - 29 * 86_400_000));
      if (from > to) throw new HttpError(422, "`from` no puede ser posterior a `to`");
      return reports.salesSummary(db, { from, to });
    },
  );

  app.get(
    "/reports/low-stock",
    { ...anyUser, schema: { tags: ["reports"], summary: "Productos con stock bajo", security: bearer, response: { 200: Type.Array(S.Product), ...errors } } },
    async () => reports.lowStock(db),
  );
};
