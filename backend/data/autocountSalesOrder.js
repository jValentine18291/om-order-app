// data/autocountSalesOrder.js
// ============================================================================
// Writes a Sales Order into AutoCount.
//
// This is the app's only write of a DOCUMENT, as opposed to a field, and it is
// treated accordingly. What makes it acceptable:
//
//   - SO is not a document OM uses day to day. It was a technician test
//     document years ago, so an order written here cannot disturb live
//     paperwork. Sales staff read the draft and convert it to a DO, invoice or
//     cash sale by hand inside AutoCount, so a person sees every order before
//     it becomes anything official.
//   - Everything below was read from OM's own database rather than assumed:
//     the columns, which are mandatory, how an existing order fills them in,
//     and how AutoCount allocates its keys.
//
// KEY ALLOCATION (corrected 11 Nov 2026)
// DocKey and DtlKey are one sequence shared by every document type, and
// AutoCount keeps the counter for it in its Registry table, RegID 32768. The
// app used to take "highest key in use + 1" instead, believing there was no
// counter - so the counter never moved past the app's keys, AutoCount later
// handed those same numbers to its own users, and an edit to SO-2611-041 was
// refused with "Primary Key Error" (found with tools\show-so-keys.js and
// tools\find-key-counter.js).
//
// Now the app RESERVES its keys from that counter inside the same transaction
// as the insert, the counter row locked while it does: it starts above both
// the counter and the highest key in use, and leaves the counter one past the
// last key it took. That is safe whether AutoCount reads the value as "last
// key used" or "next key free", and if the insert fails the reservation rolls
// back with it.
// ============================================================================

const { query, execute, inTransaction } = require("./autocountConnection");

const SR9 = { code: "SR9", rate: 9 };
const SEQ_STEP = 16;      // AutoCount numbers lines 16, 32, 48 - room to insert
const LOCATION = "HQ";
const CURRENCY = "SGD";

const on = (v) => String(v || "false").toLowerCase() === "true";
function writebackEnabled() {
  return on(process.env.AUTOCOUNT_SO_WRITEBACK);
}
function userId() {
  // nvarchar(10), and a foreign key onto AutoCount's Users table - so it must
  // be a user that really exists. "OMAPP" was invented and AutoCount rejected
  // the insert, correctly.
  return (process.env.AUTOCOUNT_SO_USER || "").slice(0, 10);
}

// ---- Pre-flight ------------------------------------------------------------
// SO and SODTL carry two dozen foreign keys. Meeting them one failed insert at
// a time is slow and leaves half-built documents behind, so everything is
// checked first and every problem reported together.
//
// The one that matters most is SODTL(ItemCode, UOM) -> ItemUOM: a COMPOSITE
// key, so a part whose unit of measure in the app does not match the unit
// AutoCount holds for it is rejected even though the item code is perfectly
// valid. Rather than fail, the real unit is looked up and used.
async function preflight(details, header) {
  const problems = [];

  const one = async (sql, params, what) => {
    try {
      const rows = await query(sql, params);
      if (!rows.length) problems.push(what);
    } catch (e) {
      problems.push(`${what} (could not check: ${e.message})`);
    }
  };

  await one("SELECT TOP 1 CurrencyCode FROM CURRENCY WHERE CurrencyCode = @v",
            { v: header.CurrencyCode }, `currency "${header.CurrencyCode}" is not in AutoCount`);
  await one("SELECT TOP 1 DisplayTerm FROM Terms WHERE DisplayTerm = @v",
            { v: header.DisplayTerm }, `credit term "${header.DisplayTerm}" is not in AutoCount's Terms`);
  await one("SELECT TOP 1 Location FROM Location WHERE Location = @v",
            { v: header.SalesLocation }, `location "${header.SalesLocation}" is not in AutoCount`);
  await one("SELECT TOP 1 AccNo FROM GLMast WHERE AccNo = @v",
            { v: header.DebtorCode }, `debtor "${header.DebtorCode}" is not a GL account`);
  await one("SELECT TOP 1 TaxType FROM TaxType WHERE TaxType = @v",
            { v: SR9.code }, `tax type "${SR9.code}" is not in AutoCount`);

  // Every priced line: the item and unit must exist together in ItemUOM.
  for (const d of details) {
    if (!d.ItemCode) continue;
    const rows = await query(
      "SELECT UOM FROM ItemUOM WHERE ItemCode = @code",
      { code: d.ItemCode }
    );
    if (!rows.length) { problems.push(`part "${d.ItemCode}" is not in AutoCount`); continue; }
    const units = rows.map((r) => String(r.UOM));
    if (!units.includes(String(d.UOM))) {
      // The app stored a unit AutoCount does not use for this part. Take
      // AutoCount's own, rather than refusing over a difference we can settle.
      const chosen = units[0];
      d.UOM = chosen;
      d.UserUOM = chosen;
    }
  }

  // Every column AutoCount insists on (NOT NULL, no default) has to be on
  // every row the app writes. Read from SQL Server's own catalogue, so a gap
  // is reported in plain words before anything is written - slip 00431's
  // package items (21 Dec 2026) had no Transferable, and the only sign was a
  // raw SQL error. If the catalogue cannot be read, the write goes ahead and
  // AutoCount still refuses anything incomplete, as before.
  try {
    const required = await query(
      `SELECT c.TABLE_NAME AS t, c.COLUMN_NAME AS col
         FROM INFORMATION_SCHEMA.COLUMNS c
        WHERE c.TABLE_SCHEMA = 'dbo' AND c.TABLE_NAME IN ('SO', 'SODTL')
          AND c.IS_NULLABLE = 'NO' AND c.COLUMN_DEFAULT IS NULL
          AND c.DATA_TYPE NOT IN ('timestamp', 'rowversion')
          AND COLUMNPROPERTY(OBJECT_ID('dbo.' + c.TABLE_NAME), c.COLUMN_NAME, 'IsIdentity') = 0
          AND COLUMNPROPERTY(OBJECT_ID('dbo.' + c.TABLE_NAME), c.COLUMN_NAME, 'IsComputed') = 0`);
    problems.push(...missingRequired(required, details, header));
  } catch (e) {
    console.warn("[autocount-so] could not read the required columns:", e.message);
  }

  return problems;
}

// Columns filled in at the moment of writing, so not on the rows yet.
const ADDED_AT_WRITE = {
  SO: new Set(["DocKey", "LastModified", "CreatedTimeStamp", "LastModifiedUserID", "CreatedUserID"]),
  SODTL: new Set(["DtlKey", "DocKey", "ParentDtlKey"]),
};

// Which required columns a row would go in without. A coded column left empty
// is dropped by insertSql, so it counts as missing too.
function missingRequired(required, details, header) {
  const gaps = (table, row) => required
    .filter((r) => String(r.t).toUpperCase() === table && !ADDED_AT_WRITE[table].has(r.col))
    .map((r) => r.col)
    .filter((c) => row[c] === undefined || row[c] === null || (CODED.has(c) && String(row[c]) === ""));
  const out = [];
  const head = gaps("SO", header);
  if (head.length) out.push(`the order header has no ${head.join(", ")}`);
  details.forEach((d, i) => {
    const g = gaps("SODTL", d);
    if (g.length) out.push(`line ${i + 1} (${String(d.ItemCode || d.Description || "note").trim()}) has no ${g.join(", ")}`);
  });
  return out.slice(0, 6);
}

// Check the user before writing anything. Failing here costs nothing; failing
// half way through leaves a header with no lines behind it.
async function resolveUser() {
  const want = userId();
  const rows = await query("SELECT UserID FROM Users");
  const valid = rows.map((r) => String(r.UserID));
  if (want && valid.includes(want)) return want;

  const e = new Error(
    want
      ? `AUTOCOUNT_SO_USER is "${want}", which is not an AutoCount user. Valid users: ${valid.join(", ")}`
      : `AUTOCOUNT_SO_USER is not set. It must be an AutoCount user ID. Valid users: ${valid.join(", ")}`
  );
  e.status = 400;
  throw e;
}

const money = (n) => Math.round((Number(n) || 0) * 100) / 100;

// GST computed in whole cents, not floating point. 79.50 x 9% is exactly 7.155
// and should round to 7.16, but in binary floating point it comes out as
// 7.154999999999999 and rounds DOWN to 7.15. That is a cent adrift on a tax
// figure, and worse, it depends on the number - so the same calculation is
// right on one line and wrong on the next. Integer cents make it exact.
function gstOn(amount, ratePercent) {
  const cents = Math.round((Number(amount) || 0) * 100);
  return Math.round((cents * ratePercent) / 100) / 100;
}

// AutoCount fields are plain nvarchar and its reports are not forgiving: the
// Cash Sales debtor's Phone1 came back with line breaks embedded in it, and
// those would have gone straight into the order.
function clean(v, max = 200) {
  return String(v == null ? "" : v)
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s{2,}/g, " ")
    .trim()
    .slice(0, max);
}
// HOW WIDE A LINE'S DESCRIPTION MAY BE, asked of AutoCount once (11 Nov 2026).
// Lines were cut at 200 characters, but SODTL.Description is narrower, and a
// 160-character repair comment on slip 00289 was refused with "String or
// binary data would be truncated". Read rather than assumed, the same as the
// shelf width in autocountRepo.js; a conservative 60 if it cannot be read.
let descWidthCache = null;
async function descriptionWidth() {
  if (descWidthCache !== null) return descWidthCache;
  try {
    const rows = await query(
      `SELECT CHARACTER_MAXIMUM_LENGTH AS Len FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_NAME = 'SODTL' AND COLUMN_NAME = 'Description'`
    );
    const n = rows.length ? Number(rows[0].Len) : 0;
    descWidthCache = n === -1 ? 200 : (Number.isFinite(n) && n > 0 ? n : 60);
  } catch (_) {
    descWidthCache = 60;
  }
  return descWidthCache;
}

// A note too long for one line becomes several, rather than being cut short:
// the technician's comment is the one thing on the order the customer reads
// word for word. Its own line breaks are kept - a blank line between two
// paragraphs starts a new line here too - and each line breaks between words.
function noteLines(text, width) {
  const out = [];
  const paragraphs = String(text == null ? "" : text).replace(/\r/g, "").split(/\n+/)
    .map((p) => p.replace(/[\t ]+/g, " ").trim()).filter(Boolean);
  for (const p of paragraphs) {
    let line = "";
    for (const word of p.split(" ")) {
      // A single word longer than a line is cut where it must be.
      let w = word;
      while (w.length > width) {
        if (line) { out.push(line); line = ""; }
        out.push(w.slice(0, width));
        w = w.slice(width);
      }
      if (!w) continue;
      if (!line) line = w;
      else if (line.length + 1 + w.length <= width) line += " " + w;
      else { out.push(line); line = w; }
    }
    if (line) out.push(line);
  }
  return out.length ? out : [""];
}

const guid = () =>
  "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  }).toUpperCase();

// Every table that shares the DocKey sequence. Missing one would risk handing
// out a key another document already holds.
const KEY_TABLES = [
  ["SO", "DocKey"], ["SODTL", "DtlKey"], ["DO", "DocKey"], ["DODTL", "DtlKey"],
  ["IV", "DocKey"], ["IVDTL", "DtlKey"], ["CS", "DocKey"], ["CSDTL", "DtlKey"],
  ["DN", "DocKey"], ["DNDTL", "DtlKey"], ["CN", "DocKey"], ["CNDTL", "DtlKey"],
  ["PO", "DocKey"], ["PODTL", "DtlKey"], ["GR", "DocKey"], ["GRDTL", "DtlKey"],
  ["PI", "DocKey"], ["PIDTL", "DtlKey"], ["QT", "DocKey"], ["QTDTL", "DtlKey"],
  ["ARInvoice", "DocKey"], ["ARPayment", "DocKey"], ["ARCN", "DocKey"], ["ARDN", "DocKey"],
  ["APInvoice", "DocKey"], ["APPayment", "DocKey"], ["JE", "DocKey"], ["JEDTL", "DtlKey"],
  ["ADJ", "DocKey"], ["ADJDTL", "DtlKey"], ["XFER", "DocKey"], ["XFERDTL", "DtlKey"],
  ["ISS", "DocKey"], ["ISSDTL", "DtlKey"], ["RCV", "DocKey"], ["RCVDTL", "DtlKey"],
  ["StockDTL", "DocKey"], ["StockTake", "DocKey"], ["XS", "DocKey"], ["XP", "DocKey"],
  ["ASM", "DocKey"], ["ASMDTL", "DtlKey"], ["APDN", "DocKey"], ["APDNDTL", "DtlKey"],
];

// AutoCount's own counter for that sequence (see KEY ALLOCATION at the top).
const KEY_REG_ID = 32768;
const MAX_KEY_SQL = KEY_TABLES.map(([t, c]) => `SELECT MAX([${c}]) AS k FROM [${t}]`).join(" UNION ALL ");
const COUNTER_SQL = `SELECT RegValue FROM Registry WHERE RegID = ${KEY_REG_ID}`;

function highest(rows) {
  return (rows || []).reduce((m, r) => (r.k !== null && r.k !== undefined && Number(r.k) > m ? Number(r.k) : m), 0);
}
function counterValue(rows) {
  if (!rows || !rows.length) throw new Error(`AutoCount's key counter (Registry ${KEY_REG_ID}) is missing.`);
  const v = String(rows[0].RegValue == null ? "" : rows[0].RegValue).trim();
  if (!/^\d+$/.test(v)) throw new Error(`AutoCount's key counter (Registry ${KEY_REG_ID}) reads "${v}", not a number.`);
  return Number(v);
}

// Where the next reservation would start - for the dry run, which writes
// nothing and so reserves nothing.
async function nextKey() {
  const counter = counterValue(await query(COUNTER_SQL));
  const top = highest(await query(MAX_KEY_SQL));
  if (!top) throw new Error("Could not read AutoCount's document keys.");
  return Math.max(counter, top) + 1;
}

// Take `count` keys from AutoCount's counter, inside the caller's transaction.
// The counter row is locked (UPDLOCK, HOLDLOCK) until that transaction ends, so
// AutoCount and the app cannot both take the same block. Returns the first key;
// the block is first .. first + count - 1, and the counter is left at
// first + count - one spare, so either reading of the counter is safe.
async function reserveKeys(run, count) {
  const cur = await run(`SELECT RegValue FROM Registry WITH (UPDLOCK, HOLDLOCK) WHERE RegID = ${KEY_REG_ID}`);
  const counter = counterValue(cur.recordset);
  const top = highest((await run(MAX_KEY_SQL)).recordset);
  if (!top) throw new Error("Could not read AutoCount's document keys.");
  const first = Math.max(counter, top) + 1;
  const done = await run(`UPDATE Registry SET RegValue = @v WHERE RegID = ${KEY_REG_ID}`,
    { v: String(first + count) });
  if (done.rowsAffected !== 1) throw new Error(`Could not move AutoCount's key counter (Registry ${KEY_REG_ID}).`);
  return first;
}

// Numbered the way OM's other documents are: SO-YYMM-NNN, so August 2026 runs
// SO-2608-001, -002 and so on, starting again each month. It used to be the
// slip number with a suffix, which read nothing like their DO-2608-160.
//
// The running number is taken from what is already in AutoCount for this month
// rather than counted locally, so a document keyed by hand cannot collide with
// one written by the app.
function docNoPrefix(when) {
  const yy = String(when.getFullYear()).slice(2);
  const mm = String(when.getMonth() + 1).padStart(2, "0");
  return `SO-${yy}${mm}-`;
}

async function nextDocNo(when) {
  const prefix = docNoPrefix(when);
  const rows = await query("SELECT DocNo FROM SO WHERE DocNo LIKE @like", { like: `${prefix}%` });
  let highest = 0;
  for (const r of rows) {
    // No dynamic regular expression here: the prefix contains hyphens and
    // building a pattern out of it invites exactly the escaping mistakes that
    // silently match nothing. Comparing strings is plainer and cannot misfire.
    const no = String(r.DocNo || "");
    if (!no.startsWith(prefix)) continue;
    const tail = no.slice(prefix.length);
    if (!/^[0-9]+$/.test(tail)) continue;
    highest = Math.max(highest, Number(tail));
  }
  const next = highest + 1;
  // Three digits normally; a month that somehow passes 999 keeps counting
  // rather than wrapping back onto a number already used.
  return prefix + String(next).padStart(3, "0");
}

// Read the customer's own details rather than assuming column names: pick the
// fields off the row if AutoCount has them, and leave them out if it does not.
async function debtor(code) {
  const rows = await query("SELECT TOP 1 * FROM Debtor WHERE AccNo = @code", { code });
  if (!rows.length) return null;
  const d = rows[0];
  const pick = (...names) => {
    for (const n of names) if (d[n] !== undefined && d[n] !== null && d[n] !== "") return d[n];
    return "";
  };
  return {
    name: pick("CompanyName", "Name"),
    term: pick("DisplayTerm", "CreditTerm", "Term"),
    addr1: pick("Address1", "InvAddr1"),
    addr2: pick("Address2", "InvAddr2"),
    addr3: pick("Address3", "InvAddr3"),
    addr4: pick("Address4", "InvAddr4"),
    phone: pick("Phone1", "Phone"),
    agent: pick("SalesAgent"),
  };
}

// A part's second description, as AutoCount shows it (the models a part fits).
async function desc2For(itemCodes) {
  if (!itemCodes.length) return {};
  const params = {};
  const names = itemCodes.map((c, i) => { params["c" + i] = c; return "@c" + i; });
  const rows = await query(
    `SELECT ItemCode, Desc2 FROM Item WHERE ItemCode IN (${names.join(",")})`,
    params
  );
  return Object.fromEntries(rows.map((r) => [r.ItemCode, r.Desc2 || ""]));
}

// PARTS SHOWING NONE IN STOCK GO ON AS "MISC - UNACC" (John, 27 Dec 2026).
//
// A technician can fit a part AutoCount holds none of. Sales were changing
// those lines by hand to MISC - UNACC ("Un-Accounted Parts") with the part
// number typed into the description; this writes them that way to begin with:
// "P/N: 678213441 Plate". John's decision: always, without asking.
//
// Only the line AutoCount gets. The slip, the quotation and the app's own copy
// of the order keep the real part number.
//
//   - none in stock means a balance of 0 or less, the figure the app shows.
//     One left where two were fitted keeps its own code.
//   - only items AutoCount keeps stock of: A1 to A12 and the MISC codes always
//     read 0 and mean nothing by it.
//   - an item package is left alone; its items move stock as a set.
//   - if the stock cannot be read, or MISC - UNACC is not there, every line
//     keeps its own code. The order going in matters more than this does.
//
// WHAT IT COSTS, and John was told: the real part is never deducted. If its
// stock is received afterwards, AutoCount reads that much too high.
const NO_STOCK_ITEM = "MISC - UNACC";

// "SZEN 678213441" -> "678213441". The first word of OM's codes says whose
// part it is (four letters, or M1618GC for a maker's code) and means nothing
// to a customer. Anything not of that shape is left whole.
function partNumberOf(itemCode) {
  const code = String(itemCode || "").trim();
  const m = /^(?:[A-Z]{4}|M\d{4}[A-Z]{2})\s+(\S.*)$/i.exec(code);
  return m ? m[1] : code;
}

function noStockDescription(itemCode, description) {
  const pn = partNumberOf(itemCode);
  const text = String(description || "").trim();
  return text.toUpperCase().startsWith(pn.toUpperCase()) ? `P/N: ${text}` : `P/N: ${pn} ${text}`.trim();
}

const codeKey = (v) => String(v || "").trim().toUpperCase();

// Which of these codes have none in stock, and the units MISC - UNACC can be
// sold in. An empty set where there is nothing to change or nothing to go by.
async function noStockParts(itemCodes) {
  const none = { codes: new Set(), units: [] };
  if (!itemCodes.length) return none;
  try {
    const params = {};
    const names = itemCodes.map((c, i) => { params["c" + i] = c; return "@c" + i; });
    const rows = await query(
      `SELECT i.ItemCode, (SELECT SUM(s.Qty) FROM StockDTL s WHERE s.ItemCode = i.ItemCode) AS BalQty
         FROM Item i WHERE i.StockControl = 'T' AND i.ItemCode IN (${names.join(",")})`,
      params
    );
    const codes = new Set(rows.filter((r) => !(Number(r.BalQty) > 0)).map((r) => codeKey(r.ItemCode)));
    if (!codes.size) return none;
    const units = (await query("SELECT UOM FROM ItemUOM WHERE ItemCode = @code", { code: NO_STOCK_ITEM }))
      .map((r) => String(r.UOM));
    if (!units.length) {
      console.warn(`[autocount-so] ${NO_STOCK_ITEM} is not in AutoCount - parts with no stock keep their own codes`);
      return none;
    }
    return { codes, units };
  } catch (e) {
    console.warn("[autocount-so] could not read stock - every part keeps its own code:", e.message);
    return none;
  }
}

// ITEM PACKAGES (27 Oct 2026, John). A technician can put an AutoCount Item
// Package on a machine as one line ("SZEN 140082002 Cleaner Assy 4-35").
// AutoCount writes a package onto a document in a shape of its own, read off
// OM's own cash sales and DOs (tools/show-package-lines.js):
//
//   the PACKAGE line   no ItemCode, the package's name, qty and price,
//                      PackageDocKey = Package.DocKey, no TaxType but its Tax;
//                      the only one of the set the document total counts
//   one line per ITEM  DtlType "P", ParentDtlKey = the package line's DtlKey,
//                      SubQty = how many per package, Qty = SubQty x the
//                      package qty, the package's own prices; these are the
//                      lines that move stock. Seq 16, 32... of their own,
//                      their tax adding up to the package line's.
//
// Which lines are packages is carried on the line (is_package), never guessed
// from the code: SZEN 140082002 is a package AND an ordinary item.
async function packagesFor(codes) {
  const out = {};
  for (const code of codes) {
    const p = await query(
      "SELECT TOP 1 DocKey, PackageCode, Description, UserUOM FROM Package WHERE PackageCode = @c AND IsActive = 'T'",
      { c: code });
    if (!p.length) continue;
    const items = await query(
      `SELECT Seq, ItemCode, Description, UOM, Qty, UnitPrice FROM PackageDTL
        WHERE DocKey = @k AND ItemCode IS NOT NULL AND ItemCode <> '' ORDER BY Seq`,
      { k: p[0].DocKey });
    if (items.length) out[code] = { ...p[0], items };
  }
  return out;
}

// The lines of one package: the package line, then its items. Their prices are
// the package's own; if the slip's price for the package differs from the sum
// of them, they are scaled to it and the last item takes the odd cent, so the
// items always add up to the package line exactly - as AutoCount's do.
function packageRows(l, pkg, seq, date, desc2, width = 200) {
  const qty = Number(l.quantity) || 0;
  const price = money(l.unit_price);
  const sub = money(qty * price);
  const tax = gstOn(sub, SR9.rate);

  const base = money(pkg.items.reduce((t, i) => t + money((Number(i.Qty) || 0) * money(i.UnitPrice)), 0));
  const scale = base > 0 && base !== price ? price / base : 1;
  const kids = pkg.items.map((i) => {
    const per = Number(i.Qty) || 0;
    const kq = per * qty;
    const kp = money(money(i.UnitPrice) * scale);
    return { i, per, kq, kp, sub: money(kq * kp) };
  });
  const last = kids[kids.length - 1];
  const off = money(sub - kids.reduce((t, k) => t + k.sub, 0));
  if (off !== 0) {
    last.sub = money(last.sub + off);
    last.kp = last.kq > 0 ? money(last.sub / last.kq) : last.kp;
  }
  kids.forEach((k) => { k.tax = gstOn(k.sub, SR9.rate); });
  const taxOff = money(tax - kids.reduce((t, k) => t + k.tax, 0));
  if (taxOff !== 0) last.tax = money(last.tax + taxOff);

  const parent = {
    Seq: seq, MainItem: "T", Location: LOCATION,
    Description: clean(l.description || pkg.Description, width),
    ...(pkg.UserUOM ? { UserUOM: pkg.UserUOM } : {}),
    Qty: qty, Rate: 1, SmallestQty: qty,
    UnitPrice: price, SmallestUnitPrice: price,
    SubTotal: sub, LocalSubTotal: sub, SubTotalExTax: sub, LocalSubTotalExTax: sub,
    Tax: tax, LocalTax: tax, TaxCurrencyTax: tax,
    TaxableAmt: sub, LocalTaxableAmt: sub, TaxCurrencyTaxableAmt: sub,
    Transferable: "T", PrintOut: "T", DtlType: "N", AddToSubTotal: "T",
    PackageDocKey: pkg.DocKey,
    StockReceived: "F", TransferedQty: 0,
    DeliveryDate: date, Guid: guid(),
  };
  const children = kids.map((k, n) => ({
    Seq: (n + 1) * SEQ_STEP, MainItem: "T",
    ItemCode: k.i.ItemCode, Location: LOCATION,
    Description: clean(k.i.Description || k.i.ItemCode, width),
    Desc2: desc2[k.i.ItemCode] || "",
    UOM: k.i.UOM || "UNIT", UserUOM: k.i.UOM || "UNIT",
    Qty: k.kq, Rate: 1, SmallestQty: k.kq, SubQty: k.per,
    UnitPrice: k.kp, SmallestUnitPrice: k.kp,
    SubTotal: k.sub, LocalSubTotal: k.sub, SubTotalExTax: k.sub, LocalSubTotalExTax: k.sub,
    TaxType: SR9.code, TaxRate: SR9.rate,
    Tax: k.tax, LocalTax: k.tax, TaxCurrencyTax: k.tax,
    TaxableAmt: k.sub, LocalTaxableAmt: k.sub, TaxCurrencyTaxableAmt: k.sub,
    // Transferable "F": SODTL requires a value, and slip 00431 (21 Dec 2026),
    // the first order with a package, was refused for leaving it empty.
    // AutoCount's own package items carry "F" on every DO (848), invoice
    // (947) and cash sale (269) - only the package line itself is "T", so the
    // package transfers as one (tools/show-package-transferable.js). Still no
    // DeliveryDate, as on AutoCount's own.
    Transferable: "F", PrintOut: "T", DtlType: "P", AddToSubTotal: "T",
    StockReceived: "F", TransferedQty: 0,
    Guid: guid(),
  }));
  return { parent, children, sub, tax };
}

// The rows as they are inserted: DtlKeys in order from the DocKey, and each
// package item pointed at its package line's key.
function keyedRows(details, docKey) {
  return details.map((d, i) => {
    const { _parent, ...row } = d;
    return {
      DtlKey: docKey + i + 1, DocKey: docKey, ...row,
      ...(_parent !== undefined ? { ParentDtlKey: docKey + _parent + 1 } : {}),
    };
  });
}

// ---------------------------------------------------------------------------
// Build the rows. Split out from the writing so a dry run can show exactly
// what would go in without touching anything.
// ---------------------------------------------------------------------------
async function buildRows({ slipNumber, debtorCode, contactName, contactNumber, salesAgent, lines }) {
  const cust = await debtor(debtorCode);
  if (!cust) {
    const e = new Error(`Debtor ${debtorCode} was not found in AutoCount.`);
    e.status = 400; throw e;
  }

  // An order from before the block format existed is just a list of parts: no
  // A1 opener, no machine heading, no SubTotal. Writing that into AutoCount
  // would produce a document nobody could read back to a machine, so refuse it
  // rather than quietly write a worse version of the right thing.
  //
  // The opener is one of AutoCount's A-series service items, and WHICH one
  // depends on the machine - A1 for landscaping equipment, A2 for a fogger.
  // So the test is the shape of the code, not one particular code.
  const hasOpener = lines.some((l) => /^A\d+\s+SVR\b/i.test(String(l.item_code || "")));
  const hasHeading = lines.some((l) => !l.item_code && /S\/S:/.test(String(l.description || "")));
  if (!hasOpener || !hasHeading) {
    const e = new Error(
      "This order predates the AutoCount block format - it has no " +
      (hasOpener ? "" : "A1/A2 SVR opening line") +
      (!hasOpener && !hasHeading ? " and no " : "") +
      (hasHeading ? "" : "machine heading") +
      ". Convert the slip again to produce a current order."
    );
    e.status = 400; throw e;
  }

  const pkgCodes = [...new Set(lines.filter((l) => Number(l.is_package) && l.item_code).map((l) => l.item_code))];
  const packages = await packagesFor(pkgCodes);
  const gone = pkgCodes.filter((c) => !packages[c]);
  if (gone.length) {
    const e = new Error(`Item package ${gone.join(", ")} is not in AutoCount, or is no longer active.`);
    e.status = 400; throw e;
  }
  const codes = [...new Set([
    ...lines.filter((l) => l.item_code && !Number(l.is_package)).map((l) => l.item_code),
    ...Object.values(packages).flatMap((p) => p.items.map((i) => i.ItemCode)),
  ])];
  const desc2 = await desc2For(codes);
  const noStock = await noStockParts(
    [...new Set(lines.filter((l) => l.item_code && !Number(l.is_package)).map((l) => l.item_code))]);
  const billedAsMisc = [];   // the parts that went on as MISC - UNACC

  // The date has to come first: the document number is derived from it.
  const today = new Date();
  const date = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const docNo = await nextDocNo(date);

  let totalExTax = 0;
  let totalTax = 0;
  const details = [];
  const subtotalAt = [];   // indexes of the subtotal rows, filled in afterwards
  // AutoCount's own width for a line's description - see descriptionWidth().
  const width = await descriptionWidth();

  lines.forEach((l, i) => {
    const seq = (i + 1) * SEQ_STEP;
    const isNote = !l.item_code;
    const isSubTotal = isNote && String(l.description || "").trim().toLowerCase() === "subtotal";

    if (isSubTotal) {
      // Filled in below, once the line taxes are settled.
      subtotalAt.push(details.length);
      // A real AutoCount subtotal, not a row with the word typed into it:
      // DtlType "S", and AddToSubTotal "F" so the subtotal is not itself
      // counted into the next one. The amount is what has accumulated since
      // the previous subtotal, computed from the lines actually written rather
      // than taken on trust - so the document always adds up to itself.
      details.push({
        Seq: seq, MainItem: "T",
        Description: "SubTotal ",
        DtlType: "S", AddToSubTotal: "F",
        Rate: 1, TaxType: SR9.code, TaxRate: SR9.rate,
        Transferable: "T", PrintOut: "T", StockReceived: "F", TransferedQty: 0,
        DeliveryDate: date, Guid: guid(),
      });
      return;
    }

    if (isNote) {
      // Note rows carry no item, quantity or price, but AutoCount still fills
      // in the tax code and the flags - an existing order shows exactly this.
      //
      // One row per line of the note (11 Nov 2026), numbered on from this
      // row's Seq into the gap before the next - SEQ_STEP leaves room for
      // fifteen, far more than any comment has needed.
      noteLines(l.description, width).slice(0, SEQ_STEP).forEach((text, n) => {
        details.push({
          Seq: seq + n, MainItem: "T", Description: text,
          Rate: 1, TaxType: SR9.code, TaxRate: SR9.rate,
          Transferable: "T", PrintOut: "T", DtlType: "N", AddToSubTotal: "T",
          StockReceived: "F", TransferedQty: 0,
          DeliveryDate: date, Guid: guid(),
        });
      });
      return;
    }

    if (Number(l.is_package)) {
      const r = packageRows(l, packages[l.item_code], seq, date, desc2, width);
      const at = details.length;
      details.push(r.parent);
      for (const c of r.children) details.push({ ...c, _parent: at });
      totalExTax = money(totalExTax + r.sub);
      totalTax = money(totalTax + r.tax);
      return;
    }

    const qty = Number(l.quantity) || 0;
    const price = money(l.unit_price);
    const sub = money(qty * price);
    const tax = gstOn(sub, SR9.rate);
    totalExTax = money(totalExTax + sub);
    totalTax = money(totalTax + tax);

    // None in stock: MISC - UNACC, naming the part. Desc2 stays the real
    // part's (the models it fits), as it does when Sales change it by hand.
    const misc = noStock.codes.has(codeKey(l.item_code));
    if (misc) billedAsMisc.push(l.item_code);
    // A unit MISC - UNACC does not have would be refused, or swapped for the
    // first on its list, which is BTL.
    const uom = misc && !noStock.units.includes(String(l.uom)) ? "PC" : (l.uom || "UNIT");

    details.push({
      Seq: seq, MainItem: "T",
      ItemCode: misc ? NO_STOCK_ITEM : l.item_code, Location: LOCATION,
      Description: clean(misc ? noStockDescription(l.item_code, l.description) : l.description, width),
      Desc2: desc2[l.item_code] || "",
      UOM: uom, UserUOM: uom,
      Qty: qty, Rate: 1, SmallestQty: qty,
      UnitPrice: price, SmallestUnitPrice: price,
      SubTotal: sub, LocalSubTotal: sub, SubTotalExTax: sub, LocalSubTotalExTax: sub,
      TaxType: SR9.code, TaxRate: SR9.rate,
      Tax: tax, LocalTax: tax, TaxCurrencyTax: tax,
      TaxableAmt: sub, LocalTaxableAmt: sub, TaxCurrencyTaxableAmt: sub,
      Transferable: "T", PrintOut: "T", DtlType: "N", AddToSubTotal: "T",
      StockReceived: "F", TransferedQty: 0,
      DeliveryDate: date, Guid: guid(),
    });
  });

  // AutoCount computes GST on the document TOTAL and then makes the lines add
  // up to it, rather than rounding each line on its own. In OM's own delivery
  // order the same part at 1.80 carries 0.16 on one machine and 0.17 on
  // another for exactly this reason. Rounding each line independently gives
  // 19.48 on that document where AutoCount gives 19.49 - and 19.49 is the
  // right figure, since GST is charged on the total.
  const documentTax = gstOn(totalExTax, SR9.rate);
  const drift = money(documentTax - totalTax);
  if (drift !== 0) {
    // Put the difference on the last priced line, the way AutoCount does.
    // Never a package's item line: those are not counted in the total. A
    // package line may take it, and then its last item does too, so the items
    // still add up to it.
    for (let i = details.length - 1; i >= 0; i--) {
      const d = details[i];
      if ((d.ItemCode || d.PackageDocKey) && d.DtlType !== "P" && d.Tax !== undefined) {
        d.Tax = money(d.Tax + drift);
        d.LocalTax = d.Tax;
        d.TaxCurrencyTax = d.Tax;
        if (d.PackageDocKey) {
          const kid = details.filter((x) => x._parent === i).pop();
          if (kid) {
            kid.Tax = money(kid.Tax + drift);
            kid.LocalTax = kid.Tax;
            kid.TaxCurrencyTax = kid.Tax;
          }
        }
        break;
      }
    }
    totalTax = documentTax;
  }

  // Now the subtotals, summed from the lines as they finally stand - so each
  // block adds up to itself and the blocks add up to the document.
  let blockExTax = 0, blockTax = 0;
  for (let i = 0; i < details.length; i++) {
    const d = details[i];
    if (d.DtlType === "S") {
      Object.assign(d, {
        SubTotal: money(blockExTax), LocalSubTotal: money(blockExTax),
        SubTotalExTax: money(blockExTax), LocalSubTotalExTax: money(blockExTax),
        Tax: money(blockTax), LocalTax: money(blockTax), TaxCurrencyTax: money(blockTax),
        TaxableAmt: money(blockExTax), LocalTaxableAmt: money(blockExTax),
        TaxCurrencyTaxableAmt: money(blockExTax),
      });
      blockExTax = 0; blockTax = 0;
      continue;
    }
    if (d.DtlType === "P") continue;    // inside its package line's figure already
    if (d.SubTotal !== undefined) blockExTax = money(blockExTax + d.SubTotal);
    if (d.Tax !== undefined) blockTax = money(blockTax + d.Tax);
  }

  const net = money(totalExTax + totalTax);
  const header = {
    DocNo: docNo,
    DocDate: date,
    DebtorCode: debtorCode,
    DebtorName: clean(cust.name, 100),
    Description: "SALES ORDER",
    DisplayTerm: clean(cust.term, 30) || "C.O.D",
    // Left to the customer's own default, or blank. "KM/WJ" is not an
    // AutoCount sales agent - it is two technician initials joined together,
    // and writing it would put an invalid value on the document. Sales set the
    // agent when they review the draft.
    SalesAgent: clean(cust.agent, 12),
    InvAddr1: clean(cust.addr1, 100), InvAddr2: clean(cust.addr2, 100),
    InvAddr3: clean(cust.addr3, 100), InvAddr4: clean(cust.addr4, 100),
    Phone1: clean(cust.phone, 40),
    Attention: clean([contactName, contactNumber].filter(Boolean).join(" "), 100),
    CurrencyCode: CURRENCY, CurrencyRate: 1, ToTaxCurrencyRate: 1,
    Total: totalExTax, TotalExTax: totalExTax,
    TaxableAmt: totalExTax, LocalTaxableAmt: totalExTax, TaxCurrencyTaxableAmt: totalExTax,
    AnalysisNetTotal: totalExTax, LocalAnalysisNetTotal: totalExTax,
    Tax: totalTax, LocalTax: totalTax, TaxCurrencyTax: totalTax,
    ExTax: totalTax, LocalExTax: totalTax,
    NetTotal: net, LocalNetTotal: net, FinalTotal: net,
    Transferable: "T", Cancelled: "F", PrintCount: 0,
    InclusiveTax: "F", IsRoundAdj: "F", CalcDiscountOnUnitPrice: "F",
    RoundingMethod: 4, MultiPrice: "P1", SalesLocation: LOCATION,
    CanSync: "F", LastUpdate: 0,
    Guid: guid(),
  };

  return { header, details, docNo, totalExTax, totalTax, net, billedAsMisc };
}

// ---------------------------------------------------------------------------
// Write it. One transaction: the header, its lines, and nothing half-written.
// ---------------------------------------------------------------------------
// Columns that hold a code rather than free text. AutoCount checks these
// against other tables, and an empty string is not a valid code - leaving the
// column out entirely lets the default or NULL apply instead.
const CODED = new Set(["SalesAgent", "BranchCode", "ShipVia", "ProjNo", "DeptNo", "Area", "SalesExemptionNo"]);

// AutoCount's dates and times are Singapore wall-clock time, with no time zone
// stored. The SQL driver turns a JavaScript Date into UTC on the way in, so
// every date this file wrote landed eight hours early (found 11 Nov 2026):
// SO-2611-044, sent at 11:16, showed as created at 03:16, and the DocDate of
// SO-2611-039, sent on 10 Nov, read 9 Nov 16:00 - the day before. AutoCount's
// own documents sit at midnight on the right day. So each Date is moved by the
// server's own offset first, and the driver writes back exactly the wall-clock
// time the server sees. Reading is unaffected: docDate() in autocountRepo.js
// builds a date from its local parts, which come out the same either way.
function wallClock(d) {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000);
}

function insertSql(table, row) {
  const cols = Object.keys(row).filter((c) => !(CODED.has(c) && String(row[c] || "") === ""));
  return {
    sql: `INSERT INTO [${table}] (${cols.map((c) => `[${c}]`).join(", ")}) ` +
         `VALUES (${cols.map((c) => "@" + c).join(", ")})`,
    params: Object.fromEntries(cols.map((c) => [c, row[c] instanceof Date ? wallClock(row[c]) : row[c]])),
  };
}

async function createSalesOrder(payload, { dryRun = false } = {}) {
  if (!writebackEnabled() && !dryRun) {
    const e = new Error("Writing Sales Orders to AutoCount is switched off.");
    e.status = 403; throw e;
  }
  const built = await buildRows(payload);

  if (dryRun) {
    const docKey = await nextKey();
    const dryProblems = await preflight(built.details, built.header).catch((e) => [e.message]);
    return {
      dry_run: true,
      problems: dryProblems,
      doc_no: built.docNo,
      would_use_doc_key: docKey,
      header: built.header,
      details: keyedRows(built.details, docKey),
      billed_as_misc: built.billedAsMisc,
      totals: { ex_tax: built.totalExTax, tax: built.totalTax, net: built.net },
    };
  }

  // Keys are reserved from AutoCount's own counter inside the transaction (see
  // reserveKeys). A clash should now be impossible; if one still happens the
  // primary key refuses it, everything rolls back, and we try once more.
  const who = await resolveUser();

  const problems = await preflight(built.details, built.header);
  if (problems.length) {
    const e = new Error("AutoCount would reject this order: " + problems.join("; "));
    e.status = 400; throw e;
  }

  let lastError = null;
  for (let attempt = 1; attempt <= 4; attempt++) {
    let docKey = 0;
    try {
      // All of it or none of it: a line AutoCount refuses takes the header,
      // every line before it and the key reservation back out with it.
      await inTransaction(async (run) => {
        // The header and one key per line, as one block.
        docKey = await reserveKeys(run, 1 + built.details.length);
        const header = { DocKey: docKey, ...built.header,
          LastModified: new Date(), CreatedTimeStamp: new Date(),
          LastModifiedUserID: who, CreatedUserID: who };
        const h = insertSql("SO", header);
        await run(h.sql, h.params);
        for (const row of keyedRows(built.details, docKey)) {
          const q = insertSql("SODTL", row);
          await run(q.sql, q.params);
        }
      });
      return {
        dry_run: false,
        doc_no: built.docNo,
        doc_key: docKey,
        lines: built.details.length,
        billed_as_misc: built.billedAsMisc,
        totals: { ex_tax: built.totalExTax, tax: built.totalTax, net: built.net },
        attempts: attempt,
      };
    } catch (e) {
      lastError = e;
      const clash = /duplicate|primary key|unique/i.test(e.message || "");
      if (!clash) throw e;
      // Someone else took the key between reading and writing. Try again.
    }
  }
  throw new Error(`Could not allocate a document key after 4 tries: ${lastError && lastError.message}`);
}

module.exports = { createSalesOrder, buildRows, partNumberOf, NO_STOCK_ITEM, missingRequired, nextKey, reserveKeys, nextDocNo, writebackEnabled, keyedRows, KEY_TABLES, KEY_REG_ID,
  // Shared with the quotation (autocountQuotation.js).
  clean, noteLines, guid, insertSql };
