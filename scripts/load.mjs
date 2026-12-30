// Sends a steady request rate to Inventory: node scripts/load.mjs <requests per second> [url]
const rate = Number(process.argv[2] || 50);
const url = process.argv[3] || "http://127.0.0.1:8083/api/inventory/1";
const headers = process.env.TOKEN ? { authorization: "Bearer " + process.env.TOKEN } : {};
let ok = 0, failed = 0;
setInterval(() => {
  for (let i = 0; i < rate / 10; i++)
    fetch(url, { headers, signal: AbortSignal.timeout(3000) })
      .then(async (r) => { await r.arrayBuffer(); r.ok ? ok++ : failed++; })
      .catch(() => failed++);
}, 100);
setInterval(() => console.log(`ok=${ok} failed=${failed}`), 5000);
