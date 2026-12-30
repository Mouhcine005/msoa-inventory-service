// WARNING: drops the Inventory tables in TEST_DATABASE_URL. Use a dedicated test database.
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import grpc from "@grpc/grpc-js";
import { loadSync } from "@grpc/proto-loader";
import pg from "pg";

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("Set TEST_DATABASE_URL to a disposable database");
const KEY = "t".repeat(32);
const HTTP = "http://127.0.0.1:8283";
const RPC = "127.0.0.1:50251";
const env = {
  ...process.env, DATABASE_URL: url, INTERNAL_KEY: KEY, PORT: "8283",
  LAB4: "1", INVENTORY_GRPC_ADDRESS: RPC,
};
const db = new pg.Pool({ connectionString: url });
let service, client;

const dropTables = () =>
  db.query("DROP TABLE IF EXISTS reservation_items, reservations, inventory_items, data_migrations");

async function start() {
  service = spawn(process.execPath, ["backend/services/inventory/index.mjs"], { env, stdio: "pipe" });
  service.stdout.resume();
  service.stderr.resume();
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(HTTP + "/ready")).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("service did not start");
}
async function stop() {
  const exited = new Promise((r) => service.once("exit", r));
  service.kill("SIGKILL");
  await exited;
}
async function http(path, body, auth = true) {
  const res = await fetch(HTTP + path, body === undefined ? {} : {
    method: "POST",
    headers: { "content-type": "application/json", ...(auth ? { "x-internal-key": KEY } : {}) },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  delete data.requestId;
  return { status: res.status, data };
}
const line = (productId, quantity) => ({ productId, quantity });
const reserve = (reservationId, ...items) => http("/api/inventory/reserve", { reservationId, items });
const release = (reservationId, ...items) => http("/api/inventory/release", { reservationId, items });
const stock = async (n) => (await http("/api/inventory/" + n)).data.stock;
const setStock = (n, s) => db.query("UPDATE inventory_items SET stock=$2 WHERE product_id=$1", [n, s]);
const rpc = (items, key = KEY) =>
  new Promise((resolve, reject) => {
    const meta = new grpc.Metadata();
    meta.set("x-internal-key", key);
    client.checkStock({ items }, meta, (e, r) => (e ? reject(e) : resolve(r)));
  });

before(async () => {
  await dropTables();
  await start();
  const { Inventory } = grpc.loadPackageDefinition(
    loadSync("contracts/inventory.proto", { longs: Number, defaults: true }),
  ).msoa.inventory.v1;
  client = new Inventory(RPC, grpc.credentials.createInsecure());
});
after(async () => { client.close(); await stop(); await db.end(); });
beforeEach(async () => {
  await db.query("TRUNCATE reservation_items, reservations");
  await db.query("UPDATE inventory_items SET stock = 10");
});

test("schema is created, products seeded, /health and /ready answer", async () => {
  assert.equal((await db.query("SELECT count(*)::int n FROM inventory_items")).rows[0].n, 6);
  assert.deepEqual((await http("/health")).data, { service: "inventory", status: "UP" });
  assert.equal((await http("/ready")).status, 200);
});

test("product retrieval", async () => {
  assert.deepEqual((await http("/api/inventory/1")).data, { productId: 1, stock: 10 });
  for (const bad of ["999", "007", "99999999999999999999"])
    assert.deepEqual(await http("/api/inventory/" + bad), { status: 404, data: { message: "Unknown product" } });
});

test("stock check over REST and gRPC", async () => {
  assert.deepEqual((await http("/api/inventory/check", { items: [line(1, 10)] })).data, { available: true });
  assert.deepEqual((await http("/api/inventory/check", { items: [line(1, 6), line(1, 5)] })).data, { available: false });
  assert.equal((await rpc([line(1, 10)])).available, true);
  assert.equal((await rpc([line(1, 11)])).available, false);
  assert.equal((await rpc([line(999, 1)])).available, false);
  await assert.rejects(rpc([]), { code: grpc.status.INVALID_ARGUMENT });
  await assert.rejects(rpc([line(1, 1)], "wrong"), { code: grpc.status.PERMISSION_DENIED });
});

test("successful reservation, validation and credentials", async () => {
  assert.deepEqual((await reserve("a", line(1, 2), line(2, 3))).data, { success: true, reservationId: "a" });
  assert.deepEqual([await stock(1), await stock(2)], [8, 7]);
  assert.equal((await http("/api/inventory/reserve", { items: [line(1, 1)] }, false)).status, 403);
  assert.equal((await reserve("z", line(1, 0))).status, 400);
  assert.equal((await reserve("x\u0000", line(1, 1))).status, 400);
});

test("insufficient stock and atomic multi-product rollback", async () => {
  await setStock(3, 0);
  assert.deepEqual(await reserve("m", line(1, 1), line(2, 1), line(3, 1)),
    { status: 409, data: { message: "Insufficient stock" } });
  assert.deepEqual([await stock(1), await stock(2), await stock(3)], [10, 10, 0]);
  assert.equal((await db.query("SELECT count(*)::int n FROM reservations")).rows[0].n, 0);
  assert.equal((await reserve("u", line(999, 1))).status, 409);
});

test("idempotent reserve", async () => {
  await reserve("i", line(1, 2));
  assert.equal((await reserve("i", line(1, 2))).status, 200);
  assert.equal(await stock(1), 8);
  assert.equal((await reserve("i", line(1, 3))).data.message, "Reservation payload conflict");
});

test("release, duplicate release and release errors", async () => {
  await reserve("r", line(1, 2), line(2, 1));
  assert.equal((await release("r", line(1, 1))).status, 409);
  assert.deepEqual((await release("r", line(1, 2), line(2, 1))).data, { success: true, reservationId: "r" });
  assert.deepEqual((await release("r", line(1, 2), line(2, 1))).data, { success: true });
  assert.deepEqual([await stock(1), await stock(2)], [10, 10]);
  assert.equal((await reserve("r", line(1, 2), line(2, 1))).data.message, "Reservation already released");
  assert.equal((await release("nope", line(1, 1))).status, 404);
});

test("one unit, two simultaneous requests: exactly one wins", async () => {
  for (let round = 0; round < 25; round++) {
    await setStock(1, 1);
    const results = await Promise.all([reserve(`a${round}`, line(1, 1)), reserve(`b${round}`, line(1, 1))]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assert.equal(await stock(1), 0);
  }
});

test("100 concurrent requests for 10 units", async () => {
  const results = await Promise.all(Array.from({ length: 100 }, (_, i) => reserve("c" + i, line(1, 1))));
  assert.equal(results.filter((r) => r.status === 200).length, 10);
  assert.equal(results.filter((r) => r.status === 409).length, 90);
  assert.equal(await stock(1), 0);
});

test("concurrent duplicates of one reserve and one release apply once", async () => {
  const many = (fn) => Promise.all(Array.from({ length: 20 }, fn));
  assert((await many(() => reserve("d", line(1, 3)))).every((r) => r.status === 200));
  assert.equal(await stock(1), 7);
  assert((await many(() => release("d", line(1, 3)))).every((r) => r.status === 200));
  assert.equal(await stock(1), 10);
});

test("opposite line order and mixed reserve/release do not deadlock", async () => {
  await db.query("UPDATE inventory_items SET stock = 1000");
  const results = await Promise.all(Array.from({ length: 60 }, async (_, i) => {
    const items = i % 2 ? [line(1, 1), line(2, 1)] : [line(2, 1), line(1, 1)];
    return [(await reserve("o" + i, ...items)).status, (await release("o" + i, ...items)).status];
  }));
  assert(results.flat().every((s) => s === 200));
  assert.deepEqual([await stock(1), await stock(2)], [1000, 1000]);
});

test("database rejects negative stock", async () => {
  await assert.rejects(setStock(1, -1), { code: "23514" });
});

test("data survives a service restart and is not reseeded", async () => {
  await reserve("p", line(1, 4));
  await stop();
  await start();
  assert.equal(await stock(1), 6);
  assert.equal((await release("p", line(1, 4))).status, 200);
});

test("SQLite migration: copy, rerun, conflict, bad data", async () => {
  await stop();
  try {
    const file = join(mkdtempSync(join(tmpdir(), "inv-")), "inventory.sqlite");
    const source = new DatabaseSync(file);
    source.exec("CREATE TABLE documents(id TEXT PRIMARY KEY, body TEXT NOT NULL)");
    const put = (doc) => source.prepare("INSERT INTO documents VALUES (?,?)").run(String(doc.id), JSON.stringify(doc));
    put({ id: 1, stock: 4 });
    put({ id: 2, stock: 0 });
    put({ id: "r:old", status: "RESERVED", items: [line(2, 5), line(1, 1)] });
    const migrate = (...args) =>
      spawnSync(process.execPath, ["backend/migration/sqlite-to-postgres.mjs", file, ...args], { env, encoding: "utf8" });
    const count = async () => (await db.query("SELECT count(*)::int n FROM reservations")).rows[0].n;

    await dropTables();
    assert.match(migrate().stdout, /2 products and 1 reservations/);
    assert.match(migrate().stdout, /Already migrated/);
    assert.equal(await count(), 1);

    // Target holds different stock: abort with nothing written, then overwrite on request.
    await db.query("TRUNCATE reservation_items, reservations, data_migrations");
    await setStock(1, 12);
    assert.match(migrate().stderr, /Validation failed/);
    assert.equal(await count(), 0);
    assert.equal(migrate("--overwrite").status, 0);

    put({ id: "mystery", hello: true });
    await dropTables();
    assert.match(migrate().stderr, /unrecognised/);
    source.prepare("DELETE FROM documents WHERE id='mystery'").run();
    source.close();

    assert.equal(migrate().status, 0);
    await start();
    assert.equal(await stock(1), 4);
    assert.equal((await release("old", line(2, 5), line(1, 1))).status, 200);
    assert.deepEqual([await stock(1), await stock(2)], [5, 5]);
  } finally {
    if (service.exitCode !== null || service.signalCode) await start();
  }
});
