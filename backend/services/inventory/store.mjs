import { assert } from "../../shared/runtime.mjs";
import { transaction } from "../../database/postgres.mjs";

// Every transaction locks product rows in the same order, which prevents deadlocks.
const byProduct = (lines) => [...lines].sort((a, b) => a.productId - b.productId);

const samePayload = (stored, requested) =>
  JSON.stringify(stored) === JSON.stringify(requested);

async function reservationLines(client, key) {
  const { rows } = await client.query(
    "SELECT product_id, quantity FROM reservation_items WHERE reservation_id = $1 ORDER BY position",
    [key],
  );
  return rows.map((r) => ({ productId: Number(r.product_id), quantity: Number(r.quantity) }));
}

export function createStore(pool) {
  return {
    async seed(products) {
      for (const p of products)
        await pool.query(
          "INSERT INTO inventory_items (product_id, stock) VALUES ($1, $2) ON CONFLICT (product_id) DO NOTHING",
          [p.id, p.stock],
        );
    },

    async getStock(productId) {
      const { rows } = await pool.query(
        "SELECT stock FROM inventory_items WHERE product_id = $1",
        [productId],
      );
      return rows[0] ? Number(rows[0].stock) : null;
    },

    // Advisory only: reserve() is what guarantees stock. One query gives one snapshot.
    async checkStock(lines) {
      const { rows } = await pool.query(
        "SELECT product_id, stock FROM inventory_items WHERE product_id = ANY($1::bigint[])",
        [lines.map((x) => x.productId)],
      );
      const stock = new Map(rows.map((r) => [Number(r.product_id), Number(r.stock)]));
      return lines.every((x) => (stock.get(x.productId) ?? -1) >= x.quantity);
    },

    reserve(key, lines) {
      return transaction(pool, async (client) => {
        // If another transaction is inserting the same key, this waits for it to finish.
        const created = await client.query(
          "INSERT INTO reservations (reservation_id, status) VALUES ($1, 'RESERVED') ON CONFLICT DO NOTHING",
          [key],
        );
        if (created.rowCount === 0) {
          const { rows } = await client.query(
            "SELECT status FROM reservations WHERE reservation_id = $1",
            [key],
          );
          assert(samePayload(await reservationLines(client, key), lines), "Reservation payload conflict", 409);
          assert(rows[0].status === "RESERVED", "Reservation already released", 409);
          return { success: true, reservationId: key };
        }
        for (const x of byProduct(lines)) {
          // Check and decrement in one statement. Any failure rolls back every line.
          const updated = await client.query(
            "UPDATE inventory_items SET stock = stock - $2, updated_at = now() WHERE product_id = $1 AND stock >= $2",
            [x.productId, x.quantity],
          );
          assert(updated.rowCount === 1, "Insufficient stock", 409);
          await client.query(
            "INSERT INTO reservation_items (reservation_id, position, product_id, quantity) VALUES ($1, $2, $3, $4)",
            [key, lines.indexOf(x), x.productId, x.quantity],
          );
        }
        return { success: true, reservationId: key };
      });
    },

    release(key, lines) {
      return transaction(pool, async (client) => {
        // The row lock makes concurrent releases of one reservation run one at a time.
        const { rows } = await client.query(
          "SELECT status FROM reservations WHERE reservation_id = $1 FOR UPDATE",
          [key],
        );
        assert(rows[0], "Unknown reservation", 404);
        const stored = await reservationLines(client, key);
        assert(samePayload(stored, lines), "Reservation payload conflict", 409);
        if (rows[0].status === "RELEASED") return { success: true };
        for (const x of byProduct(stored))
          await client.query(
            "UPDATE inventory_items SET stock = stock + $2, updated_at = now() WHERE product_id = $1",
            [x.productId, x.quantity],
          );
        await client.query(
          "UPDATE reservations SET status = 'RELEASED', updated_at = now() WHERE reservation_id = $1",
          [key],
        );
        return { success: true, reservationId: key };
      });
    },

    async setStock(productId, stock) {
      const { rowCount } = await pool.query(
        "UPDATE inventory_items SET stock = $2, updated_at = now() WHERE product_id = $1",
        [productId, stock],
      );
      return rowCount === 1;
    },

    ping: () => pool.query("SELECT 1"),
  };
}
