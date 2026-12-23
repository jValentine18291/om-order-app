// THE SALES CARD'S QUOTATIONS, stage 1 (John, 21 Dec 2026).
//
//   node tools/test-sales-quotes.js C:/temp/scratch.db
//
// What this keeps true:
//   - the arithmetic the builder, the server and the printout share
//     (quote-calc.js): one list of items and packages, subtotals as AutoCount
//     has them, one grand total unless the customer picks one package, optional
//     add-ons out of the total, complimentary items worth what they would cost;
//   - what is stored is always a clean quotation, whatever the screen sends,
//     with OM's standard terms on a new one;
//   - a quotation in AutoCount cannot be changed or deleted here;
//   - the item lookup reads the "Std List Price" typed under the last quote;
//   - the Sales card is on the screen, and Quotations moved to it.
const path = require("path");
const fs = require("fs");
const http = require("http");

const target = process.argv[2];
const live = path.resolve(__dirname, "..", "backend", "om_orders.db");
if (!target) { console.error("Give a scratch database path, e.g. node " + path.basename(__filename) + " C:/temp/scratch.db"); process.exit(2); }
if (path.resolve(target) === live) { console.error("Refusing to run against the live database: " + live); process.exit(2); }
process.env.OM_DB_PATH = target;

let failures = 0;
function check(what, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (expected ${JSON.stringify(want)})`}`);
}
const root = path.resolve(__dirname, "..");
const C = require(path.join(root, "frontend", "quote-calc.js"));

// QT-2612-026's first two packages, as the first test print had them.
const PACKAGES = { pickOne: true, groups: [
  { kind: "package", title: "120iB set", items: [
    { code: "UHUQ 120IB 967976101", qty: 1, price: 320 },
    { code: "SHUQ 967091402", qty: 1, price: 195, list: 300 },
    { code: "SHUQ 967091901", qty: 1, price: 305, list: 325 }] },
  { kind: "package", title: "525iB set", items: [
    { code: "UHUQ 525IB 967915502", qty: 1, price: 520 },
    { code: "SHUQ 967091901", qty: 1, price: 305, kind: "free" },
    { code: "SHUQ 967091402", qty: 1, price: 195, list: 300, kind: "optional" }] }] };
// QT-2612-002's shape: a set, then a complimentary and an optional item.
const INDIVIDUAL = { groups: [
  { kind: "items", title: "520iHE3 set", sub: true, items: [
    { code: "UHUQ 520iHE3", qty: 1, price: 850 }, { code: "SHUQ 970717101", qty: 1, price: 175 }, { code: "SHUQ 967091901", qty: 1, price: 325 }] },
  { kind: "items", title: "", items: [
    { code: "SHUQ 967091901", qty: 2, price: 325, kind: "free" }, { code: "SHUQ 970704802", qty: 1, price: 660, kind: "optional" }] }] };

(async () => {
  console.log("-- the arithmetic --");
  const p = C.quoteTotals(PACKAGES);
  check("package 1: 320 + 195 + 305, saving 105 + 20 off list", [p.groups[0].sub, p.groups[0].gst, p.groups[0].total, p.groups[0].saving], [820, 73.8, 893.8, 125]);
  check("package 2: the free battery costs nothing, the optional charger is left out",
    [p.groups[1].sub, p.groups[1].freeWorth, p.groups[1].optional, p.groups[1].saving], [520, 305, 195, 0]);
  check("the customer picks one: the dearest, for the list", [p.pickOne, p.dearest], [true, 893.8]);
  // John, 23 Dec 2026: items and packages on one quotation, "add everything up
  // for a grand total, but allow us to subtotal certain items together".
  const G = (codes, x = {}) => ({ kind: "items", title: "", items: codes.map((code) => ({ code, qty: 1, price: 10 })), ...x });
  const K = (codes, title = "") => G(codes, { kind: "package", title });
  const all = C.quoteTotals({ ...PACKAGES, pickOne: false });
  check("without the tick, packages add up too", [all.pickOne, all.sub, all.gst, all.total], [false, 1340, 120.6, 1460.6]);
  check("the tick means nothing with one package", C.quoteTotals({ pickOne: true, groups: [G(["A"]), K(["B"])] }).pickOne, false);
  const tidy = (g) => C.arrange(g).map((x) => [x.kind[0], x.items.map((i) => i.code).join(""), x.sub, x.title]);
  check("items run together until a subtotal or a package; nothing empty, no stray names",
    tidy([G(["A"], { title: "x" }), G(["B"], { sub: true, title: "Set" }), G([]), G(["C"]), K(["D"], "P"), K([]), G(["E"])]),
    [["i", "AB", true, "Set"], ["i", "C", false, ""], ["p", "D", false, "P"], ["i", "E", false, ""]]);
  const subs = (g) => { const a = C.arrange(g); return a.map((_, k) => C.hasSubtotal(a, k)); };
  check("a subtotal under every package, where asked, and under items just above a package (AutoCount would add them into it)",
    [subs([G(["A"]), K(["B"]), G(["C"])]), subs([G(["A"], { sub: true }), G(["B"])]), subs([G(["A"])])], [[true, true, false], [true, false], [false]]);
  check("packages are counted on their own", [K(["A"]), G(["B"]), K(["C"])].map((_, k, a) => C.packageNo(a, k)), [1, 1, 2]);
  const i = C.quoteTotals(INDIVIDUAL);
  check("individual: one total, GST on it", [i.sub, i.gst, i.total], [1350, 121.5, 1471.5]);
  check("complimentary items worth, optional extras outside the total", [i.freeWorth, i.optional], [650, 660]);
  check("individual items numbered line by line", C.numbering({ template: "individual", groups: [{ items: [{}, {}, {}] }] }), [["1", "2", "3"]]);
  check("packages numbered straight through", C.numbering(PACKAGES), [["1", "2", "3"], ["4", "5", "6"]]);
  // John, 22 Dec 2026: sales tick the warranties, then choose one per item.
  const W = (warranties) => ({ terms: { warranties } });
  check("ticked ones are numbered 1, 2, 3 in one order, whatever order they were ticked",
    C.activeWarranties(W(["bat", "y2", "y1"])).map((w) => [w.no, w.id]), [[1, "y1"], [2, "y2"], [3, "bat"]]);
  check("the battery one alone is Warranty 1, as on AutoCount's quotations", C.activeWarranties(W(["bat"]))[0].no, 1);
  check("an item carries only what is ticked; a spare part carries none",
    [C.warrantyOf(W(["y1"]), { warranty: "y1" }).no, C.warrantyOf(W(["y1"]), { warranty: "m6" }), C.warrantyOf(W(["y1"]), {})], [1, null, null]);
  const bat = (list) => list.map(([c, n]) => C.isBattery(c, n));
  check("suggested for battery packs and chargers", bat([["SHUQ 967091901", "BLi200 36V, 5.2Ah Battery"], ["SHUQ 967071901", "BLi300 36V, 9,4Ah Battery"],
    ["SHUQ 967091402", "QC330, 330W Quick Charger"], ["SHUQ 970717101", "Battery Charger 40-C500X 500w Charger EU plug"], ["SBNS 1697463", "Victa 18V 5.0AH Battery"],
    ["SBNS 883249", "Victa 18V Twin Charger"], ["SHCN 970494001", "HUSVARNA B380X PACE Li-Ion Battery"], ["SHCN 970495101", "HUSQVARNA C1800X High Power Battery Charger (970495102)"]]), Array(8).fill(true));
  check("never for a unit, a spare part, a chassis or a lead-acid battery", bat([["UHUQ 120IB 967976101", "Husqvarna Battery Blower 120IB w/o battery & charger"],
    ["UHUQ Z242F 967665703", "Z242F Zero Turn"], ["SHUQ 593247401", "Battery (Chassis Lower #1)"], ["SBNS 5021405R 2ft", "Battery Cable Positive/Negative"],
    ["SHUQ 590776701", "Battery Belt Flexi"], ["SHUQ 585371801", "Battery Bag, BLi Battery"], ["SHUQ 536567701", "Battery Kit BLi200 spare part kit (no battery cell)"],
    ["M1602GS 7060618R", "Battery 12V, 230CCA ES35-12 12V35AH Battery"], ["SZEN 551615210R", "Gasket, Muffler R"]]), Array(9).fill(false));
  check("ten payment terms, AutoCount's", [C.PAY_TERMS.length, C.PAY_TERMS[0], C.PAY_TERMS[9]], [10, "C.O.D.", "70% Deposit, balance on delivery"]);
  check("a customer's term becomes the list's; one not on it is kept",
    ["C.O.D", "30 DAYS", "60 days", "Prepaid", "14 DAYS"].map(C.payTerm), ["C.O.D.", "30 Days", "60 Days", "Prepaid", "14 Days"]);
  check("cents do not drift: 3 x 0.35", C.lineAmount({ qty: 3, price: 0.35 }), 1.05);

  console.log("\n-- what is stored --");
  const quotes = require(path.join(root, "backend", "salesQuotes.js"));
  const db = require(path.join(root, "backend", "db.js"));
  const q1 = quotes.create({ by: "Carmen", doc: {
    template: "nonsense", evil: "<script>", customer: { name: "TEST CO", code: "C0001", addr: ["1 Road", 5] },
    groups: [{ title: "Set", items: [{ code: " SHUQ 1 ", name: "Battery", qty: "2", price: "12.345", kind: "gift", warranty: "y1", notes: "x".repeat(5000), bogus: 1 }] }],
  } });
  const it = q1.doc.groups[0].items[0];
  check("an unknown shape is plain items", [q1.doc.groups.map((g) => g.kind), q1.doc.pickOne, "template" in q1.doc, q1.template], [["items"], false, false, "individual"]);
  check("unknown fields are dropped", ["evil" in q1.doc, "bogus" in it], [false, false]);
  check("numbers are numbers, money to the cent, code trimmed", [it.qty, it.price, it.code], [2, 12.35, "SHUQ 1"]);
  check("an unknown kind falls back; a warranty not ticked is dropped", [it.kind, it.warranty], ["item", ""]);
  check("notes are capped", it.notes.length, 1500);
  const flat = quotes.cleanDoc({ template: "individual", groups: [{ title: "Set A", items: [{ code: "A" }, { code: "B" }] }, { title: "Set B", items: [{ code: "C" }] }] });
  check("individual is one list with no names; earlier sets run together in order",
    [flat.groups.length, flat.groups[0].title, flat.groups[0].items.map((x) => x.code)], [1, "", ["A", "B", "C"]]);
  check("packages keep their names and grouping", quotes.cleanDoc(PACKAGES).groups.map((g) => [g.title, g.items.length]), [["120iB set", 3], ["525iB set", 3]]);
  const before = quotes.cleanDoc({ template: "packages", groups: PACKAGES.groups.map((g) => ({ title: g.title, items: g.items })) });
  check("a packages draft from before 23 Dec: still packages, still to pick one from", [before.pickOne, before.groups.map((g) => [g.kind, g.title])],
    [true, [["package", "120iB set"], ["package", "525iB set"]]]);
  const mixed = { groups: [G(["A", "B"], { sub: true, title: "Saw set" }), K(["C"], "Trimmer"), G(["D"])] };
  const m1 = quotes.cleanDoc(mixed);
  check("items, a named subtotal and a package are kept as they are, however often they are saved",
    [m1.groups.map((g) => [g.kind, g.title, g.sub, g.items.length]), JSON.stringify(quotes.cleanDoc(m1)) === JSON.stringify(m1)],
    [[["items", "Saw set", true, 2], ["package", "Trimmer", false, 1], ["items", "", false, 1]], true]);
  check("a new, empty quotation is an empty list", quotes.cleanDoc({}).groups, []);
  check("a new quotation gets OM's standard terms",
    [q1.doc.terms.warranties, q1.doc.terms.pay, q1.doc.terms.validDays, q1.doc.terms.delivery, q1.doc.terms.lead],
    [[], "C.O.D.", 30, "Ex-Singapore", "As above"]);
  const item = (warranty) => ({ code: "X", qty: 1, price: 1, warranty });
  const qw = quotes.create({ by: "Carmen", doc: { terms: { warranties: ["bat", "junk", "y1", "m6"], pay: "30 DAYS" },
    groups: [{ items: [item("y1"), item("m6"), item("bat"), item(""), item("y2")] }] } });
  check("a ride-on on 1 year and a blower on 6 months, on one quotation; y2 was not ticked",
    [qw.doc.terms.warranties, qw.doc.groups[0].items.map((x) => x.warranty), qw.doc.terms.pay], [["m6", "y1", "bat"], ["y1", "m6", "bat", "", ""], "30 Days"]);
  // Somebody not in AutoCount: "CASH SALES - Yen Lee Fireweld Pte Ltd" (John,
  // 22 Dec 2026), as OM's AutoCount quotations have it.
  const cq = quotes.create({ by: "John", doc: { customer: { code: "C0112", name: "CASH SALES", cash: "Yen Lee  Fireweld Pte Ltd", addr: ["1 Road", "Singapore 1"] } } });
  check("Cash Sales carries the name, on the quotation and in the list",
    [cq.doc.customer.cash, cq.customer, quotes.list().find((x) => x.id === cq.id).customer, cq.debtor_code],
    ["Yen Lee Fireweld Pte Ltd", "CASH SALES - Yen Lee Fireweld Pte Ltd", "CASH SALES - Yen Lee Fireweld Pte Ltd", "C0112"]);
  check("no name typed: plain Cash Sales", C.customerName({ name: "CASH SALES", cash: " " }), "CASH SALES");
  check("a real customer never gets one", quotes.cleanDoc({ customer: { code: "C0521", name: "PRINCE'S", cash: "X" } }).customer.cash, "");
  check("the longest still fits AutoCount's 100 characters",
    C.customerName(quotes.cleanDoc({ customer: { name: "CASH SALES -EXPORT", cash: "x".repeat(300) } }).customer).length <= 100, true);
  quotes.remove(cq.id);
  // A draft from before today, exactly as stored, and one with One year chosen.
  const old = (w1) => { const q = quotes.create({ by: "John", doc: {} });
    db.prepare("UPDATE sales_quotes SET doc = ? WHERE id = ?").run(JSON.stringify({ template: "individual", customer: { name: "OLD" },
      groups: [{ title: "", items: [item(1), item(2), item(0)] }], terms: { w1, w2: "Lithium-Ion", w2on: "auto", validDays: 30, pay: "C.O.D", delivery: "Ex-Singapore", lead: "As above" } }), q.id);
    const d = quotes.get(q.id).doc; quotes.remove(q.id); return [d.terms.warranties, d.groups[0].items.map((x) => x.warranty), d.terms.pay, "w1" in d.terms]; };
  check("yesterday's drafts keep their choices", [old("Six (06) months limited"), old("One (1) year limited")],
    [[["m6", "bat"], ["m6", "bat", ""], "C.O.D.", false], [["y1", "bat"], ["y1", "bat", ""], "C.O.D.", false]]);
  quotes.remove(qw.id);
  check("it is a draft, by its maker, with its total", [q1.status, q1.created_by, q1.total], ["DRAFT", "Carmen", 26.92]);
  const q2 = quotes.save(q1.id, { by: "Chiu Yan", doc: PACKAGES });
  check("packages to pick from: the list has the dearest", [q2.template, q2.total, q2.updated_by], ["packages", 893.8, "Chiu Yan"]);
  db.prepare("UPDATE sales_quotes SET status = 'IN_AUTOCOUNT', qt_doc_no = 'QT-2612-099' WHERE id = ?").run(q1.id);
  let err = "";
  try { quotes.save(q1.id, { doc: INDIVIDUAL }); } catch (e) { err = `${e.status} ${e.message}`; }
  check("once in AutoCount it cannot be changed here", err, "409 This quotation is in AutoCount as QT-2612-099. Change it there.");
  err = "";
  try { quotes.remove(q1.id); } catch (e) { err = `${e.status} ${e.message}`; }
  check("nor deleted", err, "409 Only a draft can be deleted.");
  const q3 = quotes.create({ by: "Iris", doc: INDIVIDUAL });
  check("the list is freshest first", quotes.list().map((r) => r.id)[0], q3.id);
  check("a draft can be deleted", [quotes.remove(q3.id).ok, quotes.get(q3.id)], [true, null]);

  console.log("\n-- the item lookup, AutoCount stood in for --");
  const express = require(path.join(root, "backend", "node_modules", "express"));
  const asked = [];
  const fake = async (sql, params) => {
    asked.push(sql);
    if (/FROM Item i\s+LEFT JOIN ItemUOM/.test(sql)) return [{ ItemCode: params.code, Description: "QC330 Quick Charger ", Desc2: "QC330", BaseUOM: "PC", Price: 330, HasImage: 1, Balance: 8 }];
    if (/FROM QTDTL d JOIN QT h/.test(sql)) return [{ DocNo: "QT-2612-026", DocDate: new Date("2026-12-21"), DebtorName: "ECOCARE", UnitPrice: 195, DocKey: 1, Seq: 96 }];
    if (/Seq > @s/.test(sql)) return [{ d: "(Std List Price: $300)" }, { d: "(Ex-stock available)" }];
    if (/SELECT Image FROM Item/.test(sql)) return [{ Image: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]) }];
    return [];
  };
  const app = express();
  app.use(express.json());
  require(path.join(root, "backend", "salesQuoteRoutes.js")).register(app, { query: fake });
  const server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const get = (p) => new Promise((resolve, reject) => {
    http.get({ host: "127.0.0.1", port: server.address().port, path: p }, (res) => {
      const chunks = []; res.on("data", (d) => chunks.push(d));
      res.on("end", () => resolve({ status: res.statusCode, type: res.headers["content-type"], body: Buffer.concat(chunks) }));
    }).on("error", reject);
  });
  delete process.env.ITEMS_SOURCE; delete process.env.STOCK_WATCH;
  let r = await get("/api/sales-quotes/item/SHUQ%20967091402");
  check("without AutoCount it says so, and asks nothing", [r.status, asked.length], [503, 0]);
  process.env.STOCK_WATCH = "autocount";
  r = await get("/api/sales-quotes/item/SHUQ%20967091402");
  const f = JSON.parse(r.body);
  check("the item, its unit, stock and picture", [f.name, f.uom, f.balance, f.has_image], ["QC330 Quick Charger", "PC", 8, true]);
  check("last quoted at 195 on QT-2612-026, list price read off the note under it",
    [f.last.price, f.last.doc_no, f.last.list, f.last.date], [195, "QT-2612-026", 300, "2026-12-21"]);
  r = await get("/api/item-image/SHUQ%20967091402");
  check("AutoCount's picture, as what it is", [r.status, r.type, r.body.length], [200, "image/png", 7]);
  server.close();

  console.log("\n-- the screen --");
  const html = fs.readFileSync(path.join(root, "frontend", "index.html"), "utf8");
  const between = (a, b) => html.slice(html.indexOf(a), html.indexOf(b, html.indexOf(a) + 1));
  const salesCard = between('id="screen-card-sales"', "<section");
  const home = between('id="screen-home"', "<section");
  check("the Sales card holds New Quotation and Quotations",
    [...salesCard.matchAll(/data-go="(\w+)"/g)].map((m) => m[1]), ["qtnew", "qt"]);
  check("and Quotations is no longer on Service Slips", /data-go="qt"/.test(home), false);
  check("the hub's Sales card sits after Service Slips",
    [...html.matchAll(/class="hub-card[^"]*" data-card="([a-z]+)"/g)].map((m) => m[1]).slice(0, 2), ["service", "sales"]);
  check("quote-calc.js loads before the builder, after app.js",
    html.indexOf('src="./app.js"') < html.indexOf('src="./quote-calc.js"') && html.indexOf('src="./quote-calc.js"') < html.indexOf('src="./sales-quote.js"'), true);
  const swjs = fs.readFileSync(path.join(root, "frontend", "sw.js"), "utf8");
  check("kept for offline, the printout and its letterhead too",
    ["./quote-calc.js", "./sales-quote.js", "./quote-print.html", "./quote-print.js", "./quote-print.css", "./img/om-letterhead.png"].every((x) => swjs.includes(`"${x}"`)), true);
  const app_ = fs.readFileSync(path.join(root, "frontend", "app.js"), "utf8");
  check("the app knows the two screens and the card", [/"card-sales"/.test(app_), /"sq"/.test(app_), /sales: "card-sales"/.test(app_)], [true, true, true]);
  check("the letterhead is in the app", fs.existsSync(path.join(root, "frontend", "img", "om-letterhead.png")), true);

  check("the Add item window sits below the question box, so \"Leave without adding?\" shows on top", html.indexOf('id="sq-win"') > 0 && html.indexOf('id="sq-win"') < html.indexOf('id="ask-modal"'), true);

  check("a click outside the window does not close it, only its X", [/e\.target === winEl/.test(fs.readFileSync(path.join(root, "frontend", "sales-quote.js"), "utf8")), html.includes('id="sq-win-x"')], [false, true]);

  console.log("\n-- the printout (quote-print.js itself) --");
  const print = async (doc) => {
    const el = {}, get = (id) => (el[id] = el[id] || { id, addEventListener() {} });
    new Function("window", "document", "location", "localStorage", "fetch", fs.readFileSync(path.join(root, "frontend", "quote-print.js"), "utf8"))(
      { QuoteCalc: C }, { getElementById: get }, { search: "?id=1" }, { getItem: () => "" },
      async () => ({ ok: true, json: async () => ({ id: 1, created_by: "Carmen", doc: quotes.cleanDoc(doc) }) }));
    await new Promise((r2) => setTimeout(r2, 20));
    return el.sheet.innerHTML;
  };
  const doc = (warranties, ws) => ({ customer: { name: "X" }, terms: { warranties }, groups: [{ items: ws.map(item) }] });
  const tagsOf = (h) => [...h.matchAll(/class="tag war">([^<]+)</g)].map((m) => m[1]);
  const blocks = (h) => [...h.matchAll(/class="war-block"><div class="h">(Warranty \d)[\s\S]*?<p>([^<]{0,14})/g)].map((m) => [m[1], m[2]]);
  let h = await print(doc(["y1", "m6", "bat"], ["y1", "bat", "m6", ""]));
  check("each item's own warranty, by number alone (John, 22 Dec 2026)", tagsOf(h), ["Warranty 2", "Warranty 3", "Warranty 1"]);
  check("and the wording under the same numbers", blocks(h), [["Warranty 1", "Six (06) month"], ["Warranty 2", "One (1) year l"], ["Warranty 3", "Lithium-Ion Ba"]]);
  // Prince's, 22 Dec 2026: four emails with no space between them widened the
  // page and pushed the quotation's number and dates off it.
  h = await print({ ...doc(["y1"], ["y1"]), customer: { name: "X", email: "a@b.sg;c@d.sg;e@f.sg" } });
  check("several emails are spaced, so they can wrap", /a@b\.sg; c@d\.sg; e@f\.sg/.test(h), true);
  check("and neither card can widen the page", /\.parties \{[^}]*minmax\(0, 1\.35fr\) minmax\(0, 1fr\)/
    .test(fs.readFileSync(path.join(root, "frontend", "quote-print.css"), "utf8")), true);
  h = await print({ ...doc([], [""]), customer: { code: "C0112", name: "CASH SALES", cash: 'Tan "Bob" & Sons', addr: ["1 Road", ""] } });
  check("printed as Cash Sales with the name, and safely", [/cust-name">CASH SALES - Tan &quot;Bob&quot; &amp; Sons</.test(h), /cust-addr">1 Road</.test(h)], [true, true]);
  h = await print({ template: "individual", groups: [{ title: "Old name", items: [{ code: "A", name: "Mower", qty: 1, price: 5, notes: "Ex-stock" }, { code: "B", name: "Gasket", qty: 2, price: 1 }] }] });
  check("individual prints as plain lines: numbers, remarks, no ITEM headings or names",
    [[...h.matchAll(/class="it-no">(\w+)</g)].map((m) => m[1]), /it-info">Ex-stock</.test(h), /pkg-head|ITEM \d|Old name/.test(h), /<span>Subtotal<\/span>/.test(h)],
    [["1", "2"], true, false, true]);
  h = await print(PACKAGES);
  check("packages to pick from: compared, each with its own total, no grand total", [(h.match(/class="pkg-no">PACKAGE/g) || []).length, /pkg-name">120iB set</.test(h), (h.match(/pkg-foot"/g) || []).length, /at a glance/.test(h), /Total S\$ 893\.80/.test(h), /Grand total/.test(h)], [2, true, 2, true, true, false]);
  h = await print({ ...PACKAGES, pickOne: false });
  check("without the tick: one grand total, and nothing asking them to choose", [/at a glance/.test(h), /Total before GST<\/span><b>S\$ 1,340\.00/.test(h), /Grand total<\/span><span>S\$ 1,460\.60/.test(h)], [false, true, true]);
  h = await print(mixed);
  check("items and packages in one list: subtotals where they belong, numbers straight through",
    [[...h.matchAll(/class="grand">([^<]*)</g)].map((m) => m[1]), [...h.matchAll(/class="it-no">(\w+)</g)].map((m) => m[1]), [...h.matchAll(/pkg-no">([^<]*)</g)].map((m) => m[1])],
    [["Subtotal - Saw set S$ 20.00", "Subtotal S$ 10.00"], ["1", "2", "3", "4"], ["PACKAGE 1"]]);
  h = await print(doc([], ["", ""]));
  check("spare parts only: no tags, no warranty section, no empty heading", [tagsOf(h), blocks(h), /<h2>Warranty/.test(h)], [[], [], false]);

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
