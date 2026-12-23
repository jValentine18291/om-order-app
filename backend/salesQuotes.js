// SALES QUOTATIONS made in the app (John, 21 Dec 2026).
//
// The Sales card's "New quotation": a salesperson adds units and parts, a
// note under each, one by one or as packages, and prints the quotation in
// the new design. It is a DRAFT, and only here, until "Save to AutoCount"
// (23 Dec 2026) makes it a real QT; from then on it is locked here.
//
// One row per quotation; the quotation itself is one JSON document (`doc`),
// because it is edited as a whole and printed as a whole. The few things a
// list needs - customer, total, who, when - sit beside it in columns.
const crypto = require("crypto");
const db = require("./db");
const calc = require("../frontend/quote-calc.js");

db.exec(`
  CREATE TABLE IF NOT EXISTS sales_quotes (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    status      TEXT NOT NULL DEFAULT 'DRAFT',      -- DRAFT, SENDING (being saved), IN_AUTOCOUNT
    template    TEXT NOT NULL DEFAULT 'individual', -- 'packages' when the customer picks one package, so total is the dearest
    debtor_code TEXT DEFAULT '',
    customer    TEXT DEFAULT '',
    total       REAL DEFAULT 0,
    doc         TEXT NOT NULL,
    qt_doc_no   TEXT DEFAULT '',                    -- AutoCount's QT number
    created_by  TEXT DEFAULT '',
    created_at  TEXT DEFAULT (datetime('now','localtime')),
    updated_by  TEXT DEFAULT '',
    updated_at  TEXT DEFAULT (datetime('now','localtime'))
  );
`);
// Added 23 Dec 2026, for Save to AutoCount. ac_guid is chosen before AutoCount
// is asked, so a save whose answer never came back can be looked up.
for (const [name, type] of [["ac_guid", "TEXT DEFAULT ''"], ["ac_doc_key", "INTEGER"], ["saved_by", "TEXT DEFAULT ''"], ["saved_at", "TEXT DEFAULT ''"]]) {
  if (!db.prepare("PRAGMA table_info(sales_quotes)").all().some((c) => c.name === name)) db.exec(`ALTER TABLE sales_quotes ADD COLUMN ${name} ${type}`);
}

// What a new quotation starts with (John, 21-22 Dec 2026). The warranties and
// the payment terms to choose from are in quote-calc.js, shared with the
// screens. None is ticked to begin with: a quotation of spare parts has none.
function standardTerms() {
  return {
    warranties: [],
    validDays: 30,
    pay: "C.O.D.",
    delivery: "Ex-Singapore",
    lead: "As above",
  };
}

// Drafts from the first day (21-22 Dec 2026) held one unit wording, a battery
// wording and 0/1/2 on each item. The same choices, in today's shape.
function fromFirstShape(d) {
  const t = (d && d.terms) || {};
  if (Array.isArray(t.warranties)) return d;
  const unit = /^\s*(1\.\s*)?One \(1\)/i.test(String(t.w1 || "")) ? "y1" : "m6";
  const id = (w) => (Number(w) === 1 ? unit : Number(w) === 2 ? "bat" : "");
  const groups = (Array.isArray(d.groups) ? d.groups : []).map((g) => ({
    ...g, items: (Array.isArray(g && g.items) ? g.items : []).map((it) => ({ ...it, warranty: id(it && it.warranty) })) }));
  const used = groups.flatMap((g) => g.items.map((it) => it.warranty)).filter(Boolean);
  if (t.w2on === "on") used.push("bat");
  return { ...d, groups, terms: { ...t, warranties: used } };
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

function cleanItem(it, ticked) {
  it = it || {};
  return {
    code: str(it.code, 60).trim(),
    name: str(it.name, 300),
    uom: str(it.uom, 12).trim(),
    qty: num(it.qty, 0, 100000),
    price: calc.money(num(it.price)),
    list: calc.money(num(it.list)),
    kind: KINDS.includes(it.kind) ? it.kind : "item",
    // One of the quotation's ticked warranties, or "" - which most spare parts
    // are, and which prints nothing.
    warranty: ticked.includes(it.warranty) ? it.warranty : "",
    // "auto" = "In stock" when AutoCount has some; "" = say nothing;
    // anything else is printed as typed ("In stock: 1 unit - subject to prior sales").
    stock: str(it.stock == null ? "auto" : it.stock, 120),
    notes: str(it.notes, 1500),
    // AutoCount's stock when the item was added, for the "In stock" line.
    bal: num(it.bal, -1e6, 1e7),
  };
}

function cleanDoc(d) {
  d = fromFirstShape(d || {});
  const c = d.customer || {};
  const t = d.terms || {};
  const std = standardTerms();
  const ticked = calc.WARRANTY_IDS.filter((id) => t.warranties.includes(id));
  // Until 23 Dec 2026 a quotation was all packages, each to choose from, or all
  // individual items in one unnamed list. Those have no kind on their groups.
  const given = (Array.isArray(d.groups) ? d.groups : []).slice(0, 40).filter(Boolean);
  const older = !given.some((g) => g.kind), olderPackages = older && d.template === "packages";
  const groups = calc.arrange(given.map((g) => ({
    kind: olderPackages || g.kind === "package" ? "package" : "items",
    sub: !older && g.sub === true,
    title: str(g.title, 200),
    items: (Array.isArray(g.items) ? g.items : []).slice(0, 200).map((it) => cleanItem(it, ticked)),
  })));
  return {
    pickOne: d.pickOne === true || olderPackages,
    customer: {
      code: str(c.code, 30).trim(),
      name: str(c.name, 200),
      // Who it really is, on a Cash Sales quotation only. AutoCount holds 100
      // characters for the whole name, account included.
      cash: calc.isCash(c) ? str(c.cash, 75).replace(/\s+/g, " ") : "",
      zero: c.zero === true,          // AutoCount zero-rates them: no GST
      addr: (Array.isArray(c.addr) ? c.addr : []).slice(0, 5).map((a) => str(a, 120)),
      attn: str(c.attn, 120),
      tel: str(c.tel, 60),
      email: str(c.email, 120),
    },
    groups,
    terms: {
      warranties: ticked,
      validDays: Math.round(num(t.validDays == null ? 30 : t.validDays, 1, 365)),
      pay: calc.payTerm(str(t.pay == null ? std.pay : t.pay, 120)) || std.pay,
      delivery: str(t.delivery == null ? std.delivery : t.delivery, 120),
      lead: str(t.lead == null ? std.lead : t.lead, 120),
    },
    intro: str(d.intro, 600),
  };
}

function summaryOf(doc) {
  const t = calc.quoteTotals(doc);
  return t.pickOne ? t.dearest : t.total;
}

function row(r) {
  if (!r) return null;
  let doc;
  try { doc = JSON.parse(r.doc); } catch (_) { doc = {}; }
  return { ...r, doc: cleanDoc(doc) };     // an older draft is read in today's shape
}

function create({ doc, by }) {
  const clean = cleanDoc(doc);
  const info = db.prepare(
    `INSERT INTO sales_quotes (template, debtor_code, customer, total, doc, created_by, updated_by)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  ).run(calc.picksOne(clean) ? "packages" : "individual", clean.customer.code, calc.customerName(clean.customer), summaryOf(clean), JSON.stringify(clean), str(by, 40), str(by, 40));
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

function locked(cur) {
  const e = new Error(cur.status === "SENDING" ? "This quotation is being saved to AutoCount."
    : `This quotation is in AutoCount as ${cur.qt_doc_no}. Change it there.`);
  e.status = 409;
  return e;
}

// Refused once the quotation is in AutoCount: from then on
// AutoCount's copy is the real one, and a change here would quietly differ.
function save(id, { doc, by }) {
  const cur = get(id);
  if (!cur) { const e = new Error("That quotation no longer exists."); e.status = 404; throw e; }
  if (cur.status !== "DRAFT") throw locked(cur);
  const clean = cleanDoc(doc);
  db.prepare(
    `UPDATE sales_quotes SET template = ?, debtor_code = ?, customer = ?, total = ?, doc = ?,
            updated_by = ?, updated_at = datetime('now','localtime') WHERE id = ? AND status = 'DRAFT'`
  ).run(calc.picksOne(clean) ? "packages" : "individual", clean.customer.code, calc.customerName(clean.customer), summaryOf(clean), JSON.stringify(clean), str(by, 40), Number(id));
  return get(id);
}

// A draft only. Once in AutoCount it stays, as the record of what was sent.
function remove(id) {
  const cur = get(id);
  if (!cur) return { ok: true };
  if (cur.status !== "DRAFT") { const e = new Error("Only a draft can be deleted."); e.status = 409; throw e; }
  db.prepare("DELETE FROM sales_quotes WHERE id = ? AND status = 'DRAFT'").run(Number(id));
  return { ok: true };
}

// ---- Save to AutoCount ------------------------------------------------------
// What the test run showed, in a word. The save must bring the same word back,
// so nobody saves a version they have not looked at - a colleague may have the
// same draft open.
function fingerprint(quote) {
  return crypto.createHash("sha256").update(JSON.stringify(quote.doc)).digest("hex").slice(0, 20);
}

// Take the quotation for saving. One UPDATE decides it: of two people (or two
// taps) only one can turn a DRAFT into SENDING.
function claim(id, { guid }) {
  return db.prepare("UPDATE sales_quotes SET status = 'SENDING', ac_guid = ? WHERE id = ? AND status = 'DRAFT'")
    .run(guid, Number(id)).changes === 1;
}
function landed(id, { docNo, docKey, by }) {
  db.prepare(`UPDATE sales_quotes SET status = 'IN_AUTOCOUNT', qt_doc_no = ?, ac_doc_key = ?, saved_by = CASE WHEN ? <> '' THEN ? ELSE updated_by END,
      saved_at = datetime('now','localtime') WHERE id = ? AND status = 'SENDING'`).run(docNo, docKey, str(by, 40), str(by, 40), Number(id));
  return get(id);
}
// It did not go in: a draft again, to be corrected or tried again.
function release(id) {
  db.prepare("UPDATE sales_quotes SET status = 'DRAFT', ac_guid = '' WHERE id = ? AND status = 'SENDING'").run(Number(id));
  return get(id);
}

// Its own switch, OFF until an admin turns it on (Admin card).
function savingOn() {
  const r = db.prepare("SELECT value FROM app_settings WHERE key = 'quotations_to_autocount'").get();
  return !!r && r.value === "on";
}
function setSaving(on) {
  db.prepare("INSERT INTO app_settings (key, value) VALUES ('quotations_to_autocount', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(on ? "on" : "off");
  return savingOn();
}

module.exports = { create, get, list, save, remove, cleanDoc, standardTerms, fingerprint, claim, landed, release, savingOn, setSaving };
