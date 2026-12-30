import { readFileSync } from "node:fs";
import {
  serve,
  items,
  assert,
  requireInternal,
  id,
  fail,
} from "../../shared/runtime.mjs";
import { lab4 } from "../../communication/outbox.mjs";
import { startInventoryRpc } from "../../communication/inventory-rpc.mjs";
import { createPool, connectWithRetry } from "../../database/postgres.mjs";
import { createStore } from "./store.mjs";

const pool = createPool();
const store = createStore(pool);
await connectWithRetry(pool);
await store.seed(
  JSON.parse(readFileSync(new URL("../../seed/products.json", import.meta.url))),
);

// Errors with a status are business errors. Anything else is a database failure.
async function guard(work) {
  try {
    return await work();
  } catch (error) {
    if (error.status) throw error;
    console.error("Inventory database error:", error.code || "", error.message);
    fail(503, "Inventory database temporarily unavailable");
  }
}

async function checkStock(lines) {
  const list = items(lines);
  return guard(() => store.checkStock(list));
}
if (lab4) await startInventoryRpc(checkStock);

serve("inventory", async (req, url, b) => {
  let p = url.pathname;
  if (req.method === "GET" && p === "/ready") {
    await guard(store.ping);
    return { service: "inventory", status: "UP" };
  }
  if (req.method === "GET" && /^\/api\/inventory\/\d+$/.test(p)) {
    const raw = p.split("/").pop();
    const productId = Number(raw);
    // Exact match only, as before: "007" or an oversized number is unknown.
    const stock =
      Number.isSafeInteger(productId) && String(productId) === raw
        ? await guard(() => store.getStock(productId))
        : null;
    assert(stock !== null, "Unknown product", 404);
    return { productId, stock };
  }
  if (req.method === "POST" && p === "/api/inventory/check") {
    return { available: await checkStock(b.items) };
  }
  if (
    req.method === "POST" &&
    ["/api/inventory/reserve", "/api/inventory/release"].includes(p)
  ) {
    requireInternal(req);
    let list = items(b.items);
    let key = b.reservationId || id();
    assert(
      // PostgreSQL text cannot contain the NUL character.
      typeof key === "string" && key.length < 150 && !key.includes("\0"),
      "Invalid reservation ID",
    );
    return guard(() =>
      p.endsWith("reserve") ? store.reserve(key, list) : store.release(key, list),
    );
  }
  fail(404, "Not found");
});

process.on("SIGINT", () => process.exit(0));
