// STOCK WATCH IN THE APP (21 Dec 2026). No database and no AutoCount needed:
//
//   node tools/test-stock-watch.js
//
// John moved Stock Watch from its own dashboard at :8446 into the Purchaser
// card. On the server, every report was compared with :8446's own answer and
// came back the same (one list differed only in the order of exact ties).
// This keeps the parts that could quietly drift:
//   - the routes: switched off without AutoCount, the same parameter rules as
//     :8446, Dormant's counts over the whole list, Refresh forgetting;
//   - Dormant's brand filter, which moved out of the SQL because it made
//     SQL Server time out - it must still return only that brand, in order;
//   - the screen: on the Purchaser card, inside the app, not the old port.
const path = require("path");
const fs = require("fs");
const http = require("http");

let failures = 0;
function check(what, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (expected ${JSON.stringify(want)})`}`);
}
const root = path.resolve(__dirname, "..");

// ---- Dormant's brand filter, with AutoCount faked ---------------------------
const conn = path.join(root, "backend", "data", "autocountConnection.js");
const asked = [];
const DEAD_ROWS = [
  { ItemCode: "SZEN A", Description: "A", Balance: 5, LastSold: null, UnitValue: 10, ValueBasis: "price", StockValue: 50, Brand: "ZENOAH" },
  { ItemCode: "SHUQ B", Description: "B", Balance: 4, LastSold: null, UnitValue: 10, ValueBasis: "cost", StockValue: 40, Brand: "HUSQVARNA" },
  { ItemCode: "SZEN C", Description: "C", Balance: 3, LastSold: new Date("2024-05-01"), UnitValue: 10, ValueBasis: "price", StockValue: 30, Brand: "ZENOAH " },
  { ItemCode: "SZEN D", Description: "D", Balance: 1, LastSold: null, UnitValue: 0, ValueBasis: null, StockValue: 0, Brand: "ZENOAH" },
];
require.cache[conn] = { id: conn, filename: conn, loaded: true, exports: {
  query: async (sql, params) => { asked.push({ sql, params }); return DEAD_ROWS; },
} };
const queries = require(path.join(root, "backend", "data", "stockWatch", "queries.js"));

// ---- The routes, with the queries stood in for -----------------------------
const express = require(path.join(root, "backend", "node_modules", "express"));
const routes = require(path.join(root, "backend", "stockWatchRoutes.js"));
const calls = [];
const stand = {
  q: {
    brands: async (o) => { calls.push(["brands", o]); return [{ brand: "ZENOAH", parts: 2 }]; },
    summary: async (o) => { calls.push(["summary", o]); return { partsTracked: 3, outOfStock: 1, runningLow: 1 }; },
    lowStock: async (o) => { calls.push(["low", o]); return [{ itemCode: "X" }]; },
    topSellers: async (o) => { calls.push(["top", o]); return [{ itemCode: "Y", rank: 1 }]; },
    discontinueCandidates: async (o) => { calls.push(["dead", o]);
      return [{ stockValue: 50, valueBasis: "price", lastSold: null }, { stockValue: 40, valueBasis: "cost", lastSold: "2024-05-01" },
              { stockValue: 0, valueBasis: null, lastSold: null }]; },
    searchItems: async (o) => { calls.push(["search", o]); return []; },
    itemDetail: async (code) => (code === "X" ? { itemCode: "X", history: [] } : null),
  },
  o: { overview: async (o) => { calls.push(["overview", o]); return { stock: {}, revenue: {}, adjustments: [] }; } },
};
const app = express();
routes.register(app, { load: () => stand });

function get(server, p, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port: server.address().port, path: p, method }, (res) => {
      let s = ""; res.on("data", (d) => (s += d)); res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(s) }));
    });
    req.on("error", reject); req.end();
  });
}

(async () => {
  console.log("-- Dormant, one brand: filtered after the SQL, not in it --");
  const z = await queries.discontinueCandidates({ quietMonths: 12, scope: "parts", brand: "ZENOAH" });
  const last = asked[asked.length - 1];
  check("only that brand, in AutoCount's order (a trailing space still matches)", z.map((r) => r.itemCode), ["SZEN A", "SZEN C", "SZEN D"]);
  check("the brand is not in the SQL any more", /= @brand/.test(last.sql), false);
  check("and is not sent as a parameter", "brand" in (last.params || {}), false);
  check("the brand still comes back on each row", /AS Brand/.test(last.sql), true);
  const capped = await queries.discontinueCandidates({ quietMonths: 12, scope: "parts", brand: "ZENOAH", limit: 2 });
  check("a cap with a brand is taken after filtering, not by TOP", [capped.map((r) => r.itemCode), /TOP \(@limit\)/.test(asked[asked.length - 1].sql)], [["SZEN A", "SZEN C"], false]);
  await queries.discontinueCandidates({ quietMonths: 12, scope: "parts", limit: 2 });
  check("without a brand the cap is still TOP, as on :8446", /TOP \(@limit\)/.test(asked[asked.length - 1].sql), true);
  const all = await queries.discontinueCandidates({ neverOnly: true, scope: "all" });
  check("no brand: every row", all.length, 4);

  console.log("\n-- the routes --");
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  delete process.env.ITEMS_SOURCE; delete process.env.STOCK_WATCH;
  let r = await get(server, "/api/stock-watch/summary");
  check("without AutoCount: refused in words, nothing asked", [r.status, /AutoCount/.test(r.body.error), calls.length], [503, true, 0]);
  process.env.STOCK_WATCH = "autocount";
  r = await get(server, "/api/stock-watch/summary?cover=5&scope=bogus&brand=all");
  check("STOCK_WATCH=autocount alone switches it on", r.status, 200);
  check("an unknown cover, scope or 'all' brand falls back as on :8446", calls[calls.length - 1], ["summary", { coverMonths: 2, scope: "parts", brand: "" }]);
  delete process.env.STOCK_WATCH; process.env.ITEMS_SOURCE = "autocount";
  r = await get(server, "/api/stock-watch/low-stock?cover=6&scope=machines&net=off&brand=ZENOAH");
  check("and so does ITEMS_SOURCE=autocount, as on the server", r.status, 200);
  check("low stock passes its filters through", calls[calls.length - 1], ["low", { coverMonths: 6, scope: "machines", netOnOrder: false, brand: "ZENOAH" }]);
  r = await get(server, "/api/stock-watch/top-sellers?months=9&rank=value");
  check("top sellers: 9 months is not offered, so 12", calls[calls.length - 1], ["top", { months: 12, rankBy: "value", scope: "parts", brand: "" }]);
  r = await get(server, "/api/stock-watch/discontinue-candidates?quiet=never&limit=1");
  check("dormant: a page of one, counted over all three",
    [r.body.count, r.body.totalCount, r.body.totalValue, r.body.atPriceCount, r.body.atCostCount, r.body.unvaluedCount, r.body.neverSoldCount],
    [1, 3, 90, 1, 1, 1, 2]);
  const before = calls.length;
  await get(server, "/api/stock-watch/discontinue-candidates?quiet=never");
  check("the same list again within five minutes is not read again", calls.length, before);
  r = await get(server, "/api/stock-watch/refresh", "POST");
  await get(server, "/api/stock-watch/discontinue-candidates?quiet=never");
  check("Refresh forgets it, and the next read goes to AutoCount", [r.body.ok, calls.length], [true, before + 1]);
  r = await get(server, "/api/stock-watch/item/NOPE");
  check("an unknown part says so", r.body, { error: "Not found" });
  stand.q.summary = async () => { throw new Error("Login failed for user sb"); };
  await get(server, "/api/stock-watch/refresh", "POST");
  r = await get(server, "/api/stock-watch/summary");
  check("AutoCount unreachable: a plain message, not the SQL error", [r.status, r.body.error], [503, "Could not reach AutoCount. Try again in a minute."]);
  server.close();

  console.log("\n-- the screen --");
  const html = fs.readFileSync(path.join(root, "frontend", "index.html"), "utf8");
  const app_ = fs.readFileSync(path.join(root, "frontend", "app.js"), "utf8");
  const sw = fs.readFileSync(path.join(root, "frontend", "sw.js"), "utf8");
  const card = html.slice(html.indexOf('id="screen-card-purchaser"'), html.indexOf('id="screen-stock"'));
  check("Stock Watch is on the Purchaser card", /data-go="stock"/.test(card), true);
  check("with no arrow out to another site", /home-ext/.test(card), false);
  check("its own screen, with the five tabs",
    [...html.matchAll(/data-swtab="(\w+)"/g)].map((m) => m[1]), ["low", "top", "dead", "overview", "search"]);
  check("a screen the app knows", /"jobs", "stock"\]/.test(app_), true);
  check("the button opens it inside the app, not :8446",
    [/go === "stock"\) \{ enterStockWatch\(\); \}/.test(app_), /8446/.test(app_.replace(/\/\/.*$/gm, ""))], [true, false]);
  check("stock-watch.js loads after app.js",
    html.indexOf('src="./stock-watch.js"') > html.indexOf('src="./app.js"') && html.indexOf('src="./app.js"') > 0, true);
  check("and is kept for offline, with its report", ["./stock-watch.js", "./stock-report.html", "./stock-report.js"].every((f) => sw.includes(`"${f}"`)), true);
  const report = fs.readFileSync(path.join(root, "frontend", "stock-report.js"), "utf8");
  check("the printed report reads this app's Stock Watch",
    [...report.matchAll(/`\/api\/([a-z-]+)\//g)].map((m) => m[1]), ["stock-watch", "stock-watch", "stock-watch"]);

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
