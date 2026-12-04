// A COMPANY TYPED AS A CUSTOMER'S NAME IS THAT CUSTOMER.
// Run against a throwaway database, never the real one:
//
//   node tools/test-debtor-link.js C:/temp/scratch.db
//
// John, 4 Dec 2026: slip 00280 was registered as "WAH WAI CONTRACTOR" -
// AutoCount's own spelling of account 200-W0009 - but nobody tapped the
// suggestion, so the slip carried no account and its Sales Order went to Cash
// Sales. Checks the exact-name lookup against a fake AutoCount, the server's
// link at registration, and an admin relinking a slip in Edit.
const path = require("path");
const http = require("http");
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
process.env.ITEMS_SOURCE = "autocount";
process.env.PORT = String(18000 + Math.floor(Math.random() * 1000));

let failures = 0;
function check(what, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (expected ${JSON.stringify(want)})`}`);
}

// ---- AutoCount, faked: just the customers ------------------------------------
const DEBTORS = [
  { AccNo: "200-W0009", CompanyName: "WAH WAI CONTRACTOR" },
  { AccNo: "C0112", CompanyName: "CASH SALES" },
  { AccNo: "C0500", CompanyName: "TWIN CO PTE LTD" },
  { AccNo: "C0501", CompanyName: "TWIN CO PTE LTD" },
  { AccNo: "C1337", CompanyName: "Industrial & Commercial Facilities Management P/L (ICFM)" },
];
const squash = (s) => String(s || "").replace(/\s+/g, "").toUpperCase();
async function query(sql, p = {}) {
  if (/FROM Debtor\s+WHERE REPLACE\(UPPER\(LTRIM\(RTRIM\(CompanyName\)\)\), ' ', ''\) = @squashed/.test(sql)) {
    return DEBTORS.filter((d) => squash(d.CompanyName) === p.squashed);
  }
  if (/SELECT TOP 1 \* FROM Debtor WHERE AccNo = @acc/.test(sql)) {
    return DEBTORS.filter((d) => d.AccNo === p.acc);
  }
  if (/FROM Debtor/.test(sql)) return DEBTORS.filter((d) => d.CompanyName.toUpperCase().includes(String(p.term || "").toUpperCase()));
  return [];   // anything else the server asks at start-up
}
const conn = path.resolve(__dirname, "..", "backend", "data", "autocountConnection.js");
require.cache[conn] = { id: conn, filename: conn, loaded: true,
  exports: { query, execute: async () => ({ rowsAffected: 0 }), inTransaction: async (fn) => fn({ query }), getPool: async () => null, sql: {} } };

const ac = require(path.resolve(__dirname, "..", "backend", "data", "autocountRepo.js"));

function call(method, url, body) {
  return new Promise((ok, no) => {
    const data = body ? JSON.stringify(body) : "";
    const req = http.request({ host: "127.0.0.1", port: process.env.PORT, path: url, method,
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(data) } }, (res) => {
      let s = ""; res.on("data", (d) => s += d);
      res.on("end", () => { try { ok({ status: res.statusCode, body: JSON.parse(s) }); } catch (e) { ok({ status: res.statusCode, body: s }); } });
    });
    req.on("error", no);
    req.end(data);
  });
}
const sig = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
const slipBody = (company, debtor_code) => ({
  company, debtor_code, contact_name: "A", contact_number: "1", signature: sig,
  machines: [{ desc: "353 Chainsaw", serial: "" }],
});

(async () => {
  console.log("-- the exact-name lookup --");
  check("AutoCount's own spelling", (await ac.findDebtorsByName("WAH WAI CONTRACTOR")).map((d) => d.acc_no), ["200-W0009"]);
  check("capitals and spaces do not matter", (await ac.findDebtorsByName("wah  wai contractor ")).map((d) => d.acc_no), ["200-W0009"]);
  check("part of a name is not the name", (await ac.findDebtorsByName("WAH WAI")).length, 0);
  check("two customers with one name: both, so nobody guesses", (await ac.findDebtorsByName("Twin Co Pte Ltd")).length, 2);

  console.log("\n-- registering a slip --");
  require(path.resolve(__dirname, "..", "backend", "server.js"));
  await new Promise((r) => setTimeout(r, 800));
  let r = await call("POST", "/api/slips", slipBody("WAH WAI CONTRACTOR", "C0112"));
  check("00280's case: typed in full, sent as Cash Sales -> linked", [r.status, r.body.debtor_code], [201, "200-W0009"]);
  r = await call("POST", "/api/slips", slipBody("wah wai contractor", ""));
  check("sent with no account at all -> linked", r.body.debtor_code, "200-W0009");
  r = await call("POST", "/api/slips", slipBody("Mr Tan", "C0112"));
  check("a walk-in stays on Cash Sales", r.body.debtor_code, "C0112");
  r = await call("POST", "/api/slips", slipBody("TWIN CO PTE LTD", "C0112"));
  check("an ambiguous name is not guessed", r.body.debtor_code, "C0112");
  r = await call("POST", "/api/slips", slipBody("WAH WAI CONTRACTOR", "C0500"));
  check("an account picked on the form is kept as picked", r.body.debtor_code, "C0500");

  console.log("\n-- an admin relinking a slip in Edit --");
  const walkIn = (await call("POST", "/api/slips", slipBody("WAH WAI CONTRACTOR (typo'd)", "C0112"))).body.slip_number;
  r = await call("PATCH", `/api/slips/${walkIn}/details`, { role: "sales", who: "CA", debtor_code: "200-W0009" });
  check("Sales cannot change the account", r.status, 403);
  r = await call("PATCH", `/api/slips/${walkIn}/details`, { role: "admin", who: "JT", debtor_code: "C9999" });
  check("an account AutoCount does not have is refused", r.status, 400);
  r = await call("PATCH", `/api/slips/${walkIn}/details`, { role: "admin", who: "JT", debtor_code: "200-W0009" });
  check("an admin can", [r.status, r.body.debtor_code], [200, "200-W0009"]);
  check("and it is in the slip's history",
    (r.body.amendments || []).filter((a) => a.field === "AutoCount customer").map((a) => [a.before, a.after]),
    [["C0112", "200-W0009"]]);
  r = await call("PATCH", `/api/slips/${walkIn}/details`, { role: "sales", who: "CA", contact_name: "B" });
  check("an edit that does not send it leaves it alone", [r.status, r.body.debtor_code], [200, "200-W0009"]);

  console.log(failures ? `\n${failures} FAILED\n` : "\nall passed\n");
  process.exit(failures ? 1 : 0);
})();
