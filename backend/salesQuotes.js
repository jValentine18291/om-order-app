// SALES QUOTATIONS made in the app (John, 21 Dec 2026).
//
// The Sales card's "New quotation": a salesperson adds units and parts, a
// note under each, puts them in packages or sets, and prints the quotation in
// the new design. STAGE 1 keeps it here only - nothing goes to AutoCount.
// Stage 2 adds "Save to AutoCount", which creates the real QT.
//
// One row per quotation; the quotation itself is one JSON document (`doc`),
// because it is edited as a whole and printed as a whole. The few things a
// list needs - customer, total, who, when - sit beside it in columns.
const db = require("./db");
const calc = require("../frontend/quote-calc.js");

db.exec(`
  CREATE TABLE IF NOT EXISTS sales_quotes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    status      TEXT NOT NULL DEFAULT 'DRAFT',      -- DRAFT, then (stage 2) IN_AUTOCOUNT
    template    TEXT NOT NULL DEFAULT 'individual', -- individual | packages
    debtor_code TEXT DEFAULT '',
    customer    TEXT DEFAULT '',
    total       REAL DEFAULT 0,
    doc         TEXT NOT NULL,
    qt_doc_no   TEXT DEFAULT '',                    -- AutoCount's QT number, stage 2
    created_by  TEXT DEFAULT '',
    created_at  TEXT DEFAULT (datetime('now','localtime')),
    updated_by  TEXT DEFAULT '',
    updated_at  TEXT DEFAULT (datetime('now','localtime'))
  );
`);

// OM's standard terms - what the team put on most of its 698 quotations in
// 2026 (read from AutoCount, 21 Dec 2026), as John agreed. Every quotation
// starts with these and any of it can be changed on that quotation.
const WARRANTY_1 = {
  six: "Six (06) months limited warranty (commercial use) from date of purchase by original purchaser against manufacturer's defect in materials and workmanship. (Except for common expendable and wear & tear components; pickup & delivery charges; or repairs arising due to use of incompatible parts, accessories or supplies, such as gasoline, oil or lubricants.)",
  year: "One (1) year limited warranty (Commercial use) from date of purchase by original purchaser against manufacturer's defect in materials and workmanship. (Except for common expendable and wear & tear components; pickup & delivery charges; or repairs arising due to use of incompatible parts, accessories or supplies, such as gasoline, oil, 3rd party spare parts.)",
};
const WARRANTY_2 = "Lithium-Ion Batteries / Charger - One (01) Year limited warranty or 400 full charging cycles (Commercial Use) from date of purchase by original purchaser against manufacturer's defect in materials and workmanship.";

function standardTerms(payTerm) {
  return {
    w1: WARRANTY_1.six,
    w2: WARRANTY_2,
    w2on: "auto",          // printed when a battery or charger is on it
    validDays: 30,
    pay: payTerm || "C.O.D.",
    delivery: "Ex-Singapore",
    lead: "As above",
  };
}

// ---- Keeping what is stored sensible ---------------------------------------
// The builder sends the whole document on every save. Nothing it sends is
// trusted to be the right shape: text is trimmed and capped, numbers are
// numbers, and anything unrecognised is dropped.
const str = (v, max = 400) => String(v == null ? "" : v).replace(/\r\n/g, "\n").slice(0, max);
const num = (v, min = 0, max = 1e7) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : 0;
};
const KINDS = ["item", "free", "optional"];

function cleanItem(it) {
  it = it || {};
  return {
    code: str(it.code, 60).trim(),
    name: str(it.name, 300),
    uom: str(it.uom, 12).trim(),
    qty: num(it.qty, 0, 100000),
    price: calc.money(num(it.price)),
    list: calc.money(num(it.list)),
    kind: KINDS.includes(it.kind) ? it.kind : "item",
    warranty: [0, 1, 2].includes(Number(it.warranty)) ? Number(it.warranty) : 0,
    // "auto" = "In stock" when AutoCount has some; "" = say nothing;
    // anything else is printed as typed ("In stock: 1 unit - subject to prior sales").
    stock: str(it.stock == null ? "auto" : it.stock, 120),
    notes: str(it.notes, 1500),
    // AutoCount's stock when the item was added, for the "In stock" line.
    bal: num(it.bal, -1e6, 1e7),
  };
}

function cleanDoc(d) {
  d = d || {};
  const c = d.customer || {};
  const t = d.terms || {};
  const std = standardTerms();
  return {
    template: d.template === "packages" ? "packages" : "individual",
    customer: {
      code: str(c.code, 30).trim(),
      name: str(c.name, 200),
      addr: (Array.isArray(c.addr) ? c.addr : []).slice(0, 5).map((a) => str(a, 120)),
      attn: str(c.attn, 120),
      tel: str(c.tel, 60),
      email: str(c.email, 120),
    },
    groups: (Array.isArray(d.groups) ? d.groups : []).slice(0, 40).map((g) => ({
      title: str(g && g.title, 200),
      items: (Array.isArray(g && g.items) ? g.items : []).slice(0, 60).map(cleanItem),
    })),
    terms: {
      w1: str(t.w1 == null ? std.w1 : t.w1, 1500),
      w2: str(t.w2 == null ? std.w2 : t.w2, 1500),
      w2on: ["auto", "on", "off"].includes(t.w2on) ? t.w2on : "auto",
      validDays: Math.round(num(t.validDays == null ? 30 : t.validDays, 1, 365)),
      pay: str(t.pay == null ? std.pay : t.pay, 120),
      delivery: str(t.delivery == null ? std.delivery : t.delivery, 120),
      lead: str(t.lead == null ? std.lead : t.lead, 120),
    },
    intro: str(d.intro, 600),
  };
}

function summaryOf(doc) {
  const t = calc.quoteTotals(doc);
  return t.packages ? t.to : t.total;
}

function row(r) {
  if (!r) return null;
  let doc;
  try { doc = JSON.parse(r.doc); } catch (_) { doc = cleanDoc({}); }
  return { ...r, doc };
}

function create({ doc, by }) {
  const clean = cleanDoc(doc);
  const info = db.prepare(
    `INSERT INTO sales_quotes (template, debtor_code, customer, total, doc, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(clean.template, clean.customer.code, clean.customer.name, summaryOf(clean), JSON.stringify(clean), str(by, 40), str(by, 40));
  return get(Number(info.lastInsertRowid));
}

function get(id) {
  return row(db.prepare("SELECT * FROM sales_quotes WHERE id = ?").get(Number(id)));
}

function list({ limit = 100 } = {}) {
  return db.prepare(
    `SELECT id, status, template, debtor_code, customer, total, qt_doc_no, created_by, created_at, updated_by, updated_at
       FROM sales_quotes ORDER BY datetime(updated_at) DESC, id DESC LIMIT ?`
  ).all(Math.max(1, Math.min(500, Number(limit) || 100)));
}

// Refused once the quotation is in AutoCount (stage 2): from then on
// AutoCount's copy is the real one, and a change here would quietly differ.
function save(id, { doc, by }) {
  const cur = get(id);
  if (!cur) { const e = new Error("That quotation no longer exists."); e.status = 404; throw e; }
  if (cur.status !== "DRAFT") { const e = new Error(`This quotation is in AutoCount as ${cur.qt_doc_no}. Change it there.`); e.status = 409; throw e; }
  const clean = cleanDoc(doc);
  db.prepare(
    `UPDATE sales_quotes SET template = ?, debtor_code = ?, customer = ?, total = ?, doc = ?,
            updated_by = ?, updated_at = datetime('now','localtime') WHERE id = ?`
  ).run(clean.template, clean.customer.code, clean.customer.name, summaryOf(clean), JSON.stringify(clean), str(by, 40), Number(id));
  return get(id);
}

// A draft only. Once in AutoCount it stays, as the record of what was sent.
function remove(id) {
  const cur = get(id);
  if (!cur) return { ok: true };
  if (cur.status !== "DRAFT") { const e = new Error("Only a draft can be deleted."); e.status = 409; throw e; }
  db.prepare("DELETE FROM sales_quotes WHERE id = ?").run(Number(id));
  return { ok: true };
}

module.exports = { create, get, list, save, remove, cleanDoc, standardTerms, WARRANTY_1, WARRANTY_2 };
