import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDb } from "./db/client.js";
import { migrate } from "./db/migrations.js";
import { seedDemo } from "./db/seed.js";

const config = loadConfig();
const db = createDb(config.databaseUrl);

const ran = await migrate(db);
if (config.seedDemo && (await seedDemo(db))) console.log("Datos de ejemplo cargados (admin@demo.com / demo1234)");

const app = await buildApp({ db, jwtSecret: config.jwtSecret, corsOrigins: config.corsOrigins, logger: true });
if (ran.length) app.log.info({ migrations: ran }, "Migraciones aplicadas");

await app.listen({ port: config.port, host: "0.0.0.0" });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await app.close();
    await db.close();
    process.exit(0);
  });
}
