const DEV_SECRET = "dev-only-secret-change-me-in-production-0000";

export interface Config {
  port: number;
  databaseUrl: string;
  jwtSecret: string;
  corsOrigins: string[] | true;
  seedDemo: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL ?? "memory";
  const jwtSecret = env.JWT_SECRET ?? DEV_SECRET;
  const isRealDb = databaseUrl.startsWith("postgres");

  if (isRealDb && jwtSecret === DEV_SECRET) {
    throw new Error("Configurá JWT_SECRET antes de usar una base de datos de producción");
  }

  return {
    port: Number(env.PORT ?? 3000),
    databaseUrl,
    jwtSecret,
    corsOrigins: env.CORS_ORIGINS ? env.CORS_ORIGINS.split(",").map((s) => s.trim()) : true,
    // Con la base en memoria no hay nada que mirar sin datos de ejemplo.
    seedDemo: env.SEED_DEMO ? env.SEED_DEMO === "true" : !isRealDb,
  };
}
