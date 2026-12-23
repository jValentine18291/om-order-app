// SAVE TO AUTOCOUNT (John, 23 Dec 2026). AutoCount is stood in for: nothing
// here can reach the real one.
//
//   node tools/test-quotation-save.js C:/temp/scratch.db
//
// What this keeps true:
//   - a quotation goes in whole or not at all, under AutoCount's own next
//     number, and AutoCount's counters are left past it;
//   - the only things written are the new QT, its lines and those counters;
//   - it cannot go in twice: two taps, two people, or an answer that got lost;
//   - only what was just checked is saved, by somebody signed in who makes
//     quotations, with the switch on, on the live server;
//   - once in, it is locked in the app.
const path = require("path"), fs = require("fs"), http = require("http");
const target = process.argv[2], live = path.resolve(__dirname, "..", "backend", "om_orders.db");
if (!target) { console.error("Give a scratch database path, e.g. node " + path.basename(__filename) + " C:/temp/scratch.db"); process.exit(2); }
if (path.resolve(target) === live) { console.error("Refusing to run against the live database: " + live); process.exit(2); }
process.env.OM_DB_PATH = target;
process.env.OM_QT_LOG = target + ".qt.log";
process.env.ITEMS_SOURCE = "autocount";
for (const k of ["SERVER", "NAME", "USER", "PASSWORD"]) delete process.env["AUTOCOUNT_DB_" + k];   // no way through to the real one
try { fs.unlinkSync(process.env.OM_QT_LOG); } catch (_) {}
const root = path.resolve(__dirname, "..");
const need = require("module").createRequire(path.join(root, "backend", "server.js"));
const express = need("express");
const quotes = require(path.join(root, "backend", "salesQuotes.js"));
const Save = require(path.join(root, "backend", "data", "autocountQuotationSave.js"));
let failures = 0;
function check(what, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (expected ${JSON.stringify(want)})`}`);
}

// ---- A small AutoCount ------------------------------------------------------
const now = new Date(), M = `M${now.getMonth() + 1}NextNumber`;
const PRE = `QT-${String(now.getFullYear()).slice(2)}${String(now.getMonth() + 1).padStart(2, "0")}-`;
let ac = { counter: 30, keyCounter: 5000, topKey: 5003, qt: [{ DocNo: PRE + "029", DocKey: 4000, Guid: "X" }], dtl: [] };
const fault = { line: 0, duplicate: 0, lostAnswer: false, down: false, slow: 0 };
const wrote = [];
async function read(state, sql, p) {
  if (fault.down) throw new Error("Failed to connect to OMAPPSVR1");
  if (/HAS_PERMS_BY_NAME/.test(sql)) return [{ a: 1, b: 1, c: 1, d: 1 }];
  if (/FROM Debtor/.test(sql)) return [{ AccNo: p.a, CompanyName: "ECOCARE", DisplayTerm: "C.O.D", TaxType: "SR9", IsActive: "T" }];
  if (/FROM Item i JOIN ItemUOM/.test(sql)) return Object.values(p).map((c) => ({ ItemCode: c, BaseUOM: "PC", Desc2: "", IsActive: "T", UOM: "PC", Rate: 1 }));
  if (/DocNoFormatYearlyNumber/.test(sql)) return [{ n: state.counter, k: "226", f: "QT-{@yyMM}-<000>" }];
  if (/SELECT DocNo FROM QT/.test(sql)) return state.qt.map((q) => ({ DocNo: q.DocNo }));
  if (/FROM QT WHERE Guid/.test(sql)) return state.qt.filter((q) => q.Guid === p.g);
  if (/FROM QT WHERE DocNo/.test(sql)) return state.qt.some((q) => q.DocNo === p.v) ? [{ x: 1 }] : [];
  if (/INFORMATION_SCHEMA/.test(sql)) {
    const c = (t, a) => a.map((x) => ({ t, c: x, n: "YES", d: null, y: "nvarchar", w: -1 }));
    return c("QT", cols.QT).concat(c("QTDTL", cols.QTDTL));
  }
  return [{ x: 1 }];
}
let cols = { QT: [], QTDTL: [] };
const query = (sql, p = {}) => read(ac, sql, p);
let queue = Promise.resolve();                      // the locked counter row: one at a time
function inTransaction(fn) {
  const go = queue.then(async () => {
    const s = JSON.parse(JSON.stringify(ac)); let line = 0, locked = false;
    const run = async (sql, p = {}) => {
      if (/^\s*(INSERT|UPDATE|DELETE|MERGE|EXEC)/i.test(sql)) wrote.push(sql.replace(/\s+/g, " ").slice(0, 60));
      if (/FROM Registry/.test(sql)) return { rowsAffected: 1, recordset: [{ RegValue: String(s.keyCounter) }] };
      if (/MAX\(\[/.test(sql)) return { rowsAffected: 1, recordset: [{ k: s.topKey }] };
      if (/UPDATE Registry/.test(sql)) { s.keyCounter = Number(p.v); return { rowsAffected: 1 }; }
      if (/UPDATE DocNoFormatYearlyNumber/.test(sql)) { if (!locked || p.k !== "226" || !sql.includes(M)) throw new Error("counter not locked"); s.counter = p.n; return { rowsAffected: 1 }; }
      if (/INSERT INTO \[QT\]/.test(sql)) {
        if (fault.duplicate) { fault.duplicate--; ac.counter++; ac.qt.push({ DocNo: p.DocNo, DocKey: 1, Guid: "COLLEAGUE" }); throw new Error("Cannot insert duplicate key row in object 'dbo.QT' with unique index 'IX_QT_DocNo'."); }
        if (fault.slow) await new Promise((r) => setTimeout(r, fault.slow));
        s.qt.push(p); return { rowsAffected: 1 };
      }
      if (/INSERT INTO \[QTDTL\]/.test(sql)) { if (++line === fault.line) throw new Error("String or binary data would be truncated."); s.dtl.push(p); return { rowsAffected: 1 }; }
      if (/COUNT\(\*\) FROM QTDTL/.test(sql)) { const d = s.dtl.filter((x) => x.DocKey === p.k), q = s.qt.find((x) => x.DocKey === p.k);
        return { recordset: [{ n: d.length, t: d.filter((x) => x.ItemCode).reduce((t, x) => t + x.SubTotal, 0), net: q.NetTotal }] }; }
      if (/DocNoFormatYearlyNumber/.test(sql) && /UPDLOCK/.test(sql)) locked = true;
      return { rowsAffected: 0, recordset: await read(s, sql, p) };
    };
    const out = await fn(run);
    ac = s; ac.topKey = Math.max(ac.topKey, ...s.dtl.map((d) => d.DtlKey));
    if (fault.lostAnswer) { fault.lostAnswer = false; throw new Error("Connection lost - read ECONNRESET"); }
    return out;
  });
  queue = go.catch(() => {});
  return go;
}

// ---- The routes, with people signed in ---------------------------------------
const PEOPLE = {
  john: { id: "john", name: "John", role: "admin", jobs: ["admin"] }, carmen: { id: "carmen", name: "Carmen", role: "sales", jobs: ["sales"] },
  alvin: { id: "alvin", name: "Alvin", role: "sales", jobs: ["logistics"] }, khoon: { id: "khoon", name: "Uncle Khoon", role: "admin", jobs: ["manager"] },
};
const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.user = PEOPLE[req.get("X-Test")] || null; next(); });
require(path.join(root, "backend", "salesQuoteRoutes.js")).register(app, { query,
  writer: { save: (q, o) => Save.save(q, { ...o, query, inTransaction }), findByGuid: (g) => Save.findByGuid(g, query) } });
const I = (code, price, x = {}) => ({ code, name: code, uom: "PC", qty: 1, price, bal: 5, ...x });
const DOC = (x = {}) => ({ customer: { code: "200-E0005", name: "ECOCARE" }, groups: [{ items: [I("SHUQ A", 320), I("SHUQ B", 195, { notes: "New" })] }], ...x });

(async () => {
  const server = http.createServer(app); await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/api/sales-quotes`;
  const call = async (method, p, who, body) => { const r = await fetch(base + p, { method, headers: { "Content-Type": "application/json", "X-Test": who || "" }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, ...(await r.json()) }; };
  const make = async (doc = DOC(), by = "john") => (await call("POST", "", by, { doc })).id;
  const seen = async (id, who = "john") => (await call("GET", `/${id}/autocount-preview`, who)).seen;
  const send = async (id, who = "john", s) => call("POST", `/${id}/save-to-autocount`, who, { seen: s || (await seen(id, who)) });
  // The columns are whatever the writer fills; the real ones were checked against AutoCount itself.
  const first = await require(path.join(root, "backend", "data", "autocountQuotation.js")).build(quotes.get(await make()), { query });
  cols = { QT: Object.keys(first.header), QTDTL: [...new Set(first.rows.flatMap(Object.keys))] };

  console.log("-- the switch, and who --");
  let id = await make();
  check("off to begin with, and says so", [(await call("GET", "/saving")).on, (await send(id)).status, (await send(id)).error], [false, 403, "Saving quotations to AutoCount is switched off."]);
  check("only an admin, signed in, may turn it on", [(await call("POST", "/saving", "", { on: true })).status, (await call("POST", "/saving", "carmen", { on: true })).status, (await call("POST", "/saving", "khoon", { on: true })).status, quotes.savingOn()], [401, 403, 403, false]);
  check("an admin turns it on", (await call("POST", "/saving", "john", { on: true })).on, true);
  check("not signed in, or not somebody who quotes: refused", [(await send(id, "", "x")).status, (await send(id, "alvin", "x")).status], [403, 403]);
  check("Uncle Khoon has no AutoCount login: refused, still a draft", [(await send(id, "khoon")).status, quotes.get(id).status], [409, "DRAFT"]);
  process.env.ITEMS_SOURCE = "sqlite"; process.env.STOCK_WATCH = "autocount";
  check("a test copy never saves, even with the switch on", (await send(id)).error, "This is a test copy of the app. It never saves to AutoCount.");
  process.env.ITEMS_SOURCE = "autocount";
  check("nothing has been written so far", [wrote.length, ac.qt.length], [0, 1]);

  console.log("\n-- it goes in --");
  let r = await send(id);
  const q = ac.qt[1], d = ac.dtl;
  check("AutoCount's next number", [r.status, r.doc_no, q.DocNo], [200, PRE + "030", PRE + "030"]);
  check("both counters are left past it", [ac.counter, ac.keyCounter > Math.max(...d.map((x) => x.DtlKey))], [31, true]);
  check("keys start above the highest in use, one each", [q.DocKey, d.map((x) => x.DtlKey)], [5004, d.map((_, i) => 5005 + i)]);
  check("every line belongs to it, in order", [d.every((x) => x.DocKey === 5004), d.map((x) => x.Seq)], [true, d.map((_, i) => (i + 1) * 16)]);
  check("John's agent, Iris's login, the total", [q.SalesAgent, q.CreatedUserID, q.LastModifiedUserID, q.NetTotal], ["John", "PUR01", "PUR01", 561.35]);
  check("its date is today at midnight, made and changed now, as AutoCount's clock", [q.DocDate, new Date(q.CreatedTimeStamp).toISOString().slice(0, 13) === new Date(Date.now() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 13)],
    [new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())).toISOString(), true]);
  let mine = quotes.get(id);
  check("the app has the number, who and when", [mine.status, mine.qt_doc_no, mine.ac_doc_key, mine.saved_by, !!mine.saved_at, mine.ac_guid === q.Guid], ["IN_AUTOCOUNT", PRE + "030", 5004, "John", true, true]);
  check("locked here: no change, no delete, no second save", [(await call("PUT", `/${id}`, "john", { doc: DOC() })).status, (await call("DELETE", `/${id}`, "john")).status, (await send(id)).status, ac.qt.length], [409, 409, 409, 2]);
  check("only the QT, its lines and the two counters were written", [...new Set(wrote.map((s) => s.replace(/ \(.*| SET.*/, "")))].sort(), ["INSERT INTO [QTDTL]", "INSERT INTO [QT]", "UPDATE DocNoFormatYearlyNumber", "UPDATE Registry"]);
  id = await make(DOC(), "carmen"); r = await send(id, "john");
  check("Carmen's quotation saved by John: Carmen is the agent, John's login", [ac.qt[2].SalesAgent, ac.qt[2].CreatedUserID, r.doc_no], ["Carmen", "PUR01", PRE + "031"]);

  console.log("\n-- never twice --");
  id = await make(); let s = await seen(id); fault.slow = 60;
  let two = await Promise.all([send(id, "john", s), send(id, "carmen", s)]); fault.slow = 0;
  check("two taps at once: one goes in, one is told", [two.map((x) => x.status).sort(), ac.qt.length], [[200, 409], 4]);
  const a = await make(), b = await make(); two = await Promise.all([send(a), send(b, "carmen")]);
  check("two quotations at once: two numbers", two.map((x) => x.doc_no).sort(), [PRE + "033", PRE + "034"]);
  id = await make(); fault.lostAnswer = true; r = await send(id);
  check("saved, but the answer was lost: found again by its Guid", [r.status, r.doc_no, quotes.get(id).status, ac.qt.length], [200, PRE + "035", "IN_AUTOCOUNT", 7]);

  console.log("\n-- the server stopped half way --");
  id = await make(); quotes.claim(id, { guid: "AAAA" }); ac.qt.push({ DocNo: PRE + "036", DocKey: 9000, Guid: "AAAA" }); ac.counter = 37;
  fault.down = true; r = await call("GET", `/${id}`, "john");
  check("AutoCount cannot be asked: not known, and not offered again", [r.status, (await send(id, "john", "x")).status], ["SENDING", 409]);
  check("nor changed meanwhile", (await call("PUT", `/${id}`, "john", { doc: DOC() })).error, "This quotation is being saved to AutoCount.");
  fault.down = false; r = await call("GET", `/${id}`, "john"); check("asked again: it had gone in", [r.status, r.qt_doc_no], ["IN_AUTOCOUNT", PRE + "036"]);
  id = await make(); quotes.claim(id, { guid: "BBBB" }); r = await call("GET", `/${id}`, "john"); check("it had not: a draft again", r.status, "DRAFT");

  console.log("\n-- all or nothing --");
  id = await make(); let before = JSON.stringify(ac); fault.line = 2; r = await send(id); fault.line = 0;
  check("a line refused: nothing kept, counters where they were, a draft again", [r.status, JSON.stringify(ac) === before, quotes.get(id).status, /nothing was saved/.test(r.error)], [502, true, "DRAFT", true]);
  check("and it goes in on the next try", (await send(id)).doc_no, PRE + "037");
  id = await make(); fault.duplicate = 1; r = await send(id);
  check("a colleague took the number that second: the next one", [r.status, r.doc_no], [200, PRE + "039"]);

  console.log("\n-- only what was checked --");
  id = await make(); s = await seen(id); await call("PUT", `/${id}`, "carmen", { doc: DOC({ groups: [{ items: [I("SHUQ A", 1)] }] }) }); before = ac.qt.length;
  check("changed since it was checked: refused", [(await send(id, "john", s)).status, (await call("POST", `/${id}/save-to-autocount`, "john", {})).status, ac.qt.length === before], [409, 409, true]);
  id = await make(DOC({ customer: {} })); r = await send(id); check("with something to fix: refused, still a draft", [r.status, r.error, quotes.get(id).status], [409, "No customer has been chosen.", "DRAFT"]);

  console.log("\n-- the record --");
  const log = fs.readFileSync(process.env.OM_QT_LOG, "utf8");
  check("every save, failure and switch is in the log", ["SWITCHED ON", "SAVED", "FAILED", "FOUND"].map((w) => log.includes(` | ${w} | `)), [true, true, true, true]);
  check("the switch off again", [(await call("POST", "/saving", "john", { on: false })).on, (await send(id)).status], [false, 403]);
  server.close();
  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
