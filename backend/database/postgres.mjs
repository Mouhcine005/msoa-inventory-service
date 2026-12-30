import pg from "pg";
import { readFileSync } from "node:fs";

const schema = readFileSync(new URL("./inventory-schema.sql", import.meta.url), "utf8");

export function createPool(env = process.env) {
  if (!env.DATABASE_URL && !env.PGHOST)
    throw new Error("Set DATABASE_URL, or PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD");
  // pg reads the PG* variables itself; DATABASE_URL takes precedence when set.
  const pool = new pg.Pool({
    ...(env.DATABASE_URL ? { connectionString: env.DATABASE_URL } : {}),
    max: Number(env.PG_POOL_MAX) || 10,
    connectionTimeoutMillis: 2000,
    statement_timeout: 5000,
    lock_timeout: 3000,
    idle_in_transaction_session_timeout: 10000,
  });
  // Without a listener, a dropped idle connection would crash the process.
  pool.on("error", (error) => console.error("PostgreSQL idle connection error:", error.message));
  return pool;
}

export async function transaction(pool, work) {
  const client = await pool.connect();
  let broken;
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch((rollbackError) => (broken = rollbackError));
    throw error;
  } finally {
    client.release(broken);
  }
}

// The advisory lock stops several replicas from creating the tables at the same time.
export const initSchema = (pool) =>
  transaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('inventory-schema'))");
    await client.query(schema);
  });

// PostgreSQL may still be starting when the service starts.
export async function connectWithRetry(pool, { attempts = 15, delayMs = 2000 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await initSchema(pool);
    } catch (error) {
      if (attempt >= attempts) throw error;
      console.warn(`PostgreSQL not ready (${attempt}/${attempts}): ${error.message || error.code}`);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}
