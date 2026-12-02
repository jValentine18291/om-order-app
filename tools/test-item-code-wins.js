// A PART'S OWN CODE BEATS ANOTHER PART'S BARCODE.
// Run against a throwaway database, never the real one:
//
//   node tools/test-item-code-wins.js C:/temp/scratch.db
//
// John, 2 Dec 2026: a technician tapped "ZENOAH LHTZ-A Head Attachment"
// (UZEN LHTZA 580720601) under Repairs, and the slip got the EH12 Hedge
// Trimmer Attachment instead. In AutoCount the EH12 (M1618UN EH12) carries the
// LHTZ-A's item code as its BARCODE, and the item lookup took whichever of the
// two rows came first. Checked on both item sources: AutoCount (faked, in the
// order the live server returned them) and the local SQLite catalogue.
const path = require("path");
const target = process.argv[2];
const live = path.resolve(__dirname, "..", "backend", "om_orders.db");
if (!target) {
  console.error("Give a scratch database path, e.g. node " + path.basename(__filename) + " C:/temp/scratch.db");
  process.exit(2);
}
if (path.resolve(target) === live) {
  console.error("Refusing to run against the live database: " + live);
  process.exit(2);
}
process.env.OM_DB_PATH = target;

let failures = 0;
function check(what, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (expected ${JSON.stringify(want)})`}`);
}

const LHTZA = "UZEN LHTZA 580720601";
const EH12 = "M1618UN EH12";

// ---- AutoCount, faked --------------------------------------------------------
// The two rows as AutoCount holds them. Without an ORDER BY that ranks the
// item's own code first, they come back EH12 first - which is what the live
// server did.
const AC_ROWS = [
  { ItemCode: EH12, Description: "EH12 Hedge Trimmer Attachment", IsActive: "T",
    BaseUOM: "UN", UOM: "UN", Price: 280, BarCode: LHTZA },
  { ItemCode: LHTZA, Description: "ZENOAH LHTZ-A Head Attachment", IsActive: "T",
    BaseUOM: "UN", UOM: "UN", Price: 380, BarCode: null },
  { ItemCode: "SZEN 0001", Description: "Scanned part", IsActive: "T",
    BaseUOM: "PC", UOM: "PC", Price: 1, BarCode: "4900000000017" },
];
const squash = (s) => String(s || "").replace(/\s+/g, "").toUpperCase();
let lastParams = null;
async function query(sql, p = {}) {
  lastParams = p;
  if (!/FROM Item i\s+LEFT JOIN ItemUOM u/.test(sql)) throw new Error("unexpected query: " + sql.slice(0, 80));
  const suffix = /LIKE '%' \+ @norm/.test(sql);
  let rows = AC_ROWS.filter((r) => suffix
    ? squash(r.ItemCode).endsWith(p.norm)
    : squash(r.ItemCode) === p.norm || squash(r.BarCode) === p.norm);
  // What SQL Server would do with the ranking, if the query asks for it.
  if (/WHEN i\.ItemCode = @raw THEN 0/.test(sql)) {
    const rank = (r) => (r.ItemCode === p.raw ? 0 : squash(r.ItemCode) === p.norm ? 1 : 2);
    rows = rows.slice().sort((a, b) => rank(a) - rank(b));
  }
  return rows.slice(0, 1);
}
const conn = path.resolve(__dirname, "..", "backend", "data", "autocountConnection.js");
require.cache[conn] = { id: conn, filename: conn, loaded: true, exports: { query, execute: async () => ({}) } };
const ac = require(path.resolve(__dirname, "..", "backend", "data", "autocountRepo.js"));

(async () => {
  console.log("-- AutoCount --");
  let it = await ac.findItem(LHTZA);
  check("tapping the LHTZ-A gives the LHTZ-A, not the EH12", [it.item_code, it.unit_price], [LHTZA, 380]);
  check("the exact code is sent to rank by", lastParams.raw, LHTZA);
  it = await ac.findItem("uzen lhtza 580720601");
  check("typed in lower case, still the LHTZ-A", it.item_code, LHTZA);
  it = await ac.findItem(EH12);
  check("the EH12 by its own code is still the EH12", it.item_code, EH12);
  it = await ac.findItem("4900000000017");
  check("a scanned barcode still finds its part", it.item_code, "SZEN 0001");

  // ---- The local catalogue ---------------------------------------------------
  console.log("\n-- SQLite catalogue --");
  const db = require(path.resolve(__dirname, "..", "backend", "db.js"));
  const ins = db.prepare("INSERT INTO items (item_code, barcode, description, uom, unit_price) VALUES (?, ?, ?, ?, ?)");
  // The EH12 first, so that without a ranking it is the row SQLite meets first.
  ins.run(EH12, LHTZA, "EH12 Hedge Trimmer Attachment", "UN", 280);
  ins.run(LHTZA, null, "ZENOAH LHTZ-A Head Attachment", "UN", 380);
  ins.run("SZEN 0002", "4900000000024", "Scanned part", "PC", 1);
  const sq = require(path.resolve(__dirname, "..", "backend", "data", "sqliteRepo.js"));
  check("tapping the LHTZ-A gives the LHTZ-A", (sq.findItem(LHTZA) || {}).item_code, LHTZA);
  check("the EH12 by its own code", (sq.findItem(EH12) || {}).item_code, EH12);
  check("a scanned barcode still finds its part", (sq.findItem("4900000000024") || {}).item_code, "SZEN 0002");
  check("the end of a code still finds it", (sq.findItem("580720601") || {}).item_code, LHTZA);

  console.log(failures ? `\n${failures} FAILED\n` : "\nall passed\n");
  process.exit(failures ? 1 : 0);
})();
