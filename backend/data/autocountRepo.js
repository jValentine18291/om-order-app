// data/autocountRepo.js
// ============================================================================
// AutoCount data source — READ-ONLY items, tailored to the AED_OUTBOARD schema
// (confirmed by inspect-autocount.js on 3 Jul 2026):
//   - Item     : ItemCode, Description, Desc2, ItemBrand, BaseUOM, IsActive
//   - ItemUOM  : ItemCode, UOM, Price, BarCode   (price lives here, per UOM)
//               Price1 = Contractor Price, Price6 = List Price
//
// Lookup matches the scanned/typed code against BOTH Item.ItemCode and
// ItemUOM.BarCode (spaces stripped, case-insensitive), preferring the base
// UOM's price row and active items.
//
// ORDER/SLIP writes are deliberately NOT implemented — those need the official
// AutoCount API and stay on SQLite.
// ============================================================================

const { query, execute } = require("./autocountConnection");

function mapItem(row) {
  if (!row) return null;
  const desc = row.Description || row.Desc2 || row.ItemCode;
  return {
    item_code:   row.ItemCode,
    barcode:     row.BarCode || row.ItemCode,
    description: desc,
    brand:       row.ItemBrand || "",
    uom:         row.UOM || row.BaseUOM || "UNIT",
    unit_price:  Number(row.Price ?? 0),
  };
}

// Tolerant lookup: exact normalized match on ItemCode or BarCode first;
// if nothing, fall back to a suffix match on ItemCode (mirrors SQLite repo).
async function findItem(code) {
  const raw = String(code || "").trim();
  if (!raw) return null;
  const norm = raw.replace(/\s+/g, "").toUpperCase();

  const baseSelect = `
    SELECT TOP 1
           i.ItemCode, i.Description, i.Desc2, i.ItemBrand, i.BaseUOM,
           u.UOM, u.Price, u.BarCode
      FROM Item i
      LEFT JOIN ItemUOM u ON u.ItemCode = i.ItemCode`;

  // Prefer: the item whose OWN CODE this is, then active items, then the
  // base-UOM price row.
  //
  // The code comes first since 2 Dec 2026. A barcode is typed in by hand in
  // AutoCount, and one was typed wrong: the EH12 Hedge Trimmer Attachment
  // (M1618UN EH12) carries "UZEN LHTZA 580720601" - the LHTZ-A head's item
  // code - as its barcode. Both rows matched, nothing ranked them, and a
  // technician who tapped the LHTZ-A got the EH12 on the slip. A tapped row
  // always sends the exact item code, so the code winning makes a stray
  // barcode harmless; a scanned barcode still finds its item, because no item
  // code is spelt like it.
  const preference = `
     ORDER BY CASE WHEN i.ItemCode = @raw THEN 0
                   WHEN REPLACE(UPPER(i.ItemCode), ' ', '') = @norm THEN 1
                   ELSE 2 END,
              CASE WHEN i.IsActive = 'T' THEN 0 ELSE 1 END,
              CASE WHEN u.UOM = i.BaseUOM THEN 0 ELSE 1 END`;

  // 1) Exact match on item code or barcode (normalized).
  let rows = await query(
    baseSelect + `
     WHERE REPLACE(UPPER(i.ItemCode), ' ', '') = @norm
        OR REPLACE(UPPER(ISNULL(u.BarCode, '')), ' ', '') = @norm` + preference,
    { norm, raw }
  );
  if (rows.length) return mapItem(rows[0]);

  // 2) Fallback: code ends with the scanned value (helps prefixed barcodes).
  rows = await query(
    baseSelect + `
     WHERE REPLACE(UPPER(i.ItemCode), ' ', '') LIKE '%' + @norm` + preference,
    { norm, raw }
  );
  return rows.length ? mapItem(rows[0]) : null;
}

// Full catalogue: active items with their base-UOM price.
async function listItems() {
  const rows = await query(`
    SELECT i.ItemCode, i.Description, i.Desc2, i.ItemBrand, i.BaseUOM,
           u.UOM, u.Price, u.BarCode
      FROM Item i
      LEFT JOIN ItemUOM u ON u.ItemCode = i.ItemCode AND u.UOM = i.BaseUOM
     WHERE i.IsActive = 'T'
     ORDER BY i.ItemCode`);
  return rows.map(mapItem);
}

// ---- Writes: NOT implemented (require the AutoCount API) --------------------
function notImplemented() {
  const e = new Error(
    "AutoCount write operations are not implemented (requires the AutoCount API/SDK). " +
    "Orders and service slips stay on the SQLite source."
  );
  e.status = 501;
  return e;
}
async function createOrder() { throw notImplemented(); }
async function getOrder() { throw notImplemented(); }
const slips = new Proxy({}, {
  get() { return () => { throw notImplemented(); }; },
});

module.exports = { findItem, listItems, createOrder, getOrder, slips };

// ============================================================================
// PRICE WRITE-BACK (the ONE deliberate write this repo performs).
//
// Fills in MISSING prices only: when staff key a price into the app for a part
// whose AutoCount price is 0/NULL, that price is written to the item's
// base-UOM row in ItemUOM at Sales Order creation.
//
// Safeguards:
//   - Only runs when AUTOCOUNT_PRICE_WRITEBACK=true (explicit opt-in switch)
//   - NEVER overwrites an existing non-zero AutoCount price (re-checked at
//     write time, inside the UPDATE's WHERE clause too)
//   - Updates exactly one row: the item's base-UOM price
//   - Every attempt (updated / skipped / failed) is logged by the caller
// ============================================================================

function writebackEnabled() {
  return String(process.env.AUTOCOUNT_PRICE_WRITEBACK || "false").toLowerCase() === "true";
}

// Update the base-UOM price for itemCode IF its current price is 0/NULL.
// Returns { status: "updated" | "skipped_has_price" | "skipped_not_found",
//           item_code, old_price, new_price }
const UNSTOCKED = require(require("path").join(
  __dirname, "..", "..", "frontend", "service-items.js"));
// The spellings the parts search shares with the parts books (spellingsOf).
const MACHINE_IPL = require(require("path").join(
  __dirname, "..", "..", "frontend", "machine-ipl.js"));

async function updateItemPriceIfMissing(itemCode, newPrice) {
  // Used by the Sales Order path: fills the Contractor price from what a
  // technician keyed on the slip, when AutoCount has no price for that part.
  //
  // NEVER A PLACEHOLDER CODE. John's call, 28 Sep 2026. A1 to A12 and MISC are
  // each ONE item standing for a different thing on every job, so the figure a
  // technician types against one is true for that job and nothing else. This
  // write never overwrites, so the FIRST technician to price a MISC line would
  // have set MISC's Contractor Price for good - and every later MISC part
  // would have come pre-priced at whatever that one happened to be.
  //
  // It became a live hazard on 26 Sep 2026, when these codes started asking
  // for a price: before that they arrived at 0 and the caller skipped them.
  //
  // Only the AUTOMATIC path is guarded. A person setting a price deliberately
  // on the Parts Diagram still can - A6 engine oil has a standing price and
  // that is a real thing to want - and this is not the function they use.
  if (UNSTOCKED.isUnstockedCode(itemCode)) {
    return {
      status: "skipped_placeholder", item_code: itemCode,
      old_price: null, new_price: Number(newPrice),
    };
  }
  //
  // The slip carries AutoCount's OWN item code, so resolving it is an exact
  // match on the full code and cannot land on the wrong variant the way a bare
  // diagram number can. Once resolved, the write is the same hardened one the
  // Parts Diagram uses, so this path also checks that a row actually changed
  // rather than assuming it did - it used to report "updated in AutoCount"
  // even when its own blank-price guard had blocked the write, and that log is
  // the only record there is.
  const norm = String(itemCode || "").replace(/\s+/g, "").toUpperCase();
  const rows = await query(
    `SELECT TOP 1 i.ItemCode FROM Item i
      WHERE REPLACE(UPPER(i.ItemCode), ' ', '') = @norm`,
    { norm }
  );
  if (!rows.length) {
    return { status: "skipped_not_found", item_code: itemCode, old_price: null, new_price: Number(newPrice) };
  }

  const r = await setMissingPrice(rows[0].ItemCode, "contractor", newPrice);
  const asSkip = {
    updated: "updated",
    already_priced: "skipped_has_price",
    no_uom_row: "skipped_no_uom_row",
    not_found: "skipped_not_found",
  };
  return {
    status: asSkip[r.status] || "skipped",
    item_code: r.item_code,
    old_price: r.old_price,
    new_price: r.new_price,
  };
}

// ============================================================================
// SET A MISSING PRICE (Parts Diagram -> Check Price -> Set price)
//
// This is a WRITE into the live accounting database, so it is deliberately
// narrow:
//
//   - Only fills a price that is currently blank or zero. It can never change
//     a price that already exists; the UPDATE re-checks that in its own WHERE
//     clause, so even a race with someone pricing the item in AutoCount at the
//     same moment loses safely rather than overwriting them.
//   - Takes the EXACT ItemCode that the price lookup already resolved, and
//     matches it exactly. getPartPrices has to search loosely (the IPL prints
//     "612912230" where AutoCount holds "SZEN 612912230C"), and a loose match
//     is fine for reading but completely unacceptable for writing - it could
//     price the wrong item. So the caller passes back the resolved code and
//     this never guesses.
//   - Updates exactly one column on exactly one row: the item's base-UOM row.
//   - Refuses to create an ItemUOM row that does not exist. That is a bigger
//     change than filling in a price and belongs in AutoCount.
//   - Reports rows-changed honestly instead of assuming success.
// ============================================================================

// The tier name arrives from the browser, so it must never reach the SQL text.
// It is looked up in this fixed table instead, and an unknown tier is rejected.
const PRICE_TIERS = {
  contractor: { column: "Price", label: "Contractor Price" },
  list: { column: "Price6", label: "List Price" },
};

// A fat-finger ceiling. A price is keyed by hand into an accounting system, so
// an extra digit is the realistic mistake; this stops the daft ones without
// getting in the way of a genuinely expensive part.
const MAX_PRICE = 100000;

async function setMissingPrice(exactItemCode, tier, newPrice) {
  const spec = PRICE_TIERS[String(tier || "").toLowerCase()];
  if (!spec) {
    const e = new Error("Unknown price type."); e.status = 400; throw e;
  }
  const code = String(exactItemCode || "").trim();
  if (!code) {
    const e = new Error("Missing item code."); e.status = 400; throw e;
  }
  const p = Number(newPrice);
  if (!Number.isFinite(p) || p <= 0) {
    const e = new Error("Enter a price greater than zero."); e.status = 400; throw e;
  }
  if (p > MAX_PRICE) {
    const e = new Error(`That price looks wrong (over ${MAX_PRICE}). Set it in AutoCount if it is correct.`);
    e.status = 400; throw e;
  }
  // Round to cents rather than trusting whatever the browser sent.
  const price = Math.round(p * 100) / 100;

  const rows = await query(
    `SELECT TOP 1 i.ItemCode, i.BaseUOM, u.UOM AS UomRow, u.${spec.column} AS CurrentPrice
       FROM Item i
       LEFT JOIN ItemUOM u ON u.ItemCode = i.ItemCode AND u.UOM = i.BaseUOM
      WHERE i.ItemCode = @code`,
    { code }
  );
  if (!rows.length) {
    return { status: "not_found", tier: spec.label, item_code: code, old_price: null, new_price: price };
  }
  const row = rows[0];
  const base = { tier: spec.label, item_code: row.ItemCode, new_price: price };

  if (row.UomRow === null || row.UomRow === undefined) {
    return { ...base, status: "no_uom_row", old_price: null };
  }
  const current = row.CurrentPrice === null || row.CurrentPrice === undefined ? 0 : Number(row.CurrentPrice);
  if (current > 0) {
    return { ...base, status: "already_priced", old_price: current };
  }

  const res = await execute(
    `UPDATE ItemUOM
        SET ${spec.column} = @price
      WHERE ItemCode = @code AND UOM = @uom
        AND (${spec.column} IS NULL OR ${spec.column} = 0)`,
    { price, code: row.ItemCode, uom: row.BaseUOM }
  );
  if (!res.rowsAffected) {
    // The guard in the WHERE clause held: someone priced it in between.
    return { ...base, status: "already_priced", old_price: null };
  }
  return { ...base, status: "updated", old_price: 0 };
}

// Change a price that AutoCount ALREADY has.
//
// Deliberately a separate function from setMissingPrice rather than a flag on
// it. That name is a promise - it cannot overwrite anything, and every caller
// relies on that without having to check how it was called. A flag would make
// the promise conditional on an argument, and the argument is the thing most
// likely to be got wrong. Two names, two behaviours, no reading required.
//
// Everything else is kept: the same tier table so no browser string reaches the
// SQL, the same fat-finger ceiling, the same exact-code rule, the same single
// base-UOM row. What it drops is the one guard that made the write safe, which
// is why the route above it lets exactly one person through.
async function overwritePrice(exactItemCode, tier, newPrice) {
  const spec = PRICE_TIERS[String(tier || "").toLowerCase()];
  if (!spec) { const e = new Error("Unknown price type."); e.status = 400; throw e; }
  const code = String(exactItemCode || "").trim();
  if (!code) { const e = new Error("Missing item code."); e.status = 400; throw e; }
  const p = Number(newPrice);
  if (!Number.isFinite(p) || p <= 0) {
    const e = new Error("Enter a price greater than zero."); e.status = 400; throw e;
  }
  if (p > MAX_PRICE) {
    const e = new Error(`That price looks wrong (over ${MAX_PRICE}). Set it in AutoCount if it is correct.`);
    e.status = 400; throw e;
  }
  const price = Math.round(p * 100) / 100;

  const rows = await query(
    `SELECT TOP 1 i.ItemCode, i.BaseUOM, u.UOM AS UomRow, u.${spec.column} AS CurrentPrice
       FROM Item i
       LEFT JOIN ItemUOM u ON u.ItemCode = i.ItemCode AND u.UOM = i.BaseUOM
      WHERE i.ItemCode = @code`,
    { code }
  );
  if (!rows.length) {
    return { status: "not_found", tier: spec.label, item_code: code, old_price: null, new_price: price };
  }
  const row = rows[0];
  const base = { tier: spec.label, item_code: row.ItemCode, new_price: price };
  if (row.UomRow === null || row.UomRow === undefined) {
    return { ...base, status: "no_uom_row", old_price: null };
  }
  const old = row.CurrentPrice === null || row.CurrentPrice === undefined ? 0 : Number(row.CurrentPrice);

  // Writing the same number again is not a change. Saying so stops a pointless
  // write to the accounting database and keeps the log honest about what
  // actually moved.
  if (old === price) {
    return { ...base, status: "unchanged", old_price: old };
  }

  const res = await execute(
    `UPDATE ItemUOM SET ${spec.column} = @price WHERE ItemCode = @code AND UOM = @uom`,
    { price, code: row.ItemCode, uom: row.BaseUOM }
  );
  // rowsAffected is read, never assumed: the UOM row was there a moment ago and
  // reporting a change that did not happen is the worst outcome here.
  if (!res.rowsAffected) {
    return { ...base, status: "no_uom_row", old_price: old };
  }
  return { ...base, status: "updated", old_price: old };
}
module.exports.overwritePrice = overwritePrice;

// ============================================================================
// SHELF LOCATION WRITE-BACK
// ============================================================================
// The third thing this app writes into AutoCount, after prices and Sales
// Orders. Admin only: when a part moves shelf, whoever moved it can correct it
// from the phone in front of the bin instead of remembering to do it later at
// a desk, which is how a location goes stale.
//
// It differs from the price write in one important way: a price may only ever
// be filled in when blank, but a location is MEANT to be changed - that is the
// whole point. So the safety is not "refuse if occupied", it is:
//   - exact ItemCode only, never a loose match (see the IPL variant rule:
//     848BE058B2 and 848BE058B2R are different parts)
//   - one column, on the one base-UOM row, and rowsAffected is read not assumed
//   - the old value is read first and shown to the person for confirmation,
//     and both values go in the log
//   - length checked against the column's ACTUAL width, read from the server
//
// Writing here bypasses AutoCount's own audit trail, so backend/location-
// updates.log is the only record of who moved what. Do not delete it.

function locationWritebackEnabled() {
  // On unless deliberately switched off. The other two write-backs default off
  // because they touch money; a shelf label does not, and John asked for this
  // one to work on deployment.
  return String(process.env.AUTOCOUNT_LOCATION_WRITEBACK || "true").toLowerCase() === "true";
}

// How wide ItemUOM.Shelf actually is, asked once and remembered. Guessing a cap
// would either reject a legitimate location or let the driver raise "String or
// binary data would be truncated", which tells the person at the bin nothing.
let shelfWidth = null;
async function shelfMaxChars() {
  if (shelfWidth !== null) return shelfWidth;
  try {
    const rows = await query(
      `SELECT CHARACTER_MAXIMUM_LENGTH AS Len
         FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_NAME = 'ItemUOM' AND COLUMN_NAME = 'Shelf'`
    );
    const n = rows.length ? Number(rows[0].Len) : 0;
    // -1 means varchar(max); treat anything unreadable as a conservative 20.
    shelfWidth = n === -1 ? 255 : (Number.isFinite(n) && n > 0 ? n : 20);
  } catch (_) {
    shelfWidth = 20;
  }
  return shelfWidth;
}

async function setPartShelf(exactItemCode, newShelf) {
  const code = String(exactItemCode || "").trim();
  if (!code) { const e = new Error("Missing item code."); e.status = 400; throw e; }

  // Trimmed, and inner runs of whitespace collapsed: "A1  -  3" and "A1 - 3"
  // are the same shelf and should not read as two.
  const shelf = String(newShelf === undefined || newShelf === null ? "" : newShelf)
    .replace(/\s+/g, " ").trim();
  if (!shelf) {
    const e = new Error("Enter a location. To clear one, do it in AutoCount.");
    e.status = 400; throw e;
  }
  const cap = await shelfMaxChars();
  if (shelf.length > cap) {
    const e = new Error(`A location can be at most ${cap} characters in AutoCount.`);
    e.status = 400; throw e;
  }

  const rows = await query(
    `SELECT TOP 1 i.ItemCode, i.BaseUOM, u.UOM AS UomRow, u.Shelf AS CurrentShelf
       FROM Item i
       LEFT JOIN ItemUOM u ON u.ItemCode = i.ItemCode AND u.UOM = i.BaseUOM
      WHERE i.ItemCode = @code`,
    { code }
  );
  if (!rows.length) {
    return { status: "not_found", item_code: code, old_shelf: null, new_shelf: shelf };
  }
  const row = rows[0];
  const base = { item_code: row.ItemCode, new_shelf: shelf };
  if (row.UomRow === null || row.UomRow === undefined) {
    return { ...base, status: "no_uom_row", old_shelf: null };
  }
  const current = row.CurrentShelf === null || row.CurrentShelf === undefined
    ? "" : String(row.CurrentShelf).trim();
  if (current === shelf) {
    return { ...base, status: "unchanged", old_shelf: current };
  }

  const res = await execute(
    `UPDATE ItemUOM SET Shelf = @shelf WHERE ItemCode = @code AND UOM = @uom`,
    { shelf, code: row.ItemCode, uom: row.BaseUOM }
  );
  if (!res.rowsAffected) {
    return { ...base, status: "no_uom_row", old_shelf: current };
  }
  return { ...base, status: "updated", old_shelf: current };
}

module.exports.locationWritebackEnabled = locationWritebackEnabled;
module.exports.setPartShelf = setPartShelf;

module.exports.PRICE_TIERS = PRICE_TIERS;
module.exports.setMissingPrice = setMissingPrice;

module.exports.writebackEnabled = writebackEnabled;
module.exports.updateItemPriceIfMissing = updateItemPriceIfMissing;

// ============================================================================
// DEBTOR (customer) search — read-only, for Company Name suggestions in the
// New Service form. Standard AutoCount layout: Debtor(AccNo, CompanyName).
// CONFIRM on first live test; adjust column names if the test errors.
// ============================================================================
async function searchDebtors(q, limit = 12) {
  const term = String(q || "").trim();
  if (!term) return [];
  const cap = Math.max(1, Math.min(20, Number(limit) || 12));
  const rows = await query(
    `SELECT TOP ${cap} AccNo, CompanyName
       FROM Debtor
      WHERE CompanyName LIKE '%' + @term + '%'
      ORDER BY CompanyName`,
    { term }
  );
  return rows.map((r) => ({ acc_no: r.AccNo, company: r.CompanyName }));
}
module.exports.searchDebtors = searchDebtors;

// THE CUSTOMER THIS NAME IS, if it is exactly one (John, 4 Dec 2026). Slip
// 00280 was registered as "WAH WAI CONTRACTOR" - AutoCount's own spelling of
// account 200-W0009 - but nobody tapped the suggestion, so it carried no
// account and its Sales Order went to Cash Sales. A name that IS a customer's
// name, ignoring capitals and spaces, now links to that customer.
//
// Every match is returned, not the first: two customers with one name is a
// question for a person, and the callers link only when there is exactly one.
async function findDebtorsByName(name) {
  const squashed = String(name || "").replace(/\s+/g, "").toUpperCase();
  if (squashed.length < 2) return [];
  const rows = await query(
    `SELECT TOP 5 AccNo, CompanyName
       FROM Debtor
      WHERE REPLACE(UPPER(LTRIM(RTRIM(CompanyName))), ' ', '') = @squashed
      ORDER BY AccNo`,
    { squashed }
  );
  return rows.map((r) => ({ acc_no: r.AccNo, company: r.CompanyName }));
}
module.exports.findDebtorsByName = findDebtorsByName;

// One customer in full, for the header of the Repair Quotation: the address to
// send it to, and the phone, fax and email the quotation prints.
//
// WHY "SELECT *" AND NOT A COLUMN LIST
// Every other query here names its columns, and this one deliberately does not.
// AutoCount installations differ in what the Debtor table calls these fields -
// Address1..4 against Address / Addr1, EmailAddress against Email, Phone1
// against Tel1 - and a named column that does not exist does not return null,
// it fails the whole query. That would take the quotation out entirely over a
// line of the address. One row, read once per quotation, is worth the width.
//
// So: take the row, then look for the first name that is actually there.
const DEBTOR_FIELDS = {
  company: ["CompanyName", "Company", "Name"],
  address1: ["Address1", "Addr1", "Address"],
  address2: ["Address2", "Addr2"],
  address3: ["Address3", "Addr3"],
  address4: ["Address4", "Addr4"],
  postcode: ["PostCode", "Postcode", "PostalCode", "ZipCode"],
  phone: ["Phone1", "Tel1", "Phone", "Tel"],
  fax: ["Fax1", "Fax", "FaxNo"],
  email: ["EmailAddress", "Email", "EMail", "Email1"],
  attention: ["Attention", "ContactPerson", "Contact"],
};

function pick(row, names) {
  // Case-insensitively, because column casing varies between installations.
  const keys = Object.keys(row);
  for (const want of names) {
    const hit = keys.find((k) => k.toLowerCase() === want.toLowerCase());
    // Collapsed to one line. These fields are typed by hand in AutoCount and
    // some carry line breaks - OCS GROUP's Attention is two contacts on two
    // lines - which would come through as a control character in the middle of
    // a PDF text run.
    if (hit && row[hit] != null && String(row[hit]).trim()) {
      return String(row[hit]).replace(/\s+/g, " ").trim();
    }
  }
  return "";
}

async function getDebtor(accNo) {
  const acc = String(accNo || "").trim();
  if (!acc) return null;
  const rows = await query("SELECT TOP 1 * FROM Debtor WHERE AccNo = @acc", { acc });
  if (!rows.length) return null;
  const r = rows[0];
  const out = { acc_no: acc };
  for (const [key, names] of Object.entries(DEBTOR_FIELDS)) out[key] = pick(r, names);
  // The address as it is printed: the lines that exist, in order, with the
  // postcode joined onto the last one the way a Singapore address reads.
  const lines = [out.address1, out.address2, out.address3, out.address4].filter(Boolean);
  if (out.postcode) {
    const last = lines.length ? lines[lines.length - 1] : "";
    if (last && !last.includes(out.postcode)) lines[lines.length - 1] = `${last} ${out.postcode}`;
    else if (!last) lines.push(out.postcode);
  }
  out.address_lines = lines;
  return out;
}
module.exports.getDebtor = getDebtor;

// ============================================================================
// FIND PART — read-only part search + stock info for the Find Part screen.
// Balance = SUM(StockDTL.Qty) per item (confirmed against live data: opening
// balance + transaction rows; this is how AutoCount derives stock balance).
// Shelf comes from ItemUOM (base-UOM row).
// ============================================================================

// Search by description (or code) for the suggestion list.
// The search is split into words and EVERY word must match somewhere in
// Description, Desc2 (AutoCount's 2nd description line, typically the machine
// model e.g. "BK3410"), or the item code. So "BK3410 Recoil" finds an item
// with Description "Recoil Assy 2-58" and Desc2 "BK3410".
//
// A CODE BEATS A MENTION. Typing "A8" puts the A8 item at the top rather than
// somewhere down a list of parts whose descriptions happen to contain those
// characters - which is what a technician typing a code they already know
// means by it. Exact code first, then codes starting with it, then everything
// else by description.
//
// The ordering is done in SQL and not afterwards, because only the top rows
// come back: re-sorting them here would tidy a page the right answer had
// already fallen off the bottom of.
// `fit` is what the technician is standing in front of, when there is one:
//
//   fit.prefer  part numbers out of this machine's own parts book
//   fit.brand   the brand's parts prefix, "SHUQ" for a Husqvarna machine
//
// Both only reorder. Nothing is dropped for failing to match, because the
// search box is how a technician adds anything at all - oil, A8 SPARE PARTS,
// a part that cross-fits from another model - and a part sorted low is still
// found where a part filtered out is not.
//
// The ordering happens before TOP, so a machine's own parts are in the fifteen
// that come back rather than sorted within them. That is the whole point:
// ranking after the fact could not rescue a part the cap had already cut.
// The query, built apart from the running of it.
//
// Separated so a test can read the SQL without a SQL Server to send it to -
// this is the one query in the app whose text is assembled from what the
// caller passed, and the failures it can have (a CASE with no WHEN, a
// parameter named but never supplied) are failures of the TEXT.
function buildPartsSearchSql(q, limit = 15, fit = {}) {
  const term = String(q || "").trim();
  if (!term) return null;
  const cap = Math.max(1, Math.min(20, Number(limit) || 15));

  const words = term.split(/\s+/).slice(0, 6); // sane cap on word count
  const params = { exact: term.replace(/\s+/g, "").toUpperCase() };
  // One reading's words, each of which has to appear somewhere. `p` keeps the
  // first reading's parameters named as they always were (@w0, @n0 ...).
  const wordTests = (ws, p) => ws.map((w, idx) => {
    params[`${p}w${idx}`] = w;
    params[`${p}n${idx}`] = w.replace(/\s+/g, "").toUpperCase();
    // The word's other spellings (9 Oct 2026, John): "carburetor" finds a
    // "Carburettor" too. The same groups the parts books are read with -
    // see spellingsOf in machine-ipl.js.
    const others = MACHINE_IPL.spellingsOf(w).filter((s) => s !== w.toUpperCase());
    const alt = others.map((s, j) => {
      params[`${p}w${idx}s${j}`] = s;
      return `\n           OR i.Description LIKE '%' + @${p}w${idx}s${j} + '%'`;
    }).join("");
    return `( i.Description LIKE '%' + @${p}w${idx} + '%'${alt}
           OR i.Desc2 LIKE '%' + @${p}w${idx} + '%'
           OR REPLACE(UPPER(i.ItemCode), ' ', '') LIKE '%' + @${p}n${idx} + '%' )`;
  });
  let conditions = wordTests(words, "");
  // And the term's other NAMES (9 Oct 2026): "air filter" also finds what
  // AutoCount calls "Element" or "Air Cleaner" - the BK3410's air filter is
  // "Element 2-102" - but never an antivibration element. See termReadings in
  // machine-ipl.js, which the parts books are read with too.
  const others = MACHINE_IPL.termReadings(words.join(" ")).slice(1);
  if (others.length) {
    const readings = [`( ${conditions.join("\n        AND ")} )`].concat(others.map((r, ri) => {
      const not = (r.notWith || []).map((x, k) => {
        params[`r${ri}x${k}`] = x;
        return `i.Description NOT LIKE '%' + @r${ri}x${k} + '%'`;
      });
      return `( ${wordTests(r.words.slice(0, 6), `r${ri}`).concat(not).join("\n        AND ")} )`;
    }));
    conditions = [`( ${readings.join("\n        OR ")} )`];
  }

  // Spaces AND dashes, because neither is written consistently: the book has
  // "590 53 64-02" and AutoCount has its own idea of where the spaces go.
  const CODE = `REPLACE(REPLACE(UPPER(i.ItemCode), ' ', ''), '-', '')`;

  // A machine's own part, allowing for the aftermarket equivalents the
  // catalogue carries beside the genuine ones - "M1912GC 522664401R" is the
  // same part as "SHUQ 522664401" and a technician fitting one is fitting the
  // other. Loose here is right: this only decides what sorts first.
  const prefer = [...new Set((fit.prefer || [])
    .map((n) => String(n || "").toUpperCase().replace(/[^A-Z0-9]/g, ""))
    .filter(Boolean))].slice(0, 25);
  const preferTests = prefer.map((n, idx) => {
    params[`pf${idx}`] = n;
    return `${CODE} LIKE '%' + @pf${idx} OR ${CODE} LIKE '%' + @pf${idx} + 'R'`;
  });

  // The model written on the machine, against the model AutoCount records for
  // the part in Desc2. This is the best of the three: it covers most of the
  // catalogue and it is maintained by the workshop.
  //
  // Desc2 names more than one model often enough to matter - "365, 372XP",
  // "160ZR/ZF" - so it is cut into its models and each is compared whole.
  // Commas, slashes, ampersands AND spaces all separate, which is what lets
  // "725DT Kubota Engine" answer to "725DT". The extra words that leaves
  // behind ("KUBOTA", "ENGINE") can never match, because a model word has to
  // carry a digit or come from a matched parts book to be sent at all.
  //
  // Hyphens are REMOVED rather than treated as a separator: they sit inside a
  // model name, not between two of them. AutoCount holds the trimmer head as
  // "LHTZ-A", and splitting there would leave "LHTZ" and "A" - two fragments
  // that name nothing.
  const D2 = `',' + REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(UPPER(ISNULL(i.Desc2, '')),
              '-', ''), '/', ','), '&', ','), ' ', ','), ',,', ',') + ','`;
  const models = [...new Set((fit.models || [])
    .map((m) => String(m || "").toUpperCase().replace(/[^A-Z0-9.]/g, ""))
    .filter((m) => m.length >= 3))].slice(0, 8);
  const modelTests = models.map((m, idx) => {
    params[`md${idx}`] = m;
    return `${D2} LIKE '%,' + @md${idx} + ',%'`;
  });

  // THE EQUIVALENT MODEL's parts (9 Oct 2026, John): a 532RBS on the bench
  // also lists what AutoCount files under the BK3410, below its own and above
  // the rest of the brand. See EQUIVALENTS in machine-types.js.
  const also = [...new Set((fit.also || [])
    .map((m) => String(m || "").toUpperCase().replace(/[^A-Z0-9.]/g, ""))
    .filter((m) => m.length >= 3 && !models.includes(m)))].slice(0, 6);
  const alsoTests = also.map((m, idx) => {
    params[`eq${idx}`] = m;
    return `${D2} LIKE '%,' + @eq${idx} + ',%'`;
  });

  const brand = String(fit.brand || "").toUpperCase().replace(/[^A-Z]/g, "");
  if (brand) params.brand = brand;

  // The A-series service items - A6 "Change engine oil", A7 "Warehouse
  // Service", A8 "Spare Parts Of Equipment" and the rest of them.
  //
  // These are not parts of any machine, so fitting has nothing to say about
  // them, and yet the fit ranking was burying them: on a Zenoah brushcutter,
  // typing "A8" put three Zenoah codes that merely CONTAIN "A8" above A8
  // SPARE PARTS itself, and "A7" put two above A7 SVR WAREHOUSE. A technician
  // typing that has named the item exactly, so it goes first.
  //
  // Only when the TERM names one. "A" on its own does not - the digit is
  // required - and neither does "oil", so searching by description still
  // ranks by fit exactly as it did. Everything else about the order is
  // unchanged; this only inserts a rank above the machine's own parts, for a
  // search that could not have been meant for them.
  // Set only when it is used: an unused placeholder is harmless, but a
  // parameter with no placeholder is the kind of mismatch this query has been
  // taken down by before.
  // The FIRST word, so "A7 warehouse" still names A7 - the whole term with the
  // spaces taken out would be "A7WAREHOUSE", which is not the start of any
  // code and would quietly promote nothing.
  const acode = String(words[0] || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const servicePrefix = /^A\d/.test(acode);
  if (servicePrefix) params.acode = acode;

  // With no machine to fit to - Find Part, or the popup before a machine is
  // picked - there is nothing to rank by, and the rank has to disappear from
  // the ORDER BY rather than become a constant.
  //
  // "ORDER BY 2" is not the constant 2 to SQL Server. It is either rejected
  // outright or read as "sort by the second column", and neither is what was
  // meant. It shipped once and took Find Part down with it: the route turns a
  // failed query into an empty result, so a broken search looks exactly like a
  // search that found nothing.
  //
  // In the SELECT list a constant is ordinary and stays, so every row still
  // comes back carrying its rank.
  const own = [...preferTests, ...modelTests];
  const whens = [
    // Above the machine's own parts, and only for a term that named it.
    servicePrefix ? `WHEN ${CODE} LIKE @acode + '%' THEN -1` : "",
    own.length ? `WHEN ${own.join(" OR ")} THEN 0` : "",
    // Half a step, so the ranks either side keep the numbers the screen and
    // the tests already know: 0 its own, 1 its brand, 2 the rest.
    alsoTests.length ? `WHEN ${alsoTests.join(" OR ")} THEN 0.5` : "",
    brand ? `WHEN ${CODE} LIKE @brand + '%' THEN 1` : "",
  ].filter(Boolean);
  const fitRank = whens.length ? `CASE ${whens.join(" ")} ELSE 2 END` : "2";
  const fitOrder = whens.length ? `${fitRank},
               ` : "";

  // The balance joins on i.ItemCode exactly - see getStockBalances for why
  // that is safe here and why normalizing would not be: these codes come out
  // of Item, not off somebody's keyboard.
  const sql =
    `SELECT TOP ${cap}
            i.ItemCode,
            COALESCE(NULLIF(i.Description, ''), NULLIF(i.Desc2, ''), i.ItemCode) AS Descr,
            NULLIF(i.Desc2, '') AS Desc2,
            i.BaseUOM,
            (SELECT SUM(s.Qty) FROM StockDTL s WHERE s.ItemCode = i.ItemCode) AS BalQty,
            ${fitRank} AS FitRank
       FROM Item i
      WHERE i.IsActive = 'T'
        AND UPPER(i.ItemCode) ${fit.units ? "LIKE" : "NOT LIKE"} 'U%'
        AND ${conditions.join("\n        AND ")}
      ORDER BY ${fitOrder}CASE
                 WHEN REPLACE(UPPER(i.ItemCode), ' ', '') = @exact THEN 0
                 WHEN REPLACE(UPPER(i.ItemCode), ' ', '') LIKE @exact + '%' THEN 1
                 ELSE 2
               END,
               Descr`;
  return { sql, params };
}

async function searchParts(q, limit = 15, fit = {}) {
  const built = buildPartsSearchSql(q, limit, fit);
  if (!built) return [];
  const rows = await query(built.sql, built.params);
  return rows.map((r) => ({
    item_code: r.ItemCode,
    description: r.Descr,
    desc2: r.Desc2 && r.Desc2 !== r.Descr ? r.Desc2 : "",
    uom: r.BaseUOM || "",
    bal_qty: r.BalQty === null || r.BalQty === undefined ? 0 : Number(r.BalQty),
    // 0 this machine's own part, 0.5 its equivalent model's, 1 same brand,
    // 2 everything else. The screen marks 0 and 0.5 so a technician can see
    // WHY it is at the top.
    fit: Number(r.FitRank),
  }));
}

// ITEM PACKAGES (John, 27 Oct 2026): AutoCount's Package / PackageDTL - a set
// of items sold as one, at one price ("SZEN 140082002 Cleaner Assy 4-35",
// $12.30 for four parts). Technicians pick one when adding parts and it goes on
// the machine as ONE line, his choice.
//
// A package has no stock of its own: its items do. How many whole packages
// could be made up today is the item that runs out first - floor(stock / qty
// needed) across its items - and that is the figure the picker shows.
async function packagesWhere(where, params, cap) {
  const rows = await query(
    `SELECT TOP ${cap} p.DocKey, p.PackageCode, p.Description, p.UnitPrice, p.UserUOM
       FROM Package p
      WHERE p.IsActive = 'T' AND ${where}
      ORDER BY p.PackageCode`,
    params
  );
  if (!rows.length) return [];
  const keys = {};
  rows.forEach((r, i) => { keys[`k${i}`] = r.DocKey; });
  const items = await query(
    `SELECT d.DocKey, d.Seq, d.ItemCode, d.Description, d.UOM, d.Qty, d.UnitPrice,
            (SELECT SUM(s.Qty) FROM StockDTL s WHERE s.ItemCode = d.ItemCode) AS BalQty
       FROM PackageDTL d
      WHERE d.DocKey IN (${rows.map((_, i) => `@k${i}`).join(",")})
      ORDER BY d.DocKey, d.Seq`,
    keys
  );
  return rows.map((r) => {
    const mine = items.filter((d) => String(d.DocKey) === String(r.DocKey));
    const sets = mine.length ? Math.max(0, Math.min(...mine.map((d) =>
      Number(d.Qty) > 0 ? Math.floor((Number(d.BalQty) || 0) / Number(d.Qty)) : Infinity))) : 0;
    return {
      item_code: r.PackageCode,
      description: r.Description || r.PackageCode,
      uom: r.UserUOM || "SET",
      unit_price: Number(r.UnitPrice) || 0,
      bal_qty: Number.isFinite(sets) ? sets : 0,
      is_package: true,
      package_dockey: Number(r.DocKey),
      items: mine.map((d) => ({
        item_code: d.ItemCode, description: d.Description || d.ItemCode, uom: d.UOM || "",
        qty: Number(d.Qty) || 0, unit_price: Number(d.UnitPrice) || 0,
      })),
    };
  });
}

// Every word typed has to appear in the code or the description, as part
// searches do.
async function searchPackages(q, limit = 5) {
  const words = String(q || "").trim().split(/\s+/).filter(Boolean).slice(0, 6);
  if (!words.length) return [];
  const params = {};
  const where = words.map((w, i) => {
    params[`w${i}`] = w;
    params[`n${i}`] = w.replace(/\s+/g, "").toUpperCase();
    return `( p.Description LIKE '%' + @w${i} + '%'
           OR REPLACE(UPPER(p.PackageCode), ' ', '') LIKE '%' + @n${i} + '%' )`;
  }).join(" AND ");
  return packagesWhere(where, params, Math.max(1, Math.min(10, Number(limit) || 5)));
}

// One package by its exact code, spaces ignored - what a tap on a package row
// adds. Never a fuzzy match: a package must not stand in for a part.
async function findPackage(code) {
  const norm = String(code || "").replace(/\s+/g, "").toUpperCase();
  if (!norm) return null;
  const rows = await packagesWhere("REPLACE(UPPER(p.PackageCode), ' ', '') = @norm", { norm }, 1);
  return rows[0] || null;
}
module.exports.searchPackages = searchPackages;
module.exports.findPackage = findPackage;

// The machines themselves, not their parts. Machine units are the U-prefixed
// item codes - UHUQ, UZEN, UPUL and so on - which is what separates a unit
// from the thousands of spares that would otherwise drown the list.
//
// Same word-by-word matching as searchParts: every word typed has to appear
// somewhere, so "husq 525" finds the 525 Husqvarnas without the order of the
// words mattering.
async function searchMachines(q, limit = 15) {
  const term = String(q || "").trim();
  if (!term) return [];
  const cap = Math.max(1, Math.min(20, Number(limit) || 15));

  const words = term.split(/\s+/).slice(0, 6);
  const params = {};
  const conditions = words.map((w, idx) => {
    params[`w${idx}`] = w;
    params[`n${idx}`] = w.replace(/\s+/g, "").toUpperCase();
    return `( i.Description LIKE '%' + @w${idx} + '%'
           OR i.Desc2 LIKE '%' + @w${idx} + '%'
           OR REPLACE(UPPER(i.ItemCode), ' ', '') LIKE '%' + @n${idx} + '%' )`;
  });

  const rows = await query(
    `SELECT TOP ${cap}
            i.ItemCode,
            COALESCE(NULLIF(i.Description, ''), NULLIF(i.Desc2, ''), i.ItemCode) AS Descr,
            NULLIF(i.Desc2, '') AS Desc2
       FROM Item i
      WHERE i.IsActive = 'T'
        -- Machine units. searchParts takes exactly what this leaves, so
        -- between them the two cover the catalogue with no overlap and no gap:
        -- a whole brushcutter is never offered as a spare part for one.
        AND UPPER(i.ItemCode) LIKE 'U%'
        AND ${conditions.join("\n        AND ")}
      ORDER BY Descr`,
    params
  );
  return rows.map((r) => ({
    item_code: r.ItemCode,
    description: r.Descr,
    desc2: r.Desc2 && r.Desc2 !== r.Descr ? r.Desc2 : "",
  }));
}
module.exports.searchMachines = searchMachines;

// What AutoCount calls the kind of machine a model is - its ItemCategory.
//
// For models not on John's list in machine-types.js. The field holds readable
// words (CHAINSAW, LEAF BLOWER, RIDE-ON MOWER), so nothing needs decoding.
//
// ONE MATCH OR NOTHING
// Sales type the model alone, so this looks the model up as text. A term that
// finds several machines is refused rather than guessed at: "525" matches a
// brushcutter, two blowers and two trimmers, and the wrong one of those on a
// customer's quotation is worse than no type at all. It also refuses when the
// matches disagree about the category - which is the same question asked of
// the data rather than of the code.
//
// Whole words only, for the same reason machine-types.js matches whole words:
// EBZ5100 must not be found by searching EBZ51.
async function machineCategory(modelText) {
  const tokens = String(modelText || "")
    .toUpperCase().split(/[^A-Z0-9]+/).filter((t) => t.length >= 3 && /[0-9]/.test(t));
  if (!tokens.length) return "";

  for (const t of tokens) {
    const rows = await query(
      `SELECT DISTINCT LTRIM(RTRIM(i.ItemCategory)) AS cat
         FROM Item i
        WHERE i.IsActive = 'T'
          AND UPPER(i.ItemCode) LIKE 'U%'
          AND i.ItemCategory IS NOT NULL AND i.ItemCategory <> ''
          -- The code reads "UZEN EBZ5100(AS) 966488802": the model is one
          -- space-separated part of it, so the token has to sit on a boundary
          -- rather than anywhere inside.
          AND ' ' + REPLACE(REPLACE(REPLACE(UPPER(i.ItemCode), '(', ' '), ')', ' '), '-', ' ') + ' '
              LIKE '% ' + @t + ' %'`,
      { t }
    );
    if (rows.length === 1 && rows[0].cat) return rows[0].cat;
    // Several categories for one model: ambiguous, so say nothing and try the
    // next token rather than picking one.
  }
  return "";
}
module.exports.machineCategory = machineCategory;

// WHICH OF OUR MACHINES A TYPED MODEL IS - John, 9 Oct 2026. Sales often type
// the model rather than pick it from the list ("532RBS - 1/3" on slip 00150),
// and a machine with no item code had no brand unless a parts book happened to
// match it - so its own brand's parts did not come first in the search.
//
// Looked up live among the machine units (codes starting U), by the MODEL
// NUMBER only: "532RBS" against "UHUQ 532RBS 967...", never against the whole
// "Husqvarna 532RBS Backpack Brushcutter". So a model added to AutoCount is
// recognised the day it is added, with no list here to keep up.
//
// A word counts only if it carries a digit and is 3+ long, and it has to sit
// on a boundary in the code, as machineCategory's does. When the units it
// finds disagree about the brand, it is no answer - one brand or nothing.
const lookupCache = new Map();
const LOOKUP_TTL_MS = 60 * 60 * 1000;
async function lookupMachineModel(text) {
  const tokens = String(text || "")
    .toUpperCase().split(/[^A-Z0-9]+/).filter((t) => t.length >= 3 && /[0-9]/.test(t)).slice(0, 4);
  for (const t of tokens) {
    const hit = lookupCache.get(t);
    let rows;
    if (hit && Date.now() - hit.at < LOOKUP_TTL_MS) rows = hit.rows;
    else {
      rows = await query(
        `SELECT TOP 20 i.ItemCode, LTRIM(RTRIM(ISNULL(i.ItemCategory, ''))) AS cat
           FROM Item i
          WHERE i.IsActive = 'T'
            AND UPPER(i.ItemCode) LIKE 'U%'
            AND ' ' + REPLACE(REPLACE(REPLACE(UPPER(i.ItemCode), '(', ' '), ')', ' '), '-', ' ') + ' '
                LIKE '% ' + @t + ' %'`,
        { t }
      );
      lookupCache.set(t, { at: Date.now(), rows });
    }
    if (!rows.length) continue;
    const prefixes = [...new Set(rows.map((r) => String(r.ItemCode).trim().split(/\s+/)[0].toUpperCase()))];
    if (prefixes.length !== 1 || !/^U[A-Z]{2,5}$/.test(prefixes[0])) continue;
    const cats = [...new Set(rows.map((r) => r.cat).filter(Boolean))];
    return {
      model: t,
      unit_prefix: prefixes[0],
      parts_prefix: "S" + prefixes[0].slice(1),
      category: cats.length === 1 ? cats[0] : "",
      item_code: rows.length === 1 ? String(rows[0].ItemCode).trim() : "",
    };
  }
  return null;
}
module.exports.lookupMachineModel = lookupMachineModel;

// What is on a shelf. The shelf lives on the item's BASE-UOM row, which is the
// same row setPartShelf writes to - ask any other row and the answer would be
// blank for most items.
//
// Matched as a PREFIX, not an exact string: typing "R4" should show the whole
// of rack R4 rather than nothing, which is what you want when you are standing
// in front of it. Spaces are stripped from both sides of the comparison for
// the same reason setPartShelf collapses them - "R4 E1" and "R4E1" are one
// place, however it was typed in.
//
// Returns the total as well as the page, because "50 parts" and "50 of 300"
// mean very different things to someone checking a shelf against a list.
async function partsByShelf(shelf, limit = 100) {
  const norm = String(shelf || "").replace(/\s+/g, "").toUpperCase();
  if (!norm) return { total: 0, results: [] };
  const cap = Math.max(1, Math.min(200, Number(limit) || 100));

  const where =
    `WHERE i.IsActive = 'T'
       AND u.Shelf IS NOT NULL
       AND REPLACE(UPPER(u.Shelf), ' ', '') LIKE @norm + '%'`;
  const from =
    `FROM Item i
     INNER JOIN ItemUOM u ON u.ItemCode = i.ItemCode AND u.UOM = i.BaseUOM`;

  const counted = await query(`SELECT COUNT(*) AS n ${from} ${where}`, { norm });
  const total = counted.length ? Number(counted[0].n) : 0;

  // The balance is matched on the item code EXACTLY, not normalized. The same
  // rule getStockBalances follows and for the same reason: these codes come
  // straight out of Item rather than from someone typing, so the comparison is
  // indexable. Normalizing here - as getPartStock has to, for a typed code -
  // would turn one query into a full scan of the stock-movement table for
  // every row on the shelf.
  const rows = await query(
    `SELECT TOP ${cap}
            i.ItemCode,
            COALESCE(NULLIF(i.Description, ''), NULLIF(i.Desc2, ''), i.ItemCode) AS Descr,
            u.Shelf,
            i.BaseUOM,
            (SELECT SUM(s.Qty) FROM StockDTL s WHERE s.ItemCode = i.ItemCode) AS BalQty
       ${from}
       ${where}
      ORDER BY u.Shelf, Descr`,
    { norm }
  );
  return {
    total,
    results: rows.map((r) => ({
      item_code: r.ItemCode,
      description: r.Descr,
      shelf: r.Shelf || "",
      uom: r.BaseUOM || "",
      // No stock movements at all reads as zero, which is what it means on a
      // shelf: nothing there.
      bal_qty: r.BalQty === null || r.BalQty === undefined ? 0 : Number(r.BalQty),
    })),
  };
}
module.exports.partsByShelf = partsByShelf;

// Full stock card for one part: code, description, shelf, balance qty.
async function getPartStock(code) {
  const norm = String(code || "").replace(/\s+/g, "").toUpperCase();
  if (!norm) return null;
  const rows = await query(
    `SELECT TOP 1
            i.ItemCode,
            COALESCE(NULLIF(i.Description, ''), NULLIF(i.Desc2, ''), i.ItemCode) AS Descr,
            NULLIF(i.Desc2, '') AS Desc2,
            i.BaseUOM,
            u.Shelf,
            (SELECT SUM(s.Qty) FROM StockDTL s
              WHERE REPLACE(UPPER(s.ItemCode), ' ', '') = REPLACE(UPPER(i.ItemCode), ' ', '')
            ) AS BalQty
       FROM Item i
       LEFT JOIN ItemUOM u ON u.ItemCode = i.ItemCode AND u.UOM = i.BaseUOM
      WHERE REPLACE(UPPER(i.ItemCode), ' ', '') = @norm`,
    { norm }
  );
  if (!rows.length) return null;
  const r = rows[0];
  return {
    item_code: r.ItemCode,
    description: r.Descr,
    desc2: r.Desc2 && r.Desc2 !== r.Descr ? r.Desc2 : "",
    shelf: r.Shelf || "",
    uom: r.BaseUOM || "",
    bal_qty: r.BalQty === null || r.BalQty === undefined ? 0 : Number(r.BalQty),
  };
}

// Stock balances for a LIST of parts in one round trip, for the Orders list.
// getPartStock exists for one part typed by a person, so it matches the code
// case-insensitively with spaces stripped - which SQL Server cannot index, and
// costs a full scan of the stock-movement table. Fine once; ruinous in a loop.
//
// Here the codes were stored by the app AND CAME FROM AUTOCOUNT in the first
// place (the search resolved them before the request was saved), so they are
// matched exactly and the whole list is one indexed query.
async function getStockBalances(codes) {
  const list = [...new Set((codes || []).map((c) => String(c || "").trim()).filter(Boolean))];
  const out = new Map();
  // Chunked well under SQL Server's parameter limit; one chunk in practice.
  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100);
    const params = {};
    chunk.forEach((c, j) => { params[`c${j}`] = c; });
    const rows = await query(
      `SELECT i.ItemCode,
              COALESCE(NULLIF(i.Description, ''), NULLIF(i.Desc2, ''), i.ItemCode) AS Descr,
              (SELECT SUM(s.Qty) FROM StockDTL s WHERE s.ItemCode = i.ItemCode) AS BalQty
         FROM Item i
        WHERE i.ItemCode IN (${chunk.map((_, j) => `@c${j}`).join(",")})`,
      params
    );
    for (const r of rows) {
      out.set(r.ItemCode, {
        description: r.Descr,
        bal_qty: r.BalQty === null || r.BalQty === undefined ? 0 : Number(r.BalQty),
      });
    }
  }
  return out;
}
// ---- What is already on order from a supplier ------------------------------
// "Has this been ordered already?" - asked at the moment someone is about to
// request more. The answer lives in AutoCount's Purchase Orders, which this
// app had never read before, so NOTHING about their shape is assumed: the
// tables and columns are looked up in the catalog once and the query is built
// from what is actually there.
//
// If the shape is not what we expect, this returns null and the app shows
// nothing rather than a number that might be wrong - a wrong "already on
// order" is worse than no answer, because it stops a real order being placed.
// backend/inspect-po.js prints what is there, for when that happens.
let poShape;   // undefined = not looked up yet, null = unusable

async function purchaseOrderShape() {
  if (poShape !== undefined) return poShape;
  try {
    const cols = await query(
      `SELECT TABLE_NAME, COLUMN_NAME
         FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_NAME IN ('PO', 'PODTL')`
    );
    const of = (t) => new Set(
      cols.filter((c) => String(c.TABLE_NAME).toUpperCase() === t)
          .map((c) => String(c.COLUMN_NAME))
    );
    const master = of("PO"), detail = of("PODTL");
    const has = (set, name) => [...set].find((c) => c.toLowerCase() === name.toLowerCase());

    const dtlItem = has(detail, "ItemCode");
    const dtlDoc = has(detail, "DocKey");
    const dtlQty = has(detail, "Qty");
    const mDoc = has(master, "DocKey");
    const mNo = has(master, "DocNo");
    if (!dtlItem || !dtlDoc || !dtlQty || !mDoc || !mNo) { poShape = null; return poShape; }

    // Outstanding, in order of preference. AutoCount spells the transferred
    // column both ways depending on version, hence both spellings.
    const outstanding = has(detail, "OutstandingQty");
    const transferred = has(detail, "TransferedQty") || has(detail, "TransferredQty");
    poShape = {
      dtlItem, dtlDoc, dtlQty, mDoc, mNo,
      outstanding, transferred,
      cancelled: has(master, "Cancelled"),
      docDate: has(master, "DocDate"),
      // For the Purchase Orders screen. All optional: a column that is not
      // there simply does not appear, rather than taking the whole screen down
      // with it. AutoCount names the supplier differently by version, so both
      // the readable name and the code are looked for.
      creditorName: has(master, "CompanyName") || has(master, "CreditorName"),
      creditorCode: has(master, "CreditorCode") || has(master, "SupplierCode"),
      dtlDesc: has(detail, "Description") || has(detail, "Desc"),
      dtlUom: has(detail, "UOM"),
      // The order the lines are IN. AutoCount keeps its own sequence, and that
      // is the order the PO was entered and printed in - which is the order
      // anyone checking a screen against the paper copy expects.
      //
      // Seq first, because it is the one that follows a line if the order is
      // rearranged afterwards. DtlKey last: it is the row's identity rather
      // than its position, so it only agrees with the printed order while
      // nobody has reordered anything - still far better than alphabetical.
      dtlSeq: has(detail, "Seq") || has(detail, "LineNo") || has(detail, "Numbering")
              || has(detail, "RowNo") || has(detail, "DtlKey"),
    };
  } catch (e) {
    console.error("[purchase orders] could not read the schema:", e.message);
    poShape = null;
  }
  return poShape;
}

// The Purchase Orders themselves, for the screen that tracks them.
//
// Read-only, like everything else here. AutoCount owns what was ordered; the
// app keeps only what AutoCount has nowhere to put - whether Iris has actually
// sent the PO, and later which shipment each line is on.
//
// "open" means something is still outstanding on it. A PO whose every line has
// been received has nothing left to track and would only bury the ones that
// do; "all" is there for looking one up after the fact.
function poQtyExpr(shape) {
  return shape.outstanding
    ? `d.[${shape.outstanding}]`
    : shape.transferred
      ? `(d.[${shape.dtlQty}] - ISNULL(d.[${shape.transferred}], 0))`
      : `d.[${shape.dtlQty}]`;
}

// A line that is really a line.
//
// AutoCount lets a PO carry spacer rows for layout - no item, nothing written,
// no quantity. They are formatting, not goods, and they have to be dropped in
// BOTH the listing and the detail or the list says "9 lines" over a screen
// showing seven. Hence one expression, used by both.
//
// Deliberately generous about what to KEEP: a row survives if it has an item
// code, OR a description, OR any quantity at all. Only a row with none of the
// three is dropped. Hiding a real line is far worse than showing a blank one -
// a part nobody can see is a part nobody orders.
function poRealLine(shape) {
  const parts = [`LTRIM(RTRIM(ISNULL(d.[${shape.dtlItem}], ''))) <> ''`];
  if (shape.dtlDesc) parts.push(`LTRIM(RTRIM(ISNULL(CAST(d.[${shape.dtlDesc}] AS NVARCHAR(MAX)), ''))) <> ''`);
  parts.push(`ISNULL(d.[${shape.dtlQty}], 0) <> 0`);
  return `(${parts.join(" OR ")})`;
}

async function listPurchaseOrders({ scope = "open", limit = 200 } = {}) {
  const shape = await purchaseOrderShape();
  if (!shape) return null;
  const cap = Math.max(1, Math.min(500, Number(limit) || 200));
  const qty = poQtyExpr(shape);
  const notCancelled = shape.cancelled ? `AND m.[${shape.cancelled}] = 'F'` : "";
  // HAVING rather than WHERE: outstanding is a per-line figure and the
  // question is about the whole order.
  const openOnly = scope === "all" ? "" : `HAVING SUM(${qty}) > 0`;

  const rows = await query(
    `SELECT TOP ${cap}
            m.[${shape.mNo}] AS DocNo,
            ${shape.docDate ? `m.[${shape.docDate}]` : "NULL"} AS DocDate,
            ${shape.creditorName ? `m.[${shape.creditorName}]` : "NULL"} AS Supplier,
            ${shape.creditorCode ? `m.[${shape.creditorCode}]` : "NULL"} AS SupplierCode,
            COUNT(*) AS Lines,
            SUM(d.[${shape.dtlQty}]) AS Ordered,
            SUM(${qty}) AS Outstanding
       FROM PO m
       JOIN PODtl d ON m.[${shape.mDoc}] = d.[${shape.dtlDoc}]
      WHERE ${poRealLine(shape)} ${notCancelled}
      GROUP BY m.[${shape.mNo}]${shape.docDate ? `, m.[${shape.docDate}]` : ""}${
        shape.creditorName ? `, m.[${shape.creditorName}]` : ""}${
        shape.creditorCode ? `, m.[${shape.creditorCode}]` : ""}
      ${openOnly}
      ORDER BY ${shape.docDate ? `m.[${shape.docDate}] DESC, ` : ""}m.[${shape.mNo}] DESC`
  );
  return rows.map(mapPoRow);
}

function mapPoRow(r) {
  return {
    doc_no: String(r.DocNo || "").trim(),
    date: r.DocDate ? String(r.DocDate).slice(0, 10) : "",
    supplier: (r.Supplier && String(r.Supplier).trim()) || (r.SupplierCode && String(r.SupplierCode).trim()) || "",
    supplier_code: (r.SupplierCode && String(r.SupplierCode).trim()) || "",
    lines: Number(r.Lines) || 0,
    ordered_qty: Number(r.Ordered) || 0,
    outstanding_qty: Number(r.Outstanding) || 0,
  };
}

// The lines of MANY purchase orders at once, quantity only.
//
// For the listing screen, which shows a status per order that is worked out
// per LINE. Doing that from the order's totals instead would be cheaper and
// wrong: one line over-shipped would cover for another line nobody has
// touched, and the card would read "Shipped" over an order still sitting on
// somebody's desk.
//
// Same FROM and same blank-line filter as the listing itself, so the two
// cannot disagree about which rows are real.
async function listPurchaseOrderLines(docNos) {
  const shape = await purchaseOrderShape();
  if (!shape) return null;
  const list = [...new Set((docNos || []).map((d) => String(d || "").trim()).filter(Boolean))];
  if (!list.length) return [];
  const qty = poQtyExpr(shape);
  const out = [];
  // Named parameters rather than an inlined list: these are document numbers
  // read back out of AutoCount, but they arrive here through an HTTP query
  // string and are not going into SQL by concatenation on that account.
  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100);
    const params = {};
    const marks = chunk.map((no, n) => { params[`p${n}`] = no; return `@p${n}`; }).join(",");
    const rows = await query(
      `SELECT m.[${shape.mNo}] AS DocNo,
              ${shape.dtlSeq ? `d.[${shape.dtlSeq}]` : "NULL"} AS Seq,
              d.[${shape.dtlQty}] AS Qty,
              ${qty} AS Outstanding
         FROM PODtl d
         JOIN PO m ON m.[${shape.mDoc}] = d.[${shape.dtlDoc}]
        WHERE m.[${shape.mNo}] IN (${marks})
          AND ${poRealLine(shape)}`,
      params
    );
    for (const r of rows) {
      out.push({
        doc_no: String(r.DocNo || "").trim(),
        seq: r.Seq === null || r.Seq === undefined ? null : Number(r.Seq),
        qty: Number(r.Qty) || 0,
        outstanding: Number(r.Outstanding) || 0,
      });
    }
  }
  return out;
}

// One PO with its lines. Returns null when the tables are not the shape this
// expects, and undefined-ish {} when there is simply no such PO - the caller
// tells those apart so it can say "AutoCount is not set up" rather than "no
// such order", which send someone to two very different places.
async function getPurchaseOrder(docNo) {
  const shape = await purchaseOrderShape();
  if (!shape) return null;
  const no = String(docNo || "").trim();
  if (!no) return { found: false };
  const qty = poQtyExpr(shape);

  const head = await query(
    `SELECT TOP 1
            m.[${shape.mNo}] AS DocNo,
            ${shape.docDate ? `m.[${shape.docDate}]` : "NULL"} AS DocDate,
            ${shape.creditorName ? `m.[${shape.creditorName}]` : "NULL"} AS Supplier,
            ${shape.creditorCode ? `m.[${shape.creditorCode}]` : "NULL"} AS SupplierCode,
            ${shape.cancelled ? `m.[${shape.cancelled}]` : "'F'"} AS Cancelled
       FROM PO m
      WHERE m.[${shape.mNo}] = @no`,
    { no }
  );
  if (!head.length) return { found: false };

  // Falls back to the item code only when there is no sequence column at all -
  // some order beats none, and it is at least stable between two loads.
  const lineOrder = shape.dtlSeq ? `d.[${shape.dtlSeq}]` : `d.[${shape.dtlItem}]`;
  const lines = await query(
    `SELECT ${shape.dtlSeq ? `d.[${shape.dtlSeq}]` : "NULL"} AS Seq,
            d.[${shape.dtlItem}] AS ItemCode,
            ${shape.dtlDesc ? `d.[${shape.dtlDesc}]` : "NULL"} AS Descr,
            ${shape.dtlUom ? `d.[${shape.dtlUom}]` : "NULL"} AS Uom,
            d.[${shape.dtlQty}] AS Qty,
            ${qty} AS Outstanding
       FROM PODtl d
       JOIN PO m ON m.[${shape.mDoc}] = d.[${shape.dtlDoc}]
      WHERE m.[${shape.mNo}] = @no
        AND ${poRealLine(shape)}
      ORDER BY ${lineOrder}`,
    { no }
  );

  const h = head[0];
  return {
    found: true,
    ...mapPoRow({
      DocNo: h.DocNo, DocDate: h.DocDate, Supplier: h.Supplier, SupplierCode: h.SupplierCode,
      Lines: lines.length,
      Ordered: lines.reduce((n, l) => n + (Number(l.Qty) || 0), 0),
      Outstanding: lines.reduce((n, l) => n + (Number(l.Outstanding) || 0), 0),
    }),
    cancelled: String(h.Cancelled || "F").toUpperCase() === "T",
    items: lines.map((l) => ({
      // Carried through because a PO can hold the same item twice - a part
      // ordered on two lines at two prices is a real thing - so the item code
      // alone does not identify a line. Stage 2 needs to point a shipment at
      // ONE of them.
      seq: l.Seq === null || l.Seq === undefined ? null : Number(l.Seq),
      item_code: String(l.ItemCode || "").trim(),
      description: (l.Descr && String(l.Descr).trim()) || String(l.ItemCode || "").trim(),
      uom: (l.Uom && String(l.Uom).trim()) || "",
      qty: Number(l.Qty) || 0,
      outstanding: Number(l.Outstanding) || 0,
    })),
  };
}

// Exported for tools/show-po-shape.js, which prints what was discovered so a
// wrong guess about a column name is one command to find rather than
// something noticed weeks later on a screen that looks subtly wrong.
module.exports.purchaseOrderShape = purchaseOrderShape;
module.exports.buildPartsSearchSql = buildPartsSearchSql;
module.exports.listPurchaseOrders = listPurchaseOrders;
module.exports.listPurchaseOrderLines = listPurchaseOrderLines;
module.exports.getPurchaseOrder = getPurchaseOrder;

// Outstanding quantity per item code, plus the PO numbers it sits on.
// Returns a Map, or null when Purchase Orders cannot be read.
// WHAT A DOCUMENT TURNED INTO. One step of the chain.
//
// Given some document numbers, hand back every Delivery Order, Invoice and
// Cash Sale whose lines say they came from one of them. AutoCount records that
// on the TARGET's detail rows as FromDocType + FromDocNo, so this is a plain
// lookup on a document NUMBER - no key joins, nothing to resolve.
//
// Measured on OM's own database, 24 Sep 2026: of 227,460 invoice lines,
// 169,848 carry a FromDocNo. It is how the office works, not a feature nobody
// uses.
const CHAIN_DOCS = [
  ["DO", "DODTL", "DO"],
  ["IV", "IVDTL", "INV"],
  ["CS", "CSDTL", "CS"],
];

// A document's date as YYYY-MM-DD.
//
// The driver hands back a Date, whose String() is "Fri Sep 18 2026 00:00:00
// GMT+0800" - so slicing ten characters off it gives "Fri Sep 18" and loses
// the year entirely. Caught on the live server, 25 Sep 2026, on the first real
// call.
//
// Built from the LOCAL parts, not toISOString(): AutoCount dates these at
// midnight Singapore time, which in UTC is the previous afternoon, and a
// delivery order would come back dated the day before it was raised. The same
// eight hours that once put Sales Orders out of step with their slips.
function docDate(v) {
  if (!v) return "";
  if (v instanceof Date && !isNaN(v)) {
    const p = (n) => String(n).padStart(2, "0");
    return `${v.getFullYear()}-${p(v.getMonth() + 1)}-${p(v.getDate())}`;
  }
  return String(v).slice(0, 10);
}

async function documentsFrom(docNos) {
  const list = [...new Set((docNos || []).map((d) => String(d || "").trim()).filter(Boolean))];
  if (!list.length) return [];
  const out = [];
  // Chunked like getOnOrder, for the same reason: a parameter list has a
  // ceiling and a slip could in principle name a lot of documents.
  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100);
    const params = {};
    chunk.forEach((c, j) => { params[`c${j}`] = c; });
    const inList = chunk.map((_, j) => `@c${j}`).join(",");
    const parts = CHAIN_DOCS.map(([master, detail, kind]) =>
      `SELECT DISTINCT '${kind}' AS Kind, m.DocNo AS DocNo, m.DocDate AS DocDate,
              d.FromDocNo AS FromNo, d.FromDocType AS FromType
         FROM [${detail}] d JOIN [${master}] m ON m.DocKey = d.DocKey
        WHERE d.FromDocNo IN (${inList})`);
    const rows = await query(parts.join(" UNION ALL "), params);
    for (const r of rows) {
      out.push({
        kind: String(r.Kind),
        doc_no: String(r.DocNo || "").trim(),
        doc_date: docDate(r.DocDate),
        from_doc_no: String(r.FromNo || "").trim(),
        from_type: String(r.FromType || "").trim(),
      });
    }
  }
  return out;
}

// FOLLOW THE WHOLE CHAIN, not one step.
//
// THE THING THAT MAKES THIS NECESSARY: an invoice almost never points at the
// Sales Order. It points at the DELIVERY ORDER. On OM's database 169,314
// invoice lines came from a DO and 46 came straight from an SO. So a one-step
// lookup would find delivery orders and silently miss nearly every invoice -
// which is the document that matters most.
//
// SO-2609-048 -> DO-2609-229 -> INV-2609-0140
//
// The step function is passed in rather than called directly so the walking
// can be tested without a database - see test-doc-chain.js. Everything
// interesting here is the walk; the SQL above is one lookup.
//
// Depth is capped and everything seen is remembered, so a document that
// somehow pointed back at its own source cannot loop.
async function chainFrom(startDocNos, step = documentsFrom, maxDepth = 5) {
  const seen = new Set((startDocNos || []).map((d) => String(d || "").trim()).filter(Boolean));
  const found = [];
  let frontier = [...seen];
  for (let depth = 0; depth < maxDepth && frontier.length; depth++) {
    const rows = await step(frontier);
    const next = [];
    for (const r of rows || []) {
      const no = String((r && r.doc_no) || "").trim();
      if (!no || seen.has(no)) continue;   // already have it, or it is a start
      seen.add(no);
      found.push({ ...r, depth: depth + 1 });
      next.push(no);
    }
    frontier = next;
  }
  return found;
}

async function getOnOrder(codes) {
  const list = [...new Set((codes || []).map((c) => String(c || "").trim()).filter(Boolean))];
  if (!list.length) return new Map();
  const shape = await purchaseOrderShape();
  if (!shape) return null;

  // What is still expected: an explicit outstanding column if the database has
  // one, otherwise ordered minus already transferred in, otherwise the ordered
  // quantity itself.
  const qtyExpr = shape.outstanding
    ? `d.[${shape.outstanding}]`
    : shape.transferred
      ? `(d.[${shape.dtlQty}] - ISNULL(d.[${shape.transferred}], 0))`
      : `d.[${shape.dtlQty}]`;
  const notCancelled = shape.cancelled ? `AND m.[${shape.cancelled}] = 'F'` : "";

  const out = new Map();
  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100);
    const params = {};
    chunk.forEach((c, j) => { params[`c${j}`] = c; });
    const rows = await query(
      `SELECT d.[${shape.dtlItem}] AS ItemCode,
              m.[${shape.mNo}]     AS DocNo,
              ${shape.docDate ? `m.[${shape.docDate}]` : "NULL"} AS DocDate,
              SUM(${qtyExpr})      AS OnOrder
         FROM PODtl d
         JOIN PO m ON m.[${shape.mDoc}] = d.[${shape.dtlDoc}]
        WHERE d.[${shape.dtlItem}] IN (${chunk.map((_, j) => `@c${j}`).join(",")})
          ${notCancelled}
        GROUP BY d.[${shape.dtlItem}], m.[${shape.mNo}]${shape.docDate ? `, m.[${shape.docDate}]` : ""}
       HAVING SUM(${qtyExpr}) > 0`,
      params
    );
    for (const r of rows) {
      const key = String(r.ItemCode).trim();
      if (!out.has(key)) out.set(key, { qty: 0, orders: [] });
      const entry = out.get(key);
      entry.qty += Number(r.OnOrder) || 0;
      entry.orders.push({
        doc_no: r.DocNo,
        date: r.DocDate ? String(r.DocDate).slice(0, 10) : "",
        qty: Number(r.OnOrder) || 0,
      });
    }
  }
  return out;
}

module.exports.documentsFrom = documentsFrom;
// Exported for the tests: it is the one piece of documentsFrom() that can be
// checked without SQL Server, and it is where the first live bug was.
module.exports.docDate = docDate;
module.exports.chainFrom = chainFrom;
module.exports.getOnOrder = getOnOrder;
module.exports.purchaseOrderShape = purchaseOrderShape;

module.exports.getStockBalances = getStockBalances;

// The brand AutoCount holds on each item - the supplier grouping on Orders
// (John, 1 Oct 2026). Read-only, chunked like getStockBalances above.
async function getItemBrands(codes) {
  const list = [...new Set((codes || []).map((c) => String(c || "").trim()).filter(Boolean))];
  const out = new Map();
  for (let i = 0; i < list.length; i += 100) {
    const chunk = list.slice(i, i + 100);
    const params = {};
    chunk.forEach((c, j) => { params[`c${j}`] = c; });
    const rows = await query(
      `SELECT ItemCode, ItemBrand FROM Item
        WHERE ItemCode IN (${chunk.map((_, j) => `@c${j}`).join(",")})`,
      params
    );
    for (const r of rows) out.set(r.ItemCode, String(r.ItemBrand || "").trim());
  }
  return out;
}
module.exports.getItemBrands = getItemBrands;

// ---- Every part that fits one machine ---------------------------------------
// The machines a part fits are kept on the item's SECOND description line.
// A survey of the live catalogue settled how to read it: 5,722 of 7,536 active
// items have one, they average 8 characters, 96% contain a digit, and 873
// distinct values are shared across those parts - so it is a real vocabulary of
// model codes, not free text. Only 17% carry a comma, meaning most parts list
// exactly one machine and the rest are comma-separated.
//
// Matching is done on whole entries rather than a substring, because "365"
// appearing inside "3650" is a different machine. SQL narrows the rows and the
// exact token check happens here, which keeps the query simple and the
// matching honest.
// The key and the alias groups come from machine-types.js, which the browser
// loads too: one list of "these spellings are one machine", read by both.
const MACHINE_TYPES = require(require("path").join(
  __dirname, "..", "..", "frontend", "machine-types.js"));
const modelKey = MACHINE_TYPES.modelKey;

// Does this item's second line name that machine? Exported so the app, the
// route and the tests all ask the same question of the same code, rather than
// each carrying its own copy that can drift.
//
// "That machine" includes every spelling of it. John, 30 Sep 2026: the
// catalogue says "HBZ260" and the slip says "HBZ260EZ", and they are the same
// blower - see MODEL_ALIASES in machine-types.js.
function fitsModel(desc2, model) {
  const wanted = MACHINE_TYPES.aliasKeys(model);
  if (!wanted.length) return false;   // "everything" is not a machine
  return String(desc2 || "").split(",").some((entry) => wanted.indexOf(modelKey(entry)) !== -1);
}

async function partsForModel(model, limit = 200) {
  const wanted = MACHINE_TYPES.aliasKeys(model);
  if (!wanted.length) return { model: "", total: 0, results: [], truncated: false };
  const cap = Math.max(1, Math.min(500, Number(limit) || 200));

  // SQL narrows on every spelling of the machine - one LIKE per spelling -
  // and the exact check below does the matching, exactly as before. The
  // spellings are the alias keys, letters and digits only, which is what the
  // catalogue writes; a Desc2 punctuated some other way would be missed by
  // the LIKE here as it was by the old one, and 96% of them carry none.
  const params = {};
  wanted.forEach((k, i) => { params[`m${i}`] = k; });
  const rows = await query(
    `SELECT i.ItemCode,
            COALESCE(NULLIF(i.Description, ''), NULLIF(i.Desc2, ''), i.ItemCode) AS Descr,
            NULLIF(i.Desc2, '') AS Desc2
       FROM Item i
      WHERE i.IsActive = 'T'
        AND (${wanted.map((_, i) => `i.Desc2 LIKE '%' + @m${i} + '%'`).join(" OR ")})
      ORDER BY i.ItemCode`,
    params
  );

  // The row matched somewhere in the line; keep it only if the machine is one
  // of the entries, so a part for "3650" is not returned as fitting a "365".
  const exact = rows.filter((r) => fitsModel(r.Desc2, model));

  return {
    model: String(model).trim(),
    total: exact.length,
    truncated: exact.length > cap,
    results: exact.slice(0, cap).map((r) => ({
      item_code: r.ItemCode,
      description: r.Descr,
      desc2: r.Desc2 && r.Desc2 !== r.Descr ? r.Desc2 : "",
    })),
  };
}

module.exports.partsForModel = partsForModel;
module.exports.modelKey = modelKey;
module.exports.fitsModel = fitsModel;
module.exports.searchParts = searchParts;

// ---- Adding a machine to what a part fits ------------------------------------
// John, 1 Dec 2026: "there are some spare parts when searched for, we realise
// actually fits other machines" - and adding it meant walking to a computer
// and opening AutoCount. Now an admin can add it from the part card.
//
// The FOURTH write into AutoCount, and the narrowest: one column (Item.Desc2)
// on one exact item, and it only ever ADDS. Removing an entry, or fixing a
// misspelt one, stays in AutoCount (John's decision) - so the worst a mistaken
// tap can do is add a machine that is one edit away from gone, never wipe a
// correct one.
//
// Guarded the way the shelf write is - a confirmation showing the line before
// and after, and a permanent log - plus one more: the UPDATE only lands if the
// line still reads what the confirmation showed, so an edit made in AutoCount
// in the meantime is never overwritten by a stale copy.
function fitsWritebackEnabled() {
  return String(process.env.AUTOCOUNT_FITS_WRITEBACK || "true").toLowerCase() === "true";
}

let desc2Width = null;
async function desc2MaxChars() {
  if (desc2Width !== null) return desc2Width;
  try {
    const rows = await query(
      `SELECT CHARACTER_MAXIMUM_LENGTH AS Len
         FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_NAME = 'Item' AND COLUMN_NAME = 'Desc2'`
    );
    const n = rows.length ? Number(rows[0].Len) : 0;
    // -1 is (max). Anything unreadable gets a conservative 40, which only ever
    // refuses a long line - never lets the driver truncate one.
    desc2Width = n === -1 ? 255 : (Number.isFinite(n) && n > 0 ? n : 40);
  } catch (_) {
    desc2Width = 40;
  }
  return desc2Width;
}

// One machine, tidied. Not upper-cased: the catalogue is the authority on how
// a machine is written, and the app offers its spellings while you type.
function cleanFitsModel(model) {
  return String(model === undefined || model === null ? "" : model).replace(/\s+/g, " ").trim();
}

async function addPartFits(exactItemCode, model) {
  const code = String(exactItemCode || "").trim();
  const bad = (msg) => { const e = new Error(msg); e.status = 400; throw e; };
  if (!code) bad("Missing item code.");
  const m = cleanFitsModel(model);
  if (!m) bad("Enter the machine this part fits.");
  // The comma is what separates machines on the line. One in a name would
  // quietly turn it into two.
  if (m.includes(",")) bad("Add one machine at a time.");
  if (!modelKey(m)) bad("A machine needs at least a letter or a number.");

  const rows = await query(
    `SELECT TOP 1 ItemCode, Description, Desc2 FROM Item WHERE ItemCode = @code`,
    { code }
  );
  if (!rows.length) return { status: "not_found", item_code: code, model: m };
  const row = rows[0];
  const base = { item_code: row.ItemCode, model: m };
  const desc1 = String(row.Description || "").trim();
  const current = row.Desc2 === null || row.Desc2 === undefined ? "" : String(row.Desc2);
  const cur = current.trim();

  // With no first line, the app shows the second one AS the description, so
  // adding to it would rename the part. That one is for AutoCount.
  if (!desc1) return { ...base, status: "no_description", old_desc2: cur };

  // A second line that only repeats the description is not a list of
  // machines - the app hides it for that reason - so the machine replaces the
  // copy rather than being tacked onto "Air filter". Nothing is lost: the
  // description is still on the first line.
  const isCopy = !!cur && cur === desc1;
  if (!isCopy) {
    const already = cur.split(",").map((s) => s.trim()).filter(Boolean)
      .find((entry) => fitsModel(entry, m));
    if (already) return { ...base, status: "unchanged", old_desc2: cur, listed_as: already };
  }

  // Follow the line's own habit: "525,545" stays tight, "525, 545" spaced.
  const sep = /,\S/.test(cur) && !/,\s/.test(cur) ? "," : ", ";
  const next = !cur || isCopy ? m : cur.replace(/[,\s]+$/, "") + sep + m;
  const cap = await desc2MaxChars();
  if (next.length > cap) {
    return { ...base, status: "too_long", old_desc2: cur, new_desc2: next, max: cap };
  }

  const res = await execute(
    `UPDATE Item SET Desc2 = @next WHERE ItemCode = @code AND ISNULL(Desc2, '') = @current`,
    { next, code: row.ItemCode, current }
  );
  if (!res.rowsAffected) return { ...base, status: "changed_meanwhile", old_desc2: cur };
  fitsVocab = null;   // the next suggestion list includes the new machine
  return { ...base, status: "updated", old_desc2: cur, new_desc2: next };
}

// Every machine the catalogue names, with how many parts name it - offered
// while an admin types, so "T435" is picked rather than "T-435" typed and the
// one machine split into two. Read once and kept ten minutes: it is the whole
// catalogue's second lines, and it changes when someone adds one.
let fitsVocab = null;
let fitsVocabAt = 0;
async function fitsVocabulary() {
  if (fitsVocab && Date.now() - fitsVocabAt < 10 * 60 * 1000) return fitsVocab;
  const rows = await query(
    `SELECT Description, Desc2 FROM Item
      WHERE IsActive = 'T' AND NULLIF(LTRIM(RTRIM(ISNULL(Desc2, ''))), '') IS NOT NULL`
  );
  // Counted by key, so "T435" and "T 435" are one machine; shown in the
  // spelling most parts use.
  const byKey = new Map();
  for (const r of rows) {
    const d2 = String(r.Desc2 || "").trim();
    if (d2 === String(r.Description || "").trim()) continue;   // a copy, not machines
    for (const raw of d2.split(",")) {
      const name = raw.replace(/\s+/g, " ").trim();
      const k = modelKey(name);
      if (!k) continue;
      let e = byKey.get(k);
      if (!e) byKey.set(k, (e = { parts: 0, names: new Map() }));
      e.parts++;
      e.names.set(name, (e.names.get(name) || 0) + 1);
    }
  }
  fitsVocab = [...byKey.values()]
    .map((e) => ({
      model: [...e.names.entries()].sort((a, b) => b[1] - a[1])[0][0],
      parts: e.parts,
    }))
    .sort((a, b) => b.parts - a.parts || a.model.localeCompare(b.model));
  fitsVocabAt = Date.now();
  return fitsVocab;
}

module.exports.fitsWritebackEnabled = fitsWritebackEnabled;
module.exports.addPartFits = addPartFits;
module.exports.fitsVocabulary = fitsVocabulary;

// UNITS - the U-coded items the parts search leaves out (John, 5 Nov 2026).
// A ride-on's engine is filed as a unit - UBNS 44T9770054G1CX0001, "B&S
// Commercial Series Engine (810cc)"; UZEN 589205401, the SR3100's Yanmar - so
// a technician replacing one could not find it to put it on the slip. Rather
// than guess which units are engines (half of the U-items that mention an
// engine are whole machines described by theirs), every unit can be found,
// listed apart and below the spare parts, so none can push a part down.
async function searchUnits(q, limit = 5) {
  const rows = await searchParts(q, limit, { units: true });
  return rows.map((r) => ({ ...r, fit: 2, unit: true }));
}
module.exports.searchUnits = searchUnits;
module.exports.getPartStock = getPartStock;

// ---- Part prices -----------------------------------------------------------
// Confirmed against the live schema on 24 Aug 2026:
//
//   ItemUOM has Price, Price2 ... Price6 — there is NO Price1 column.
//   AutoCount's interface labels the base Price column as "Price 1", which is
//   why looking for a literal Price1 found nothing.
//
//   Contractor Price = ItemUOM.Price    (shown as "Price 1" in AutoCount)
//   List Price       = ItemUOM.Price6
//
// Corroborated by SZEN 612912230C: Price 12.80, Price6 17.00 — list above
// contractor, as it should be. The category-based ItemPrice table is empty for
// that item, so multi-pricing by customer category is not in use here.
//
// Note ItemUOM.Price is the same figure the app already bills parts at on a
// service slip, so a technician's parts and the Contractor Price agree.
async function getPartPrices(code) {
  // EXACT match, deliberately. This used to search loosely, because the IPL
  // prints "612912230" where AutoCount holds "SZEN 612912230C" and an exact
  // match found nothing. But a loose search cannot tell "SZEN 848BE058B2"
  // from "SZEN 848BE058B2R" - it just took whichever ranked first, so both
  // variants of a part showed the SAME price, and setting a price could write
  // it to the wrong item.
  //
  // Resolving the IPL number now happens in one place only: parts-search,
  // which returns every candidate so the user picks the variant they mean.
  // The caller passes that exact ItemCode here, so the price shown and the
  // price written always belong to the item the user actually chose.
  const itemCode = String(code || "").trim();
  if (!itemCode) return { error: "no-code" };

  const rows = await query(
    `SELECT TOP 1
            i.ItemCode,
            u.Price  AS ContractorPrice,
            u.Price6 AS ListPrice
       FROM Item i
       LEFT JOIN ItemUOM u ON u.ItemCode = i.ItemCode AND u.UOM = i.BaseUOM
      WHERE i.ItemCode = @itemCode`,
    { itemCode }
  );
  if (!rows.length) return { error: "not-found" };

  const r = rows[0];
  const num = (v) => (v === null || v === undefined ? null : Number(v));
  return {
    item_code: r.ItemCode,
    contractor_price: num(r.ContractorPrice),
    list_price: num(r.ListPrice),
  };
}

module.exports.getPartPrices = getPartPrices;

// ---- What the part has actually been selling for ---------------------------
// John, 15 Oct 2026: beside the Contractor and List Price, the most common
// price of its last 7 sales - and, on a repair, that price for a part with no
// Contractor Price saved. READ-ONLY.
//
// COUNTED THE WAY THE SALES APP COUNTS (om-sales-app README): the stock ledger
// StockDTL is the spine. AutoCount posts stock once, on the delivery order; an
// invoice raised from a DO posts none, so it is not counted twice, and a
// cancelled document has no stock row at all.
//
// John's choices:
//   - the UNIT PRICE before discount, per base unit. The line may be in another
//     UOM, so it is scaled by the line's Qty against the ledger's base-unit Qty;
//     and to SGD by the document's CurrencyRate.
//   - $0 lines left out (FOC, warranty)
//   - documents from this app's service slips left out - they carry the
//     "S/S:" line every slip's order is keyed with
//   - the last 12 months only, even when that leaves fewer than 7
const RECENT_SALES = 7;
const RECENT_MONTHS = 12;
const RECENT_DOCS = [
  // ledger type, detail table, master table, what the screen calls it
  ["DO", "DODTL", "DO", "DO"],
  ["CS", "CSDTL", "CS", "CS"],
  ["IV", "IVDTL", "IV", "INV"],
];

// CUSTOMERS ON SPECIAL PRICES, left out (John, 20 Oct 2026): hardware shops
// and three trade accounts buy below what a contractor pays, so their sales
// would pull the "usual price" down for a technician pricing a repair.
//
// Matched on the customer's name, as he gave them - the name on the document
// and the Debtor record's, either one. Written to catch exactly those, checked
// against the live Debtor list: "Horne" alone also matched COPTHORNE KING'S
// HOTEL, and "Precision" PRECISION PEST PTE LTD, so the three are matched from
// the start of the name. "Hardware" anywhere: there are dozens of them.
const SPECIAL_PRICE_CUSTOMERS = [
  "%HARDWARE%",
  "HORNE TRADING%",
  "PRECISION CO PTE%",
  "KEH TECHNOLOGY%",
];

// WHICH SERVICE-SLIP SALES ARE LEFT OUT (John, 20 Oct 2026): only this app's.
// They are priced from the very figure worked out here, so counting them
// would let a price feed back into itself. Sales from the PAPER booklet before
// the app count like any other - DO-2604-014, two speed nuts to Splendor
// Horticultural in April, was the one that showed the rule was catching both.
//
// Both kinds carry the same "S/S:" line, so the line cannot tell them apart;
// the date can. The app's first slip is dated 31 Aug 2026, and since then
// every repair is registered in it.
const APP_SLIPS_FROM = new Date(2026, 7, 31);

function buildRecentSalesSql() {
  const joins = RECENT_DOCS.map(([t, dtl, mst], i) =>
    `LEFT JOIN [${dtl}] d${i} ON d${i}.DtlKey = s.DtlKey AND s.DocType = '${t}'
    LEFT JOIN [${mst}] m${i} ON m${i}.DocKey = d${i}.DocKey`).join("\n    ");
  const pick = (col) => `COALESCE(${RECENT_DOCS.map((_, i) => `d${i}.${col}`).join(", ")})`;
  // This app's slips only: an S/S: document dated since the app went live.
  const slipDoc = `s.DocDate >= @appSlipsFrom AND (` + RECENT_DOCS.map(([t, dtl], i) =>
    `(s.DocType = '${t}' AND EXISTS (SELECT 1 FROM [${dtl}] x WHERE x.DocKey = d${i}.DocKey
                                      AND x.Description LIKE '%S/S:%'))`).join("\n        OR ") + `)`;
  const docName = `COALESCE(${RECENT_DOCS.map((_, i) => `m${i}.DebtorName`).join(", ")}, '')`;
  const special = SPECIAL_PRICE_CUSTOMERS.map((p) =>
    `UPPER(${docName}) LIKE '${p}' OR UPPER(ISNULL(cust.CompanyName, '')) LIKE '${p}'`).join("\n        OR ");
  return `
SELECT TOP ${RECENT_SALES}
       s.DocType, s.DocDate, -s.Qty AS BaseQty,
       ${pick("UnitPrice")} AS UnitPrice,
       ${pick("Qty")} AS LineQty,
       COALESCE(${RECENT_DOCS.map((_, i) => `m${i}.DocNo`).join(", ")}) AS DocNo,
       COALESCE(${RECENT_DOCS.map((_, i) => `m${i}.CurrencyRate`).join(", ")}, 1) AS CurrencyRate
  FROM StockDTL s
    ${joins}
    LEFT JOIN Debtor cust ON cust.AccNo = COALESCE(${RECENT_DOCS.map((_, i) => `m${i}.DebtorCode`).join(", ")})
 WHERE s.ItemCode = @itemCode
   AND s.DocType IN (${RECENT_DOCS.map(([t]) => `'${t}'`).join(", ")})
   AND s.Qty < 0
   AND s.DocDate >= @since
   AND ${pick("UnitPrice")} > 0
   AND NOT (
        ${slipDoc})
   AND NOT (
        ${special})
 ORDER BY s.DocDate DESC, s.DtlKey DESC`;
}

// The figures, worked out from the rows. Separate from the query so it can be
// tested without a database.
//
// THE MOST COMMON PRICE: prices to the cent, the one sold at most often. A tie
// goes to the one sold most recently - the newer figure is the better guess.
// When every sale was at a different price there is no common price, and the
// recommendation falls back to the latest sale (common: null says so).
function summariseRecentSales(rows) {
  const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const sales = (rows || []).map((r) => {
    const unit = Number(r.UnitPrice) || 0;
    const line = Number(r.LineQty) || 0;
    const base = Number(r.BaseQty) || 0;
    const fx = Number(r.CurrencyRate) || 1;
    // Per base unit: a line of 2 BOX of 10 is 20 units in the ledger.
    const perBase = line > 0 && base > 0 ? unit * line / base : unit;
    return {
      date: docDate(r.DocDate),
      doc_type: (RECENT_DOCS.find(([t]) => t === String(r.DocType).trim()) || [])[3] || String(r.DocType).trim(),
      doc_no: String(r.DocNo || "").trim(),
      price: round2(perBase * fx),
    };
  }).filter((s) => s.price > 0);
  if (!sales.length) return { sales: [], common: null, latest: null, recommended: null };

  const counts = new Map();
  sales.forEach((s, i) => {
    const c = counts.get(s.price) || { price: s.price, count: 0, first: i };
    c.count++;
    counts.set(s.price, c);
  });
  const best = [...counts.values()].sort((a, b) => b.count - a.count || a.first - b.first)[0];
  const common = best.count >= 2 ? { price: best.price, count: best.count } : null;
  const latest = sales[0];
  return { sales, common, latest, recommended: common ? common.price : latest.price };
}

async function recentSalesPrices(code) {
  const itemCode = String(code || "").trim();
  if (!itemCode) return null;
  const since = new Date();
  since.setMonth(since.getMonth() - RECENT_MONTHS);
  since.setHours(0, 0, 0, 0);
  const rows = await query(buildRecentSalesSql(), { itemCode, since, appSlipsFrom: APP_SLIPS_FROM });
  return { item_code: itemCode, months: RECENT_MONTHS, limit: RECENT_SALES, ...summariseRecentSales(rows) };
}

module.exports.recentSalesPrices = recentSalesPrices;

// WHY A SALE WAS OR WAS NOT COUNTED (20 Oct 2026). John found a sale in April
// that the last 7 did not show, and nothing on screen could say why. This is
// the same 12 months with none of the rules applied, each sale saying which
// rule - if any - leaves it out, and what the invoice raised from it charged.
// Read-only; reached as /api/part-prices/<code>?why=1, never from the screen.
function buildRecentSalesWhySql() {
  const joins = RECENT_DOCS.map(([t, dtl, mst], i) =>
    `LEFT JOIN [${dtl}] d${i} ON d${i}.DtlKey = s.DtlKey AND s.DocType = '${t}'
    LEFT JOIN [${mst}] m${i} ON m${i}.DocKey = d${i}.DocKey`).join("\n    ");
  const pick = (col) => `COALESCE(${RECENT_DOCS.map((_, i) => `d${i}.${col}`).join(", ")})`;
  const slipDoc = `s.DocDate >= @appSlipsFrom AND (` + RECENT_DOCS.map(([t, dtl], i) =>
    `(s.DocType = '${t}' AND EXISTS (SELECT 1 FROM [${dtl}] x WHERE x.DocKey = d${i}.DocKey
                                      AND x.Description LIKE '%S/S:%'))`).join(" OR ") + `)`;
  const docName = `COALESCE(${RECENT_DOCS.map((_, i) => `m${i}.DebtorName`).join(", ")}, '')`;
  const special = SPECIAL_PRICE_CUSTOMERS.map((p) =>
    `UPPER(${docName}) LIKE '${p}' OR UPPER(ISNULL(cust.CompanyName, '')) LIKE '${p}'`).join(" OR ");
  return `
SELECT TOP 50
       s.DocType, s.DocDate, -s.Qty AS BaseQty, s.DtlKey,
       ${pick("UnitPrice")} AS UnitPrice,
       COALESCE(${RECENT_DOCS.map((_, i) => `m${i}.DocNo`).join(", ")}) AS DocNo,
       ${docName} AS Customer,
       CASE WHEN ${slipDoc} THEN 1 ELSE 0 END AS IsSlip,
       CASE WHEN ${special} THEN 1 ELSE 0 END AS IsSpecial,
       -- The invoice raised from a delivery order, which carries no stock row
       -- of its own: what IT charged for this line, when the DO said nothing.
       (SELECT TOP 1 iv.UnitPrice FROM IVDTL iv
         WHERE s.DocType = 'DO' AND iv.FromDocType = 'DO' AND iv.FromDocDtlKey = s.DtlKey) AS InvoicePrice
  FROM StockDTL s
    ${joins}
    LEFT JOIN Debtor cust ON cust.AccNo = COALESCE(${RECENT_DOCS.map((_, i) => `m${i}.DebtorCode`).join(", ")})
 WHERE s.ItemCode = @itemCode
   AND s.DocType IN (${RECENT_DOCS.map(([t]) => `'${t}'`).join(", ")})
   AND s.Qty < 0
   AND s.DocDate >= @since
 ORDER BY s.DocDate DESC, s.DtlKey DESC`;
}

async function recentSalesWhy(code) {
  const itemCode = String(code || "").trim();
  const since = new Date();
  since.setMonth(since.getMonth() - RECENT_MONTHS);
  since.setHours(0, 0, 0, 0);
  let rows;
  try {
    rows = await query(buildRecentSalesWhySql(), { itemCode, since, appSlipsFrom: APP_SLIPS_FROM });
  } catch (e) {
    // FromDocDtlKey is the one column here not yet seen on this database.
    // Without it, the rest still answers.
    rows = await query(buildRecentSalesWhySql().replace(
      /\(SELECT TOP 1 iv\.UnitPrice[\s\S]*?\) AS InvoicePrice/, "NULL AS InvoicePrice"), { itemCode, since, appSlipsFrom: APP_SLIPS_FROM });
  }
  return rows.map((r) => {
    const price = Number(r.UnitPrice) || 0;
    const why = Number(r.IsSlip) ? "left out: this app's service slip"
      : Number(r.IsSpecial) ? "left out: special-price customer"
      : !(price > 0) ? "left out: $0 line"
      : "counted";
    return {
      date: docDate(r.DocDate), doc_type: String(r.DocType).trim(), doc_no: String(r.DocNo || "").trim(),
      customer: String(r.Customer || "").trim(), qty: Number(r.BaseQty), unit_price: price,
      invoice_price: r.InvoicePrice === null || r.InvoicePrice === undefined ? null : Number(r.InvoicePrice),
      why,
    };
  });
}
module.exports.recentSalesWhy = recentSalesWhy;

// ---- Quotations (23 Oct 2026, John) ----------------------------------------
// AutoCount's own quotations, QT / QTDTL, READ-ONLY: a list to look back at
// what was quoted. The same document shape as SO / SODTL, which the app
// writes (autocountSalesOrder.js): header DocNo, DocDate, DebtorName,
// SalesAgent, Cancelled, FinalTotal; lines Seq, ItemCode, Description, Qty,
// UnitPrice. Cancelled quotations are left out, and lines with no item code
// (notes such as "Being repair & replacement of part :-") are not shown -
// both John's choices.
//
// TWO SEARCHES (John, 23 Oct 2026, the day after the first version had one):
//   q    - the debtor or the quotation number. Every word has to appear in
//          one of the two, so "tan 2610" is Tan Landscaping in October.
//   item - the items' codes and descriptions. Every word has to appear on
//          the SAME line, so "shoe bk3410" is a BK3410 shoe and not a
//          quotation with a shoe for one machine and a BK3410 head.
//   code - an exact item code, from tapping a suggestion. Wins over item.
// A field left empty does not narrow anything; both filled means both.
const QT_PAGE = 30;

const qtWords = (s) => String(s || "").trim().split(/\s+/).filter(Boolean).slice(0, 5);

// One line's code or description, for each word: the code compared with its
// spaces taken out, so "szen140051111" and "SZEN 140051111" both find it.
function qtLineMatch(alias, words, params, prefix) {
  return words.map((w, i) => {
    params[`${prefix}w${i}`] = w;
    params[`${prefix}n${i}`] = w.replace(/\s+/g, "").toUpperCase();
    return `(REPLACE(UPPER(ISNULL(${alias}.ItemCode, '')), ' ', '') LIKE '%' + @${prefix}n${i} + '%'
                OR ${alias}.Description LIKE '%' + @${prefix}w${i} + '%')`;
  }).join(" AND ");
}

function buildQuotationSearchSql({ q = "", item = "", code = "", since = null } = {}) {
  const params = {};
  const conds = qtWords(q).map((w, i) => {
    params[`w${i}`] = w;
    return `( m.DocNo LIKE '%' + @w${i} + '%' OR m.DebtorName LIKE '%' + @w${i} + '%' )`;
  });
  const exact = String(code || "").trim();
  if (exact) {
    params.code = exact;
    conds.push(`EXISTS (SELECT 1 FROM QTDTL x WHERE x.DocKey = m.DocKey AND x.ItemCode = @code)`);
  } else if (qtWords(item).length) {
    conds.push(`EXISTS (SELECT 1 FROM QTDTL x WHERE x.DocKey = m.DocKey
                 AND ${qtLineMatch("x", qtWords(item), params, "i")})`);
  }
  if (since) params.since = since;
  const sql = `
SELECT m.DocKey, m.DocNo, m.DocDate, m.DebtorName, m.SalesAgent,
       COALESCE(m.FinalTotal, m.NetTotal, 0) AS Total,
       (SELECT COUNT(*) FROM QTDTL d WHERE d.DocKey = m.DocKey AND ISNULL(d.ItemCode, '') <> '') AS Items
  FROM QT m
 WHERE ISNULL(m.Cancelled, 'F') <> 'T'
   ${since ? "AND m.DocDate >= @since" : ""}
   ${conds.length ? "AND " + conds.join("\n   AND ") : ""}
 ORDER BY m.DocDate DESC, m.DocNo DESC
 OFFSET @offset ROWS FETCH NEXT @take ROWS ONLY`;
  return { sql, params };
}

async function searchQuotations({ q = "", item = "", code = "", since = null, offset = 0 } = {}) {
  const built = buildQuotationSearchSql({ q, item, code, since });
  const skip = Math.max(0, Number(offset) || 0);
  // One more than a page, to know whether there is another.
  const rows = await query(built.sql, { ...built.params, offset: skip, take: QT_PAGE + 1 });
  return {
    results: rows.slice(0, QT_PAGE).map((r) => ({
      doc_key: r.DocKey,
      doc_no: String(r.DocNo || "").trim(),
      date: docDate(r.DocDate),
      debtor: String(r.DebtorName || "").trim(),
      agent: String(r.SalesAgent || "").trim(),
      total: Number(r.Total) || 0,
      items: Number(r.Items) || 0,
    })),
    more: rows.length > QT_PAGE,
    next: skip + QT_PAGE,
  };
}

async function quotationItems(docNo) {
  const rows = await query(
    `SELECT d.ItemCode, d.Description, d.Qty, d.UOM, d.UnitPrice
       FROM QTDTL d JOIN QT m ON m.DocKey = d.DocKey
      WHERE m.DocNo = @docNo AND ISNULL(d.ItemCode, '') <> ''
      ORDER BY d.Seq, d.DtlKey`,
    { docNo: String(docNo || "").trim() }
  );
  return rows.map((r) => ({
    item_code: String(r.ItemCode || "").trim(),
    description: String(r.Description || "").trim(),
    qty: Number(r.Qty) || 0,
    uom: String(r.UOM || "").trim(),
    unit_price: Number(r.UnitPrice) || 0,
  }));
}

// THE ITEM BOX'S SUGGESTIONS: only parts that are on a quotation (John's
// choice - every suggestion then has something behind it), most-quoted
// first. Every word on the same line, as in the search. Across all dates and
// not cancelled; the date chips still narrow the list once one is picked.
function buildQuotedItemsSql(term) {
  const params = {};
  const words = qtWords(term);
  if (!words.length) return null;
  const sql = `
SELECT TOP 15 d.ItemCode, MAX(d.Description) AS Description,
       COUNT(DISTINCT d.DocKey) AS Quotes, MAX(m.DocDate) AS LastDate
  FROM QTDTL d JOIN QT m ON m.DocKey = d.DocKey
 WHERE ISNULL(m.Cancelled, 'F') <> 'T'
   AND ISNULL(d.ItemCode, '') <> ''
   AND ${qtLineMatch("d", words, params, "")}
 GROUP BY d.ItemCode
 ORDER BY COUNT(DISTINCT d.DocKey) DESC, MAX(m.DocDate) DESC`;
  return { sql, params };
}

async function quotedItems(term) {
  const built = buildQuotedItemsSql(term);
  if (!built) return [];
  const rows = await query(built.sql, built.params);
  return rows.map((r) => ({
    item_code: String(r.ItemCode || "").trim(),
    description: String(r.Description || "").trim(),
    quotes: Number(r.Quotes) || 0,
    last: docDate(r.LastDate),
  }));
}

module.exports.quotedItems = quotedItems;
module.exports.buildQuotedItemsSql = buildQuotedItemsSql;
module.exports.searchQuotations = searchQuotations;
module.exports.quotationItems = quotationItems;
module.exports.buildQuotationSearchSql = buildQuotationSearchSql;
module.exports.summariseRecentSales = summariseRecentSales;
module.exports.buildRecentSalesSql = buildRecentSalesSql;
module.exports.SPECIAL_PRICE_CUSTOMERS = SPECIAL_PRICE_CUSTOMERS;
