// data/autocountQuotation.js
// ============================================================================
// A quotation from the Sales card, as the QT document AutoCount would hold.
//
// THE TEST RUN (John, 22 Dec 2026). This file builds every row and checks it
// against AutoCount, and stops there: there is no INSERT or UPDATE in it. The
// saving is in autocountQuotationSave.js, and saves exactly what this builds.
//
// Everything below was read off OM's own quotations - all 133 since October
// 2026, column by column - not assumed:
//
//   ITEM      Numbering "1", the price, SR9; a complimentary one keeps its
//             price with Discount "100%", so it comes to nothing.
//   NOTES     lines of their own under the item: the remarks, "(Std List
//             Price: $300)", "(Ex-stock available)", "- Refer to warranty 1".
//   SUBTOTAL  DtlType "S", named "SubTotal - <package>", after each package.
//   TERMS     the UDF fields. UDF_Warranty and UDF_Warranty2 are the unit
//             warranties, UDF_Warranty3 the battery one. Three unit warranties
//             do not fit, and John does not need them to.
//
// NUMBERS. Staff make quotations in AutoCount every day, so unlike a Sales
// Order the number cannot just be "highest + 1": AutoCount hands them out from
// DocNoFormatYearlyNumber (M12NextNumber for December). A save has to take its
// number from there and move it on, or AutoCount gives the next person one
// the app has used.
// ============================================================================
const { query: liveQuery } = require("./autocountConnection");
const so = require("./autocountSalesOrder");
const calc = require("../../frontend/quote-calc.js");

const SEQ_STEP = 16, LOCATION = "HQ";
const TAX = { SR9: { code: "SR9", rate: 9 }, ZR: { code: "ZR", rate: 0 } };
const { clean, noteLines, guid } = so;
const money = calc.money;

// Who is who in AutoCount: the login a document is created under, and the
// sales agent on it. From its Users and SalesAgent tables, 21 Dec 2026.
// Shirley has a login and no agent - "Shirley uses her own" (John). Uncle
// Khoon has neither, and does not make quotations.
// John works under Iris's login "throughout" (22 Dec 2026), not his own SALES06:
// 58 of his 61 quotations this year are PUR01 with himself as the sales agent.
const PEOPLE = {
  "Carmen":    { user: "SALES01", agent: "Carmen" },
  "Chiu Yan":  { user: "SALES02", agent: "Chiu Yan" },
  "Chan Sing": { user: "SALES04", agent: "Chan Sing" },
  "Kee Seng":  { user: "SALES05", agent: "Kee Seng" },
  "John":      { user: "PUR01",   agent: "John" },
  "Iris":      { user: "PUR01",   agent: "Iris" },
  "Shirley":   { user: "ACC01",   agent: "" },
};

// ---- The number -------------------------------------------------------------
// { lock: true } holds the counter's row until the save is finished, so nobody
// can take the same number meanwhile. The test run only looks.
const FORMAT = "QT-{@yyMM}-<000>";
async function nextNumber(query, when, { lock = false } = {}) {
  const yy = String(when.getFullYear()).slice(2), mm = String(when.getMonth() + 1).padStart(2, "0");
  const prefix = `QT-${yy}${mm}-`;
  const [row] = await query(
    `SELECT y.AutoKey AS k, f.Format AS f, y.M${when.getMonth() + 1}NextNumber AS n
       FROM DocNoFormatYearlyNumber y ${lock ? "WITH (UPDLOCK, HOLDLOCK) " : ""}JOIN DocNoFormat f ON f.Name = y.Name
      WHERE f.DocType = 'QT' AND f.IsDefault = 'T' AND y.Year = @y`, { y: when.getFullYear() });
  // "048R" and "012R2" are revisions: they hold number 48 and 12.
  const used = await query("SELECT DocNo FROM QT WHERE DocNo LIKE @p", { p: `${prefix}%` });
  const highest = used.reduce((m, r) => Math.max(m, parseInt(String(r.DocNo).slice(prefix.length), 10) || 0), 0);
  if (!row || !(Number(row.n) > 0)) return { docNo: "", counter: null, highest };
  const n = Math.max(Number(row.n), highest + 1);
  // Somebody has changed how AutoCount numbers quotations: stop, not guess.
  if (row.f !== FORMAT) return { docNo: "", counter: Number(row.n), highest, why: `AutoCount now numbers quotations as ${row.f}, which the app does not know.` };
  return { docNo: prefix + String(n).padStart(3, "0"), counter: Number(row.n), highest, next: n + 1, key: row.k };
}

// ---- Fitting the customer's details into AutoCount's fields -------------------
function fitAddress(lines, warn) {
  const wrapped = (lines || []).flatMap((l) => (String(l).trim() ? noteLines(l, 40) : []));
  if (wrapped.length > 4) warn(`The address needs ${wrapped.length} lines and AutoCount has 4. It would lose: ${wrapped.slice(4).join(", ")}`);
  return [0, 1, 2, 3].map((i) => wrapped[i] || "");
}
function fit(v, max, what, warn) {
  const t = clean(v, 4000);
  if (t.length > max) warn(`${what} is longer than AutoCount's ${max} characters. It would be cut to "${t.slice(0, max)}".`);
  return t.slice(0, max);
}

// ---- The rows -----------------------------------------------------------------
async function build(quote, { who = "", today = new Date(), query = liveQuery } = {}) {
  const doc = quote.doc, problems = [], warnings = [];
  const warn = (t) => warnings.push(t), stop = (t) => problems.push(t);
  const c = doc.customer, items = doc.groups.flatMap((g) => g.items);
  const date = new Date(today.getFullYear(), today.getMonth(), today.getDate());

  if (quote.status && quote.status !== "DRAFT") stop(`It is already in AutoCount as ${quote.qt_doc_no}.`);
  if (!c.code) stop("No customer has been chosen.");
  if (!items.length) stop("There is nothing on it.");
  const [cust] = c.code ? await query(
    "SELECT TOP 1 AccNo, CompanyName, DisplayTerm, TaxType, Fax1, IsActive FROM Debtor WHERE AccNo = @a", { a: c.code }) : [];
  if (c.code && !cust) stop(`Customer ${c.code} is not in AutoCount.`);
  if (cust && String(cust.IsActive).trim() === "F") stop(`${cust.CompanyName} is marked inactive in AutoCount.`);
  if (calc.isCash(c) && !String(c.cash || "").trim()) warn("Cash Sales has no person or company name.");
  const tax = TAX[String((cust && cust.TaxType) || "SR9").trim()];
  if (!tax) stop(`${cust.CompanyName} has tax type "${cust.TaxType}", which the app does not know.`);
  // The printout and AutoCount must charge the same GST.
  if (tax && cust && (tax.rate === 0) !== !!c.zero) {
    stop(`AutoCount charges this customer ${tax.rate}% GST and the quotation has ${c.zero ? 0 : 9}%. Tap Change and pick the customer again.`);
  }
  const T = tax || TAX.SR9;

  const maker = PEOPLE[quote.created_by] || null, saver = PEOPLE[who || quote.created_by] || null;
  if (!saver) stop(`${who || quote.created_by || "Nobody"} has no AutoCount login for quotations.`);

  const units = calc.activeWarranties(doc).filter((w) => w.id !== "bat");
  const battery = calc.activeWarranties(doc).find((w) => w.id === "bat");
  if (units.length > 2) stop("Three unit warranties are ticked. AutoCount has room for two, plus the battery one.");

  // The items as AutoCount knows them. (ItemCode, UOM) must exist together.
  const codes = [...new Set(items.map((i) => i.code).filter(Boolean))];
  const known = {};
  for (let i = 0; i < codes.length; i += 100) {
    const part = codes.slice(i, i + 100), p = Object.fromEntries(part.map((x, k) => ["c" + k, x]));
    for (const r of await query(
      `SELECT i.ItemCode, i.BaseUOM, i.Desc2, i.IsActive, u.UOM, u.Rate FROM Item i JOIN ItemUOM u ON u.ItemCode = i.ItemCode
        WHERE i.ItemCode IN (${part.map((_, k) => "@c" + k).join(",")})`, p)) {
      const k = String(r.ItemCode).toUpperCase();
      (known[k] = known[k] || { code: r.ItemCode, base: r.BaseUOM, desc2: r.Desc2, active: r.IsActive, uoms: {} }).uoms[r.UOM] = Number(r.Rate) || 1;
    }
  }

  const gst = (n) => Math.round((Math.round(n * 100) * T.rate) / 100) / 100;
  const base = () => ({ MainItem: "T", TransferedQty: 0, Transferable: "T", PrintOut: "T", Rate: 1,
    TaxType: T.code, TaxRate: T.rate, DeliveryDate: date, Guid: guid() });
  const amounts = (sub, t) => ({ SubTotal: sub, LocalSubTotal: sub, SubTotalExTax: sub, LocalSubTotalExTax: sub,
    Tax: t, LocalTax: t, TaxCurrencyTax: t, TaxableAmt: sub, LocalTaxableAmt: sub, TaxCurrencyTaxableAmt: sub });
  const rows = [];
  const add = (r) => { rows.push({ Seq: (rows.length + 1) * SEQ_STEP, ...r }); return rows[rows.length - 1]; };
  const note = (text) => { for (const line of text ? noteLines(text, 100) : [null]) add({ ...base(),
    Description: line, SmallestQty: 0, DtlType: "N", AddToSubTotal: "T",
    Tax: 0, LocalTax: 0, TaxCurrencyTax: 0, LocalSubTotal: 0, LocalSubTotalExTax: 0, LocalTaxableAmt: 0, TaxCurrencyTaxableAmt: 0 }); };
  const usd = (n) => "$" + (Number.isInteger(n) ? String(n) : n.toFixed(2));

  const nums = calc.numbering(doc), subtotals = [];
  let total = 0;
  doc.groups.forEach((g, gi) => {
    if (rows.length) note("");
    const from = rows.length;
    if (calc.isPackage(g)) note(`PACKAGE ${calc.packageNo(doc.groups, gi)}:${g.title.trim() ? " " + g.title.trim() : ""}`);
    let sub = 0;
    g.items.forEach((it, ii) => {
      const no = nums[gi][ii], k = known[String(it.code).toUpperCase()];
      if (ii) note("");
      if (!k) stop(`Item ${no}: "${it.code}" is not in AutoCount.`);
      else if (String(k.active).trim() === "F") warn(`Item ${no}: ${it.code} is marked inactive in AutoCount.`);
      if (!(it.qty > 0)) stop(`Item ${no}: ${it.code} has no quantity.`);
      if (it.kind !== "free" && !(it.price > 0)) warn(`Item ${no}: ${it.code} has no price, so it would go in at $0.`);
      const uom = k ? (k.uoms[it.uom] ? it.uom : k.base) : it.uom, rate = k ? k.uoms[uom] || 1 : 1;
      const [name, ...rest] = noteLines(it.name || it.code, 100);
      const amount = calc.lineAmount(it);
      if (it.kind === "optional") {
        // Shown, not charged (John, 21 Dec 2026). An item line would be added
        // into AutoCount's total, so it goes in as words.
        note(`Optional (not in the total): ${no}  ${it.code}`);
        note([name, ...rest].join(" "));
        note(`${it.qty} ${uom} x ${usd(it.price)} = ${usd(amount)}`);
      } else {
        const full = money(it.qty * it.price), t = gst(amount);
        add({ ...base(), Numbering: no.slice(0, 6), ItemCode: k ? k.code : it.code, Location: LOCATION,
          Description: name, Desc2: clean(k && k.desc2, 100), UOM: uom, UserUOM: uom, Rate: rate,
          Qty: it.qty, SmallestQty: it.qty * rate, UnitPrice: it.price, SmallestUnitPrice: it.kind === "free" ? 0 : it.price / rate,
          ...(it.kind === "free" ? { Discount: "100%" } : {}), DiscountAmt: it.kind === "free" ? full : 0,
          ...amounts(amount, t), DtlType: "N", AddToSubTotal: "T" });
        sub = money(sub + amount);
        rest.forEach((r) => note(r));
        if (it.kind === "free") note("Complimentary");
      }
      String(it.notes || "").split("\n").map((s) => s.trim()).filter(Boolean).forEach((s) => note(s));
      if (it.list > it.price && it.kind !== "free") note(`(Std List Price: ${usd(it.list)})`);
      const stock = String(it.stock == null ? "auto" : it.stock).trim();
      const said = /ex-?stock|in stock/i.test(it.notes || "");
      if (stock.toLowerCase() === "auto") { if (Number(it.bal) > 0 && !said) note("(Ex-stock available)"); }
      else if (stock) note(`(${stock.replace(/^\(|\)$/g, "")})`);
      const w = calc.warrantyOf(doc, it);
      if (w) note(`- Refer to warranty ${w.no}`);
    });
    if (calc.hasSubtotal(doc.groups, gi)) subtotals.push({ sub, items: rows.slice(from).filter((r) => r.ItemCode),
      row: add({ ...base(), DeliveryDate: null, Description: clean(`SubTotal${g.title.trim() ? " - " + g.title : " "}`, 100),
        SmallestQty: 0, DtlType: "S", AddToSubTotal: "F" }) });
    total = money(total + sub);
  });
  // GST is charged on the whole quotation, not line by line or package by
  // package (all 1,344 quotations with two items or more since June 2024), and
  // the last priced line takes the odd cent. A subtotal shows its lines' GST.
  const totalTax = gst(total), taxOf = (list) => money(list.reduce((s, r) => s + r.Tax, 0));
  const off = money(totalTax - taxOf(rows.filter((r) => r.ItemCode)));
  const lastPriced = rows.slice().reverse().find((r) => r.ItemCode && r.SubTotal > 0);
  if (off && lastPriced) lastPriced.Tax = lastPriced.LocalTax = lastPriced.TaxCurrencyTax = money(lastPriced.Tax + off);
  for (const s of subtotals) Object.assign(s.row, amounts(s.sub, taxOf(s.items)));

  const number = await nextNumber(query, date);
  if (!number.docNo) stop(number.why || "AutoCount's quotation counter could not be read.");
  const t = doc.terms, valid = new Date(date); valid.setDate(valid.getDate() + t.validDays);
  const [a1, a2, a3, a4] = fitAddress(c.addr, warn);
  const net = money(total + totalTax);
  const text = (w) => (w ? `${w.no}. ${w.text}` : null);
  const header = {
    DocNo: number.docNo, DocDate: date, DebtorCode: c.code, DebtorName: fit(calc.customerName(c), 100, "The customer's name", warn),
    Description: "QUOTATION", DisplayTerm: (cust && String(cust.DisplayTerm || "").trim()) || "C.O.D",
    SalesAgent: (maker && maker.agent) || null,
    InvAddr1: a1, InvAddr2: a2, InvAddr3: a3, InvAddr4: a4,
    Phone1: fit(c.tel, 25, "The telephone number", warn), Fax1: cust && !calc.isCash(c) ? clean(cust.Fax1, 25) : "",
    Attention: fit(c.attn, 40, "Attn", warn),
    CurrencyCode: "SGD", CurrencyRate: 1, ToTaxCurrencyRate: 1,
    Total: total, TotalExTax: total, AnalysisNetTotal: total, LocalAnalysisNetTotal: total,
    TaxableAmt: T.rate ? total : 0, LocalTaxableAmt: total, TaxCurrencyTaxableAmt: total,
    Tax: totalTax, LocalTax: totalTax, TaxCurrencyTax: totalTax, ExTax: totalTax, LocalExTax: totalTax,
    NetTotal: net, LocalNetTotal: net, FinalTotal: net,
    Footer1Amt: 0, Footer2Amt: 0, Footer3Amt: 0, RoundAdj: 0,
    Transferable: "T", Cancelled: "F", PrintCount: 0, CanSync: "F", LastUpdate: 0,
    InclusiveTax: "F", IsRoundAdj: "F", CalcDiscountOnUnitPrice: "F", RoundingMethod: 4, MultiPrice: "P1", SalesLocation: LOCATION,
    CreatedUserID: saver ? saver.user : null, LastModifiedUserID: saver ? saver.user : null, ApprovalUserID: saver ? saver.user : null,
    UDF_ValidDate: valid, UDF_QValidity: `${t.validDays} Days`, UDF_PayTerm: clean(t.pay, 100), UDF_DelTerm: clean(t.delivery, 100),
    UDF_DelLTime: clean(t.lead, 150), UDF_Warranty: text(units[0]), UDF_Warranty2: text(units[1]), UDF_Warranty3: text(battery),
    Guid: guid(),
  };
  return { header, rows, number, problems, warnings, total, tax: totalTax, net };
}

// ---- Does AutoCount agree it could take this? -------------------------------
async function preflight(b, query = liveQuery) {
  const out = [];
  const has = async (sql, v, what) => { if (v && !(await query(sql, { v })).length) out.push(what); };
  await has("SELECT 1 AS x FROM Users WHERE UserID = @v", b.header.CreatedUserID, `AutoCount has no user ${b.header.CreatedUserID}.`);
  await has("SELECT 1 AS x FROM SalesAgent WHERE SalesAgent = @v", b.header.SalesAgent, `AutoCount has no sales agent ${b.header.SalesAgent}.`);
  await has("SELECT 1 AS x FROM Terms WHERE DisplayTerm = @v", b.header.DisplayTerm, `AutoCount has no term ${b.header.DisplayTerm}.`);
  await has("SELECT 1 AS x FROM TaxType WHERE TaxType = @v", b.rows[0] && b.rows[0].TaxType, `AutoCount has no tax type ${b.rows[0] && b.rows[0].TaxType}.`);
  if (b.number.docNo && (await query("SELECT 1 AS x FROM QT WHERE DocNo = @v", { v: b.number.docNo })).length) out.push(`${b.number.docNo} is already used.`);
  // The SQL login the app itself uses, which has nothing to do with whose
  // name goes on the document.
  const [may] = await query(`SELECT HAS_PERMS_BY_NAME('QT', 'OBJECT', 'INSERT') AS a, HAS_PERMS_BY_NAME('QTDTL', 'OBJECT', 'INSERT') AS b,
    HAS_PERMS_BY_NAME('DocNoFormatYearlyNumber', 'OBJECT', 'UPDATE') AS c, HAS_PERMS_BY_NAME('Registry', 'OBJECT', 'UPDATE') AS d`);
  if (may && [may.a, may.b, may.c, may.d].some((x) => x === 0)) out.push("The app's own database login is not allowed to save quotations.");
  // Every column must exist, every required one be filled, every text fit.
  const cols = await query(
    `SELECT TABLE_NAME AS t, COLUMN_NAME AS c, IS_NULLABLE AS n, COLUMN_DEFAULT AS d, DATA_TYPE AS y, CHARACTER_MAXIMUM_LENGTH AS w
       FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME IN ('QT', 'QTDTL')`);
  const later = { QT: ["DocKey", "LastModified", "CreatedTimeStamp"], QTDTL: ["DtlKey", "DocKey"] };
  const look = (table, row, label) => {
    const mine = cols.filter((x) => x.t === table), by = Object.fromEntries(mine.map((x) => [x.c, x]));
    for (const [k, v] of Object.entries(row)) {
      if (!by[k]) out.push(`${label}: AutoCount has no column ${k}.`);
      else if (typeof v === "string" && by[k].w > 0 && v.length > by[k].w) out.push(`${label}: ${k} is ${v.length} characters, AutoCount holds ${by[k].w}.`);
    }
    for (const x of mine) if (x.n === "NO" && x.d === null && !/timestamp|rowversion/.test(x.y) && !later[table].includes(x.c) && (row[x.c] === undefined || row[x.c] === null)) out.push(`${label} has no ${x.c}.`);
  };
  look("QT", b.header, "The heading");
  b.rows.forEach((r, i) => look("QTDTL", r, `Line ${i + 1}`));
  // And the document adds up to itself.
  const sum = (f) => money(b.rows.filter((r) => r.ItemCode).reduce((t, r) => t + r[f], 0));
  if (sum("SubTotal") !== b.total || sum("Tax") !== b.tax) out.push(`The lines come to ${sum("SubTotal")} + ${sum("Tax")} GST and the heading says ${b.total} + ${b.tax}.`);
  return out;
}

// THE TEST RUN: everything a save would do, short of saving. SELECTs only.
async function dryRun(quote, opts = {}) {
  const query = opts.query || liveQuery;
  const b = await build(quote, { ...opts, query });
  const problems = b.problems.concat(b.problems.length ? [] : await preflight(b, query));
  return { dry_run: true, ok: !problems.length, problems, warnings: b.warnings, doc_no: b.number.docNo, number: b.number,
    totals: { ex_tax: b.total, tax: b.tax, net: b.net }, header: b.header, rows: b.rows };
}

module.exports = { build, preflight, dryRun, nextNumber, PEOPLE };
