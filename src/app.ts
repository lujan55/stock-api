import cors from "@fastify/cors";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import Fastify, { type FastifyError } from "fastify";
import { authPlugin } from "./auth.js";
import type { Db } from "./db/client.js";
import { HttpError } from "./errors.js";
import { routes } from "./routes.js";

export interface AppOptions {
  db: Db;
  jwtSecret: string;
  corsOrigins?: string[] | true;
  logger?: boolean;
}

const DESCRIPTION = `
API para gestionar el stock y los pedidos de un negocio.

**Probala desde esta página:** \`POST /auth/login\` con \`admin@demo.com\` / \`demo1234\`
(o \`staff@demo.com\` / \`demo1234\` para ver los permisos limitados), copiá el \`token\`
y pegalo en **Authorize**.

Los montos van en centavos (enteros) para evitar errores de redondeo.
`;

export async function buildApp(opts: AppOptions) {
  const app = Fastify({
    logger: opts.logger ?? false,
    ajv: { customOptions: { removeAdditional: false, coerceTypes: true, useDefaults: true } },
  }).withTypeProvider<TypeBoxTypeProvider>();

  await app.register(cors, { origin: opts.corsOrigins ?? true });
  await app.register(swagger, {
    openapi: {
      info: { title: "Stock API", version: "1.0.0", description: DESCRIPTION },
      tags: [
        { name: "auth" },
        { name: "products" },
        { name: "orders" },
        { name: "reports" },
        { name: "users" },
      ],
      components: { securitySchemes: { bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" } } },
    },
  });
  await app.register(swaggerUi, { routePrefix: "/docs" });
  await app.register(authPlugin, { secret: opts.jwtSecret });

  // Formato de error único para toda la API: { error, message, details? }
  app.setErrorHandler((err: FastifyError | HttpError, req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.statusCode).send({ error: errorName(err.statusCode), message: err.message, details: err.details });
    }
    if (err.validation) {
      return reply.code(400).send({ error: "Bad Request", message: "Datos inválidos", details: err.validation });
    }
    const status = err.statusCode && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) req.log.error(err);
    return reply.code(status).send({
      error: errorName(status),
      message: status === 500 ? "Error interno" : err.message,
    });
  });

  app.get("/", { schema: { hide: true } }, (_, reply) => reply.redirect("/docs"));
  app.get("/health", { schema: { tags: ["meta"], summary: "Healthcheck (incluye la base)" } }, async () => {
    await opts.db.query("SELECT 1");
    return { status: "ok" };
  });

  await app.register(routes, { db: opts.db });
  return app;
}

function errorName(status: number) {
  return (
    {
      400: "Bad Request",
      401: "Unauthorized",
      403: "Forbidden",
      404: "Not Found",
      409: "Conflict",
      422: "Unprocessable Entity",
    } as Record<number, string>
  )[status] ?? "Internal Server Error";
}
