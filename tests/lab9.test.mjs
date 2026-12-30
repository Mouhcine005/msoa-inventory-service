// LAB9 security checks. Uses TEST_DATABASE_URL and needs openssl on PATH.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http from "node:http";
import https from "node:https";
import grpc from "@grpc/grpc-js";
import { loadSync } from "@grpc/proto-loader";

const dir = mkdtempSync(join(tmpdir(), "lab9-"));
const read = (f) => readFileSync(join(dir, f));
const KEY = "t".repeat(32);
const RPC = "127.0.0.1:50351";
let service, Inventory;

function token(role, scope = "", ttl = 600) {
  const enc = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const iat = Math.floor(Date.now() / 1000) - 1;
  const data = enc({ alg: "RS256", typ: "JWT" }) + "." +
    enc({ iss: "msoa-auth", aud: "msoa-api", sub: "u1", role, scope, iat, exp: iat + ttl, jti: "j1" });
  return data + "." + sign("sha256", Buffer.from(data), read("jwt-private.pem")).toString("base64url");
}

function send(mod, port, method, path, body, headers = {}, extra = {}) {
  return new Promise((resolve, reject) => {
    const req = mod.request({ host: "127.0.0.1", port, method, path, agent: false,
      headers: { "content-type": "application/json", ...headers }, ...extra }, (res) => {
      let data = "";
      res.on("data", (x) => (data += x));
      res.on("end", () => resolve({ status: res.statusCode, data: JSON.parse(data) }));
    });
    req.on("error", reject);
    req.end(body ? JSON.stringify(body) : undefined);
  });
}
const api = (method, path, jwt, body) =>
  send(http, 8383, method, path, body, jwt ? { authorization: "Bearer " + jwt } : {});
const mtls = (name, method, path, body) =>
  send(https, 8443, method, path, body, {}, {
    ca: read("ca.crt"), ...(name ? { cert: read(name + ".crt"), key: read(name + ".key") } : {}),
  });
const rpc = (name) => new Promise((resolve, reject) => {
  const creds = grpc.credentials.createSsl(read("ca.crt"), read(name + ".key"), read(name + ".crt"));
  const client = new Inventory(RPC, creds);
  const meta = new grpc.Metadata();
  meta.set("x-internal-key", KEY);
  client.checkStock({ items: [{ productId: 1, quantity: 1 }] }, meta, { deadline: Date.now() + 2000 },
    (e, r) => { client.close(); e ? reject(e) : resolve(r); });
});

before(async () => {
  const made = spawnSync(process.execPath, ["scripts/lab9-certs.mjs", dir], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  service = spawn(process.execPath, ["backend/services/inventory/index.mjs"], { stdio: "ignore", env: {
    ...process.env, DATABASE_URL: process.env.TEST_DATABASE_URL, INTERNAL_KEY: KEY, LAB9: "1", LAB4: "1",
    TLS_DIR: dir, PORT: "8383", TLS_PORT: "8443", INVENTORY_GRPC_ADDRESS: RPC } });
  Inventory = grpc.loadPackageDefinition(loadSync("contracts/inventory.proto", { longs: Number, defaults: true })).msoa.inventory.v1.Inventory;
  for (let i = 0; i < 100; i++) {
    try { if ((await api("GET", "/ready")).status === 200) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("service did not start");
});
after(() => { service.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); });

test("Q7 health is public; no, bad or expired JWT gets 401", async () => {
  assert.equal((await api("GET", "/health")).status, 200);
  for (const jwt of [null, token("CUSTOMER").slice(0, -4) + "AAAA", token("CUSTOMER", "", -60)])
    assert.equal((await api("GET", "/api/inventory/1", jwt)).status, 401);
});

test("Q7 valid JWT: customers read but cannot write or reserve", async () => {
  const jwt = token("CUSTOMER");
  assert.equal((await api("GET", "/api/inventory/1", jwt)).status, 200);
  assert.equal((await api("PATCH", "/api/inventory/1", jwt, { stock: 5 })).status, 403);
  const body = { reservationId: "l9-x", items: [{ productId: 1, quantity: 1 }] };
  assert.equal((await api("POST", "/api/inventory/reserve", jwt, body)).status, 403);
});

test("Q10 only the trusted Orders certificate can reserve and release", async () => {
  await api("PATCH", "/api/inventory/1", token("PARTNER", "stock:write"), { stock: 10 });
  const body = { reservationId: "l9-" + Date.now(), items: [{ productId: 1, quantity: 1 }] };
  assert.equal((await mtls("orders", "POST", "/api/inventory/reserve", body)).status, 200);
  assert.equal((await mtls("orders", "POST", "/api/inventory/release", body)).status, 200);
  assert.equal((await mtls("shipping", "POST", "/api/inventory/reserve", body)).status, 403);
  await assert.rejects(mtls(null, "POST", "/api/inventory/reserve", body));
  await assert.rejects(mtls("untrusted", "POST", "/api/inventory/reserve", body));
});

test("Q10 gRPC stock check requires the Orders certificate", async () => {
  assert.equal((await rpc("orders")).available, true);
  await assert.rejects(rpc("shipping"), { code: grpc.status.PERMISSION_DENIED });
  await assert.rejects(rpc("untrusted"));
});

test("Q12 warehouse partner is limited by its scopes", async () => {
  const writer = token("PARTNER", "stock:read stock:write");
  assert.deepEqual((await api("PATCH", "/api/inventory/2", writer, { stock: 7 })).data, { productId: 2, stock: 7 });
  assert.equal((await api("GET", "/api/inventory/2", writer)).data.stock, 7);
  assert.equal((await api("PATCH", "/api/inventory/2", token("PARTNER", "stock:read"), { stock: 1 })).status, 403);
  assert.equal((await api("PATCH", "/api/inventory/2", writer, { stock: -1 })).status, 400);
  assert.equal((await api("PATCH", "/api/inventory/999", writer, { stock: 1 })).status, 404);
});
