import {scope,issue} from "../../../lab9/security.mjs";
import { readFileSync } from "node:fs";
import { serve, database, get, put, all, fail, assert } from "../../shared/runtime.mjs";
const db = database("catalog");
for (const p of JSON.parse(
  readFileSync(new URL("../../seed/products.json", import.meta.url)),
))
  if (!get(db, p.id)) {
    const { stock, ...product } = p;
    put(db, product);
  }
// Fixed demonstration price lists, not a live exchange-rate service.
const pricebook = JSON.parse(readFileSync(
  new URL("../../seed/pricebook.json", import.meta.url),
));
const currencies = ["MAD", "EUR", "USD"];
function version2(product, currency) {
  const amount = currency === "MAD" ? product.price : pricebook[String(product.id)]?.[currency];
  assert(Number.isFinite(amount) && amount >= 0, "Price unavailable in this currency", 409);
  return { ...product, price: { amount, currency } };
}
serve("catalog", async (req, url,b) => {
  const u=req.user;
  if(u?.role==="PARTNER" || req.method!=="GET"){
    const create=req.method==="POST" && url.pathname==="/api/products";
    const edit=req.method==="PATCH" && /^\/api\/products\/\d+$/.test(url.pathname);
    assert(create||edit,"Invalid operation",403);
    if(u.role==="PARTNER")scope(req,create?"products:create":"products:write");
    else assert(u.role==="ADMIN","Admin required",403);
    const old=create?{id:1+Math.max(0,...all(db).map(x=>x.id)),owner:u.id}:get(db,url.pathname.split("/").pop());
    assert(old,"Unknown product",404);
    assert(u.role==="ADMIN"||old.owner===u.id,"Another supplier",403);
    assert(Object.keys(b).every(k=>["name","price"].includes(k)),"Unsupported field");
    const next={...old,...b};
    assert(typeof next.name==="string" && next.name.trim() && Number.isFinite(next.price)&&next.price>=0,"Bad product");
    return put(db,next);
  }
  const v2 = url.pathname === "/api/v2/products" || /^\/api\/v2\/products\/\d+$/.test(url.pathname);
  if (req.method === "GET" && v2) {
    const currency = url.searchParams.get("currency") ?? "MAD";
    assert(currencies.includes(currency), "Unsupported currency. Use MAD, EUR or USD", 400);
    if (url.pathname === "/api/v2/products") return all(db).map((p) => version2(p, currency));
    const product = get(db, url.pathname.split("/").pop());
    assert(product, "Product not found", 404);
    return version2(product, currency);
  }
  // LAB2 consumers keep exactly the numeric-price representation in MAD.
  if (req.method === "GET" && url.pathname === "/products") return all(db);
  if (req.method === "GET" && /^\/products\/\d+$/.test(url.pathname)) {
    const v = get(db, url.pathname.split("/").pop());
    if (v) return v;
  }
  fail(404, "Product not found");
});
