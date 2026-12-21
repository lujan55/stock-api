# Stock API

[![ci](https://github.com/lujan55/stock-api/actions/workflows/ci.yml/badge.svg)](https://github.com/lujan55/stock-api/actions/workflows/ci.yml)

API REST para gestionar el stock y los pedidos de un negocio: productos, pedidos que descuentan
stock de forma segura, historial de movimientos, usuarios con roles y reportes de ventas.

**Stack:** Node.js · TypeScript · Fastify · PostgreSQL (SQL escrito a mano, sin ORM) · JWT · TypeBox · Vitest · Docker · GitHub Actions

**Demo en vivo:** https://stock-api-485f.onrender.com/docs (`admin@demo.com` / `demo1234`). Está en el plan gratuito de Render: la primera request puede tardar ~1 minuto en despertar el servidor.

La documentación interactiva (Swagger / OpenAPI) se genera sola en `/docs`.

## Lo interesante

- **Pedidos transaccionales y seguros ante concurrencia.** Crear un pedido bloquea las filas de los
  productos (`SELECT … FOR UPDATE`, siempre en el mismo orden para evitar deadlocks), valida todo y
  recién ahí descuenta. Hay un test que lanza 10 pedidos simultáneos sobre 3 unidades: se venden
  exactamente 3 y los otros 7 reciben `409`.
- **Todo o nada.** Si a un pedido de varios productos le falta stock de uno solo, no se toca ninguno,
  y la respuesta detalla cada faltante (`pedido`, `disponible`).
- **Kardex.** El stock nunca se edita a mano: cada cambio (stock inicial, pedido, cancelación, reposición,
  ajuste) queda en `stock_movements` con motivo, usuario y pedido. Además hay un `CHECK (stock >= 0)` en la base.
- **Máquina de estados.** `pending → paid → shipped`, y se puede cancelar mientras no se haya enviado.
  Cancelar devuelve el stock. Las transiciones inválidas responden `409` con los estados permitidos.
- **El precio queda congelado** en cada ítem del pedido: cambiar el precio de un producto no altera pedidos viejos.
- **Roles.** `admin` gestiona productos, usuarios y ve ventas; `staff` toma pedidos y repone stock.
- **Un esquema, tres usos.** Los esquemas TypeBox validan cada request, tipan los handlers en TypeScript
  y generan la documentación OpenAPI. Los campos desconocidos se rechazan en vez de ignorarse.
- **Montos en centavos** (enteros) para evitar errores de redondeo con decimales.
- **Errores consistentes:** siempre `{ error, message, details? }`.

## Endpoints

| Método | Ruta | Rol | Descripción |
|---|---|---|---|
| `POST` | `/auth/login` | — | Token JWT |
| `GET` | `/auth/me` | todos | Usuario actual |
| `GET` `POST` | `/users` | admin | Listar / crear usuarios |
| `GET` | `/products` | todos | Buscar (`q`), filtrar stock bajo, paginar |
| `GET` | `/products/{id}` | todos | Detalle con últimos movimientos |
| `POST` | `/products` | admin | Crear (con stock inicial) |
| `PATCH` | `/products/{id}` | admin | Editar datos o dar de baja |
| `POST` | `/products/{id}/stock` | todos | Reponer o ajustar stock |
| `GET` | `/orders` | todos | Listar, filtrar por estado |
| `GET` | `/orders/{id}` | todos | Detalle con ítems |
| `POST` | `/orders` | todos | Crear pedido (descuenta stock) |
| `PATCH` | `/orders/{id}/status` | todos | Cambiar estado |
| `GET` | `/reports/sales` | admin | Ingresos, ticket promedio, top 5 productos, ventas por día |
| `GET` | `/reports/low-stock` | todos | Productos por reponer |

## Correrla localmente

Solo necesitás Node 20+. **No hace falta instalar PostgreSQL**: sin configuración usa
[PGlite](https://pglite.dev) (PostgreSQL real compilado a WebAssembly) en memoria y carga datos de ejemplo.

```bash
git clone https://github.com/lujan55/stock-api.git
cd stock-api
npm install
npm run dev
```

Abrí http://localhost:3000/docs, hacé login con `admin@demo.com` / `demo1234`
(o `staff@demo.com` / `demo1234`) y pegá el token en **Authorize**.

Para usar PostgreSQL: `DATABASE_URL=postgresql://… JWT_SECRET=… npm run dev`. Ver `.env.example`.

## Tests

```bash
npm test
```

21 tests de integración con Vitest. Cada uno levanta la app con un PostgreSQL embebido nuevo y hace
requests reales (`app.inject`): roles, validaciones, concurrencia, todo-o-nada, máquina de estados, kardex y reportes.
En CI, además, se construye la imagen Docker y se prueba un pedido contra PostgreSQL 16.

## Deploy

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/lujan55/stock-api)

Incluye `Dockerfile` multi-etapa y un blueprint de [Render](https://render.com) (`render.yaml`) para la
demo pública: PostgreSQL embebido con datos de ejemplo, que se reinicia limpio en cada arranque, y
`JWT_SECRET` generado. Para datos persistentes alcanza con definir `DATABASE_URL` con una PostgreSQL real.
Las migraciones corren solas al arrancar y quedan registradas en `schema_migrations`.

## Estructura

```
src/
├── server.ts          # Arranque: config, migraciones, datos demo, listen
├── app.ts             # Fastify, Swagger, CORS, manejo de errores
├── routes.ts          # Endpoints, permisos y esquemas de cada uno
├── schemas.ts         # TypeBox: validación + tipos + OpenAPI
├── auth.ts            # JWT y control de roles
├── config.ts
├── errors.ts
├── db/
│   ├── client.ts      # PostgreSQL (pg) o PGlite con la misma interfaz
│   ├── migrations.ts  # Esquema versionado
│   └── seed.ts        # Datos de ejemplo
└── services/          # Lógica de negocio y SQL
    ├── orders.ts
    ├── products.ts
    ├── reports.ts
    └── users.ts
test/                  # Vitest
```
