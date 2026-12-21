import { Type } from "typebox";

/**
 * Esquemas TypeBox: validan las entradas, tipan los handlers y generan
 * la documentación OpenAPI. Una sola fuente de verdad.
 */

// La base devuelve Date; Fastify lo serializa como string ISO.
const DateTime = Type.Unsafe<Date | string>({ type: "string", format: "date-time" });
const Day = Type.String({ format: "date", examples: ["2026-12-01"] });
const Cents = Type.Integer({ minimum: 0, description: "Monto en centavos" });

export const IdParams = Type.Object({ id: Type.Integer({ minimum: 1 }) });

export const ErrorResponse = Type.Object({
  error: Type.String(),
  message: Type.String(),
  details: Type.Optional(Type.Unknown()),
});

export const Pagination = {
  page: Type.Integer({ minimum: 1, default: 1 }),
  limit: Type.Integer({ minimum: 1, maximum: 100, default: 20 }),
};

const paginated = <T extends Parameters<typeof Type.Array>[0]>(item: T) =>
  Type.Object({ data: Type.Array(item), total: Type.Integer(), page: Type.Integer(), limit: Type.Integer() });

// ---------- Auth / usuarios ----------

export const Role = Type.Union([Type.Literal("admin"), Type.Literal("staff")]);

export const User = Type.Object({
  id: Type.Integer(),
  email: Type.String({ format: "email" }),
  name: Type.String(),
  role: Role,
  createdAt: DateTime,
});

export const LoginBody = Type.Object({
  email: Type.String({ format: "email", examples: ["admin@demo.com"] }),
  password: Type.String({ minLength: 1, examples: ["demo1234"] }),
}, { additionalProperties: false });

export const LoginResponse = Type.Object({ token: Type.String(), user: User });

export const CreateUserBody = Type.Object({
  email: Type.String({ format: "email" }),
  name: Type.String({ minLength: 1, maxLength: 80 }),
  password: Type.String({ minLength: 8, maxLength: 72 }),
  role: Role,
}, { additionalProperties: false });

// ---------- Productos ----------

export const Product = Type.Object({
  id: Type.Integer(),
  sku: Type.String(),
  name: Type.String(),
  description: Type.String(),
  priceCents: Cents,
  stock: Type.Integer(),
  lowStockThreshold: Type.Integer(),
  lowStock: Type.Boolean(),
  active: Type.Boolean(),
  createdAt: DateTime,
  updatedAt: DateTime,
});

export const StockMovement = Type.Object({
  id: Type.Integer(),
  delta: Type.Integer(),
  reason: Type.String(),
  orderId: Type.Union([Type.Integer(), Type.Null()]),
  note: Type.String(),
  createdAt: DateTime,
  userName: Type.Union([Type.String(), Type.Null()]),
});

export const ProductDetail = Type.Intersect([Product, Type.Object({ movements: Type.Array(StockMovement) })]);

export const ProductList = paginated(Product);

export const ProductQuery = Type.Object({
  q: Type.Optional(Type.String({ description: "Busca por nombre o SKU" })),
  lowStock: Type.Optional(Type.Boolean()),
  includeInactive: Type.Optional(Type.Boolean()),
  ...Pagination,
});

export const CreateProductBody = Type.Object({
  sku: Type.String({ minLength: 1, maxLength: 40, pattern: "^[A-Za-z0-9-_]+$", examples: ["CAF-250"] }),
  name: Type.String({ minLength: 1, maxLength: 120 }),
  description: Type.Optional(Type.String({ maxLength: 1000 })),
  priceCents: Cents,
  stock: Type.Optional(Type.Integer({ minimum: 0 })),
  lowStockThreshold: Type.Optional(Type.Integer({ minimum: 0 })),
}, { additionalProperties: false });

export const UpdateProductBody = Type.Partial(
  Type.Object({
    sku: Type.String({ minLength: 1, maxLength: 40, pattern: "^[A-Za-z0-9-_]+$" }),
    name: Type.String({ minLength: 1, maxLength: 120 }),
    description: Type.String({ maxLength: 1000 }),
    priceCents: Cents,
    lowStockThreshold: Type.Integer({ minimum: 0 }),
    active: Type.Boolean(),
  }),
  { minProperties: 1, additionalProperties: false },
);

export const StockAdjustmentBody = Type.Object({
  delta: Type.Integer({ not: { const: 0 }, description: "Positivo para ingresar, negativo para descontar" }),
  reason: Type.Union([Type.Literal("restock"), Type.Literal("adjustment")]),
  note: Type.Optional(Type.String({ maxLength: 300 })),
}, { additionalProperties: false });

// ---------- Pedidos ----------

export const OrderStatus = Type.Union([
  Type.Literal("pending"),
  Type.Literal("paid"),
  Type.Literal("shipped"),
  Type.Literal("cancelled"),
]);

const OrderBase = {
  id: Type.Integer(),
  customerName: Type.String(),
  customerEmail: Type.Union([Type.String(), Type.Null()]),
  status: OrderStatus,
  totalCents: Cents,
  notes: Type.String(),
  createdBy: Type.String(),
  createdAt: DateTime,
  updatedAt: DateTime,
};

export const OrderItem = Type.Object({
  productId: Type.Integer(),
  sku: Type.String(),
  name: Type.String(),
  quantity: Type.Integer(),
  unitPriceCents: Cents,
  subtotalCents: Cents,
});

export const Order = Type.Object({ ...OrderBase, items: Type.Array(OrderItem) });
export const OrderList = paginated(Type.Object({ ...OrderBase, itemCount: Type.Integer() }));

export const OrderQuery = Type.Object({ status: Type.Optional(OrderStatus), ...Pagination });

export const CreateOrderBody = Type.Object({
  customerName: Type.String({ minLength: 1, maxLength: 120 }),
  customerEmail: Type.Optional(Type.String({ format: "email" })),
  notes: Type.Optional(Type.String({ maxLength: 500 })),
  items: Type.Array(
    Type.Object({
      productId: Type.Integer({ minimum: 1 }),
      quantity: Type.Integer({ minimum: 1, maximum: 10000 }),
    }),
    { minItems: 1, maxItems: 100 },
  ),
}, { additionalProperties: false });

export const ChangeStatusBody = Type.Object({ status: OrderStatus }, { additionalProperties: false });

// ---------- Reportes ----------

export const ReportQuery = Type.Object({ from: Type.Optional(Day), to: Type.Optional(Day) });

export const SalesSummary = Type.Object({
  from: Day,
  to: Day,
  orders: Type.Integer(),
  revenueCents: Cents,
  averageOrderCents: Cents,
  byStatus: Type.Record(Type.String(), Type.Integer()),
  topProducts: Type.Array(
    Type.Object({
      productId: Type.Integer(),
      sku: Type.String(),
      name: Type.String(),
      units: Type.Integer(),
      revenueCents: Cents,
    }),
  ),
  daily: Type.Array(Type.Object({ day: Day, orders: Type.Integer(), revenueCents: Cents })),
});
