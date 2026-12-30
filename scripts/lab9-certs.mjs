// Creates a throwaway lab CA, service certificates and a JWT key pair. Needs openssl on PATH.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { generateKeyPairSync } from "node:crypto";
import { resolve } from "node:path";

const dir = resolve(process.argv[2] || "certs");
mkdirSync(dir, { recursive: true });
const ssl = (...args) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
const newKey = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
const selfSigned = (name, cn) =>
  ssl("req", "-x509", ...newKey, "-keyout", name + ".key", "-out", name + ".crt", "-days", "30", "-subj", "/CN=" + cn);

selfSigned("ca", "Lab9CA");
for (const name of ["inventory", "orders", "shipping"]) {
  ssl("req", ...newKey, "-keyout", name + ".key", "-out", name + ".csr", "-subj", "/CN=" + name);
  writeFileSync(resolve(dir, name + ".ext"), `subjectAltName=DNS:${name},DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth,clientAuth\n`);
  ssl("x509", "-req", "-in", name + ".csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-out", name + ".crt", "-days", "30", "-extfile", name + ".ext");
  rmSync(resolve(dir, name + ".csr"));
  rmSync(resolve(dir, name + ".ext"));
}
selfSigned("untrusted", "orders"); // Right name, but not signed by the lab CA.
const { publicKey, privateKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
  publicKeyEncoding: { type: "spki", format: "pem" },
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
});
writeFileSync(resolve(dir, "jwt-public.pem"), publicKey);
writeFileSync(resolve(dir, "jwt-private.pem"), privateKey); // Belongs to Auth; here for testing only.
console.log("Lab certificates written to " + dir);
