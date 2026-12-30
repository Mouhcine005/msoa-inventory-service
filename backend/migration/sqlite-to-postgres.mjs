// One-time copy of inventory.sqlite into PostgreSQL. Stop the old service first.
// Usage: node backend/migration/sqlite-to-postgres.mjs [path/to/inventory.sqlite] [--overwrite]
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createPool, initSchema, transaction } from "../database/postgres.mjs";

const NAME = "sqlite-inventory";
const args = process.argv.slice(2);
const overwrite = args.includes("--overwrite");
const file = resolve(
  args.find((a) => !a.startsWith("--")) ||
    resolve(process.env.DATA_DIR || "backend/data", "inventory.sqlite"),
);

function readSource() {
  if (!existsSync(file)) throw new Error("SQLite file not found: " + file);
  const db = new DatabaseSync(file, { readOnly: true });
  const products = new Map();
  const reservations = new Map();
  const problems = [];
  for (const row of db.prepare("SELECT id, body FROM documents").all()) {
    const doc = JSON.parse(row.body);
    if (/^\d+$/.test(row.id) && Number.isSafeInteger(doc.stock) && doc.stock >= 0)
      products.set(Number(row.id), doc.stock);
    else if (
      row.id.startsWith("r:") &&
      ["RESERVED", "RELEASED"].includes(doc.status) &&
      Array.isArray(doc.items)
    )
      reservations.set(row.id.slice(2), {
        status: doc.status,
        items: doc.items.map(({ productId, quantity }) => ({ productId, quantity })),
      });
    else problems.push(`unrecognised or invalid document "${row.id}"`);
  }
  db.close();
  for (const [key, r] of reservations)
    for (const x of r.items)
      if (!products.has(x.productId))
        problems.push(`reservation "${key}" refers to missing product ${x.productId}`);
  if (problems.length) throw new Error("Source data problems:\n  " + problems.join("\n  "));
  return { products, reservations };
}

async function readTarget(client, key) {
  const { rows } = await client.query(
    `SELECT r.status, i.product_id, i.quantity FROM reservations r
     LEFT JOIN reservation_items i USING (reservation_id)
     WHERE r.reservation_id = $1 ORDER BY i.position`,
    [key],
  );
  if (!rows.length) return null;
  return {
    status: rows[0].status,
    items: rows.map((r) => ({ productId: Number(r.product_id), quantity: Number(r.quantity) })),
  };
}

async function migrate(client, { products, reservations }) {
  // Blocks service writes and a second migration until this one commits.
  await client.query("LOCK TABLE inventory_items, reservations, data_migrations IN EXCLUSIVE MODE");
  const done = await client.query("SELECT applied_at FROM data_migrations WHERE name = $1", [NAME]);
  if (done.rowCount) {
    console.log("Already migrated on " + done.rows[0].applied_at.toISOString() + ". Nothing changed.");
    return;
  }
  const existing = await client.query("SELECT count(*)::int AS n FROM reservations");
  if (overwrite && existing.rows[0].n)
    throw new Error("--overwrite refused: PostgreSQL already holds reservations");

  for (const [productId, stock] of products) {
    await client.query(
      `INSERT INTO inventory_items (product_id, stock) VALUES ($1, $2)
       ON CONFLICT (product_id) DO ${overwrite ? "UPDATE SET stock = EXCLUDED.stock" : "NOTHING"}`,
      [productId, stock],
    );
  }
  for (const [key, r] of reservations) {
    const created = await client.query(
      "INSERT INTO reservations (reservation_id, status) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [key, r.status],
    );
    if (!created.rowCount) continue;
    for (const [position, x] of r.items.entries())
      await client.query(
        "INSERT INTO reservation_items (reservation_id, position, product_id, quantity) VALUES ($1, $2, $3, $4)",
        [key, position, x.productId, x.quantity],
      );
  }

  // Validate before committing; any difference rolls the whole migration back.
  const mismatches = [];
  for (const [productId, stock] of products) {
    const { rows } = await client.query("SELECT stock FROM inventory_items WHERE product_id = $1", [productId]);
    if (Number(rows[0]?.stock) !== stock)
      mismatches.push(`product ${productId}: SQLite ${stock}, PostgreSQL ${rows[0]?.stock}`);
  }
  for (const [key, r] of reservations)
    if (JSON.stringify(await readTarget(client, key)) !== JSON.stringify(r))
      mismatches.push(`reservation "${key}" differs`);
  if (mismatches.length)
    throw new Error(
      "Validation failed, nothing was migrated:\n  " + mismatches.join("\n  ") +
      "\nIf PostgreSQL only holds untouched seed data, run again with --overwrite.",
    );

  await client.query("INSERT INTO data_migrations (name) VALUES ($1)", [NAME]);
  console.log(`Migrated and verified ${products.size} products and ${reservations.size} reservations.`);
}

let pool;
try {
  const source = readSource();
  pool = createPool();
  await initSchema(pool);
  await transaction(pool, (client) => migrate(client, source));
} catch (error) {
  console.error(error.message || error.code);
  process.exitCode = 1;
} finally {
  await pool?.end();
}
