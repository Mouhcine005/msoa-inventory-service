// LAB9: JWT and scope checks, plus the mutual TLS listener. Active only when LAB9=1.
import { verify } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import https from "node:https";
import { assert, fail } from "../shared/runtime.mjs";

export const lab9 = process.env.LAB9 === "1";
const file = (name) => readFileSync(join(process.env.TLS_DIR || "certs", name));
// Read at startup so a missing key or certificate stops the service instead of opening it.
const publicKey = lab9 ? file("jwt-public.pem") : null;
export const tls = lab9
  ? { ca: file("ca.crt"), cert: file("inventory.crt"), key: file("inventory.key") }
  : null;

export function validate(header) {
  try {
    const [, h, c, s] = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(header);
    const parse = (x) => JSON.parse(Buffer.from(x, "base64url"));
    const head = parse(h);
    if (head.alg !== "RS256" || head.typ !== "JWT") throw 0;
    if (!verify("sha256", Buffer.from(h + "." + c), publicKey, Buffer.from(s, "base64url"))) throw 0;
    const claims = parse(c);
    const now = Math.floor(Date.now() / 1000);
    if (claims.iss !== "msoa-auth" || claims.aud !== "msoa-api" || !claims.jti) throw 0;
    if (typeof claims.sub !== "string" || !claims.sub || typeof claims.scope !== "string") throw 0;
    if (!["CUSTOMER", "ADMIN", "PARTNER"].includes(claims.role)) throw 0;
    if (!Number.isInteger(claims.iat) || !Number.isInteger(claims.exp)) throw 0;
    if (claims.iat > now || claims.exp <= now || claims.exp - claims.iat > 900) throw 0;
    return claims;
  } catch {
    fail(401, "Missing, invalid or expired JWT");
  }
}

// Customers and admins may read. A partner needs the matching scope.
export function authorize(req, partnerScope) {
  const user = validate(req.headers.authorization);
  if (user.role === "PARTNER")
    assert(user.scope.split(" ").includes(partnerScope), "Insufficient scope", 403);
  return user;
}

// Passes mTLS requests to the HTTP server's handler, tagged with the certificate name.
export function listenMutualTls(server) {
  const secure = https.createServer(
    { ...tls, requestCert: true, rejectUnauthorized: true, minVersion: "TLSv1.2" },
    (req, res) => {
      req.peer = req.socket.getPeerCertificate().subject.CN;
      server.emit("request", req, res);
    },
  );
  secure.listen(Number(process.env.TLS_PORT) || 8443, process.env.HOST || "127.0.0.1");
}
