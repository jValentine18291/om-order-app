// THE SALES CARD'S QUOTATIONS, stage 1 (John, 21 Dec 2026).
//
//   node tools/test-sales-quotes.js C:/temp/scratch.db
//
// What this keeps true:
//   - the arithmetic the builder, the server and the printout share
//     (quote-calc.js): packages priced alone, optional add-ons out of the
//     total, complimentary items worth what they would cost, OM's 1 / 1A / 1B;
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
const PACKAGES = { template: "packages", groups: [
  { title: "120iB set", items: [
    { code: "UHUQ 120IB 967976101", qty: 1, price: 320 },
    { code: "SHUQ 967091402", qty: 1, price: 195, list: 300 },
    { code: "SHUQ 967091901", qty: 1, price: 305, list: 325 }] },
  { title: "525iB set", items: [
    { code: "UHUQ 525IB 967915502", qty: 1, price: 520 },
    { code: "SHUQ 967091901", qty: 1, price: 305, kind: "free" },
    { code: "SHUQ 967091402", qty: 1, price: 195, list: 300, kind: "optional" }] }] };
// QT-2612-002's shape: a set, then a complimentary and an optional item.
const INDIVIDUAL = { template: "individual", groups: [
  { title: "520iHE3 set", items: [
    { code: "UHUQ 520iHE3", qty: 1, price: 850 }, { code: "SHUQ 970717101", qty: 1, price: 175 }, { code: "SHUQ 967091901", qty: 1, price: 325 }] },
  { title: "", items: [
    { code: "SHUQ 967091901", qty: 2, price: 325, kind: "free" }, { code: "SHUQ 970704802", qty: 1, price: 660, kind: "optional" }] }] };

(async () => {
  console.log("-- the arithmetic --");
  const p = C.quoteTotals(PACKAGES);
  check("package 1: 320 + 195 + 305, saving 105 + 20 off list", [p.groups[0].sub, p.groups[0].gst, p.groups[0].total, p.groups[0].saving], [820, 73.8, 893.8, 125]);
  check("package 2: the free battery costs nothing, the optional charger is left out",
    [p.groups[1].sub, p.groups[1].freeWorth, p.groups[1].optional, p.groups[1].saving], [520, 305, 195, 0]);
  check("packages: the dearest and cheapest, for the list", [p.packages, p.from, p.to], [true, 566.8, 893.8]);
  const i = C.quoteTotals(INDIVIDUAL);
  check("individual: one total, GST on it", [i.sub, i.gst, i.total], [1350, 121.5, 1471.5]);
  check("complimentary items worth, optional extras outside the total", [i.freeWorth, i.optional], [650, 660]);
  check("numbered as OM's quotations are: 1, 1A, 1B", C.numbering(INDIVIDUAL), [["1", "1A", "1B"], ["2", "2A"]]);
  check("packages numbered straight through", C.numbering(PACKAGES), [["1", "2", "3"], ["4", "5", "6"]]);
  check("warranty guess: a battery BLOWER is a machine; batteries and chargers are warranty 2",
    [C.warrantyFor("UHUQ 120IB 967976101", "Husqvarna Battery Blower"), C.warrantyFor("SHUQ 967091901", "BLi200 36V Battery"),
     C.warrantyFor("SHUQ 967091402", "QC330 Quick Charger"), C.warrantyFor("SZEN 140082002", "Cleaner Assy")], [1, 2, 2, 0]);
  check("cents do not drift: 3 x 0.35", C.lineAmount({ qty: 3, price: 0.35 }), 1.05);

  console.log("\n-- what is stored --");
  const quotes = require(path.join(root, "backend", "salesQuotes.js"));
  const db = require(path.join(root, "backend", "db.js"));
  const q1 = quotes.create({ by: "Carmen", doc: {
    template: "nonsense", evil: "<script>", customer: { name: "TEST CO", code: "C0001", addr: ["1 Road", 5] },
    groups: [{ title: "Set", items: [{ code: " SHUQ 1 ", name: "Battery", qty: "2", price: "12.345", kind: "gift", warranty: 7, notes: "x".repeat(5000), bogus: 1 }] }],
  } });
  const it = q1.doc.groups[0].items[0];
  check("an unknown template is Individual", q1.doc.template, "individual");
  check("unknown fields are dropped", ["evil" in q1.doc, "bogus" in it], [false, false]);
  check("numbers are numbers, money to the cent, code trimmed", [it.qty, it.price, it.code], [2, 12.35, "SHUQ 1"]);
  check("an unknown kind or warranty falls back", [it.kind, it.warranty], ["item", 0]);
  check("notes are capped", it.notes.length, 1500);
  check("a new quotation gets OM's standard terms",
    [/Six \(06\) months/.test(q1.doc.terms.w1), /Lithium-Ion/.test(q1.doc.terms.w2), q1.doc.terms.validDays, q1.doc.terms.delivery, q1.doc.terms.lead],
    [true, true, 30, "Ex-Singapore", "As above"]);
  check("it is a draft, by its maker, with its total", [q1.status, q1.created_by, q1.total], ["DRAFT", "Carmen", 26.92]);
  const q2 = quotes.save(q1.id, { by: "Chiu Yan", doc: PACKAGES });
  check("saving packages lists the dearest package", [q2.template, q2.total, q2.updated_by], ["packages", 893.8, "Chiu Yan"]);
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
  r = await get("/api/sales-quotes/standard");
  check("the standard wording is there for the warranty switch", Object.keys(JSON.parse(r.body).warranty1), ["six", "year"]);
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

  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
