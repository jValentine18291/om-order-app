// A QUOTATION AS AUTOCOUNT WOULD HOLD IT - the test run (John, 22 Dec 2026).
//
//   node tools/test-quotation-testrun.js C:/temp/scratch.db
//
// The expected rows are QT-2612-026's first package, as Iris's team made it in
// AutoCount: the app's version of it came out the same line for line, to the
// cent, against the real thing. Here AutoCount is stood in for, and the test
// fails if anything but a SELECT is ever asked of it.
const path = require("path"), fs = require("fs");
const target = process.argv[2], live = path.resolve(__dirname, "..", "backend", "om_orders.db");
if (!target) { console.error("Give a scratch database path, e.g. node " + path.basename(__filename) + " C:/temp/scratch.db"); process.exit(2); }
if (path.resolve(target) === live) { console.error("Refusing to run against the live database: " + live); process.exit(2); }
process.env.OM_DB_PATH = target;
const root = path.resolve(__dirname, "..");
const Q = require(path.join(root, "backend", "data", "autocountQuotation.js"));
const { cleanDoc } = require(path.join(root, "backend", "salesQuotes.js"));
const C = require(path.join(root, "frontend", "quote-calc.js"));
let failures = 0;
function check(what, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (expected ${JSON.stringify(want)})`}`);
}
const state = { counter: 29, numbers: ["QT-2612-028", "QT-2612-006R"], tax: "SR9" };
let notSelect = 0;
async function query(sql, p = {}) {
  if (!/^\s*SELECT\b/i.test(sql) || /\b(INSERT|UPDATE|DELETE|MERGE|EXEC)\b/i.test(sql.replace(/'[^']*'/g, ""))) { notSelect++; throw new Error("not a SELECT"); }
  if (/FROM Debtor/.test(sql)) return p.a === "NOPE" ? [] : [{ AccNo: p.a, CompanyName: "ECOCARE", DisplayTerm: "C.O.D", TaxType: state.tax, Fax1: "1", IsActive: "T" }];
  if (/FROM Item i JOIN ItemUOM/.test(sql)) return Object.values(p).filter((c) => c !== "GONE").map((c) => ({ ItemCode: c, BaseUOM: c[0] === "U" ? "UN" : "PC", Desc2: "", IsActive: "T", UOM: c[0] === "U" ? "UN" : "PC", Rate: 1 }));
  if (/DocNoFormatYearlyNumber/.test(sql)) return state.counter ? [{ n: state.counter, k: "226", f: state.format || "QT-{@yyMM}-<000>" }] : [];
  if (/SELECT DocNo FROM QT/.test(sql)) return state.numbers.map((DocNo) => ({ DocNo }));
  if (/FROM QT WHERE DocNo/.test(sql)) return state.numbers.includes(p.v) ? [{ x: 1 }] : [];
  if (/INFORMATION_SCHEMA/.test(sql)) return cols;
  return [{ x: 1 }];
}
const need = (t, list) => list.map((c) => ({ t, c, n: "NO", d: null, y: "nvarchar", w: -1 }));
const may = (t, list, w = {}) => list.map((c) => ({ t, c, n: "YES", d: null, y: "nvarchar", w: w[c] || -1 }));
let cols = [];
const today = new Date(2026, 11, 22, 15, 0);
const I = (code, price, x = {}) => ({ code, name: code, uom: code[0] === "U" ? "UN" : "PC", qty: 1, price, bal: 5, ...x });
const quote = (doc, x = {}) => ({ status: "DRAFT", created_by: "John", ...x, doc: cleanDoc({ customer: { code: "200-E0005", name: "ECOCARE", addr: ["No. 10 Bukit Batok Crescent"] }, ...doc }) });
const run = (q, o = {}) => Q.dryRun(q, { today, query, ...o });
const say = (r) => [r.Numbering || "", r.ItemCode || "", r.Description || "", ...(r.ItemCode || r.DtlType === "S" ? [r.SubTotal, r.Tax] : [])].join("|");

(async () => {
  const first = await Q.build(quote({ groups: [{ items: [I("SHUQ 1", 1)] }] }), { today, query });
  cols = need("QT", ["DocNo", "DocKey", "Transferable", "LastModified"]).concat(may("QT", Object.keys(first.header).filter((c) => !["DocNo", "Transferable"].includes(c)), { DebtorName: 100 }),
    need("QTDTL", ["Seq", "MainItem", "TransferedQty", "Transferable", "PrintOut", "AddToSubTotal", "DtlKey"]), may("QTDTL", ["Numbering", "ItemCode", "Location", "Description", "Desc2", "UOM", "UserUOM", "Rate", "Qty", "SmallestQty", "UnitPrice", "SmallestUnitPrice", "Discount", "DiscountAmt", "SubTotal", "LocalSubTotal", "SubTotalExTax", "LocalSubTotalExTax", "Tax", "LocalTax", "TaxCurrencyTax", "TaxableAmt", "LocalTaxableAmt", "TaxCurrencyTaxableAmt", "TaxType", "TaxRate", "DtlType", "DeliveryDate", "Guid"]));

  console.log("-- QT-2612-026's first package --");
  const pk = { terms: { warranties: ["m6", "bat"] }, groups: [{ kind: "package", title: "", items: [
    I("UHUQ 120IB", 320, { warranty: "m6" }), I("SHUQ 967091402", 195, { list: 300, warranty: "bat" }), I("SHUQ 967091901", 305, { list: 325, warranty: "bat", notes: "Max. Runtime per pc: 40 mins" })] }] };
  let r = await run(quote(pk));
  check("AutoCount would take it", [r.ok, r.problems, r.warnings, r.dry_run], [true, [], [], true]);
  check("line for line", r.rows.map(say), ["||PACKAGE 1:", "1|UHUQ 120IB|UHUQ 120IB|320|28.8", "||(Ex-stock available)", "||- Refer to warranty 1", "||",
    "2|SHUQ 967091402|SHUQ 967091402|195|17.55", "||(Std List Price: $300)", "||(Ex-stock available)", "||- Refer to warranty 2", "||",
    "3|SHUQ 967091901|SHUQ 967091901|305|27.45", "||Max. Runtime per pc: 40 mins", "||(Std List Price: $325)", "||(Ex-stock available)", "||- Refer to warranty 2", "||SubTotal|820|73.8"]);
  check("numbered 16, 32, 48", r.rows.slice(0, 3).map((x) => x.Seq), [16, 32, 48]);
  check("warranties in AutoCount's fields, battery in its own", [r.header.UDF_Warranty.slice(0, 14), r.header.UDF_Warranty2, r.header.UDF_Warranty3.slice(0, 14)], ["1. Six (06) mo", null, "2. Lithium-Ion"]);
  check("John's agent, under Iris's login as he works; valid 30 days", [r.header.SalesAgent, r.header.CreatedUserID, r.header.UDF_QValidity, r.header.UDF_ValidDate.getDate()], ["John", "PUR01", "30 Days", 21]);

  console.log("\n-- the number --");
  check("AutoCount's counter says 29 and 28 is the last one used", r.number, { docNo: "QT-2612-029", counter: 29, highest: 28, next: 30, key: "226" });
  state.numbers = ["QT-2612-031R"]; check("a revision holds its number, and a counter left behind is passed", (await run(quote(pk))).doc_no, "QT-2612-032");
  state.counter = 40; check("a counter further on is followed", (await run(quote(pk))).doc_no, "QT-2612-040");
  state.counter = 0; check("no counter: refused, never guessed", (await run(quote(pk))).problems, ["AutoCount's quotation counter could not be read."]);
  state.counter = 29; state.numbers = ["QT-2612-028"];
  state.format = "Q-<0000>"; check("numbered another way: refused, never guessed", (await run(quote(pk))).problems.length, 1); state.format = "";

  console.log("\n-- free, optional, and the total --");
  r = await run(quote({ groups: [{ items: [I("UHUQ X", 79.5), I("SHUQ F", 325, { qty: 2, kind: "free" }), I("SHUQ O", 660, { kind: "optional" })] }] }));
  const free = r.rows.find((x) => x.ItemCode === "SHUQ F");
  check("complimentary: its price, 100% off, nothing charged", [free.UnitPrice, free.Discount, free.DiscountAmt, free.SubTotal, free.Tax], [325, "100%", 650, 0, 0]);
  check("optional: in words, never an item line AutoCount would add", [r.rows.some((x) => x.ItemCode === "SHUQ O"), r.rows.map((x) => x.Description).filter((d) => /Optional|660/.test(d || ""))], [false, ["Optional (not in the total): 3 SHUQ O", "1 PC x $660 = $660"]]);
  check("the total, GST rounded as AutoCount does: 9% of 79.50 is 7.16", r.totals, { ex_tax: 79.5, tax: 7.16, net: 86.66 });
  check("the printout says the same", C.quoteTotals(quote({ groups: [{ items: [I("UHUQ X", 79.5)] }] }).doc).total, 86.66);
  r = await run(quote({ groups: [{ items: [I("SHUQ A", 0.55), I("SHUQ B", 0.55), I("SHUQ C", 0.55)] }] }));
  check("the odd cent goes on the last line, so the lines add up", [r.rows.filter((x) => x.ItemCode).map((x) => x.Tax), r.totals.tax, r.ok], [[0.05, 0.05, 0.05], 0.15, true]);

  console.log("\n-- items and packages on one quotation --");
  // John, 23 Dec 2026. A subtotal in AutoCount adds up everything since the one
  // before, so items above a package have theirs, asked for or not.
  const mix = { groups: [{ kind: "items", sub: true, title: "Saw set", items: [I("UHUQ A", 100, { bal: 0 }), I("SHUQ B", 50, { bal: 0 })] },
    { kind: "items", items: [I("SHUQ C", 20, { bal: 0 })] }, { kind: "package", title: "Trimmer set", items: [I("UHUQ D", 850, { bal: 0 })] }, { kind: "items", items: [I("SHUQ E", 5, { bal: 0 })] }] };
  r = await run(quote(mix));
  check("subtotals as AutoCount adds them", r.rows.map(say), ["1|UHUQ A|UHUQ A|100|9", "||", "2|SHUQ B|SHUQ B|50|4.5", "||SubTotal - Saw set|150|13.5", "||",
    "3|SHUQ C|SHUQ C|20|1.8", "||SubTotal|20|1.8", "||", "||PACKAGE 1: Trimmer set", "4|UHUQ D|UHUQ D|850|76.5", "||SubTotal - Trimmer set|850|76.5", "||", "5|SHUQ E|SHUQ E|5|0.45"]);
  check("one grand total, the printout's too", [r.ok, r.totals, C.quoteTotals(quote(mix).doc).total], [true, { ex_tax: 1025, tax: 92.25, net: 1117.25 }, 1117.25]);
  // QT-2406-022R: 1107.55 in all, GST 99.68. Rounded package by package it is
  // 99.67. AutoCount has the whole quotation's.
  const cents = { groups: [{ kind: "package", items: [I("UHUQ A", 10.05)] }, { kind: "package", items: [I("UHUQ B", 10.05)] }, { kind: "package", items: [I("UHUQ C", 10.05)] }] };
  r = await run(quote(cents));
  check("GST on the whole, not package by package; lines, subtotals and total agree",
    [r.ok, r.totals.tax, C.quoteTotals(quote(cents).doc).gst, r.rows.filter((x) => x.ItemCode).map((x) => x.Tax), r.rows.filter((x) => x.DtlType === "S").map((x) => x.Tax)], [true, 2.71, 2.71, [0.9, 0.9, 0.91], [0.9, 0.9, 0.91]]);

  console.log("\n-- overseas customers pay no GST --");
  state.tax = "ZR";
  r = await run(quote(pk)); check("picked before the app knew: stopped, not saved at the wrong GST", [r.ok, /Tap Change/.test(r.problems[0])], [false, true]);
  r = await run(quote({ ...pk, customer: { code: "C1400", name: "MACHINE MART", zero: true } }));
  check("zero-rated through and through", [r.ok, r.totals.tax, r.header.TaxableAmt, r.header.LocalTaxableAmt, [...new Set(r.rows.map((x) => x.TaxType + x.TaxRate))]], [true, 0, 0, 820, ["ZR0"]]);
  check("and on the printout", [C.quoteTotals({ customer: { zero: true }, groups: [{ items: [I("U", 100)] }] }).total, C.quoteTotals({ customer: { zero: true }, groups: [] }).gstLabel], [100, "GST 0% (zero-rated)"]);
  state.tax = "SR9";

  console.log("\n-- what it stops, and what it only mentions --");
  const one = (x, doc = {}, q = {}) => run(quote({ groups: [{ items: [I("SHUQ A", 5, x)] }], ...doc }, q));
  check("no customer, nothing on it", (await run(quote({ customer: {}, groups: [] }))).problems, ["No customer has been chosen.", "There is nothing on it."]);
  check("an item AutoCount does not have", (await run(quote({ groups: [{ items: [I("GONE", 5)] }] }))).problems, ['Item 1: "GONE" is not in AutoCount.']);
  check("no quantity", (await one({ qty: 0 })).problems, ["Item 1: SHUQ A has no quantity."]);
  check("three unit warranties", (await one({}, { terms: { warranties: ["m6", "y1", "y2"] } })).problems.length, 1);
  check("6 months, 1 year and battery together are fine", (await one({}, { terms: { warranties: ["m6", "y1", "bat"] } })).ok, true);
  check("Uncle Khoon has no AutoCount login", (await one({}, {}, { created_by: "Uncle Khoon" })).ok, false);
  r = await one({}, {}, { created_by: "Shirley" }); check("Shirley has a login and no agent", [r.ok, r.header.CreatedUserID, r.header.SalesAgent], [true, "ACC01", null]);
  check("already in AutoCount", (await one({}, {}, { status: "IN_AUTOCOUNT", qt_doc_no: "QT-2612-030" })).problems, ["It is already in AutoCount as QT-2612-030."]);
  r = await one({ price: 0 }, { customer: { code: "C0112", name: "CASH SALES", addr: ["1", "2", "3", "4", "5"], attn: "x".repeat(60) } });
  check("no price, no name, a long address and attn: mentioned, not stopped", [r.ok, r.warnings.length], [true, 4]);
  r = await one({}, { customer: { code: "C0112", name: "CASH SALES", cash: "Yen Lee Fireweld Pte Ltd" } }); check("Cash Sales with its name", r.header.DebtorName, "CASH SALES - Yen Lee Fireweld Pte Ltd");
  r = await one({ name: "A ".repeat(90) + "end" }); check("a long name runs onto the next line, nothing lost", [r.ok, r.rows.map((x) => x.Description).join(" ").includes("end")], [true, true]);

  console.log("\n-- nothing is written --");
  const src = fs.readFileSync(path.join(root, "backend", "data", "autocountQuotation.js"), "utf8").replace(/\/\/.*$/gm, "");
  check("no write in the test run's file, and none was asked for", [/\b(INSERT INTO|UPDATE \w|DELETE FROM|inTransaction|execute)\b/.test(src), notSelect], [false, 0]);
  console.log(failures ? `\n${failures} FAILED` : "\nall passed");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
