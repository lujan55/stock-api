import bcrypt from "bcryptjs";
import type { Queryable } from "../db/client.js";
import { conflict } from "../errors.js";

export type Role = "admin" | "staff";

export interface UserRow {
  id: number;
  email: string;
  name: string;
  role: Role;
  createdAt: Date;
}

const USER_COLUMNS = `id, email, name, role, created_at AS "createdAt"`;

export async function createUser(
  db: Queryable,
  input: { email: string; name: string; password: string; role: Role },
): Promise<UserRow> {
  const hash = await bcrypt.hash(input.password, 10);
  try {
    const { rows } = await db.query<UserRow>(
      `INSERT INTO users (email, name, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING ${USER_COLUMNS}`,
      [input.email.trim().toLowerCase(), input.name.trim(), hash, input.role],
    );
    return rows[0]!;
  } catch (err) {
    if ((err as { code?: string }).code === "23505") throw conflict("Ya existe un usuario con ese email");
    throw err;
  }
}

// Hash válido de una contraseña cualquiera: se compara aunque el usuario no exista,
// para que la respuesta tarde lo mismo y no se pueda adivinar qué emails existen.
const DUMMY_HASH = bcrypt.hashSync("dummy-password", 10);

export async function verifyCredentials(db: Queryable, email: string, password: string): Promise<UserRow | null> {
  const { rows } = await db.query<UserRow & { passwordHash: string }>(
    `SELECT ${USER_COLUMNS}, password_hash AS "passwordHash" FROM users WHERE email = $1`,
    [email.trim().toLowerCase()],
  );
  const row = rows[0];
  const ok = await bcrypt.compare(password, row?.passwordHash ?? DUMMY_HASH);
  if (!row || !ok) return null;
  const { passwordHash: _, ...user } = row;
  return user;
}

export async function getUser(db: Queryable, id: number): Promise<UserRow | undefined> {
  const { rows } = await db.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users WHERE id = $1`, [id]);
  return rows[0];
}

export async function listUsers(db: Queryable): Promise<UserRow[]> {
  const { rows } = await db.query<UserRow>(`SELECT ${USER_COLUMNS} FROM users ORDER BY id`);
  return rows;
}
