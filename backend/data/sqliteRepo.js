// data/sqliteRepo.js
// ============================================================================
// SQLite implementation of the data repository contract (see repository.contract.js).
// This is the Phase 1 / local data source. All SQL lives here — server.js no
// longer touches the database directly.
//
// When AutoCount arrives, create data/autocountRepo.js exporting the same four
// functions, and switch DATA_SOURCE in dataSource.js. Nothing else changes.
// ============================================================================

const db = require("../db");

// Today, where the workshop is - "2026-09-16".
//
// NOT toISOString().slice(0,10), which is UTC: in Singapore that is eight hours
// behind, so anything recorded before 08:00 came out dated the day before. Every
// timestamp this app stores is local time (see the migration in db.js), and a
// date worked out in JavaScript has to agree with them.
function localDate(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-` +
         `${String(d.getDate()).padStart(2, "0")}`;
}

// ---- SO number generation --------------------------------------------------
function nextSoNumber() {
  const tx = db.transaction(() => {
    db.prepare("UPDATE counters SET value = value + 1 WHERE name = 'so_number'").run();
    const { value } = db.prepare("SELECT value FROM counters WHERE name = 'so_number'").get();
    const year = new Date().getFullYear();
    return `SO-${year}-${String(value).padStart(5, "0")}`;
  });
  return tx();
}

// ---- findItem: tolerant lookup ---------------------------------------------
// "SZEN 140051111", "SZEN140051111", and "140051111" all resolve to one item.
function findItem(code) {
  const raw = String(code || "").trim();
  if (!raw) return null;
  const norm = raw.replace(/\s+/g, "").toUpperCase();

  const item = db
    .prepare(
      `SELECT item_code, barcode, description, brand, uom, unit_price
         FROM items
        WHERE REPLACE(UPPER(item_code), ' ', '') = ?
           OR REPLACE(UPPER(barcode),   ' ', '') = ?
           OR REPLACE(UPPER(item_code), ' ', '') LIKE '%' || ?
        -- The item whose own code this is wins over another item's barcode
        -- or a code that merely ends with it. Same rule as autocountRepo's
        -- findItem (2 Dec 2026, the LHTZ-A that came back as the EH12).
        ORDER BY CASE WHEN item_code = ? THEN 0
                      WHEN REPLACE(UPPER(item_code), ' ', '') = ? THEN 1
                      WHEN REPLACE(UPPER(barcode),   ' ', '') = ? THEN 2
                      ELSE 3 END
        LIMIT 1`
    )
    .get(norm, norm, norm, raw, norm, norm);

  return item || null;
}

// ---- listItems: full catalogue ---------------------------------------------
function listItems() {
  return db
    .prepare(
      `SELECT item_code, barcode, description, brand, uom, unit_price
         FROM items ORDER BY description`
    )
    .all();
}

// ---- createOrder -----------------------------------------------------------
function createOrder({ notes = "", lines } = {}) {
  if (!Array.isArray(lines) || lines.length === 0) {
    const e = new Error("Order must contain at least one line.");
    e.status = 400;
    throw e;
  }
  // Note lines carry no item code or quantity: they are the machine heading,
  // the repair comment and the sub-total rows that make a Sales Order readable
  // as the AutoCount block it will be keyed into. Priced lines still validate.
  for (const l of lines) {
    if (l.note) continue;
    if (!l.item_code || !Number.isFinite(Number(l.quantity)) || Number(l.quantity) <= 0) {
      const e = new Error("Each line needs an item_code and quantity > 0.");
      e.status = 400;
      throw e;
    }
  }

  const soNumber = nextSoNumber();
  let totalQty = 0;
  let totalAmount = 0;

  const insertOrder = db.prepare(
    `INSERT INTO orders (so_number, status, notes, total_qty, total_amount)
     VALUES (?, 'SUBMITTED', ?, 0, 0)`
  );
  const insertLine = db.prepare(
    `INSERT INTO order_lines
       (order_id, item_code, description, uom, unit_price, quantity, line_amount, is_package)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const updateOrder = db.prepare(
    `UPDATE orders SET total_qty = ?, total_amount = ? WHERE id = ?`
  );

  const tx = db.transaction(() => {
    const info = insertOrder.run(soNumber, notes);
    const orderId = info.lastInsertRowid;

    for (const l of lines) {
      if (l.note) {
        // Stored so the order reads back as a block; contributes nothing to the
        // totals. A sub-total row carries its amount for display only — adding
        // it to totalAmount would count that machine twice.
        insertLine.run(orderId, "", l.description || "", "", 0, 0, Number(l.line_amount) || 0, 0);
        continue;
      }
      const qty = Number(l.quantity);
      const price = Number(l.unit_price) || 0;
      const amount = qty * price;
      totalQty += qty;
      totalAmount += amount;
      insertLine.run(
        orderId,
        l.item_code,
        l.description || l.item_code,
        l.uom || "UNIT",
        price,
        qty,
        amount,
        l.is_package ? 1 : 0
      );
    }
    updateOrder.run(totalQty, totalAmount, orderId);
    return orderId;
  });

  const orderId = tx();
  return {
    id: orderId,
    so_number: soNumber,
    status: "SUBMITTED",
    total_qty: totalQty,
    total_amount: Number(totalAmount.toFixed(2)),
  };
}

// ---- getOrder --------------------------------------------------------------
function getOrder(soNumber) {
  const order = db.prepare("SELECT * FROM orders WHERE so_number = ?").get(soNumber);
  if (!order) return null;
  order.lines = db.prepare("SELECT * FROM order_lines WHERE order_id = ?").all(order.id);
  return order;
}

// ============================================================================
// SERVICE SLIP OPERATIONS
// ============================================================================
// The next free slip number, bumping the counter past anything already used.
//
// The counter only ever goes up, so in normal running the first bump lands on
// a free number and the loop turns once. It earns its keep when the counter is
// BEHIND the slips that exist, which happens two ways:
//
//   - deliberately, to fill the gap a deleted slip left behind. Slip 00068 was
//     a WhatsApp test, deleted, and nobody outside the office ever saw the
//     number - so it is free to use again, and John would rather use it than
//     leave a hole in the book.
//   - accidentally, after a restore from backup, where the database goes back
//     in time and the counter with it.
//
// Without this, either case ends the same way: INSERT hits the UNIQUE
// constraint on slip_number and registration fails at the counter with a
// customer standing there. That is the worst possible moment to find out the
// counter is out of step, and the customer is the one who pays for it.
//
// MUST BE CALLED INSIDE A TRANSACTION - it reads and writes the counter, and
// two registrations at once would otherwise both see the same value. Every
// caller already has one open; SQLite forbids nesting them, which is why this
// takes the statements rather than opening its own.
function allocateSlipNumber() {
  const bump = db.prepare("UPDATE counters SET value = value + 1 WHERE name = 'slip_number'");
  const read = db.prepare("SELECT value FROM counters WHERE name = 'slip_number'");
  const taken = db.prepare("SELECT 1 AS n FROM service_slips WHERE slip_number = ?");

  // Bounded so a counter left absurdly low cannot spin forever holding the
  // transaction open. 100000 is every number the 5-digit format can express,
  // so reaching it means something is wrong that a loop cannot fix.
  for (let i = 0; i < 100000; i++) {
    bump.run();
    const slipNumber = String(read.get().value).padStart(5, "0");
    if (!taken.get(slipNumber)) return slipNumber;
  }
  const e = new Error("Could not find a free slip number. Check the slip_number counter.");
  e.status = 500;
  throw e;
}

function nextSlipNumber() {
  return db.transaction(allocateSlipNumber)();
}

// ---- Unused slip numbers, offered at registration ---------------------------
// John, 30 Sep 2026: he deleted 00108 and remade it, and it came out 00114 -
// because 00109 to 00113 already existed, and a number is only handed back
// automatically when the deleted slip was the LAST one (see deleteSlip). His
// answer was a dropdown at the top of Register: defaulted to the next number,
// and listing any unused ones below it.
//
// Each free number carries what it WAS, read from the deleted_slips backup,
// so nobody reuses a number for a different customer by accident: a deleted
// slip's number may already be on a machine tag or in a customer's WhatsApp.
//
// `next` is what allocateSlipNumber() would give right now. It is shown, not
// reserved - the form sends "" for it, so somebody registering at the same
// moment cannot make the default clash.
function freeSlipNumbers(limit = 50) {
  const counter = Number((db.prepare("SELECT value FROM counters WHERE name = 'slip_number'").get() || {}).value) || 0;
  const taken = new Set(db.prepare("SELECT slip_number FROM service_slips").all().map((r) => String(r.slip_number)));
  let n = counter + 1;
  while (taken.has(String(n).padStart(5, "0"))) n++;
  const next = String(n).padStart(5, "0");

  const was = db.prepare(
    "SELECT company, deleted_at FROM deleted_slips WHERE slip_number = ? ORDER BY id DESC LIMIT 1"
  );
  const free = [];
  // Newest first: a slip deleted this morning is the one somebody is about to
  // re-register, and it should not be at the bottom of a long list.
  for (let i = counter; i >= 1 && free.length < limit; i--) {
    const num = String(i).padStart(5, "0");
    if (taken.has(num)) continue;
    const w = was.get(num);
    free.push({ slip_number: num, was: w ? w.company : "", deleted_at: w ? w.deleted_at : "" });
  }
  return { next, free };
}

// A number the person registering chose from that list. Checked HERE, inside
// the registration's own transaction, rather than trusted from the dropdown:
// the list is a picture of a moment ago, and two people can pick the same
// gap. The counter is not moved - a filled gap is behind it already.
//
// MUST BE CALLED INSIDE A TRANSACTION, like allocateSlipNumber().
function claimSlipNumber(wanted) {
  const digits = String(wanted || "").trim();
  if (!/^\d{1,5}$/.test(digits)) {
    const e = new Error("That is not a slip number."); e.status = 400; throw e;
  }
  const num = digits.padStart(5, "0");
  const counter = Number((db.prepare("SELECT value FROM counters WHERE name = 'slip_number'").get() || {}).value) || 0;
  // Only a gap BEHIND the counter. A number ahead of it is not unused, it is
  // future - and taking it would make the counter walk into it later.
  if (Number(num) < 1 || Number(num) > counter) {
    const e = new Error(`${num} is not an unused slip number. Pick from the list, or leave it on the next number.`);
    e.status = 400; throw e;
  }
  if (db.prepare("SELECT 1 FROM service_slips WHERE slip_number = ?").get(num)) {
    const e = new Error(`Slip ${num} was just taken by somebody else. Pick again.`);
    e.status = 409; throw e;
  }
  return num;
}

// Create a new service slip with its machines. Returns the created slip (with machines).
// A signature is a PNG data URL drawn on the phone. Cap it so a malformed or
// oversized payload can't bloat the database — a trimmed signature is a few KB,
// so this is generous while still being a limit.
const MAX_SIGNATURE_CHARS = 400_000;

function cleanSignature(sig) {
  if (!sig || typeof sig !== "string") return "";
  if (!sig.startsWith("data:image/png;base64,")) return "";
  if (sig.length > MAX_SIGNATURE_CHARS) return "";
  return sig;
}

// Everything the customer could read on the slip they signed. The comparison
// later is against THIS, not against a guess at what mattered - every field
// here is printed on the PDF, so every one of them is material.
function signedShape(slip, machines) {
  return {
    company: slip.company || "",
    contact_name: slip.contact_name || "",
    contact_number: slip.contact_number || "",
    whatsapp_number: slip.whatsapp_number || "",
    contact2_name: slip.contact2_name || "",
    contact2_number: slip.contact2_number || "",
    notes: slip.notes || "",
    machines: (machines || []).map((m) => ({
      machine_desc: m.machine_desc || "",
      serial_no: m.serial_no || "",
      // On the slip they put their name to, so it belongs in the record of
      // what they put their name to. Slips signed before this existed simply
      // have no such key, which reads as blank.
      job_site: m.job_site || "",
      remarks: m.remarks || "",
    })),
  };
}

// ---- The paper booklet's number ---------------------------------------------
// John, 1 Oct 2026: slips are still written in the booklet too, and staff
// quote both numbers. Optional, numbers only (his mock-up), kept as text so a
// leading nought survives. Printed ahead of the app's: "S/S: 37016 / 00095".
// On the Sales Order from the start; on the Repair Quotation too since 24 Nov
// 2026 (John) - the customer reads the quotation with the booklet's copy in
// hand, and the two documents are meant to read the same.
function cleanPhysicalSs(v) {
  const s = String(v == null ? "" : v).replace(/\s+/g, "");
  if (!s) return "";
  if (!/^\d{1,12}$/.test(s)) {
    const e = new Error("Physical SS: numbers only - the number printed on the booklet's slip.");
    e.status = 400; throw e;
  }
  return s;
}
function physicalSsPrefix(slip) {
  const p = String((slip && slip.physical_ss) || "").trim();
  return p ? `${p} / ` : "";
}

function createSlip({ company, debtor_code = "", contact_name = "", contact_number = "", whatsapp_number = "", contact2_name = "", contact2_number = "", check_service = false, repair_only = false, quote_first = false, notes = "", machines = [], signature = "", created_by = "", slip_number = "", physical_ss = "", submit_id = "" } = {}) {
  // Which filled-in form this is (1 Dec 2026, slips 00387-00389). A form
  // already registered gets its slip back rather than a second one - see the
  // submit_id migration in db.js. Checked first, before anything that could
  // refuse: a retry that has picked a slip number from the unused list would
  // otherwise be told its own number is taken.
  const submitId = String(submit_id || "").trim();
  const cleanSubmitId = /^[A-Za-z0-9-]{8,64}$/.test(submitId) ? submitId : "";
  if (cleanSubmitId) {
    const done = db.prepare("SELECT slip_number FROM service_slips WHERE submit_id = ?").get(cleanSubmitId);
    if (done) return { ...getSlip(done.slip_number), repeat: true };
  }
  const physicalSs = cleanPhysicalSs(physical_ss);
  const newCompanyName = String(company || "").trim();
  if (!company || !String(company).trim()) {
    const e = new Error("Company is required to register a service slip.");
    e.status = 400; throw e;
  }
  // Machines arrive either as plain strings (what the app sent before serial
  // numbers existed, and what any phone running a cached copy still sends) or
  // as { desc, serial }. Both are accepted so an old app cannot fail to
  // register a slip just because it predates the field.
  const machineList = (Array.isArray(machines) ? machines : [])
    .map((m) => (typeof m === "string"
      ? { desc: m.trim(), serial: "", remarks: "" }
      : { desc: String((m && m.desc) || "").trim(),
          // The AutoCount item, when one was chosen from the list. Trimmed and
          // kept as sent: it is written, not searched, so it must be the exact
          // code the catalogue holds.
          code: String((m && m.machine_code) || "").trim(),
          serial: String((m && m.serial) || "").trim(),
          // AutoCount's ItemCategory for this model, resolved by the route
          // before we got here. Only used to name the machine on paper.
          type: String((m && m.machine_type) || "").trim().slice(0, 40),
          remarks: String((m && m.remarks) || "").trim().slice(0, 500),
          // Where this machine works. Short by design: it goes on one line of
          // a quotation beside the machine, not in a paragraph.
          job_site: String((m && m.job_site) || "").trim().slice(0, 120),
          // Phones run a cached copy of the app for a shift after a deploy, so
          // this per-machine tick still arrives from the counter. It is folded
          // into the slip-wide flag below rather than honoured per machine.
          quote: !!(m && m.quote) }))
    .filter((m) => m.desc);
  if (machineList.length === 0) {
    const e = new Error("At least one machine is required.");
    e.status = 400; throw e;
  }

  // A quotation is agreed for the job, not for one machine in it - so it is a
  // property of the slip. An older app that ticked it per machine still counts:
  // if any machine was ticked, the customer asked for a quote.
  const wantsQuote = !!quote_first || machineList.some((m) => m.quote);

  // Opposites, and the form clears one when the other is ticked. Belt and
  // braces here, because an old or hand-rolled client could send both and
  // "service everything but do not service anything" is not a request.
  const checkService = !!check_service && !repair_only;

  const insertSlip = db.prepare(
    `INSERT INTO service_slips (slip_number, company, debtor_code, contact_name, contact_number, whatsapp_number, contact2_name, contact2_number, check_service, repair_only, quote_first, notes, created_by, physical_ss, submit_id, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')`
  );
  const insertMachine = db.prepare(
    "INSERT INTO slip_machines (slip_id, machine_desc, machine_code, serial_no, remarks, machine_type, job_site, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  );
  const insertSignature = db.prepare(
    "INSERT INTO slip_signatures (slip_id, image, signed_content) VALUES (?, ?, ?)"
  );

  // The signature is the customer accepting the printed terms, so it is
  // required. The message names the fix for the one case that isn't a missing
  // signature: a phone still running a cached copy of the app from before this
  // field existed, which would otherwise post without one and get a bare 400.
  const sig = cleanSignature(signature);
  if (!sig) {
    const e = new Error(
      "Customer signature is required. If you don't see a signature box, close and reopen the app to update it."
    );
    e.status = 400; throw e;
  }

  const tx = db.transaction(() => {
    // Already inside a transaction, so the bare allocator rather than
    // nextSlipNumber() - that one opens its own, and SQLite forbids nesting.
    // A number chosen from the unused list is claimed instead, and checked
    // here, inside the same transaction as the insert - see claimSlipNumber().
    const slipNumber = String(slip_number || "").trim()
      ? claimSlipNumber(slip_number)
      : allocateSlipNumber();
    const info = insertSlip.run(slipNumber, String(company).trim(), String(debtor_code || "").trim(), contact_name, contact_number, whatsapp_number, String(contact2_name || "").trim(), String(contact2_number || "").trim(), checkService ? 1 : 0, repair_only ? 1 : 0, wantsQuote ? 1 : 0, notes, String(created_by || "").trim().slice(0, 60), physicalSs, cleanSubmitId);
    const slipId = info.lastInsertRowid;
    // Every machine starts RECEIVED, even when the customer asked for a quote.
    // Marking them AWAITING_QUOTE here used to put the slip on Sales' Need to
    // Quote list the moment it was written - before a technician had opened
    // anything, with no parts and no labour to quote. A machine reaches that
    // list when a technician sends it, which is when there is a figure to give.
    for (const m of machineList) {
      insertMachine.run(slipId, m.desc, m.code, m.serial, m.remarks, m.type, m.job_site || "", "RECEIVED");
    }
    if (sig) {
      // Written inside the same transaction as the slip, so a signature can
      // never exist without a record of what it was given for.
      insertSignature.run(slipId, sig, JSON.stringify(signedShape(
        { company: newCompanyName, contact_name, contact_number, whatsapp_number, notes },
        machineList.map((m) => ({ machine_desc: m.desc, serial_no: m.serial,
                                  job_site: m.job_site || "", remarks: m.remarks }))
      )));
    }
    return { slipNumber, slipId };
  });

  const { slipNumber, slipId } = tx();
  deriveSlipStatus(slipId);
  return getSlip(slipNumber);
}

// What the technicians' list is, said in SQL.
//
// A slip belongs to the workshop while any machine on it still needs the
// workshop - and that is a question about the MACHINES, not about the slip's
// status. The status is one word trying to describe five machines at different
// stages, and every time it has been used to answer this, a machine has gone
// missing:
//
//   ALL_REPAIRED  hid a slip whose fifth machine had never been touched
//   PART_SO       the same again, until it was split out
//   INVOICED      slip 00007. Sales recorded the document for the FIRST batch,
//                 the whole slip went to "Invoice Created", and the HBZ260EZ
//                 still on the bench went with it.
//
// So the status filter stays - it is what keeps finished slips off the list -
// but a slip is pulled back regardless if it holds a machine that is neither
// billed nor done with. Only ever adds; nothing that used to show stops.
//
// REPAIRED and CONDEMNED machines are not workshop work: one is finished and
// the other is waiting on somebody to say where it went. A slip of nothing but
// those keeps whatever its status decides, which is the behaviour that lets a
// technician un-tick a machine they marked repaired by mistake.
const WORKING_SCOPE = `(
  status != 'CLOSED'
  AND (
    status NOT IN ('ALL_REPAIRED', 'CONVERTED', 'INVOICED', 'READY_TO_CLOSE')
    OR EXISTS (
      SELECT 1 FROM slip_machines m
       WHERE m.slip_id = service_slips.id
         AND TRIM(IFNULL(m.converted_at, '')) = ''
         AND m.state NOT IN ('REPAIRED', 'CONDEMNED')
    )
  )
)`;

// WHAT CLOSE SERVICE OFFERS. One definition for its list and its search.
//
// REPAIRED since 27 Oct 2026 (John): every machine finished and nothing
// billed. Those used to wait for a Sales Order before Close Service would show
// them, but a machine checked and found fine is handed back with no invoice at
// all, and sales have to be able to find the slip to close it that way.
//
// NOT WHILE A MACHINE IS STILL IN THE WORKSHOP (John, 29 Oct 2026). Slip
// 00239: the W80P 2/2 was billed, its DO recorded and the machine collected,
// so the slip went to INVOICED and showed here - with the W80P 1/2 not yet
// touched. Nothing on it can be closed. Such a slip stays off this list (and
// its search) until the last machine is finished, UNLESS one of its Sales
// Orders is still waiting for its DO/CS/INV number: sales record that here,
// so 00209's first batch keeps it on until they have.
//
// OR UNLESS A BILLED MACHINE IS STILL WAITING TO BE COLLECTED (John, 11 Nov
// 2026). Slip 00269: seven of ten machines billed, both DOs recorded, the
// customer collecting them in batches - and Close Service, the only place a
// collection is ticked, did not show the slip because two machines were still
// untouched. It stays on now until everything billed has gone; it still cannot
// CLOSE until the last machine is billed (closeSlip says so, and so does the
// slip's window). 00239's own case - its billed machine already collected -
// still stays off.
const CLOSE_SCOPE = `(
  (
       status IN ('REPAIRED', 'ALL_REPAIRED', 'CONVERTED', 'INVOICED', 'PART_SO', 'READY_TO_CLOSE')
       OR (
         -- Everything on it is either billed or condemned: nothing left to do
         -- in the workshop, even if a condemned machine still has to be
         -- accounted for. Closing refuses in that case, and says so.
         status != 'CLOSED'
         AND EXISTS (SELECT 1 FROM slip_machines m WHERE m.slip_id = service_slips.id)
         AND NOT EXISTS (
           SELECT 1 FROM slip_machines m
            WHERE m.slip_id = service_slips.id
              AND m.state != 'CONDEMNED'
              AND (m.converted_at IS NULL OR m.converted_at = '')
         )
       )
  )
  AND (
    NOT EXISTS (
      SELECT 1 FROM slip_machines m
       WHERE m.slip_id = service_slips.id
         AND TRIM(IFNULL(m.converted_at, '')) = ''
         AND m.state NOT IN ('REPAIRED', 'CONDEMNED')
    )
    OR EXISTS (
      SELECT 1 FROM orders o
       WHERE o.notes = 'S/S: ' || service_slips.slip_number
         AND TRIM(IFNULL(o.closing_ref, '')) = ''
    )
    OR EXISTS (
      SELECT 1 FROM slip_machines m
       WHERE m.slip_id = service_slips.id
         AND TRIM(IFNULL(m.converted_at, '')) != ''
         AND TRIM(IFNULL(m.disposal, '')) = ''
    )
  )
)`;

// List slips filtered by status group. 'active' = everything not CLOSED.
function listSlips(statusFilter = "active") {
  let rows;
  if (statusFilter === "open") {
    rows = db.prepare("SELECT * FROM service_slips WHERE status = 'OPEN' ORDER BY slip_number").all();
  } else if (statusFilter === "working") {
    // Open Service scope: still being worked on (not repaired, not closed)
    rows = db.prepare(
      `SELECT * FROM service_slips WHERE ${WORKING_SCOPE} ORDER BY slip_number`
    ).all();
  } else if (statusFilter === "need_quote") {
    // What the technicians have handed back for pricing. Oldest first: the one
    // waiting longest is the one the customer has been waiting on.
    //
    // Asked of the MACHINES. It used to ask the slip - status = 'NEED_QUOTE' -
    // which worked only while one machine's state was allowed to become the
    // whole slip's. It no longer is, and this is the truer question in any
    // case: what is on this screen is machines waiting to be quoted.
    //
    // AND machines already quoted, waiting on the customer's answer (John,
    // 11 Nov 2026): they used to drop off once "Mark as Quoted" was pressed,
    // and a customer who never rang back was then on no list sales look at.
    // The page shows them in a section of their own; each row's to_quote and
    // quote_waiting (withQuoteCounts) say which section, and the home tile
    // counts only the slips with something to quote.
    rows = db.prepare(
      `SELECT * FROM service_slips s
        WHERE s.status != 'CLOSED'
          AND EXISTS (SELECT 1 FROM slip_machines m
                       WHERE m.slip_id = s.id AND m.state IN ('AWAITING_QUOTE', 'QUOTED'))
        ORDER BY s.slip_number`
    ).all();
  } else if (statusFilter === "repaired" || statusFilter === "call_customer") {
    rows = db.prepare(`SELECT * FROM service_slips WHERE ${CLOSE_SCOPE} ORDER BY slip_number`).all();
  } else if (statusFilter === "closed") {
    rows = db.prepare("SELECT * FROM service_slips WHERE status = 'CLOSED' ORDER BY slip_number DESC").all();
  } else if (statusFilter === "all") {
    rows = db.prepare("SELECT * FROM service_slips ORDER BY slip_number DESC").all();
  } else {
    // 'active': anything not yet closed
    rows = db.prepare("SELECT * FROM service_slips WHERE status != 'CLOSED' ORDER BY slip_number").all();
  }
  // Attach machine list (lightweight — descriptions only) for dropdown display.
  // decided_at comes along so a list can say how long a machine has been
  // waiting - it is when the machine last moved, which for one sitting on
  // Sales' list is when it was sent to them.
  // foc and no_issue for the FOC label Close Service lists by (9 Dec 2026).
  // numbered and has_work for the slip labels Open Service now shows and
  // filters by (John, 10 Dec 2026) - the same test as the slip search below.
  const getMachines = db.prepare(
    `SELECT m.id, m.machine_desc, m.state, m.disposal, m.converted_at, m.decided_at, IFNULL(m.foc, 0) AS foc,
            IFNULL(m.no_issue, 0) AS no_issue, IFNULL(m.pre_repaired, 0) AS pre_repaired, IFNULL(m.reassemble, 0) AS reassemble,
            CASE WHEN TRIM(IFNULL(m.so_number, '')) = '' THEN NULL
                 WHEN EXISTS (SELECT 1 FROM orders o WHERE o.so_number = m.so_number
                                 AND TRIM(IFNULL(o.closing_ref, '')) != '') THEN 1
                 ELSE 0 END AS numbered,
            CASE WHEN IFNULL(m.labour_charge, 0) > 0
                   OR TRIM(IFNULL(m.repair_comment, '')) != ''
                   OR EXISTS (SELECT 1 FROM machine_parts p WHERE p.machine_id = m.id)
                 THEN 1 ELSE 0 END AS has_work
       FROM slip_machines m WHERE m.slip_id = ?`
  );
  for (const r of rows) r.machines = getMachines.all(r.id);
  return rows.map(withQuoteCounts);
}

// How many machines on this slip are waiting on Sales, and how many on the
// customer. What the lists put beside "In Progress", now that the status
// itself no longer says.
//
// Counted per slip rather than joined into every query above, because those
// queries are six different shapes and one of them would have been missed.
const countStates = db.prepare(
  `SELECT
     SUM(CASE WHEN state = 'AWAITING_QUOTE' THEN 1 ELSE 0 END) AS to_quote,
     SUM(CASE WHEN state = 'QUOTED'         THEN 1 ELSE 0 END) AS waiting
   FROM slip_machines WHERE slip_id = ?`
);
function withQuoteCounts(slip) {
  if (!slip) return slip;
  const c = countStates.get(slip.id) || {};
  return { ...slip, to_quote: Number(c.to_quote) || 0, quote_waiting: Number(c.waiting) || 0 };
}

// Full slip detail: slip + machines, and each machine's scanned parts.
// The signature is OFF by default, and that is the whole point.
//
// It is a drawn PNG carried as a data URL - 60KB is ordinary and the cap is
// 400KB - and it was attached to every slip this function returns. That is not
// only opening a slip: it is every part scanned, every save, every status
// change, because each of those returns the slip afterwards. Eleven refresh
// points in the app, each re-sending a picture nobody was looking at, over
// workshop Wi-Fi.
//
// Exactly one thing needs it: the printed slip PDF, which fetches it on its
// own. Keeping it in its own table was the first half of this; not putting it
// on the wire is the second.
function getSlip(slipNumber, includeSignature = false) {
  const slip = db.prepare("SELECT * FROM service_slips WHERE slip_number = ?").get(slipNumber);
  if (!slip) return null;
  const machines = db.prepare("SELECT * FROM slip_machines WHERE slip_id = ?").all(slip.id);
  const getParts = db.prepare("SELECT * FROM machine_parts WHERE machine_id = ? ORDER BY id");
  // The collection signature, without its picture: who and when, and which
  // machines it covered (9 Dec 2026).
  const collectRow = collectionSignatureRow(slip.id);
  const collected = coveredIds(collectRow);
  slip.collection_signature = collectRow
    ? { signed_at: collectRow.signed_at, signed_by: collectRow.signed_by } : null;
  // Each machine's trail, for the activity list on View Slips (6 Oct 2026).
  // Kept since 2 Oct 2026 by triggers in db.js; oldest first.
  const historyBy = new Map();
  try {
    for (const h of db.prepare(
      `SELECT machine_id, field, from_value, to_value, who, changed_at, IFNULL(note, '') AS note
         FROM machine_status_history WHERE slip_id = ? ORDER BY id`
    ).all(slip.id)) {
      if (!historyBy.has(h.machine_id)) historyBy.set(h.machine_id, []);
      historyBy.get(h.machine_id).push(h);
    }
  } catch (_) { /* a database from before the table: no history to show */ }
  for (const m of machines) {
    m.parts = getParts.all(m.id);
    m.history = historyBy.get(m.id) || [];
    // What it is short of. Always present, even when empty, so every screen
    // can ask without checking whether the field is there.
    // Whether the customer has signed for condemning it, WITHOUT the image -
    // the picture is hundreds of kilobytes and only what draws it needs it.
    m.has_condemn_signature = !!db.prepare(
      "SELECT 1 FROM machine_condemn_signatures WHERE machine_id = ?"
    ).get(m.id);
    // Signed for on collection, for a "No Problem" machine (9 Dec 2026).
    m.no_issue_signed = Number(m.no_issue) === 1 && collected.has(m.id);
    // Why it cannot go on a Sales Order yet, or "". The picker greys the box
    // with this and the server refuses with it, so they cannot drift apart.
    m.quote_block = quoteBlockReason(slip, m);
    // Why it cannot be sent for quoting again, or "" (6 Nov 2026). The same
    // sentence the server refuses with, so the grey button and the refusal
    // say the same thing.
    m.requote_block = requoteBlockReason(m);
    // Whether its status can be put back - see undoMachineDecision(). Decided
    // here rather than in the app so the button and the rule that refuses it
    // are the same sentence; the app only has to read the answer.
    m.can_undo = canUndoMachine(m);
    // Its earlier repairs, when it has been reopened (8 Oct 2026), and why it
    // cannot be reopened now, or "" - the button reads this, the server
    // refuses with it.
    m.rounds = machineRounds(m.id);
    m.reopen_block = reopenBlockReason(slip, m);
  }
  slip.machines = machines;
  // Parts that belong to the SLIP and to no machine on it - something sold
  // alongside the repair rather than fitted to it. Always present, even when
  // empty, so every screen can ask without checking whether the field is there.
  slip.extras = extrasForSlip(slip.id);
  // Small and always present: whatever displays a slip needs to know it was
  // changed after signing, and a flag nobody fetched is a flag nobody sees.
  slip.amendments = db.prepare(
    "SELECT field, before, after, changed_by, changed_at FROM slip_amendments WHERE slip_id = ? ORDER BY id"
  ).all(slip.id);
  // Whether it was signed, without the image itself - the image is hundreds of
  // kilobytes and is fetched only by what draws it. Anything warning that an
  // edit gets recorded on a signed slip needs the fact, not the picture.
  slip.has_signature = !!db.prepare(
    "SELECT 1 FROM slip_signatures WHERE slip_id = ?"
  ).get(slip.id);
  // The Sales Orders raised for it and the DO/CS/INV recorded against each.
  // Carried with the slip because every screen that shows one shows the other:
  // "SO-2026-00001 -> DO-2609-0101" is one fact, not two.
  slip.orders = slipOrderRefs(slip.slip_number);
  if (includeSignature) {
    const sig = db.prepare("SELECT image FROM slip_signatures WHERE slip_id = ?").get(slip.id);
    slip.signature = sig ? sig.image : "";
  }
  return slip;
}

// WHICH PARTS BOOK THIS MACHINE USES, when somebody has had to say.
//
// Only ever written by a person correcting the guess, so it is stored as given
// and never checked against the list of books here: the app holds that list,
// the server does not, and a server that validated it would have to be
// redeployed every time a book is added.
function setMachineIplModel(slipNumber, machineId, model = "") {
  const { machine } = machineOnSlip(slipNumber, machineId);
  db.prepare("UPDATE slip_machines SET ipl_model = ? WHERE id = ?")
    .run(String(model || "").trim(), machine.id);
  return { ipl_model: String(model || "").trim() };
}

// ---- The customer signing for a condemned machine ---------------------------
// A second decision, taken later than the slip's own signature and about one
// machine: that it is beyond repair and they accept it. John asked for it on
// 25 Sep 2026 - the customer comes in to sign.

function setCondemnSignature(slipNumber, machineId, { image, who = "" } = {}) {
  const { machine } = machineOnSlip(slipNumber, machineId);
  const img = String(image || "").trim();
  if (!img) { const e = new Error("A signature is required."); e.status = 400; throw e; }
  // Only for a machine that IS condemned. A signature saying "I accept this is
  // beyond repair" against a machine being repaired is a document that says
  // something nobody agreed to.
  if (machine.state !== "CONDEMNED") {
    const e = new Error("This machine is not condemned, so there is nothing to sign for.");
    e.status = 409; throw e;
  }
  db.prepare(
    `INSERT INTO machine_condemn_signatures (machine_id, image, signed_by)
     VALUES (?, ?, ?)
     ON CONFLICT(machine_id) DO UPDATE SET
       image = excluded.image,
       signed_by = excluded.signed_by,
       signed_at = datetime('now', 'localtime')`
  ).run(machine.id, img, String(who || "").trim());
  return getSlip(slipNumber);
}

function getCondemnSignature(slipNumber, machineId) {
  const { machine } = machineOnSlip(slipNumber, machineId);
  const row = db.prepare(
    "SELECT image, signed_at, signed_by FROM machine_condemn_signatures WHERE machine_id = ?"
  ).get(machine.id);
  return row || { image: "", signed_at: "", signed_by: "" };
}

// Leaving CONDEMNED throws the signature away with it - see both callers below.
function dropCondemnSignature(machineId) {
  db.prepare("DELETE FROM machine_condemn_signatures WHERE machine_id = ?").run(machineId);
}

// Condemned machines nobody has signed for. The close gate reads this.
function unsignedCondemned(slipId) {
  return db.prepare(
    `SELECT m.machine_desc
       FROM slip_machines m
       LEFT JOIN machine_condemn_signatures g ON g.machine_id = m.id
      WHERE m.slip_id = ? AND m.state = 'CONDEMNED' AND g.machine_id IS NULL
        -- One WE disposed of needs no signature to close: John, 1 Oct 2026.
        -- The customer signs when they take a condemned machine away.
        AND IFNULL(m.disposal, '') != 'DISPOSED'`
  ).all(slipId).map((r) => r.machine_desc);
}

// ---- The customer signing on collection: "No Problem" machines ---------------
// John, 9 Dec 2026. A machine checked and found with nothing wrong goes back
// to the customer free, and they sign in the app when they collect it - once
// for the slip, in Close Service. The slip cannot close until they have.

// Machines saved as "No Problem" and still finished that way.
function noIssueMachines(slipId) {
  return db.prepare(
    `SELECT id, machine_desc FROM slip_machines
      WHERE slip_id = ? AND IFNULL(no_issue, 0) = 1 AND state = 'REPAIRED'
      ORDER BY id`
  ).all(slipId);
}

function collectionSignatureRow(slipId) {
  try {
    return db.prepare(
      "SELECT image, machine_ids, signed_at, signed_by FROM slip_collection_signatures WHERE slip_id = ?"
    ).get(slipId) || null;
  } catch (_) { return null; }       // a database from before the table
}

function coveredIds(row) {
  try { return new Set((JSON.parse((row && row.machine_ids) || "[]") || []).map(Number)); }
  catch (_) { return new Set(); }
}

// "No Problem" machines the customer has not signed for. The close gates read
// this, as they read unsignedCondemned.
function unsignedNoIssue(slipId) {
  const covered = coveredIds(collectionSignatureRow(slipId));
  return noIssueMachines(slipId).filter((m) => !covered.has(m.id)).map((m) => m.machine_desc);
}

function setCollectionSignature(slipNumber, { image, who = "" } = {}) {
  const slip = db.prepare("SELECT * FROM service_slips WHERE slip_number = ?").get(slipNumber);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }
  if (slip.status === "CLOSED") { const e = new Error("Slip is already closed."); e.status = 400; throw e; }
  const img = String(image || "").trim();
  if (!img) { const e = new Error("A signature is required."); e.status = 400; throw e; }
  const ms = noIssueMachines(slip.id);
  if (!ms.length) {
    const e = new Error("No machine on this slip was found with no problem, so there is nothing to sign for.");
    e.status = 409; throw e;
  }
  db.prepare(
    `INSERT INTO slip_collection_signatures (slip_id, image, machine_ids, signed_by)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(slip_id) DO UPDATE SET
       image = excluded.image, machine_ids = excluded.machine_ids,
       signed_by = excluded.signed_by, signed_at = datetime('now', 'localtime')`
  ).run(slip.id, img, JSON.stringify(ms.map((m) => m.id)), String(who || "").trim());
  return getSlip(slipNumber);
}

function getCollectionSignature(slipNumber) {
  const slip = db.prepare("SELECT id FROM service_slips WHERE slip_number = ?").get(slipNumber);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }
  const row = collectionSignatureRow(slip.id);
  return row ? { image: row.image, signed_at: row.signed_at, signed_by: row.signed_by }
             : { image: "", signed_at: "", signed_by: "" };
}

function noIssueRefusal(names) {
  const e = new Error(
    `Found with no problem, not signed for yet: ${names.join(", ")}. ` +
    "The customer signs in the app when they collect - Take the signature in Close Service."
  );
  e.status = 400;
  return e;
}

// The signature on its own, for the one caller that draws it.
function getSlipSignature(slipNumber) {
  const slip = db.prepare("SELECT id FROM service_slips WHERE slip_number = ?").get(slipNumber);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }
  const sig = db.prepare(
    "SELECT image, signed_at, signed_content FROM slip_signatures WHERE slip_id = ?"
  ).get(slip.id);
  if (!sig) return { signature: "", signed_at: "", signed_content: null };
  let content = null;
  try { content = sig.signed_content ? JSON.parse(sig.signed_content) : null; } catch (_) {}
  return { signature: sig.image || "", signed_at: sig.signed_at || "", signed_content: content };
}

// Add a scanned part to a specific machine (or bump qty if same part+technician).

//
// variant tells two lines apart that share an item code. It exists for the
// PulsFOG tubes, where Z00126.03 is four tube types at four different prices:
// merging 222 into 311 because both are Z00126.03 would quietly produce a
// figure that is neither. Everything else passes '' and merges as before.
// A closed slip is finished with. Parts on it have been billed, collected and
// paid for, and a line changed afterwards would put the app's record at odds
// with the invoice the customer holds, with nothing to show it had happened.
//
// Everything short of closed IS editable, including a machine already on a
// Sales Order - that order keeps the lines it was raised with, so correcting
// the slip cannot alter what was billed. The screen says so when it matters.
function assertSlipEditable(slipId) {
  const row = db.prepare("SELECT slip_number, status FROM service_slips WHERE id = ?").get(slipId);
  if (row && row.status === "CLOSED") {
    const e = new Error(`Slip ${row.slip_number} is closed. Its parts can no longer be changed.`);
    e.status = 409; throw e;
  }
}

// WHO can be reached about this slip, in order, skipping any with no number.
//
// ONE list, used by everything: the WhatsApp picker, the Sales Order's contact
// lines and the printed slip. They have drifted before - the server picking
// one number while the screen showed another - and this is what stops the
// question being answered twice.
//
// The first contact's WhatsApp number is separate because a company's office
// line is often not on WhatsApp. The second is a person's mobile, so its
// number IS its WhatsApp number - John's call, and the reason there is no
// third field on the form.
function slipContacts(slip) {
  const out = [];
  const one = String(slip.whatsapp_number || slip.contact_number || "").trim();
  if (one) {
    out.push({ id: 1, name: String(slip.contact_name || "").trim(), number: one });
  }
  const two = String(slip.contact2_number || "").trim();
  if (two) {
    out.push({ id: 2, name: String(slip.contact2_name || "").trim(), number: two });
  }
  return out;
}

// THE definition of a slip-level part: it names a slip and no machine.
//
// Both halves matter. slip_id alone would also match a machine's part if one
// ever gained a slip_id by accident, and this is the query every document is
// built from - a machine's part appearing twice, once in its block and once at
// the bottom, is a line the customer is charged for twice.
function extrasForSlip(slipId) {
  return db.prepare(
    "SELECT * FROM machine_parts WHERE slip_id = ? AND machine_id IS NULL ORDER BY id"
  ).all(slipId);
}

// The same question asked from a part line rather than a machine.
//
// A part reaches its slip one of two ways - through its machine, or directly -
// so the join is a LEFT one and the answer is whichever of the two is there.
// Without this every per-part action (price, quantity, wording, delete) would
// 404 on a slip-level part, which is how they would have silently become
// read-only.
function slipIdForPart(partId) {
  const row = db.prepare(
    `SELECT COALESCE(m.slip_id, p.slip_id) AS slip_id
       FROM machine_parts p
       LEFT JOIN slip_machines m ON m.id = p.machine_id
      WHERE p.id = ?`
  ).get(partId);
  if (!row || row.slip_id == null) { const e = new Error("Part not found."); e.status = 404; throw e; }
  return row.slip_id;
}

// Add a part to the SLIP rather than to a machine.
//
// Same rules as a machine's part - same merge, same free-text handling - with
// one addition that matters: a line ALREADY ON A SALES ORDER is never merged
// into. Bumping the quantity of a billed line would change what the customer
// was charged for after the fact, on a document this app cannot alter. A
// second scan of the same part starts a new line instead, and that line is
// what the next order picks up.
function addPartToSlip(slipNumber, { item_code, description, uom = "UNIT", unit_price = 0, quantity = 1, technician = "", free_text, variant = "", is_package = false } = {}) {
  const slip = db.prepare("SELECT id FROM service_slips WHERE slip_number = ?").get(slipNumber);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }
  if (!item_code) { const e = new Error("item_code is required."); e.status = 400; throw e; }
  assertSlipEditable(slip.id);

  const variantKey = String(variant || "");
  const freeText = !!(free_text || isFreeTextPart(item_code, description));
  const existing = freeText ? null : db.prepare(
    `SELECT * FROM machine_parts
      WHERE slip_id = ? AND machine_id IS NULL AND item_code = ? AND technician = ?
        AND IFNULL(variant, '') = ? AND IFNULL(is_package, 0) = ?
        AND (converted_at IS NULL OR converted_at = '')`
  ).get(slip.id, item_code, technician, variantKey, is_package ? 1 : 0);

  if (existing) {
    db.prepare("UPDATE machine_parts SET quantity = quantity + ? WHERE id = ?")
      .run(Number(quantity) || 1, existing.id);
  } else {
    db.prepare(
      `INSERT INTO machine_parts
         (machine_id, slip_id, item_code, description, uom, unit_price, quantity, technician, variant, free_text, is_package)
       VALUES (NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(slip.id, item_code, description || item_code, uom, Number(unit_price) || 0,
          Number(quantity) || 1, technician, variantKey, freeText ? 1 : 0, is_package ? 1 : 0);
  }
  // A part on the slip is work recorded, the same as a part on a machine.
  deriveSlipStatus(slip.id);
  return extrasForSlip(slip.id);
}

// is_package: an AutoCount Item Package on one line (27 Oct 2026) - see db.js.
function addPartToMachine(machineId, { item_code, description, uom = "UNIT", unit_price = 0, quantity = 1, technician = "", free_text, variant = "", is_package = false } = {}) {
  const machine = db.prepare("SELECT * FROM slip_machines WHERE id = ?").get(machineId);
  if (!machine) { const e = new Error("Machine not found on any slip."); e.status = 404; throw e; }
  if (!item_code) { const e = new Error("item_code is required."); e.status = 400; throw e; }
  assertSlipEditable(machine.slip_id);

  // If the same part was already scanned for this machine by the same tech, bump qty.
  // Same variant too: a second cut of tube 142 adds to the first, but tube 311
  // off the same roll starts a line of its own.
  //
  // EXCEPT a free-text line, which never merges with anything.
  //
  // A5 to A8 and MISC are not parts. They are the codes the accounts use for
  // whatever the catalogue does not carry, and what the line IS gets typed in
  // by hand - so two A8 lines on one machine are two different things that
  // happen to share a code, the way two A7 lines are a weld and a carburettor
  // service. Merging them produces one line, at one description, for two items
  // - and since the description is editable, editing it afterwards then
  // relabels both. The second thing is not wrong on the slip; it is gone from
  // it.
  //
  // Quantity on such a line means "two of THIS one", which only the person who
  // typed the name can say, so it is theirs to set with the stepper.
  const variantKey = String(variant || "");
  const freeText = !!(free_text || isFreeTextPart(item_code, description));
  const existing = freeText ? null : db.prepare(
    // A package and an item can share a code (SZEN 140082002), so which one
    // a line is decides whether it merges.
    "SELECT * FROM machine_parts WHERE machine_id = ? AND item_code = ? AND technician = ? AND IFNULL(variant, '') = ? AND IFNULL(is_package, 0) = ?"
  ).get(machineId, item_code, technician, variantKey, is_package ? 1 : 0);

  if (existing) {
    db.prepare("UPDATE machine_parts SET quantity = quantity + ? WHERE id = ?")
      .run(Number(quantity) || 1, existing.id);
  } else {
    db.prepare(
      `INSERT INTO machine_parts (machine_id, item_code, description, uom, unit_price, quantity, technician, variant, free_text, is_package)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(machineId, item_code, description || item_code, uom, Number(unit_price) || 0, Number(quantity) || 1, technician,
          variantKey,
          // The caller has seen the CATALOGUE description; by the time the row
          // is written, the staff-typed name has replaced it, so the fact
          // cannot be worked out here. Trust the flag, and still check the
          // code ourselves so an old client that sends nothing still works.
          freeText ? 1 : 0, is_package ? 1 : 0);
  }
  deriveSlipStatus(machine.slip_id);      // work recorded: OPEN -> IN_PROGRESS
  return db.prepare("SELECT * FROM machine_parts WHERE machine_id = ? ORDER BY id").all(machineId);
}

// Update a part line's quantity (0 removes it).
function setPartQuantity(partId, quantity) {
  const q = Number(quantity);
  if (!Number.isFinite(q) || q < 0) { const e = new Error("Invalid quantity."); e.status = 400; throw e; }
  assertSlipEditable(slipIdForPart(partId));
  if (q === 0) {
    db.prepare("DELETE FROM machine_parts WHERE id = ?").run(partId);
    return { removed: true };
  }
  db.prepare("UPDATE machine_parts SET quantity = ? WHERE id = ?").run(q, partId);
  return { removed: false, quantity: q };
}

// Update a part line's unit price (used when AutoCount has no price for a part
// and staff key it in manually on the slip).
function setPartPrice(partId, price) {
  const p = Number(price);
  if (!Number.isFinite(p) || p < 0) { const e = new Error("Invalid price."); e.status = 400; throw e; }
  const row = db.prepare("SELECT id FROM machine_parts WHERE id = ?").get(partId);
  if (!row) { const e = new Error("Part not found."); e.status = 404; throw e; }
  assertSlipEditable(slipIdForPart(partId));
  db.prepare("UPDATE machine_parts SET unit_price = ? WHERE id = ?").run(p, partId);
  return { ok: true, unit_price: p };
}

// Some catalogue entries stand in for something that is not really a catalogue
// part - the A5 to A8 service and sundry codes, and the MISC placeholders. The
// code is right for the accounts; the description is whatever the part
// actually was, and only the person holding it knows that.
//
// The marker can sit in EITHER field. "MISC - INDENT UNIT_PARTS" is one entry;
// whether AutoCount carries that as the code or as the description of a code
// like IU-001, it is the same kind of line and needs naming either way.
function isFreeTextPart(itemCode, description = "") {
  const norm = (v) => String(v || "").trim().toUpperCase();
  const code = norm(itemCode);
  if (/^A[5-8]\b/.test(code) || code.startsWith("MISC")) return true;
  // Deliberately "starts with", not "contains": a real part whose description
  // merely mentions miscellaneous something must not become free text.
  return norm(description).startsWith("MISC");
}

function setPartDescription(partId, description) {
  const row = db.prepare("SELECT id, item_code, description, free_text FROM machine_parts WHERE id = ?").get(partId);
  if (!row) { const e = new Error("Part not found."); e.status = 404; throw e; }
  assertSlipEditable(slipIdForPart(partId));
  // The recorded answer first. Re-deriving it would fail the SECOND edit: by
  // then the description has been replaced with the real part name and no
  // longer looks like a placeholder. Older rows have no flag, so fall back.
  const editable = row.free_text ? true : isFreeTextPart(row.item_code, row.description);
  if (!editable) {
    const e = new Error(
      `${row.item_code} takes its description from AutoCount. Only the A5-A8 and MISC lines can be described by hand.`
    );
    e.status = 400; throw e;
  }
  const text = String(description || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, 200);
  if (!text) { const e = new Error("A description is required."); e.status = 400; throw e; }
  db.prepare("UPDATE machine_parts SET description = ? WHERE id = ?").run(text, partId);
  return { ok: true, description: text };
}

// Create the Sales Order for chosen machines on a slip. The slip only reaches
// CONVERTED once every one of its machines has been put on an order.
// Mock SO for now — same shape as createOrder — but tagged with the slip number.
// Labour is billed through AutoCount's service item. This code also marks the
// start of a machine's block on the Sales Order, so each machine with labour
// contributes one of these lines ahead of its parts.
const LABOUR_ITEM_CODE = "A1 SVR LANDSCAPE";
const LABOUR_DESCRIPTION = "Being repair & replacement of part :-";

// Foggers are billed under a different service item. They are pest-management
// equipment, not landscaping equipment, and the two are accounted for
// separately in AutoCount - so a PulsFOG opens its block with A2 and its own
// wording. Only that machine's block: a slip holding a fogger and a
// brushcutter gets A2 over one and A1 over the other.
const PEST_ITEM_CODE = "A2 SVR PEST MGT EQUIPT";
const PEST_DESCRIPTION = "Being repair & replacement of part for pest management equipment.";

// Which item a machine takes - A1 landscape, A2 pest, A3 ride-on, A12
// Automower. The table and the rules live in service-items.js so a model can be
// added without touching this file; the fogger rule is the one the app already
// uses for the tube buttons, passed in rather than rewritten - see the note at
// the foot of fogger-tubes.js.
const FOGGER = require(require("path").join(__dirname, "..", "..", "frontend", "fogger-tubes.js"));
const SERVICE = require(require("path").join(__dirname, "..", "..", "frontend", "service-items.js"));
const MACHINE_TYPES = require(require("path").join(__dirname, "..", "..", "frontend", "machine-types.js"));
function serviceItemFor(machine) {
  const it = SERVICE.itemFor(machine, FOGGER.isFogger);
  return { item_code: it.item_code, description: it.description };
}

// A condemned machine still goes on the order. The customer is collecting it
// along with the repaired ones, and a machine that leaves the building with no
// paperwork is one nobody can account for afterwards - so it gets its usual
// block, at nothing, saying why.
const CONDEMNED_NOTE = "*Condemned - beyond repair";

// PUT BACK TOGETHER (11 Dec 2026, John): a condemned machine the customer is
// taking back, reassembled at a fixed charge - the labour on its service line,
// as any labour is, and this note under the condemned one. Always $20: one
// figure here, and the app's copy (frontend/app.js) is checked against it.
const REASSEMBLY_CHARGE = 20;
const REASSEMBLY_NOTE = "*Reassembled for collection";
const reassembled = (m) => !!m && m.state === "CONDEMNED" && Number(m.reassemble) === 1;
// What a condemned machine is charged: the reassembly, or nothing.
function condemnedLabour(m) { return reassembled(m) ? REASSEMBLY_CHARGE : 0; }

// A phone number the way it is read out: 9847 4578, not 98474578.
//
// Only a bare eight digits, which is every Singapore number. Anything else -
// an office line with a country code, two numbers in one field, a note beside
// it - is left exactly as somebody typed it, because the point is to make the
// familiar shape readable, not to reformat whatever turns up. Digits are never
// added or dropped either way.
function phoneForOrder(raw) {
  const s = String(raw == null ? "" : raw).trim();
  return /^\d{8}$/.test(s) ? `${s.slice(0, 4)} ${s.slice(4)}` : s;
}

// opts.extras - put the slip's loose parts on THIS order.
//
// They are ticked once and once only. A slip is converted a few machines at a
// time, so without a record of which order took them they would ride along on
// every one, and the customer would be charged for the same filter three
// times. Each line carries its own converted_at for the same reason a machine
// does, and an already-converted line is simply not offered again.
// ---- A quote has to be answered before the machine is billed ----------------
//
// John's rule, 25 Sep 2026: a machine that needs quoting cannot go on a Sales
// Order until the customer has been told the price and said to go ahead.
//
// NEEDS QUOTING is both the flag and the state, his call:
//   - the slip is marked "Customer wants a quote first", which covers a machine
//     nobody ever got round to sending for quoting - the case the flag exists
//     for, and the one a state-only rule would let straight through; or
//   - the machine is actually out for quoting right now.
//
// ANSWERED is TO_REPAIR ("they said go ahead") or REPAIRED, which is past it.
//
// CONDEMNED IS EXEMPT. A machine beyond repair is not being quoted for a
// repair, and it still leaves the building on an order at nothing - so holding
// it back would strand the machine, not protect the customer.
function machineNeedsQuoteFirst(slip, machine) {
  if (!slip || !machine) return false;
  if (machine.state === "CONDEMNED") return false;
  const outForQuote = machine.state === "AWAITING_QUOTE" || machine.state === "QUOTED";
  return !!slip.quote_first || outForQuote;
}

function quoteAnswered(machine) {
  return machine.state === "TO_REPAIR" || machine.state === "REPAIRED";
}

// Why this machine cannot go on an order yet, in the words the app shows, or
// "" when it can. One sentence, one source: the picker greys the box with it
// and the server refuses with it.
function quoteBlockReason(slip, machine) {
  if (!machineNeedsQuoteFirst(slip, machine)) return "";
  if (quoteAnswered(machine)) return "";
  if (machine.state === "QUOTED") return "Quoted — waiting for the customer to say go ahead.";
  if (machine.state === "AWAITING_QUOTE") return "Still waiting to be quoted.";
  return "This slip is marked quote first. Quote it and get the customer's go-ahead.";
}

function createSlipOrder(slipNumber, machineIds, opts) {
  const slip = getSlip(slipNumber);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }
  if (slip.status === "CLOSED") { const e = new Error("Slip is already closed."); e.status = 400; throw e; }

  // Only ever the ones not already on an order, whatever the caller asked for.
  // A caller that asks twice is asking by mistake, and the mistake bills a
  // customer twice.
  const extras = (opts && opts.extras)
    ? (slip.extras || []).filter((p) => !String(p.converted_at || "").trim())
    : [];

  // A slip is converted a machine at a time. With no selection, take every
  // machine that has not already gone onto an order.
  const all = slip.machines || [];
  // A LIST that happens to be empty means "no machines". It does not mean "all
  // of them". Those were the same thing until an order could be raised for the
  // slip's loose parts alone; then an empty list quietly swept in every
  // machine on the slip, failed on the first one with no work recorded, and
  // looked from the screen like the button doing nothing at all. Only a caller
  // that gives NO list gets the old default.
  const wanted = Array.isArray(machineIds)
    ? all.filter((m) => machineIds.map(Number).includes(Number(m.id)))
    : all.filter((m) => !m.converted_at);

  // An order of nothing but loose parts is allowed - a customer collecting a
  // spare with no machine on the bench is a real errand - so this refuses only
  // when there is nothing at all to put on it.
  if (!wanted.length && !extras.length) {
    const e = new Error("Nothing selected for the Sales Order.");
    e.status = 400; throw e;
  }
  // A QUOTE THAT HAS NOT BEEN ANSWERED. Named machine by machine, because a
  // slip of four is routinely three confirmed and one still with the customer,
  // and "one of these is not ready" is not something anybody can act on.
  const unanswered = wanted
    .map((m) => ({ m, why: quoteBlockReason(slip, m) }))
    .filter((x) => x.why);
  if (unanswered.length) {
    const e = new Error(
      unanswered.map((x) => `${x.m.machine_desc}: ${x.why}`).join(" ")
    );
    e.status = 409; throw e;
  }

  // ONLY A FINISHED MACHINE. John, 30 Sep 2026: a Sales Order is for a machine
  // that is repaired or condemned, and nothing else - a machine still being
  // worked on has a bill that is not finished either. Checked after the quote
  // block above, which already names the ones out with the customer, so this
  // catches the ones still on the bench.
  const unfinished = wanted
    .filter((m) => m.state !== "REPAIRED" && m.state !== "CONDEMNED")
    .map((m) => m.machine_desc);
  if (unfinished.length) {
    const e = new Error(
      `Not finished yet: ${unfinished.join(", ")}. Only a repaired or condemned machine can go on a Sales Order.`
    );
    e.status = 409; throw e;
  }

  const already = wanted.filter((m) => m.converted_at);
  if (already.length) {
    const e = new Error(
      `Already on a Sales Order: ${already.map((m) => m.machine_desc).join(", ")}. Each machine can only be converted once.`
    );
    e.status = 400; throw e;
  }

  // Refuse a machine with no work recorded at all, naming it - an empty block
  // in AutoCount is worse than a clear refusal here.
  //
  // Condemned machines are exempt. Being condemned IS the fact the block
  // records, and it is often the whole of it: a machine written off on sight
  // has no parts, no labour and nothing anyone typed.
  // A machine confirmed free of charge is exempt too: "nothing done, nothing
  // charged" is the fact its block records (9 Oct 2026).
  const untouched = wanted
    .filter((m) => m.state !== "CONDEMNED" && !m.foc)
    .filter((m) => (m.parts || []).length === 0 && !String(m.repair_comment || "").trim() && !(Number(m.labour_charge) > 0))
    .map((m) => m.machine_desc);
  if (untouched.length) {
    const e = new Error(`No work recorded on: ${untouched.join(", ")}. Add parts, a labour charge or a repair comment before converting.`);
    e.status = 400; throw e;
  }

  // With the booklet's number: the Sales Order is the one document that
  // carries it (John, 1 Oct 2026). The quotation below builds without.
  const lines = slipBlockLines(slip, wanted, all, extras, { physicalSs: true });

  const so = createOrder({ notes: `S/S: ${slip.slip_number}`, lines });

  return finishSlipOrder(slip, wanted, so, extras, String((opts && opts.who) || "").trim());
}

// The block, exactly as it is keyed into AutoCount, one per machine:
//
//   A1 SVR LANDSCAPE  "Being repair & replacement of part :-"   qty 1, labour
//   (no code)         "525BX Handheld Blower, S/N: 2025280, S/S: 00042 (R) - 1/6"
//   <parts>
//   (no code)         "*Too much 2T Oil"          <- repair comment
//   (no code)         "SubTotal"                  <- machine total
//   (blank)
//
// and the customer's contact on the last line. The un-coded rows are note
// lines: no price, no quantity, no effect on the order total.
//
// A service line opens EVERY block, including at 0.00. In AutoCount it marks
// where a machine's parts begin, so a block without it cannot be read. Which
// service item it is depends on the machine - A1 for landscaping equipment,
// A2 for a fogger - see serviceItemFor().
//
// WHY THIS IS ITS OWN FUNCTION
// Two documents are built from it: the Sales Order keyed into AutoCount, and
// the Repair Quotation the customer is sent to approve. They have to agree
// line for line and cent for cent - Sales send the quotation, then raise the
// order, and a customer who reads $140 on one and $155 on the other has been
// told two different things about the same repair. One builder, two readers.
// What heads the slip-level block on a Sales Order and a quotation. One
// wording, because the two documents are read side by side.
const EXTRAS_HEADING = "Additional parts";

// CHINESE IN A REPAIR COMMENT (12 Oct 2026, John). The Quotation prints the
// English Sales typed for it (comment_en), or leaves it off when there is none
// - the quotation's PDF font has no Chinese characters, so the original would
// print as garbage. The Sales Order prints the technician's own words.
const HAS_CHINESE = /[㐀-鿿豈-﫿]/;
function quotationComment(m) {
  const comment = String(m.repair_comment || "").trim();
  if (!HAS_CHINESE.test(comment)) return comment;
  return String(m.comment_en || "").trim();
}

function slipBlockLines(slip, wanted, all, extras = [], { physicalSs = false, quotation = false } = {}) {
  const lines = [];
  const total = all.length;

  wanted.forEach((m, n) => {
    // A condemned machine is charged for nothing, whatever was scanned against
    // it before the customer said no. Its parts were never fitted and its
    // labour was never spent, so neither is billed and neither is listed -
    // a priced line on a block that has to total nothing is a line somebody
    // will one day add up.
    const condemned = m.state === "CONDEMNED";
    // ...except putting it back together for the customer (11 Dec 2026).
    const labour = condemned ? condemnedLabour(m) : Number(m.labour_charge) || 0;
    const parts = condemned ? [] : (m.parts || []);

    const svc = serviceItemFor(m);
    lines.push({
      item_code: svc.item_code,
      description: svc.description,
      uom: "NOS",
      unit_price: labour,
      quantity: 1,
    });

    // Position is the machine's place on the SLIP, not in this order - so a
    // slip of six converted in two goes still reads 1/6 ... 6/6.
    const pos = all.findIndex((x) => Number(x.id) === Number(m.id)) + 1;
    const techs = [...new Set(parts.map((p) => p.technician).filter(Boolean))];
    const who = techs.length ? ` (${techs.join("/")})` : "";
    const serial = String(m.serial_no || "").trim();
    // Drop the "- 1/2" the app adds when several of the same machine come in
    // together. On the slip it tells one unit from another; on the Sales Order
    // it collides with the position, so a line would read "525BX - 1/2 ... -
    // 1/3". Only the position on the slip belongs here.
    //
    // And say what the machine IS. Sales register by typing the model alone -
    // "EBZ5100" - because that is the fast thing to type with a customer in
    // front of them; a document leaving the building has to read "EBZ5100
    // Backpack Blower". The slip keeps what was typed; only the paper changes.
    const model = MACHINE_TYPES.expand(
      String(m.machine_desc || "").replace(/\s-\s\d+\/\d+$/, "").trim(),
      m.machine_type);
    lines.push({
      note: true,
      description:
        `${model}` +
        (serial ? `, S/N: ${serial}` : "") +
        `, S/S: ${physicalSs ? physicalSsPrefix(slip) : ""}${slip.slip_number}${who} - ${pos}/${total}`,
    });

    let machineTotal = labour;
    for (const p of parts) {
      lines.push({
        item_code: p.item_code, description: p.description, uom: p.uom,
        unit_price: p.unit_price, quantity: p.quantity,
        // An Item Package goes into AutoCount as its own shape (27 Oct 2026).
        ...(Number(p.is_package) ? { is_package: true } : {}),
      });
      machineTotal += p.unit_price * p.quantity;
    }

    // What the technician wrote, then - for a condemned machine - why it is
    // here at nothing. Both, because the technician's line says what was wrong
    // with it and this one says what was decided about it.
    const comment = String(m.repair_comment || "").trim();
    // The Quotation's own wording of it: the English, where it was in Chinese.
    const printed = quotation ? quotationComment(m) : comment;
    if (printed) lines.push({ note: true, description: `*${printed}` });
    if (condemned) lines.push({ note: true, description: condemnedNote(m) });
    if (reassembled(m)) lines.push({ note: true, description: REASSEMBLY_NOTE });
    // Free of charge, as the technician confirmed (9 Oct 2026, John). Said
    // only while it is still $0: work added afterwards is charged for.
    const charged = labour + parts.reduce((s, p) => s + p.unit_price * p.quantity, 0);
    if (!condemned && m.foc && charged === 0) {
      // "Save - No Problem" (9 Dec 2026) says so in its own words.
      lines.push({ note: true, description: Number(m.no_issue) ? "*No issue found (FOC)"
                                         : comment ? "*FOC" : "*No servicing (FOC)" });
    }

    // Where the machine works, at the foot of its block and immediately above
    // its SubTotal - John's placement, Sep 2026. It is the customer's own
    // reference, not ours: a contractor with the same blower on four sites
    // reads down the quotation looking for which one this is, and the machine
    // heading at the top of the block is already carrying the model, the
    // serial, the slip number and the position.
    //
    // No asterisk. That marks the technician's comment, and this is neither a
    // comment nor ours to have written.
    const site = String(m.job_site || "").trim();
    if (site) lines.push({ note: true, description: `Job site: ${site}` });

    lines.push({ note: true, description: "SubTotal", line_amount: machineTotal });
    // Blank row between machines, as the keyed block has.
    if (n < wanted.length - 1) lines.push({ note: true, description: "" });
  });

  // Anything sold with the repair but fitted to no machine, in a block of its
  // own at the foot of the order - John's call, and the right one: these lines
  // belong to nobody's block, and putting them inside one would bill them
  // under that machine.
  //
  // No service code opens this block, unlike a machine's. A machine's opener
  // carries its labour and files the job under the right service account;
  // there is no labour here and no service to file, only parts that carry
  // their own codes. A heading note and a SubTotal give it the same shape on
  // the page without putting anything in an account it does not belong in.
  if (extras && extras.length) {
    if (wanted.length) lines.push({ note: true, description: "" });
    lines.push({ note: true, description: EXTRAS_HEADING });
    let extrasTotal = 0;
    for (const p of extras) {
      lines.push({
        item_code: p.item_code, description: p.description, uom: p.uom,
        unit_price: p.unit_price, quantity: p.quantity,
        // An Item Package goes into AutoCount as its own shape (27 Oct 2026).
        ...(Number(p.is_package) ? { is_package: true } : {}),
      });
      extrasTotal += p.unit_price * p.quantity;
    }
    lines.push({ note: true, description: "SubTotal", line_amount: extrasTotal });
  }

  // Customer contact, as the last line of the block, with a blank row above it
  // - the same gap that separates one machine from the next, so the contact
  // does not read as another line of the last machine's block.
  // Both contacts where there are two - John asked for the second on this
  // document as well as on the printed slip. The FIRST line keeps the contact
  // number rather than the WhatsApp one, exactly as it always has: this is who
  // the office rings, not who the slip was messaged to.
  const people = [
    [slip.contact_name, slip.contact_number],
    [slip.contact2_name, slip.contact2_number],
  ].map(([n, t]) => [n, phoneForOrder(t)].filter(Boolean).join(" ").trim())
   .filter(Boolean);
  if (people.length) {
    lines.push({ note: true, description: "" });
    for (const c of people) lines.push({ note: true, description: c });
  }

  return lines;
}

function finishSlipOrder(slip, wanted, so, extras = [], who = "") {
  // Record which machines this order covered, then move the slip on only when
  // every machine has been converted - a partly converted slip is still work
  // in progress as far as the sales desk is concerned.
  const stamp = db.prepare(
    "UPDATE slip_machines SET converted_at = datetime('now','localtime'), so_number = ? WHERE id = ?"
  );
  // The loose parts carry the same two facts on their own rows, there being
  // no machine to carry them.
  const stampPart = db.prepare(
    "UPDATE machine_parts SET converted_at = datetime('now','localtime'), so_number = ? WHERE id = ?"
  );
  // ON A SALES ORDER is a step in the machine's Activity (John, 4 Nov 2026):
  // the technicians could not tell a billed machine from one still waiting,
  // because the trail stopped at "Marked repaired". Not a state - the machine
  // stays REPAIRED or CONDEMNED and every rule keyed on those is untouched -
  // so it is written here rather than by the state trigger. from_value is the
  // state it was billed in, which is what the step's wording reads.
  const trail = db.prepare(
    `INSERT INTO machine_status_history (machine_id, slip_id, field, from_value, to_value, who)
     VALUES (?, ?, 'so', ?, ?, ?)`
  );
  const finish = db.transaction(() => {
    for (const m of wanted) {
      stamp.run(so.so_number, m.id);
      try { trail.run(m.id, slip.id, m.state || "", so.so_number, who); } catch (_) { /* no history table yet */ }
    }
    for (const p of extras) stampPart.run(so.so_number, p.id);
    const left = db.prepare(
      "SELECT COUNT(*) AS n FROM slip_machines WHERE slip_id = ? AND (converted_at IS NULL OR converted_at = '')"
    ).get(slip.id).n;
    return left;
  });
  const remaining = finish();
  deriveSlipStatus(slip.id);

  return {
    ...so,
    slip_number: slip.slip_number,
    ss_line: `S/S: ${slip.slip_number}`,
    machines_converted: wanted.map((m) => ({ id: m.id, machine_desc: m.machine_desc })),
    machines_remaining: remaining,
    extras_converted: extras.length,
    slip_status: db.prepare("SELECT status FROM service_slips WHERE id = ?").get(slip.id).status,
  };
}

// The note against the slip's own parts. One per slip, free text, INTERNAL.
//
// Nothing on any document reads this. slipBlockLines() builds the Sales Order
// and the quotation and never touches it, which is the whole point: the office
// asked for somewhere to write to each other, and a note that quietly appears
// on a customer's quotation is worse than no note at all.
function setSlipExtrasNote(slipNumber, note) {
  const slip = db.prepare("SELECT id FROM service_slips WHERE slip_number = ?").get(slipNumber);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }
  // A closed slip is finished with, the same as its parts are.
  assertSlipEditable(slip.id);
  const text = String(note == null ? "" : note).trim();
  db.prepare("UPDATE service_slips SET extras_note = ? WHERE id = ?").run(text, slip.id);
  return { slip_number: String(slipNumber), extras_note: text };
}

// Labour billed for one machine, on top of its parts. Stored per machine so
// each unit on a multi-machine slip carries its own charge.
function setMachineLabour(machineId, amount) {
  const machine = db.prepare("SELECT * FROM slip_machines WHERE id = ?").get(machineId);
  if (!machine) { const e = new Error("Machine not found."); e.status = 404; throw e; }
  assertSlipEditable(machine.slip_id);
  let value = Number(amount);
  if (!Number.isFinite(value) || value < 0) value = 0;
  value = Math.round(value * 100) / 100;
  db.prepare("UPDATE slip_machines SET labour_charge = ? WHERE id = ?").run(value, machineId);
  deriveSlipStatus(machine.slip_id);
  return { ok: true, labour_charge: value };
}

// ---------------------------------------------------------------------------
// The Repair Quotation sent to the customer for approval.
//
// The SAME lines the Sales Order is built from, priced the same way, with the
// totals a quotation carries that an order does not: GST, and a date it stops
// being good for. Nothing here writes; a quotation can be produced, re-read
// and produced again without moving the slip on. Converting is still a
// separate, deliberate act.
//
// GST is ADDED here. The Sales Order lines are exclusive of it - AutoCount adds
// it on the order - so a quotation that showed only the line total would be
// quoting the customer a figure they will not be charged.
//
// In whole cents, the one way the whole app and AutoCount round it: 9% of 52.50
// is 4.725, which plain arithmetic made 4.72 where the order said 4.73.
const { GST_RATE, gstOn } = require("../../frontend/quote-calc.js");
const QUOTATION_VALID_DAYS = 30;

// What this quotation is, reduced to one string, so the next one can be asked
// whether it is the same quotation or a new one.
//
// Everything the customer would notice: each line's code, wording, price and
// quantity, and the two terms Sales chose. A part added, a price corrected, a
// technician's comment reworded, a payment term switched - any of those make it
// a revision. Reprinting the identical thing does not.
function quotationFingerprint(lines, terms) {
  const t = terms || {};
  return JSON.stringify([
    String(t.payment || ""), String(t.delivery || ""), String(t.service || ""),
    (lines || []).map((l) => [
      l.note ? "" : String(l.item_code || ""),
      String(l.description == null ? "" : l.description),
      l.note ? "" : Number(l.unit_price) || 0,
      l.note ? "" : Number(l.quantity) || 0,
      l.line_amount == null ? "" : Number(l.line_amount) || 0,
    ]),
  ]);
}

const quotationRef = (slipNumber, seq) =>
  seq > 1 ? `QT-${slipNumber}-${seq}` : `QT-${slipNumber}`;

// The quotations already sent for a slip, newest last.
function slipQuotations(slipNumber) {
  return db.prepare(
    "SELECT seq, ref, payment_term, delivery_term, total, issued_by, issued_at, drive_file_id " +
    "FROM slip_quotations WHERE slip_number = ? ORDER BY seq"
  ).all(String(slipNumber));
}

// One quotation by the name it was given, so the copy filed in Drive can be
// found and replaced rather than duplicated.
function quotationByRef(ref) {
  return db.prepare("SELECT * FROM slip_quotations WHERE ref = ?").get(String(ref)) || null;
}

function setQuotationDrive(ref, fileId) {
  db.prepare("UPDATE slip_quotations SET drive_file_id = ? WHERE ref = ?")
    .run(String(fileId || ""), String(ref));
  return quotationByRef(ref);
}

// Record that a quotation went out, and say what it is called.
//
// Returns the ref plus whether this was a new revision. Issuing the same
// quotation twice is not an error and does not raise the number - it hands
// back the number that quotation already has, so a re-send is a re-send.
function issueQuotation(slipNumber, terms) {
  // terms.machines, not a third argument: everything else the caller decided
  // travels in terms, and the fingerprint below is taken over the lines those
  // choices produce - so a quotation for two machines out of four is a
  // different document from one for all four, and gets its own number.
  //
  // The English Sales typed for Chinese comments, saved first so the lines
  // carry it (12 Oct 2026). Kept on the machine, with the comment it was
  // written for, so the next quotation starts from it.
  const english = (terms || {}).english;
  if (english && typeof english === "object") {
    const slipRow = db.prepare("SELECT id FROM service_slips WHERE slip_number = ?").get(String(slipNumber));
    const save = db.prepare(
      `UPDATE slip_machines SET comment_en = ?, comment_en_src = TRIM(IFNULL(repair_comment, ''))
        WHERE id = ? AND slip_id = ?`);
    if (slipRow) {
      for (const [id, text] of Object.entries(english)) {
        save.run(String(text == null ? "" : text).trim().slice(0, 500), Number(id), slipRow.id);
      }
    }
  }
  const q = quotationForSlip(slipNumber, (terms || {}).machines, terms);
  const fp = quotationFingerprint(q.lines, terms);
  const last = db.prepare(
    "SELECT * FROM slip_quotations WHERE slip_number = ? ORDER BY seq DESC LIMIT 1"
  ).get(String(slipNumber));

  if (last && last.fingerprint === fp) {
    return { ...q, quotation_no: last.ref, seq: last.seq, revision: false,
             issued_at: last.issued_at, terms };
  }
  const seq = last ? last.seq + 1 : 1;
  const ref = quotationRef(slipNumber, seq);
  db.prepare(
    "INSERT INTO slip_quotations (slip_number, seq, ref, fingerprint, payment_term, delivery_term, total, issued_by) " +
    "VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(String(slipNumber), seq, ref, fp,
        String((terms || {}).payment || ""), String((terms || {}).delivery || ""),
        Number(q.total) || 0, String((terms || {}).who || ""));
  return { ...q, quotation_no: ref, seq, revision: seq > 1, terms };
}

// opts.extras === false leaves the slip's loose parts OFF the quotation.
//
// John's call: they are priced into the total like any other line when they
// are on it, but not every customer should be shown them - so it is Sales who
// decide, once, before the quotation goes out. Included unless somebody says
// otherwise, because a quotation that is short of what the Sales Order will
// charge is the more expensive mistake of the two.
function quotationForSlip(slipNumber, machineIds, opts) {
  const slip = getSlip(slipNumber);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }

  const allExtras = slip.extras || [];
  const extras = (opts && opts.extras === false) ? [] : allExtras;
  const all = slip.machines || [];
  // Everything with work recorded against it, whether or not it has been
  // converted. A quotation is a statement of what the repair costs, and it is
  // often re-sent after part of the slip has already gone onto an order.
  //
  // This is the CANDIDATE set - everything that could be quoted. It is worked
  // out whether or not a choice was made, because the screen ticks this exact
  // list: if the picker offered a machine the filter would then drop, or
  // dropped one the picker never showed, nobody looking at either would be
  // able to tell.
  const quotable = all.filter((m) =>
    m.state === "CONDEMNED" ||
    (m.parts || []).length > 0 ||
    Number(m.labour_charge) > 0 ||
    String(m.repair_comment || "").trim());

  // Sales can send a quotation for some of the machines on a slip - John asked
  // for it in September 2026, because a customer with four machines in often
  // wants a price for two of them now. Anything chosen that is not quotable is
  // dropped rather than quoted empty.
  const chose = Array.isArray(machineIds) && machineIds.length;
  const wanted = chose
    ? quotable.filter((m) => machineIds.map(Number).includes(Number(m.id)))
    : quotable;

  if (!wanted.length && !extras.length) {
    // Two different problems, and telling them apart matters: one is a slip
    // nobody has worked on yet, the other is a tick box nobody ticked.
    const e = new Error(chose || (opts && opts.extras === false)
      ? "Nothing chosen for this quotation."
      : "No work recorded on this slip yet.");
    e.status = 400; throw e;
  }

  let lines = slipBlockLines(slip, wanted, all, extras, { quotation: true, physicalSs: true });

  // Sales can force one service item across the whole quotation, for a slip
  // written before the app knew a rider from a brushcutter.
  //
  // THE QUOTATION ONLY. The Sales Order keeps whatever the machine says it is,
  // because an exception there is made in AutoCount where the order is keyed -
  // John's call. So this substitution happens here, after the shared block
  // builder has run, and cannot reach into it.
  const forced = SERVICE.ITEMS[String((opts || {}).service || "").toUpperCase()];
  if (forced) {
    lines = lines.map((l) =>
      (!l.note && SERVICE.isServiceCode(l.item_code))
        ? { ...l, item_code: forced.item_code, description: forced.description }
        : l);
  }

  // Priced lines only. The note rows - the machine line, the technician's
  // comment, SubTotal, the blank spacers, the contact - carry no money.
  const subtotal = lines.reduce(
    (n, l) => n + (l.note ? 0 : (Number(l.unit_price) || 0) * (Number(l.quantity) || 0)), 0);
  const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
  const gst = gstOn(subtotal, GST_RATE);

  const created = new Date();
  const until = new Date(created.getTime());
  until.setDate(until.getDate() + QUOTATION_VALID_DAYS);
  // The LOCAL date, not toISOString()'s UTC one. A quotation raised before
  // 08:00 in Singapore would otherwise be dated the previous day on the
  // customer's copy, and its thirty days counted from that wrong day - the
  // same eight-hour fault that put Sales Orders out of step with their slips.
  const iso = localDate;

  // What has already gone out for this slip. The number below is a PREVIEW -
  // it is what this quotation would be called if it were issued unchanged.
  // The authoritative one comes back from issueQuotation(), which is the only
  // thing that can tell a re-send from a revision.
  const prior = slipQuotations(slip.slip_number);
  const lastSeq = prior.length ? prior[prior.length - 1].seq : 0;

  return {
    slip_number: slip.slip_number,
    // So the screen can offer the choice, and say what it is choosing about,
    // without fetching the slip a second time.
    extras_available: allExtras.length,
    extras_included: extras.length,
    // What they come to, so the screen can put a figure beside the tick
    // WITHOUT having the slip loaded. Send Quotation is reached from View
    // Slips as often as from the slip itself, and there the browser has no
    // copy of the parts to add up - it was quietly showing nothing, and once
    // there was a running total beside it, quietly adding nothing to it.
    extras_total: allExtras.reduce((n, p) => n + p.unit_price * p.quantity, 0),
    // The same, for the machines: every one that could go on this quotation,
    // with what it comes to, so the picker can put a price beside each tick.
    // A tick with no figure beside it is a tick nobody can weigh.
    machines_available: quotable.map((m) => {
      // A condemned machine is quoted at nothing, exactly as slipBlockLines()
      // bills it - the customer is collecting it and neither its parts nor its
      // labour are charged.
      const condemned = m.state === "CONDEMNED";
      const parts = condemned ? [] : (m.parts || []);
      const labour = condemned ? condemnedLabour(m) : Number(m.labour_charge) || 0;
      return {
        id: m.id,
        machine_desc: m.machine_desc,
        // Its place on the SLIP, not in this list. The list holds only the
        // machines that can be quoted, so counting it would say "1 of 2" about
        // a slip of four - and the customer is holding a slip of four.
        position: all.findIndex((x) => Number(x.id) === Number(m.id)) + 1,
        of: all.length,
        serial_no: m.serial_no || "",
        job_site: m.job_site || "",
        condemned,
        parts: parts.length,
        labour,
        amount: parts.reduce((n, p) => n + p.unit_price * p.quantity, labour),
        // Already billed, which does not stop it being quoted again - a
        // quotation is often re-sent after part of a slip has gone onto an
        // order - but is worth saying on the screen.
        so_number: m.so_number || "",
        // A comment in Chinese gets an English box on the sheet (12 Oct
        // 2026): the comment, the English typed for it before, and whether
        // the technician has changed the comment since.
        comment_chinese: HAS_CHINESE.test(String(m.repair_comment || "")),
        comment: String(m.repair_comment || "").trim(),
        comment_en: String(m.comment_en || "").trim(),
        comment_en_stale: !!String(m.comment_en || "").trim() &&
          String(m.comment_en_src || "").trim() !== String(m.repair_comment || "").trim(),
      };
    }),
    machines_included: wanted.map((m) => m.id),
    // John's call: the quotation is identified by the slip it came from, so
    // anyone holding either document can find the other.
    quotation_no: quotationRef(slip.slip_number, lastSeq || 1),
    previous: prior,
    next_if_revised: quotationRef(slip.slip_number, lastSeq + 1),
    date: iso(created),
    valid_until: iso(until),
    valid_days: QUOTATION_VALID_DAYS,
    customer: slip.company || "",
    debtor_code: slip.debtor_code || "",
    contact_name: slip.contact_name || "",
    contact_number: phoneForOrder(slip.contact_number),
    lines,
    subtotal: round2(subtotal),
    gst_rate: GST_RATE,
    gst: gst,
    total: round2(round2(subtotal) + gst),
    machines: wanted.map((m) => ({ id: m.id, machine_desc: m.machine_desc })),
  };
}

// The Sales Order raised for a slip, or null. There is no so_number column on
// service_slips; the link is the "S/S: <slip>" note stamped on the order when
// it was created, so it is matched on that.
function getSlipOrder(slipNumber) {
  const row = db.prepare(
    "SELECT so_number FROM orders WHERE notes = ? ORDER BY id DESC LIMIT 1"
  ).get(`S/S: ${slipNumber}`);
  return row ? getOrder(row.so_number) : null;
}

// The Sales Orders on a slip, with the DO/CS/INV recorded against each - what
// the screens need to show "SO-2026-00001 -> DO-2609-0101" without reading
// every order in full.
function slipOrderRefs(slipNumber) {
  return db.prepare(
    `SELECT so_number, autocount_doc_no, closing_ref, invoiced_at, invoiced_by, total_amount
       FROM orders WHERE notes = ? ORDER BY id`
  ).all(`S/S: ${slipNumber}`).map((o) => ({
    so_number: o.so_number,
    // For Close Service: a slip whose orders are all $0 can close without an
    // invoice (27 Oct 2026).
    total_amount: Number(o.total_amount) || 0,
    autocount_doc_no: o.autocount_doc_no || "",
    closing_ref: o.closing_ref || "",
    invoiced_at: o.invoiced_at || "",
    invoiced_by: o.invoiced_by || "",
  }));
}

// Every Sales Order raised for a slip, oldest first. A slip converted a machine
// at a time has several, and without this the earlier ones become unreachable.
function getSlipOrders(slipNumber) {
  const rows = db.prepare(
    "SELECT so_number FROM orders WHERE notes = ? ORDER BY id"
  ).all(`S/S: ${slipNumber}`);
  return rows.map((r) => getOrder(r.so_number)).filter(Boolean);
}

// Take AutoCount's number as the app's own, so staff see one number rather
// than two for the same order. AutoCount is the authority here: it allocates
// the number, and a slip that never reaches AutoCount simply keeps the
// provisional one, which is honest about what has and has not been written.
function renameOrder(oldSoNumber, newSoNumber) {
  const from = String(oldSoNumber || "").trim();
  const to = String(newSoNumber || "").trim();
  if (!from || !to || from === to) return { ok: true, so_number: from };

  const clash = db.prepare("SELECT id FROM orders WHERE so_number = ?").get(to);
  if (clash) {
    // Vanishingly unlikely, but renaming onto an existing number would lose an
    // order. Keep the provisional number rather than destroy anything.
    return { ok: false, so_number: from, reason: `${to} is already used by another order in the app.` };
  }

  const tx = db.transaction(() => {
    db.prepare("UPDATE orders SET so_number = ? WHERE so_number = ?").run(to, from);
    // The machines point at the order by number, so they move with it.
    db.prepare("UPDATE slip_machines SET so_number = ? WHERE so_number = ?").run(to, from);
    // So do the slip's additional parts, a machine's earlier repair, and the
    // "SO Created" step in its Activity. The step was missed until 22 Dec 2026:
    // it kept the app's temporary number, and Activity, finding no step with
    // the real one, drew a second - so slip 00362 read as two Sales Orders,
    // SO-2026-00463 and SO-2612-082, when only the second ever existed.
    for (const sql of [
      "UPDATE machine_parts SET so_number = ? WHERE so_number = ?",
      "UPDATE machine_rounds SET so_number = ? WHERE so_number = ?",
      "UPDATE machine_status_history SET to_value = ? WHERE field = 'so' AND to_value = ?",
    ]) db.prepare(sql).run(to, from);
  });
  tx();
  return { ok: true, so_number: to };
}

// THE TEMPORARY NUMBERS LEFT BEHIND before renameOrder moved them (22 Dec
// 2026): every "SO Created" step there was, 244 of them, and three additional
// parts. A temporary number ends in its order's own id (checked against all
// 244 on the live server), so each goes to that order - and only if the order
// is on the same slip and is in AutoCount. One still waiting to be sent keeps
// its temporary number: it is still the right one. Nothing to do after the
// first start.
function repairTemporarySoNumbers() {
  const TEMP = "SO-20[0-9][0-9]-[0-9][0-9][0-9][0-9][0-9]";
  const target = (col, slipId) =>
    `SELECT o.so_number FROM orders o JOIN service_slips s ON o.notes = 'S/S: ' || s.slip_number
      WHERE s.id = ${slipId} AND o.id = CAST(substr(${col}, 9) AS INTEGER)
        AND TRIM(IFNULL(o.autocount_doc_no, '')) != '' AND o.so_number NOT GLOB '${TEMP}'`;
  const fix = (table, col, slipId, also = "") => {
    const ref = `${table}.${col}`;
    return Number(db.prepare(
      `UPDATE ${table} SET ${col} = (${target(ref, slipId)})
        WHERE ${col} GLOB '${TEMP}' ${also}
          AND NOT EXISTS (SELECT 1 FROM orders x WHERE x.so_number = ${ref})
          AND EXISTS (${target(ref, slipId)})`
    ).run().changes) || 0;
  };
  return db.transaction(() => ({
    steps: fix("machine_status_history", "to_value", "machine_status_history.slip_id", "AND field = 'so'"),
    parts: fix("machine_parts", "so_number",
      "COALESCE(machine_parts.slip_id, (SELECT m.slip_id FROM slip_machines m WHERE m.id = machine_parts.machine_id))"),
    rounds: fix("machine_rounds", "so_number", "machine_rounds.slip_id"),
  }))();
}

// Record which AutoCount Sales Order an app order became, clearing any earlier
// failure - it has arrived, so the old reason is history.
function setOrderAutocountDocNo(soNumber, docNo) {
  db.prepare("UPDATE orders SET autocount_doc_no = ?, autocount_error = '' WHERE so_number = ?")
    .run(String(docNo || ""), soNumber);
}

// Why the last attempt failed, kept so it can be read long after the toast has
// gone.
function setOrderAutocountError(soNumber, reason) {
  db.prepare("UPDATE orders SET autocount_error = ? WHERE so_number = ?")
    .run(String(reason || "").slice(0, 500), soNumber);
}

// Orders the app has raised that are not in AutoCount. Newest first, because
// the one that just failed is the one someone is looking for.
function ordersAwaitingAutoCount() {
  return db.prepare(
    `SELECT so_number, notes, total_amount, autocount_error, created_at
       FROM orders
      WHERE autocount_doc_no IS NULL OR autocount_doc_no = ''
      ORDER BY id DESC`
  ).all();
}

// Where this slip's PDF sits in Drive. Written after an upload, so the next
// send replaces that file instead of leaving a second copy of the same slip.
function setSlipDrive(slipNumber, fileId, link) {
  const slip = db.prepare("SELECT id FROM service_slips WHERE slip_number = ?").get(slipNumber);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }
  db.prepare("UPDATE service_slips SET drive_file_id = ?, drive_link = ? WHERE id = ?")
    .run(String(fileId || ""), String(link || ""), slip.id);
  return { ok: true };
}

// Close a slip: record the DO/CS/INV reference, set status CLOSED.
// A condemned machine is not billed, so nothing else would ever ask about it -
// and it is sitting in the workshop taking up space. The end of the slip is
// the last moment anyone looks, so it is where an answer is insisted on.
function strandedCondemned(slipId) {
  return db.prepare(
    `SELECT machine_desc FROM slip_machines
      WHERE slip_id = ? AND state = 'CONDEMNED' AND TRIM(IFNULL(disposal, '')) = ''
        AND IFNULL(reassemble, 0) = 0`
  ).all(slipId).map((m) => m.machine_desc);
}

// Step one of two: sales have keyed the Sales Order into AutoCount as a
// DO/INV/CS, and this records the number it came back with.
//
// Nothing in this app can see that happen - AutoCount is where the document is
// created - so this is a person saying it did. Only after this does anyone
// ring the customer to come and collect, which is why it is its own step and
// not folded into closing.
// The documents an order has turned into, oldest step first.
function orderDocuments(orderId) {
  return db.prepare(
    `SELECT doc_type, doc_no, doc_date, from_doc_no, depth, first_seen
       FROM order_documents WHERE order_id = ? ORDER BY depth, doc_no`
  ).all(orderId);
}

// WHAT AUTOCOUNT SAYS THIS ORDER BECAME, written down.
//
// Called with whatever chainFrom() found. Purely additive: a document already
// known is left alone, so this can run on every slip open for ever without
// churning. Nothing is ever deleted here - a document that vanished from
// AutoCount is a question for a person, not something to quietly forget.
//
// AND IT DOES NOT TOUCH closing_ref. That field is what somebody typed, or
// what the automatic step below set, and syncing must never overwrite a
// correction - John asked for the number to stay editable, and an edit that
// is undone the next time the slip is opened is not editable.
function recordOrderDocuments(orderId, docs) {
  const ins = db.prepare(
    `INSERT OR IGNORE INTO order_documents (order_id, doc_type, doc_no, doc_date, from_doc_no, depth)
     VALUES (?, ?, ?, ?, ?, ?)`
  );
  // The date is the one thing about a document that can arrive wrong and then
  // be corrected - it did, on the first live call, when a driver Date came
  // through as "Fri Sep 18". INSERT OR IGNORE would have kept that for ever,
  // so a row already known has its date put right.
  const fixDate = db.prepare(
    `UPDATE order_documents SET doc_date = ?
      WHERE order_id = ? AND doc_no = ? AND IFNULL(doc_date,'') <> ?`
  );
  let added = 0;
  const tx = db.transaction(() => {
    for (const d of docs || []) {
      const no = String((d && d.doc_no) || "").trim();
      if (!no) continue;
      const when = String(d.doc_date || "");
      const r = ins.run(orderId, String(d.kind || d.doc_type || "").trim().toUpperCase(),
                        no, when, String(d.from_doc_no || ""), Number(d.depth) || 1);
      added += r.changes || 0;
      if (!r.changes && when) fixDate.run(when, orderId, no, when);
    }
  });
  tx();
  return added;
}

// WHICH OF THEM CLOSES THE BILLING.
//
// John's answer, 24 Sep 2026: all three count - a Delivery Order, an Invoice
// and a Cash Sale each mean the customer is being billed. The slip does not
// CLOSE on any of them; that still waits for somebody to press "Collected &
// Closed" when the machine actually leaves.
//
// The invoice wins where there is one, because it is the document the customer
// pays against and the one Sales would have typed in by hand. A Delivery Order
// stands in until the invoice catches up - deliveries are raised first and the
// invoice often follows days later.
const BILLING_RANK = { INV: 3, CS: 2, DO: 1 };
function billingDocument(docs) {
  let best = null;
  for (const d of docs || []) {
    const rank = BILLING_RANK[String(d.doc_type || "").toUpperCase()] || 0;
    if (!rank) continue;
    if (!best || rank > BILLING_RANK[best.doc_type] ||
        (rank === BILLING_RANK[best.doc_type] && String(d.doc_no) > String(best.doc_no))) {
      best = d;
    }
  }
  return best;
}

// FILL IN A BILLING NUMBER NOBODY HAS TYPED, from what AutoCount said.
//
// Reads only this app's own table, which recordOrderDocuments() has already
// filled from AutoCount - so everything below can be tested without a
// database, and a catalogue outage costs the sync and not this.
//
// THE ONE RULE THAT MATTERS: it only ever fills a BLANK. An order that already
// carries a closing reference is left exactly as it is, whether that number
// was typed by Sales or put there by this function last week.
//
// John asked for automatic but still editable (24 Sep 2026), and those two
// only hold together if the automatic half knows when to stop. setSlipInvoiced
// overwrites unconditionally - correctly, because a person asked it to - so
// calling that here would undo a correction every time somebody opened the
// slip, and the number would appear to fix itself back to the wrong one.
//
// A CLOSED slip is finished and is never touched. A slip does not close on any
// of these either: that waits for "Collected & Closed", when the machine has
// actually gone back - John's call, and the two steps already worked that way.
function autoInvoiceFromDocuments(slipNumber, who = "AutoCount") {
  const slip = db.prepare("SELECT * FROM service_slips WHERE slip_number = ?").get(slipNumber);
  if (!slip || slip.status === "CLOSED") return { filled: [] };

  const orders = db.prepare(
    "SELECT * FROM orders WHERE notes = ? ORDER BY id"
  ).all(`S/S: ${slipNumber}`);

  const filled = [];
  const tx = db.transaction(() => {
    for (const o of orders) {
      if (String(o.closing_ref || "").trim()) continue;      // somebody has one already
      const doc = billingDocument(orderDocuments(o.id));
      if (!doc) continue;
      db.prepare(
        `UPDATE orders SET closing_ref = ?, invoiced_by = ?,
                           invoiced_at = datetime('now','localtime')
          WHERE id = ?`
      ).run(doc.doc_no, String(who || "").trim(), o.id);
      filled.push({ so_number: o.so_number, doc_type: doc.doc_type, doc_no: doc.doc_no });
    }
    if (!filled.length) return;
    // The slip follows its orders, as it does when Sales type a number: one
    // order billed is enough for "Invoice Created", because the customer is
    // being called about that batch. Its own closing_ref is only set when it
    // has none - the same rule, one level up.
    const last = filled[filled.length - 1];
    const keepRef = String(slip.closing_ref || "").trim();
    // Invoice Created only once every order has its number (7 Oct 2026).
    const waiting = ordersAwaitingNumber(slip.slip_number);
    db.prepare(
      `UPDATE service_slips
          SET status = CASE WHEN status = 'CLOSED' THEN status
                            WHEN ? = 0 THEN 'INVOICED' ELSE status END,
              closing_ref = ?, invoiced_by = ?,
              invoiced_at = COALESCE(invoiced_at, datetime('now','localtime'))
        WHERE id = ?`
    ).run(waiting, keepRef || last.doc_no, keepRef ? String(slip.invoiced_by || "") : String(who || "").trim(), slip.id);
    if (waiting) deriveSlipStatus(slip.id);
  });
  tx();
  return { filled };
}

// THE SLIPS WORTH ASKING AUTOCOUNT ABOUT.
//
// A Sales Order that reached AutoCount and has nothing recorded against it
// yet: no Delivery Order, no invoice, no cash sale. Those are the ones where
// the office may have transferred the order since anybody last looked.
//
// John, 29 Sep 2026: he transferred SO-2609-059 and SO-2609-062 to delivery
// orders and the app went on showing neither. Nothing was broken - the lookup
// found both the moment it was asked - but it was only ever asked when
// somebody opened that particular slip, and nobody had. Fourteen slips were
// sitting in exactly that state when this was written.
//
// Orders hang off a slip by their notes line, which is how every other query
// here finds them.
//
// A slip whose closing_ref is already filled is left out on purpose. Once a
// document is recorded, autoInvoiceFromDocuments() will not replace it, so
// asking again would cost a query and change nothing.
function slipsAwaitingDocuments(limit = 200) {
  return db.prepare(
    `SELECT DISTINCT s.slip_number AS slip_number
       FROM service_slips s
       JOIN orders o ON o.notes = 'S/S: ' || s.slip_number
      WHERE s.status != 'CLOSED'
        AND TRIM(IFNULL(o.autocount_doc_no, '')) != ''
        AND TRIM(IFNULL(o.closing_ref, '')) = ''
      ORDER BY s.id DESC
      LIMIT ?`
  ).all(Number(limit) || 200).map((r) => r.slip_number);
}

function setSlipInvoiced(slipNumber, ref, who = "", soNumber = "") {
  const slip = db.prepare("SELECT * FROM service_slips WHERE slip_number = ?").get(slipNumber);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }
  if (slip.status === "CLOSED") { const e = new Error("Slip is already closed."); e.status = 400; throw e; }
  if (!ref || !String(ref).trim()) {
    const e = new Error("A DO/CS/INV number is required."); e.status = 400; throw e;
  }
  // Which order this number belongs to.
  //
  // Named by the caller where there is a choice; where the slip has only one
  // order there is nothing to choose and the screen need not ask.
  const orders = db.prepare(
    "SELECT * FROM orders WHERE notes = ? ORDER BY id"
  ).all(`S/S: ${slipNumber}`);
  if (!orders.length) {
    const e = new Error("Create the Sales Order first - there is nothing on an order to invoice yet.");
    e.status = 400; throw e;
  }
  const wanted = String(soNumber || "").trim();
  const order = wanted
    ? orders.find((o) => o.so_number === wanted)
    : (orders.length === 1 ? orders[0] : null);
  if (wanted && !order) {
    const e = new Error(`${wanted} is not a Sales Order on this slip.`); e.status = 400; throw e;
  }
  if (!order) {
    const e = new Error(
      `This slip has ${orders.length} Sales Orders - say which one this number is for.`
    );
    e.status = 400; throw e;
  }

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE orders SET closing_ref = ?, invoiced_by = ?,
                        invoiced_at = datetime('now','localtime')
        WHERE id = ?`
    ).run(String(ref).trim(), String(who || "").trim(), order.id);

    // The slip says Invoice Created as soon as ONE order has its number - the
    // customer is being called about that batch - and the count on screen says
    // how far along it is. Closing is what insists on all of them.
    //
    // The slip's own closing_ref keeps the most recent, so every screen and
    // document that reads one number still reads a true one.
    // Invoice Created once EVERY order has its number (7 Oct 2026); with one
    // still waiting, the slip reads what its machines say - SO Created.
    const waiting = ordersAwaitingNumber(slip.slip_number);
    db.prepare(
      `UPDATE service_slips
          SET status = CASE WHEN ? = 0 THEN 'INVOICED' ELSE status END,
              closing_ref = ?, invoiced_by = ?,
              invoiced_at = datetime('now','localtime')
        WHERE id = ?`
    ).run(waiting, String(ref).trim(), String(who || "").trim(), slip.id);
    if (waiting) deriveSlipStatus(slip.id);
  });
  tx();
  return getSlip(slipNumber);
}

// Step two: the customer has been, collected the machines and paid.
//
// The DO/CS/INV number was recorded at the step above and is not asked for
// again - passing one here only corrects it, for the case where sales notice
// the wrong number after the fact.
function closeSlip(slipNumber, closingRef, who = "", { noInvoice = false } = {}) {
  const slip = db.prepare("SELECT * FROM service_slips WHERE slip_number = ?").get(slipNumber);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }
  if (slip.status === "CLOSED") { const e = new Error("Slip is already closed."); e.status = 400; throw e; }
  if (noInvoice) return closeWithoutInvoice(slip, who);

  // Has anything on this slip been billed at all?
  //
  // Almost always yes, and then the order John asked for applies: SO created,
  // then invoiced, then collected. A slip that skipped the middle step has work
  // nobody has billed for, and closing it is how that gets forgotten.
  //
  // But a slip CAN reach the end with no order on it: every machine condemned,
  // nothing to charge for, the customer takes them away or we dispose of them.
  // Demanding an invoice number for a slip nobody ever billed leaves it open
  // for good with no way out, so the invoice steps are asked for only when
  // there is an invoice to ask about. What still has to hold either way is the
  // check further down - every machine billed, or condemned and accounted for.
  const orderCount = db.prepare(
    "SELECT COUNT(*) AS n FROM orders WHERE notes = ?"
  ).get(`S/S: ${slipNumber}`).n;

  // Checked before the number, so there is one message for one situation
  // rather than two that nearly agree.
  if (orderCount && slip.status !== "INVOICED") {
    const e = new Error(
      "Record the DO/CS/INV number first - a slip is only collected after it has been invoiced."
    );
    e.status = 400; throw e;
  }
  // EVERY order, not just the last one recorded.
  //
  // The slip reads Invoice Created as soon as one batch has its number, which
  // is right - somebody is ringing that customer. Closing is the step that has
  // to be sure nothing was left behind, and a slip converted in two goes with
  // only the first invoiced is exactly the case this catches.
  const missing = db.prepare(
    `SELECT so_number FROM orders
      WHERE notes = ? AND TRIM(IFNULL(closing_ref, '')) = ''
      ORDER BY id`
  ).all(`S/S: ${slipNumber}`).map((o) => o.so_number);
  if (missing.length) {
    const e = new Error(
      `No DO/CS/INV recorded for ${missing.join(", ")}. Record it before closing the slip.`
    );
    e.status = 400; throw e;
  }

  const ref = String(closingRef || slip.closing_ref || "").trim();
  if (!ref && orderCount) {
    const e = new Error("Record the DO/CS/INV number first."); e.status = 400; throw e;
  }
  // THE CUSTOMER HAS TO HAVE SIGNED for each condemned machine. Checked before
  // the disposal question below because it is the earlier one: they sign that
  // it is beyond repair, and only then does where it goes mean anything.
  const unsignedCollect = unsignedNoIssue(slip.id);
  if (unsignedCollect.length) throw noIssueRefusal(unsignedCollect);
  const unsigned = unsignedCondemned(slip.id);
  if (unsigned.length) {
    const e = new Error(
      `Condemned but not signed for: ${unsigned.join(", ")}. ` +
      "The customer signs in person to confirm they want it condemned. " +
      "If we disposed of it instead, record that - no signature is needed then."
    );
    e.status = 400; throw e;
  }
  const stranded = strandedCondemned(slip.id);
  if (stranded.length) {
    const e = new Error(
      `Condemned but not yet accounted for: ${stranded.join(", ")}. ` +
      "Record whether the customer collected it or we disposed of it."
    );
    e.status = 400; throw e;
  }

  // And nothing still sitting on the bench.
  //
  // Found by walking a half-collected slip: two machines of three billed and
  // invoiced, and the slip closed - taking the third with it, unbilled, off
  // every list anyone looks at. Closing is the last moment anybody reads a
  // slip, so it is where every machine has to be accounted for: billed, or
  // condemned and gone.
  const everyMachine = db.prepare(
    "SELECT id, machine_desc, state, disposal, converted_at, reassemble FROM slip_machines WHERE slip_id = ?"
  ).all(slip.id);
  const unfinished = everyMachine.filter((m) => !machineSettled(m)).map((m) => m.machine_desc);
  if (unfinished.length) {
    const e = new Error(
      `Not on a Sales Order yet: ${unfinished.join(", ")}. ` +
      "Every machine has to be billed or accounted for before the slip closes."
    );
    e.status = 400; throw e;
  }
  // THE FAST PATH. "Collected & Closed" is one tap for the ordinary slip where
  // the customer takes everything at once, and it records exactly that: any
  // billed machine not already ticked off one at a time is collected now, by
  // whoever is closing. A condemned machine is not swept up by this - it was
  // named above, because for it the answer could have been "we disposed of
  // it", and nobody should have that decided for them by a Close button.
  const closeAll = db.transaction(() => {
    const tick = db.prepare(
      `UPDATE slip_machines
          SET disposal = 'COLLECTED', disposal_by = ?, disposal_at = datetime('now','localtime')
        WHERE id = ? AND TRIM(IFNULL(disposal, '')) = ''`
    );
    for (const m of everyMachine) {
      if ((m.state !== "CONDEMNED" || reassembled(m)) && String(m.converted_at || "").trim()) tick.run(String(who || "").trim(), m.id);
    }
    db.prepare(
      `UPDATE service_slips
          SET status = 'CLOSED', closing_ref = ?, closed_by = ?, closed_at = datetime('now','localtime')
        WHERE id = ?`
    ).run(ref, String(who || "").trim(), slip.id);
  });
  closeAll();
  return getSlip(slipNumber);
}

// CLOSED WITH NO INVOICE (John, 27 Oct 2026). A machine checked and found
// fine is handed back: nothing is charged, so there is no Sales Order and no
// DO/CS/INV. Sales decide this at Close Service, any machine, after the screen
// has shown them whatever was recorded on it that will now never be billed.
//
// A Sales Order on it is allowed only at $0 - every one of them (John, 27 Oct
// 2026, slip 00030: one free-of-charge machine on SO-2610-132 at $0, already
// with the customer, and nothing to invoice). An order with a charge on it is
// money waiting on its DO/CS/INV, and closing round that is how it would be
// forgotten - that slip closes the ordinary way. And only once every machine
// is finished: one still on the bench is a technician's to finish, not
// something to close past. Condemned machines are held to exactly what
// closeSlip asks of them.
//
// The order itself is left as it is, here and in AutoCount: this app only
// reads AutoCount, so closing or cancelling the SO there is sales' to do.
// A reassembly charge nobody has billed yet (11 Dec 2026): closing with no
// invoice would hand the machine back and never charge the $20.
function reassemblyUnbilled(slipId) {
  const left = db.prepare(
    `SELECT machine_desc FROM slip_machines
      WHERE slip_id = ? AND state = 'CONDEMNED' AND IFNULL(reassemble, 0) = 1
        AND TRIM(IFNULL(converted_at, '')) = ''`
  ).all(slipId).map((m) => m.machine_desc);
  if (!left.length) return null;
  const e = new Error(
    `To be put back together for $${REASSEMBLY_CHARGE}: ${left.join(", ")}. ` +
    "Put it on a Sales Order and close the usual way, or untick \"put back together\" on the machine."
  );
  e.status = 400;
  return e;
}

function closeWithoutInvoice(slip, who = "") {
  const owed = reassemblyUnbilled(slip.id);
  if (owed) throw owed;
  const charged = db.prepare(
    "SELECT so_number, total_amount FROM orders WHERE notes = ? AND IFNULL(total_amount, 0) > 0 ORDER BY id"
  ).all(`S/S: ${slip.slip_number}`);
  if (charged.length) {
    const e = new Error(
      `${charged.map((o) => `${o.so_number} is $${Number(o.total_amount).toFixed(2)}`).join(", ")}. ` +
      "A Sales Order with a charge needs its DO/CS/INV number - close it the usual way."
    );
    e.status = 400; throw e;
  }
  const everyMachine = db.prepare(
    "SELECT id, machine_desc, state, disposal FROM slip_machines WHERE slip_id = ?"
  ).all(slip.id);
  const unfinished = everyMachine
    .filter((m) => m.state !== "REPAIRED" && m.state !== "CONDEMNED")
    .map((m) => m.machine_desc);
  if (unfinished.length) {
    const e = new Error(
      `Not finished yet: ${unfinished.join(", ")}. ` +
      "The technician marks each machine repaired before the slip can close."
    );
    e.status = 400; throw e;
  }
  const unsignedCollect = unsignedNoIssue(slip.id);
  if (unsignedCollect.length) throw noIssueRefusal(unsignedCollect);
  const unsigned = unsignedCondemned(slip.id);
  if (unsigned.length) {
    const e = new Error(
      `Condemned but not signed for: ${unsigned.join(", ")}. ` +
      "The customer signs in person to confirm they want it condemned. " +
      "If we disposed of it instead, record that - no signature is needed then."
    );
    e.status = 400; throw e;
  }
  const stranded = strandedCondemned(slip.id);
  if (stranded.length) {
    const e = new Error(
      `Condemned but not yet accounted for: ${stranded.join(", ")}. ` +
      "Record whether the customer collected it or we disposed of it."
    );
    e.status = 400; throw e;
  }
  // Handed back: every repaired machine is collected now, by whoever closes,
  // as the ordinary Collected & Closed does for billed ones.
  db.transaction(() => {
    const tick = db.prepare(
      `UPDATE slip_machines
          SET disposal = 'COLLECTED', disposal_by = ?, disposal_at = datetime('now','localtime')
        WHERE id = ? AND TRIM(IFNULL(disposal, '')) = ''`
    );
    for (const m of everyMachine) {
      if (m.state === "REPAIRED") tick.run(String(who || "").trim(), m.id);
    }
    db.prepare(
      `UPDATE service_slips
          SET status = 'CLOSED', closing_ref = '', closed_no_invoice = 1,
              closed_by = ?, closed_at = datetime('now','localtime')
        WHERE id = ?`
    ).run(String(who || "").trim(), slip.id);
  })();
  return getSlip(slip.slip_number);
}

// TAKEN BACK BEFORE SERVICE (John, 28 Oct 2026). A customer leaves a machine
// for servicing, then needs it for a job and takes it back before anything is
// done. Closed from View Slips by sales or admin, with an optional note.
//
// Any slip with no Sales Order on it, whatever its machines are doing - not
// started, in progress, waiting on a quote. One with an order closes the
// ordinary way: that order is in AutoCount waiting on its document. Anything
// recorded on it is not billed, and the screen names it before asking.
//
// Every machine goes back to the customer, so each is marked collected unless
// it already says where it went. A condemned machine still needs the
// customer's signature, as it does at every other close.
function closeTakenBack(slipNumber, who = "", note = "") {
  const slip = db.prepare("SELECT * FROM service_slips WHERE slip_number = ?").get(slipNumber);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }
  if (slip.status === "CLOSED") { const e = new Error("Slip is already closed."); e.status = 400; throw e; }
  const orderCount = db.prepare(
    "SELECT COUNT(*) AS n FROM orders WHERE notes = ?"
  ).get(`S/S: ${slip.slip_number}`).n;
  if (orderCount) {
    const e = new Error("This slip has a Sales Order. Close it in Close Service instead.");
    e.status = 400; throw e;
  }
  const owed = reassemblyUnbilled(slip.id);
  if (owed) throw owed;
  const unsignedCollect = unsignedNoIssue(slip.id);
  if (unsignedCollect.length) throw noIssueRefusal(unsignedCollect);
  const unsigned = unsignedCondemned(slip.id);
  if (unsigned.length) {
    const e = new Error(
      `Condemned but not signed for: ${unsigned.join(", ")}. ` +
      "The customer signs in person to confirm they want it condemned."
    );
    e.status = 400; throw e;
  }
  const by = String(who || "").trim();
  db.transaction(() => {
    db.prepare(
      `UPDATE slip_machines
          SET disposal = 'COLLECTED', disposal_by = ?, disposal_at = datetime('now','localtime')
        WHERE slip_id = ? AND TRIM(IFNULL(disposal, '')) = ''`
    ).run(by, slip.id);
    db.prepare(
      `UPDATE service_slips
          SET status = 'CLOSED', closing_ref = '', closed_no_invoice = 1,
              closed_reason = 'TAKEN_BACK', closed_note = ?,
              closed_by = ?, closed_at = datetime('now','localtime')
        WHERE id = ?`
    ).run(String(note || "").trim().slice(0, 300), by, slip.id);
  })();
  return getSlip(slip.slip_number);
}

// Save a machine's repair comment (free text).
function setMachineComment(machineId, comment) {
  const machine = db.prepare("SELECT * FROM slip_machines WHERE id = ?").get(machineId);
  if (!machine) { const e = new Error("Machine not found."); e.status = 404; throw e; }
  assertSlipEditable(machine.slip_id);
  db.prepare("UPDATE slip_machines SET repair_comment = ? WHERE id = ?")
    .run(String(comment == null ? "" : comment), machineId);
  deriveSlipStatus(machine.slip_id);
  return { ok: true };
}

// Search slips by slip number (partial match on the digits). Scope mirrors
// listSlips: 'active' (not closed) or 'all'. Returns lightweight rows (with
// machines) capped to `limit`, newest first.
function searchSlips(query = "", scope = "all", limit = 20) {
  const raw = String(query).trim();
  const q = raw.replace(/\s+/g, ""); // digits-style matching for slip numbers
  // Close Service lists EVERY slip waiting to be closed. John, 1 Oct 2026:
  // the list stopped at the newest twenty, which on the day hid twenty-two of
  // forty-two - 00006 to 00057, the oldest and so the ones most needing a
  // chase. The other lists stay capped: they reach across every slip ever
  // written, and are searched rather than scrolled. 1000 is only a backstop.
  //
  // View Slips too, since 6 Oct 2026 (John): its list has status chips now,
  // which only mean something over every slip, not the newest twenty.
  const cap = scope === "repaired" || scope === "all" ? 5000 : Math.max(1, Math.min(50, Number(limit) || 20));

  let sql, params;
  const scopeClause =
    scope === "active" ? "status != 'CLOSED'" :
    scope === "working" ? WORKING_SCOPE :
    scope === "repaired" ? CLOSE_SCOPE :
    "1=1";

  if (!q) {
    // Empty query: most recent slips in scope.
    sql = `SELECT * FROM service_slips WHERE ${scopeClause} ORDER BY slip_number DESC LIMIT ?`;
    params = [cap + 1]; // +1 to detect "more results exist"
  } else {
    // Match the slip number (spaces stripped) OR the company name (as typed,
    // case-insensitive) so "Tan Land" finds Tan Landscaping's slips.
    sql = `SELECT * FROM service_slips
             WHERE ${scopeClause} AND (slip_number LIKE ? OR company LIKE ?
                   -- The booklet's number finds the slip too (1 Oct 2026).
                   OR IFNULL(physical_ss, '') LIKE ?
                   -- And the customer's phone, however it was spaced when
                   -- typed in (6 Oct 2026). Three digits at least, so a
                   -- slip number does not also match every phone.
                   OR (LENGTH(?) >= 3 AND (
                        REPLACE(IFNULL(contact_number, ''), ' ', '') LIKE ?
                     OR REPLACE(IFNULL(contact2_number, ''), ' ', '') LIKE ?)))
             ORDER BY slip_number DESC LIMIT ?`;
    params = [`%${q}%`, `%${raw}%`, `%${q}%`, q, `%${q}%`, `%${q}%`, cap + 1];
  }

  const rows = db.prepare(sql).all(...params);
  const hasMore = rows.length > cap;
  const trimmed = hasMore ? rows.slice(0, cap) : rows;

  // decided_at comes along so a list can say how long a machine has been
  // waiting - it is when the machine last moved, which for one sitting on
  // Sales' list is when it was sent to them.
  //
  // numbered and has_work are for the slip labels (8 Oct 2026, John): a slip
  // reads every label its machines earn, not one status. numbered tells SO
  // Created (order still waiting on its DO/CS/INV) from Invoice Created; it is
  // null for a machine billed before machines carried their SO number, and
  // the screen falls back on the slip's own status for those. has_work tells
  // Not started from In Progress, by the same test slipHasWork uses.
  const getMachines = db.prepare(
    `SELECT m.id, m.machine_desc, m.state, m.disposal, m.converted_at, m.decided_at, IFNULL(m.foc, 0) AS foc,
            IFNULL(m.no_issue, 0) AS no_issue, IFNULL(m.pre_repaired, 0) AS pre_repaired, IFNULL(m.reassemble, 0) AS reassemble,
            CASE WHEN TRIM(IFNULL(m.so_number, '')) = '' THEN NULL
                 WHEN EXISTS (SELECT 1 FROM orders o WHERE o.so_number = m.so_number
                                 AND TRIM(IFNULL(o.closing_ref, '')) != '') THEN 1
                 ELSE 0 END AS numbered,
            CASE WHEN IFNULL(m.labour_charge, 0) > 0
                   OR TRIM(IFNULL(m.repair_comment, '')) != ''
                   OR EXISTS (SELECT 1 FROM machine_parts p WHERE p.machine_id = m.id)
                 THEN 1 ELSE 0 END AS has_work
       FROM slip_machines m WHERE m.slip_id = ?`
  );
  for (const r of trimmed) r.machines = getMachines.all(r.id);

  // WHO WORKED ON IT (John, 26 Oct 2026): View Slips filters by technician
  // and tags each row with their initials. "Worked on" is any part they added
  // - on a machine or on the slip itself - or any step they saved, so a slip
  // two technicians shared belongs to both. Only the technicians' codes
  // count: a part John scanned in at the counter does not make him one.
  // Ordered by code, so the tags read the same way on every row.
  const codes = technicianCodes();
  const getWho = db.prepare(
    `SELECT TRIM(p.technician) AS who FROM machine_parts p
       LEFT JOIN slip_machines m ON m.id = p.machine_id
      WHERE (m.slip_id = ? OR p.slip_id = ?) AND TRIM(IFNULL(p.technician, '')) != ''
     UNION
     SELECT TRIM(h.who) FROM machine_status_history h
      WHERE h.slip_id = ? AND TRIM(IFNULL(h.who, '')) != ''`
  );
  for (const r of trimmed) {
    r.techs = getWho.all(r.id, r.id, r.id).map((x) => x.who)
      .filter((w) => codes.has(w)).sort();
  }

  // The same two counts every other list carries. Through withQuoteCounts
  // rather than tallied from r.machines here: one definition of what "to
  // quote" means, in one place, however many lists come to show it.
  return { results: trimmed.map(withQuoteCounts), hasMore };
}

// ---- A machine the counter forgot -------------------------------------------
//
// Its own function rather than a corner of updateSlipDetails, because it is a
// different act. That screen corrects what a machine is CALLED; this one says
// another machine is in the building. The amendment log says so in those
// words, so "Changed after the customer signed" reads "Machine added" rather
// than implying something was renamed.
//
// The customer signed for the machines on their copy, and nothing here can
// change that - the signed snapshot is untouched. What this does is record the
// addition, dated and attributed, so the slip and the customer's copy can be
// told apart deliberately rather than by accident.
function addMachineToSlip(slipNumber, machine, who = "") {
  const slip = db.prepare("SELECT * FROM service_slips WHERE slip_number = ?").get(slipNumber);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }
  // Same bar as editing: a closed slip is a finished record. Everything short
  // of that is allowed, including a slip already quoted, ordered or invoiced -
  // a machine that turns up late turns up late, and refusing to record it just
  // means it is not written down anywhere.
  if (slip.status === "CLOSED") {
    const e = new Error("Slip is closed and can no longer be edited.");
    e.status = 409; throw e;
  }

  const m = machine || {};
  const desc = String(m.desc || m.machine_desc || "").trim();
  if (!desc) { const e = new Error("Model No. is required."); e.status = 400; throw e; }

  // Same shape the registration form sends, so one machine or several of the
  // same model both work the way they do at the counter.
  const qty = Math.max(1, Math.min(20, parseInt(m.qty, 10) || 1));
  const serial = String(m.serial || m.serial_no || "").trim();
  const remarks = String(m.remarks || "").trim().slice(0, 500);
  const code = String(m.machine_code || m.code || "").trim();
  const type = String(m.machine_type || "").trim().slice(0, 40);
  const jobSite = String(m.job_site || "").trim().slice(0, 120);

  const insertMachine = db.prepare(
    "INSERT INTO slip_machines (slip_id, machine_desc, machine_code, serial_no, remarks, machine_type, job_site, state) VALUES (?, ?, ?, ?, ?, ?, ?, 'RECEIVED')"
  );
  const insertAmendment = db.prepare(
    "INSERT INTO slip_amendments (slip_id, field, before, after, changed_by) VALUES (?, ?, ?, ?, ?)"
  );
  // Logged only against a signed slip, for the same reason the edit screen
  // only logs then: with no signature there is nothing the change departs from.
  const signed = db.prepare("SELECT slip_id FROM slip_signatures WHERE slip_id = ?").get(slip.id);

  const added = [];
  const tx = db.transaction(() => {
    for (let i = 0; i < qty; i++) {
      added.push(Number(insertMachine.run(slip.id, desc, code, serial, remarks, type, jobSite).lastInsertRowid));
    }
    renumberSlipMachines(slip.id);
    if (signed) {
      insertAmendment.run(slip.id, "Machine added", "",
        qty > 1 ? `${desc} ×${qty}` : desc, String(who || "").trim());
    }
  });
  tx();
  // A machine that has just arrived is work nobody has done yet, so a slip that
  // had run ahead to "Call Customer" drops back. Worked out from the machines,
  // never set here - the same as everywhere else.
  deriveSlipStatus(slip.id);
  return { ...getSlip(slipNumber), added_machine_ids: added };
}

// WHAT WOULD BE LOST, and whether it may go at all.
//
// Asked separately from the deleting so the screen can say it before anybody
// agrees to it, and so the button and the refusal cannot drift apart - the
// same reason canUndoMachine() sits beside undoMachineDecision().
function slipDeletable(slipNumber) {
  const slip = db.prepare("SELECT * FROM service_slips WHERE slip_number = ?").get(slipNumber);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }

  const machines = db.prepare(
    "SELECT * FROM slip_machines WHERE slip_id = ? ORDER BY id").all(slip.id);
  const parts = machines.length
    ? db.prepare(`SELECT COUNT(*) AS n FROM machine_parts
                   WHERE machine_id IN (${machines.map(() => "?").join(",")})`)
        .get(...machines.map((m) => m.id)).n
    : 0;
  const extras = db.prepare(
    "SELECT COUNT(*) AS n FROM machine_parts WHERE slip_id = ? AND machine_id IS NULL").get(slip.id).n;
  const quotations = db.prepare(
    "SELECT ref FROM slip_quotations WHERE slip_number = ? ORDER BY seq").all(slipNumber).map((q) => q.ref);
  const onOrder = machines.filter((m) => m.so_number || m.converted_at);

  // THE THREE REFUSALS. Each one is something that exists OUTSIDE this
  // database, which deleting the slip would leave pointing at nothing.
  const reasons = [];
  if (onOrder.length) {
    reasons.push(`Its work is on ${[...new Set(onOrder.map((m) => m.so_number).filter(Boolean))].join(", ") || "a Sales Order"}. ` +
      `That order may already be in AutoCount - deal with it first.`);
  }
  if (quotations.length) {
    reasons.push(`${quotations.join(", ")} went to the customer. A quotation number pointing at a slip that ` +
      `no longer exists is worse than the slip.`);
  }
  if (slip.status === "INVOICED" || slip.status === "CLOSED") {
    reasons.push(`It has been ${slip.status === "CLOSED" ? "closed" : "invoiced"}, which is a finished record.`);
  }

  // Only the LAST slip can hand its number straight back. Wound back past a
  // higher slip, the counter would spend the next few registrations filling
  // old gaps, and a slip registered on Friday would come out numbered before
  // one from Tuesday.
  const highest = db.prepare("SELECT MAX(slip_number) AS n FROM service_slips").get().n;
  return {
    slip_number: slip.slip_number,
    company: slip.company,
    status: slip.status,
    machines: machines.length,
    parts: parts + extras,
    signed: !!db.prepare("SELECT 1 AS n FROM slip_signatures WHERE slip_id = ?").get(slip.id),
    quotations,
    reasons,
    can_delete: reasons.length === 0,
    frees_number: String(highest) === String(slip.slip_number),
  };
}

// DELETE ONE SLIP, and hand its number back where that is safe.
//
// John asked for this on 25 Sep 2026, having registered slip 00096 ten seconds
// after 00095 by double-tapping Register - the same customer, the same four
// machines, twice.
//
// A COPY IS KEPT FIRST. The command-line delete-slip.js backs up the whole
// database before it removes anything and says so - "it is the only way back
// from this". A delete from a phone cannot stop and back the database up, so
// the whole slip goes into deleted_slips as JSON instead. Nothing reads that
// table. It is there for the day somebody wishes it were.
function deleteSlip(slipNumber, who = "") {
  const check = slipDeletable(slipNumber);
  if (!check.can_delete) {
    const e = new Error(check.reasons.join(" ")); e.status = 409; throw e;
  }
  const slip = db.prepare("SELECT * FROM service_slips WHERE slip_number = ?").get(slipNumber);
  const full = getSlip(slipNumber);          // everything, before it goes

  const tx = db.transaction(() => {
    db.prepare(
      `INSERT INTO deleted_slips (slip_number, company, payload, deleted_by) VALUES (?, ?, ?, ?)`
    ).run(slip.slip_number, slip.company || "", JSON.stringify(full), String(who || "").trim());

    // slip_quotations is keyed by slip_number, not by slip id, so it does not
    // cascade and has to go by hand - otherwise QT-00096 stays reserved
    // against a slip that no longer exists. Everything else follows the
    // foreign keys, which db.js turns on for every connection.
    db.prepare("DELETE FROM slip_quotations WHERE slip_number = ?").run(slipNumber);
    db.prepare("DELETE FROM service_slips WHERE id = ?").run(slip.id);

    // The number goes back only when this was the last slip registered. Then
    // it is simply an undo, and the next registration takes it. Anywhere else
    // it stays a gap - a gap explains itself, and a counter wound back past
    // live slips does not.
    if (check.frees_number) {
      const n = Number(slipNumber);
      if (n > 0) db.prepare("UPDATE counters SET value = ? WHERE name = 'slip_number'").run(n - 1);
    }
  });
  tx();

  return { ...check, deleted: true, next_slip_will_be: check.frees_number ? slip.slip_number : null };
}

// Renumber the "- 1/3" tails after the slip's machine count changes.
//
// The counter writes these at registration so five machines on one slip can be
// told apart on the workshop floor, and they are cosmetic - the only code that
// reads them is slipBlockLines(), which strips them off again.
//
// New machines are always appended, so no machine's OWN number ever moves;
// only the total does. A customer holding a slip that says "1/2" has machine 1
// of what was then two - still machine 1, and the amendment log is what says a
// third arrived. A slip down to one machine loses the tail entirely: "- 1/1"
// is noise, which is the same rule the registration form follows.
function renumberSlipMachines(slipId) {
  const rows = db.prepare(
    "SELECT id, machine_desc FROM slip_machines WHERE slip_id = ? ORDER BY id"
  ).all(slipId);
  const upd = db.prepare("UPDATE slip_machines SET machine_desc = ? WHERE id = ?");
  rows.forEach((r, i) => {
    const base = String(r.machine_desc || "").replace(/\s-\s\d+\/\d+$/, "").trim();
    const want = rows.length > 1 ? `${base} - ${i + 1}/${rows.length}` : base;
    if (want !== r.machine_desc) upd.run(want, r.id);
  });
}

// ---- Editing a slip's registration details ----------------------------------
// What was written down at the counter: company, contacts, notes, what the
// customer asked for, and each machine's name, serial and intake remarks.
// Parts, labour, comments and status are the WORK and live in Open Service -
// not touched here. A closed slip is a finished record and is refused.
function updateSlipDetails(slipNumber, { company, debtor_code, contact_name, contact_number, whatsapp_number, contact2_name, contact2_number, notes, machines, check_service, repair_only, quote_first, physical_ss, who = "" } = {}) {
  const slip = db.prepare("SELECT * FROM service_slips WHERE slip_number = ?").get(slipNumber);
  // undefined = not sent (an older phone): leave it. Anything sent is checked.
  const newPhysical = physical_ss === undefined ? undefined : cleanPhysicalSs(physical_ss);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }
  if (slip.status === "CLOSED") { const e = new Error("Slip is closed and can no longer be edited."); e.status = 409; throw e; }

  const newCompany = company === undefined ? slip.company : String(company || "").trim();
  if (!newCompany) { const e = new Error("Company cannot be empty."); e.status = 400; throw e; }

  // What the customer asked for, which they are entitled to change their mind
  // about after the slip is written - "actually, quote me first" is a phone
  // call, not a new slip.
  //
  // undefined is "the client did not send it", the same rule the machine
  // fields follow: a phone running a cached copy of the app from before this
  // existed must not silently clear all three.
  const flag = (sent, stored) => (sent === undefined ? (stored ? 1 : 0) : (sent ? 1 : 0));
  let newCheck = flag(check_service, slip.check_service);
  let newRepairOnly = flag(repair_only, slip.repair_only);
  const newQuoteFirst = flag(quote_first, slip.quote_first);
  // The first two are opposites - "service everything" and "service nothing" -
  // and the form clears one when the other is ticked. Enforced here as well,
  // because a stale client or a hand-rolled call could send both, and a slip
  // that asks for both tells the technician nothing. The one just turned on
  // wins; with both arriving on, Repair only does, because it is the narrower
  // instruction and doing less work than asked is the safer way to be wrong.
  if (newCheck && newRepairOnly) {
    if (check_service !== undefined && !slip.check_service) newRepairOnly = 0;
    else newCheck = 0;
  }

  const own = db.prepare("SELECT id FROM slip_machines WHERE slip_id = ?").all(slip.id).map((r) => r.id);
  const ownSet = new Set(own);
  const mEdits = (Array.isArray(machines) ? machines : []).map((m) => {
    const id = Number((m || {}).id);
    if (!ownSet.has(id)) { const e = new Error("A machine in the edit does not belong to this slip."); e.status = 400; throw e; }
    const desc = String((m || {}).machine_desc || "").trim();
    if (!desc) { const e = new Error("A machine's description cannot be empty."); e.status = 400; throw e; }
    // undefined means "the client did not send this field", which is NOT the
    // same as "clear it". Phones run a cached copy of the app for a shift
    // after a deploy, so an edit saved from an older one arrives with no
    // machine_code at all - and wiping the catalogue item because of that
    // would undo the very corrections this screen exists to make.
    const rawCode = (m || {}).machine_code;
    return {
      id,
      desc,
      // Same rule as the code: undefined means the client did not send it, so
      // leave whatever is stored alone rather than clearing it.
      type: (m || {}).machine_type === undefined
        ? undefined : String((m || {}).machine_type || "").trim().slice(0, 40),
      code: rawCode === undefined ? undefined : String(rawCode || "").trim(),
      serial: String((m || {}).serial_no || "").trim(),
      remarks: String((m || {}).remarks || "").trim().slice(0, 500),
      // The code's rule, NOT the serial's. Serial and remarks are cleared when
      // they arrive empty, which is right for fields every version of the app
      // has always sent. This one is new, so a phone still running yesterday's
      // copy sends no job_site at all - and treating that as "clear it" would
      // wipe the site off every machine on the slip the first time somebody
      // corrected a spelling from an un-updated phone.
      job_site: (m || {}).job_site === undefined
        ? undefined : String((m || {}).job_site || "").trim().slice(0, 120),
    };
  });

  // What is about to change, in the customer's terms. Recorded against the
  // slip as it stands now rather than against the signature, so a field
  // corrected twice reads as two corrections instead of one confusing jump.
  const before = signedShape(slip, db.prepare(
    "SELECT machine_desc, serial_no, remarks, job_site FROM slip_machines WHERE slip_id = ? ORDER BY id"
  ).all(slip.id));
  const machineById = new Map(db.prepare(
    "SELECT id, machine_desc, serial_no, remarks, job_site FROM slip_machines WHERE slip_id = ?"
  ).all(slip.id).map((m) => [m.id, m]));

  const changes = [];
  const note = (field, was, now) => {
    if (String(was || "").trim() !== String(now || "").trim()) {
      changes.push({ field, before: was || "", after: now || "" });
    }
  };
  note("Company", before.company, newCompany);
  // The AutoCount account its Sales Orders go to (4 Dec 2026). undefined is
  // "not sent" - the route sends it only for an admin who changed it.
  const newDebtor = debtor_code === undefined ? undefined : String(debtor_code || "").trim();
  if (newDebtor !== undefined) note("AutoCount customer", slip.debtor_code, newDebtor);
  note("Contact name", before.contact_name, contact_name === undefined ? before.contact_name : contact_name);
  note("Contact number", before.contact_number, contact_number === undefined ? before.contact_number : contact_number);
  note("WhatsApp number", before.whatsapp_number, whatsapp_number === undefined ? before.whatsapp_number : whatsapp_number);
  note("Second contact name", before.contact2_name,
       contact2_name === undefined ? before.contact2_name : contact2_name);
  note("Second contact number", before.contact2_number,
       contact2_number === undefined ? before.contact2_number : contact2_number);
  note("Notes", before.notes, notes === undefined ? before.notes : notes);
  if (newPhysical !== undefined) note("Physical SS", slip.physical_ss, newPhysical);
  // These print on the customer's copy, so changing one after they signed is
  // recorded like anything else on it. Written as Yes/No rather than 1/0: the
  // log is read by people, and "Quote First: "" -> "1"" says nothing.
  const yesNo = (v) => (v ? "Yes" : "No");
  for (const [label, was, now] of [
    ["Check & Service for all", slip.check_service, newCheck],
    ["Repair only", slip.repair_only, newRepairOnly],
    ["Quote First", slip.quote_first, newQuoteFirst],
  ]) {
    if (!!was !== !!now) changes.push({ field: label, before: yesNo(was), after: yesNo(now) });
  }
  for (const m of mEdits) {
    const was = machineById.get(m.id) || {};
    note(`Machine "${was.machine_desc || ""}"`, was.machine_desc, m.desc);
    note(`${was.machine_desc || "Machine"} — serial`, was.serial_no, m.serial);
    // Only when it was sent. An older phone leaves it undefined and nothing
    // was changed, so nothing is logged.
    if (m.job_site !== undefined) {
      note(`${was.machine_desc || "Machine"} — job site`, was.job_site, m.job_site);
    }
    note(`${was.machine_desc || "Machine"} — remarks`, was.remarks, m.remarks);
  }

  const insertAmendment = db.prepare(
    `INSERT INTO slip_amendments (slip_id, field, before, after, changed_by)
     VALUES (?, ?, ?, ?, ?)`
  );
  const updSlip = db.prepare(
    `UPDATE service_slips SET company = ?, contact_name = ?, contact_number = ?, whatsapp_number = ?,
            contact2_name = ?, contact2_number = ?, notes = ?,
            check_service = ?, repair_only = ?, quote_first = ?
      WHERE id = ?`
  );
  const updMachine = db.prepare(
    "UPDATE slip_machines SET machine_desc = ?, serial_no = ?, remarks = ? WHERE id = ?"
  );
  const updMachineWithCode = db.prepare(
    "UPDATE slip_machines SET machine_desc = ?, serial_no = ?, remarks = ?, machine_code = ? WHERE id = ?"
  );
  // Its own statement, run only when the field was sent, for the reason given
  // where mEdits is built.
  const updMachineSite = db.prepare(
    "UPDATE slip_machines SET job_site = ? WHERE id = ?"
  );
  // A machine renamed on this screen is a different machine as far as naming
  // it goes, so the type is re-resolved by the route and written here.
  const updMachineType = db.prepare(
    "UPDATE slip_machines SET machine_type = ? WHERE id = ?"
  );
  const tx = db.transaction(() => {
    updSlip.run(
      newCompany,
      contact_name === undefined ? slip.contact_name : String(contact_name || "").trim(),
      contact_number === undefined ? slip.contact_number : String(contact_number || "").trim(),
      whatsapp_number === undefined ? slip.whatsapp_number : String(whatsapp_number || "").trim(),
      contact2_name === undefined ? slip.contact2_name : String(contact2_name || "").trim(),
      contact2_number === undefined ? slip.contact2_number : String(contact2_number || "").trim(),
      notes === undefined ? slip.notes : String(notes || "").trim(),
      newCheck, newRepairOnly, newQuoteFirst,
      slip.id
    );
    if (newPhysical !== undefined) {
      db.prepare("UPDATE service_slips SET physical_ss = ? WHERE id = ?").run(newPhysical, slip.id);
    }
    if (newDebtor !== undefined) {
      db.prepare("UPDATE service_slips SET debtor_code = ? WHERE id = ?").run(newDebtor, slip.id);
    }
    for (const m of mEdits) {
      if (m.code === undefined) updMachine.run(m.desc, m.serial, m.remarks, m.id);
      else updMachineWithCode.run(m.desc, m.serial, m.remarks, m.code, m.id);
      if (m.type !== undefined) updMachineType.run(m.type, m.id);
      if (m.job_site !== undefined) updMachineSite.run(m.job_site, m.id);
    }
    // Only where the slip carries a signature. An unsigned slip - which the
    // app does not allow, but old data might - has nothing to be amended
    // against, and logging changes to it would say something untrue.
    const signed = db.prepare("SELECT slip_id FROM slip_signatures WHERE slip_id = ?").get(slip.id);
    if (signed) {
      for (const c of changes) {
        insertAmendment.run(slip.id, c.field, c.before, c.after, String(who || "").trim());
      }
    }
  });
  tx();
  return getSlip(slipNumber);
}

// ---- Purchase orders: the part AutoCount does not know ----------------------
// Only one fact so far - whether the PO has been sent to the supplier. The
// order itself, its lines and quantities are AutoCount's and are never copied
// here: two copies of the same list is two lists that disagree.
const PO_STATUSES = new Set(["NOT_ORDERED", "ORDERED"]);

// Absent means NOT_ORDERED. A PO raised in AutoCount an hour ago has no row
// here and reads correctly anyway, which is what stops this table needing to
// be kept in step with theirs.
function poTracking(docNos) {
  const list = [...new Set((docNos || []).map((d) => String(d || "").trim()).filter(Boolean))];
  const out = new Map();
  for (let i = 0; i < list.length; i += 200) {
    const chunk = list.slice(i, i + 200);
    const rows = db.prepare(
      `SELECT * FROM po_tracking WHERE doc_no IN (${chunk.map(() => "?").join(",")})`
    ).all(...chunk);
    for (const r of rows) out.set(r.doc_no, r);
  }
  return out;
}

function poStatus(docNo) {
  const row = db.prepare("SELECT * FROM po_tracking WHERE doc_no = ?").get(String(docNo || "").trim());
  return row || { doc_no: String(docNo || "").trim(), status: "NOT_ORDERED", ordered_at: null,
                  updated_by: "", updated_at: null };
}

function setPoStatus(docNo, status, who = "") {
  const no = String(docNo || "").trim();
  if (!no) { const e = new Error("Which purchase order?"); e.status = 400; throw e; }
  const st = String(status || "").toUpperCase();
  if (!PO_STATUSES.has(st)) { const e = new Error("Invalid purchase order status."); e.status = 400; throw e; }
  if (!String(who || "").trim()) {
    const e = new Error("Missing initials, so the change could not be traced."); e.status = 400; throw e;
  }
  // The date it was SENT is worth keeping even if the status is later put
  // back: "when did we order this" is asked of a PO long after anyone
  // remembers, and re-ticking it should not invent a new date.
  const existing = db.prepare("SELECT ordered_at FROM po_tracking WHERE doc_no = ?").get(no);
  const orderedAt = st === "ORDERED"
    // Local date, for the same reason as the quotation's: toISOString() is UTC,
    // so a PO marked sent before 08:00 recorded yesterday. Only new writes are
    // affected - a date-only value already stored cannot be told right from
    // wrong after the fact, so history is left alone.
    ? (existing && existing.ordered_at) || localDate()
    : (existing && existing.ordered_at) || null;
  db.prepare(
    `INSERT INTO po_tracking (doc_no, status, ordered_at, updated_by, updated_at)
     VALUES (?, ?, ?, ?, datetime('now','localtime'))
     ON CONFLICT(doc_no) DO UPDATE SET
       status = excluded.status,
       ordered_at = excluded.ordered_at,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).run(no, st, orderedAt, String(who).trim());
  return poStatus(no);
}

// ---- Shipments --------------------------------------------------------------
// Goods do not arrive by purchase order, so the tracking hangs here.
//
// A shipment is entirely the app's: AutoCount knows nothing about a container
// or an ETA. What it borrows from AutoCount is only the identity of the lines
// on board - the PO number and AutoCount's own line sequence.
const SHIPMENT_STATUSES = new Set(["SHIPPED", "ARRIVED_SG", "RECEIVED", "CANCELLED"]);
const DESTINATIONS = new Set(["", "JOO_SENG", "EUNOS"]);

// A shipment is finished with when its goods are in, or it never sailed.
// Anything else is still worth watching, and that is what the default list
// shows.
const SHIPMENT_LIVE = ["SHIPPED", "ARRIVED_SG"];

function shipmentRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    invoice_no: r.invoice_no,
    supplier_code: r.supplier_code || "",
    supplier_name: r.supplier_name || "",
    bl_no: r.bl_no || "",
    container_no: r.container_no || "",
    status: r.status,
    destination: r.destination || "",
    eta_sg: r.eta_sg || "",
    eta_dest: r.eta_dest || "",
    notes: r.notes || "",
    created_by: r.created_by || "",
    created_at: r.created_at || "",
    updated_by: r.updated_by || "",
    updated_at: r.updated_at || "",
  };
}

// A date, or nothing. Anything that is not a plain yyyy-mm-dd is refused
// rather than stored: a date this cannot read is a date no screen can sort by,
// and it would sit there looking fine.
function cleanDate(v, label) {
  const d = String(v == null ? "" : v).trim();
  if (!d) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) {
    const e = new Error(`${label} must be a date.`); e.status = 400; throw e;
  }
  return d;
}

function listShipments({ scope = "live" } = {}) {
  const rows = scope === "all"
    ? db.prepare("SELECT * FROM shipments ORDER BY id DESC").all()
    : db.prepare(
        `SELECT * FROM shipments
          WHERE status IN (${SHIPMENT_LIVE.map(() => "?").join(",")})
          -- Soonest first: the list is read to find out what lands next, and a
          -- shipment with no ETA yet has not been promised anything, so it
          -- waits at the bottom rather than jumping the queue.
          ORDER BY CASE WHEN IFNULL(eta_sg, '') = '' THEN 1 ELSE 0 END, eta_sg, id DESC`
      ).all(...SHIPMENT_LIVE);
  const counts = db.prepare(
    `SELECT shipment_id, COUNT(*) AS lines, COUNT(DISTINCT po_no) AS pos
       FROM shipment_lines GROUP BY shipment_id`
  ).all();
  const byId = new Map(counts.map((c) => [c.shipment_id, c]));
  return rows.map((r) => {
    const c = byId.get(r.id) || { lines: 0, pos: 0 };
    return { ...shipmentRow(r), lines: c.lines, purchase_orders: c.pos };
  });
}

function getShipment(id) {
  const row = db.prepare("SELECT * FROM shipments WHERE id = ?").get(Number(id));
  if (!row) return null;
  const lines = db.prepare(
    "SELECT * FROM shipment_lines WHERE shipment_id = ? ORDER BY po_no, po_seq, id"
  ).all(row.id);
  return {
    ...shipmentRow(row),
    lines: lines.map((l) => ({
      id: l.id, po_no: l.po_no, po_seq: l.po_seq,
      item_code: l.item_code, description: l.description || "",
      uom: l.uom || "", qty: Number(l.qty) || 0,
      // Null on lines written before this was kept; the screen then shows the
      // plain figure rather than a fraction over nothing.
      po_qty: l.po_qty === null || l.po_qty === undefined ? null : Number(l.po_qty),
    })),
  };
}

// What is already spoken for, per PO line, across the shipments that have not
// arrived yet.
//
// RECEIVED and CANCELLED are excluded on purpose. Once goods are received
// AutoCount's own outstanding figure drops to match, so counting them here as
// well would subtract them twice - and a cancelled shipment never carried
// anything.
//
// exceptShipmentId leaves one shipment out of the sum. That is for the screen
// that is editing that very shipment: its own lines are in front of you on the
// form, and counting them here as well would make a line you put on yourself
// look like a line somebody else had already claimed.
function allocatedByPo(docNos, exceptShipmentId) {
  return sumShipmentLines(docNos, SHIPMENT_LIVE, exceptShipmentId);
}

// What a shipment says has ARRIVED, per PO line.
//
// Iris marks a container received the day it reaches the workshop; the stock
// is keyed into AutoCount afterwards, sometimes days afterwards. In between,
// AutoCount still shows the whole line outstanding and the shipment has left
// the in-transit figure - so without this the goods sitting on the floor read
// as never having been ordered.
//
// This is a physical observation by the person who took delivery, and the
// status uses it as one, alongside AutoCount's.
function receivedByPo(docNos) {
  return sumShipmentLines(docNos, ["RECEIVED"], null);
}

function sumShipmentLines(docNos, statuses, exceptShipmentId) {
  const list = [...new Set((docNos || []).map((d) => String(d || "").trim()).filter(Boolean))];
  const out = new Map();
  if (!list.length || !statuses.length) return out;
  const except = Number(exceptShipmentId);
  const skip = Number.isFinite(except) && except > 0;
  for (let i = 0; i < list.length; i += 200) {
    const chunk = list.slice(i, i + 200);
    const rows = db.prepare(
      `SELECT l.po_no, l.po_seq, l.item_code, SUM(l.qty) AS qty
         FROM shipment_lines l
         JOIN shipments s ON s.id = l.shipment_id
        WHERE l.po_no IN (${chunk.map(() => "?").join(",")})
          AND s.status IN (${statuses.map(() => "?").join(",")})
          ${skip ? "AND s.id <> ?" : ""}
        GROUP BY l.po_no, l.po_seq, l.item_code`
    ).all(...chunk, ...statuses, ...(skip ? [except] : []));
    for (const r of rows) {
      // Keyed on the LINE, not the item: the same part can sit on two lines of
      // one PO and they are allocated separately.
      out.set(`${r.po_no}#${r.po_seq == null ? "" : r.po_seq}`, Number(r.qty) || 0);
    }
  }
  return out;
}

// Which shipments a PO's goods are on, for the PO screen.
function shipmentsForPo(docNo) {
  return db.prepare(
    `SELECT DISTINCT s.id, s.invoice_no, s.status, s.destination, s.eta_sg, s.eta_dest
       FROM shipment_lines l
       JOIN shipments s ON s.id = l.shipment_id
      WHERE l.po_no = ?
      ORDER BY s.id DESC`
  ).all(String(docNo || "").trim());
}

function normaliseShipment(input = {}) {
  const invoice = String(input.invoice_no || "").trim();
  if (!invoice) { const e = new Error("A shipment needs its supplier invoice number."); e.status = 400; throw e; }
  const status = String(input.status || "SHIPPED").toUpperCase();
  if (!SHIPMENT_STATUSES.has(status)) { const e = new Error("Invalid shipment status."); e.status = 400; throw e; }
  const destination = String(input.destination || "").toUpperCase();
  if (!DESTINATIONS.has(destination)) { const e = new Error("A shipment goes to Joo Seng or Eunos."); e.status = 400; throw e; }
  return {
    invoice_no: invoice.slice(0, 60),
    supplier_code: String(input.supplier_code || "").trim().slice(0, 40),
    supplier_name: String(input.supplier_name || "").trim().slice(0, 120),
    bl_no: String(input.bl_no || "").trim().slice(0, 60),
    container_no: String(input.container_no || "").trim().slice(0, 60),
    status,
    destination,
    eta_sg: cleanDate(input.eta_sg, "ETA Singapore"),
    eta_dest: cleanDate(input.eta_dest, "ETA destination"),
    notes: String(input.notes || "").trim().slice(0, 500),
  };
}

// The lines going on board. A line with no quantity is not on the shipment -
// it is the picker's way of saying "not this one" - so it is dropped rather
// than stored as a zero.
function normaliseLines(lines) {
  const out = [];
  for (const l of (Array.isArray(lines) ? lines : [])) {
    const qty = Number((l || {}).qty);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const po = String((l || {}).po_no || "").trim();
    const code = String((l || {}).item_code || "").trim();
    if (!po || !code) {
      const e = new Error("Every line needs a purchase order and an item."); e.status = 400; throw e;
    }
    const seq = (l || {}).po_seq;
    const poQty = Number((l || {}).po_qty);
    out.push({
      po_no: po,
      po_seq: seq === null || seq === undefined || seq === "" ? null : Number(seq),
      item_code: code,
      description: String((l || {}).description || "").trim().slice(0, 200),
      uom: String((l || {}).uom || "").trim().slice(0, 20),
      qty,
      po_qty: Number.isFinite(poQty) && poQty > 0 ? poQty : null,
    });
  }
  return out;
}

function writeLines(shipmentId, lines) {
  db.prepare("DELETE FROM shipment_lines WHERE shipment_id = ?").run(shipmentId);
  const ins = db.prepare(
    `INSERT INTO shipment_lines (shipment_id, po_no, po_seq, item_code, description, uom, qty, po_qty)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (const l of lines) {
    ins.run(shipmentId, l.po_no, l.po_seq, l.item_code, l.description, l.uom, l.qty, l.po_qty);
  }
}

function createShipment(input = {}, who = "") {
  if (!String(who || "").trim()) { const e = new Error("Missing initials, so the change could not be traced."); e.status = 400; throw e; }
  const v = normaliseShipment(input);
  const lines = normaliseLines(input.lines);
  if (!lines.length) { const e = new Error("A shipment needs at least one line on it."); e.status = 400; throw e; }
  const tx = db.transaction(() => {
    const r = db.prepare(
      `INSERT INTO shipments (invoice_no, supplier_code, supplier_name, bl_no, container_no,
                              status, destination, eta_sg, eta_dest, notes, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(v.invoice_no, v.supplier_code, v.supplier_name, v.bl_no, v.container_no,
          v.status, v.destination, v.eta_sg, v.eta_dest, v.notes,
          String(who).trim(), String(who).trim());
    writeLines(r.lastInsertRowid, lines);
    return r.lastInsertRowid;
  });
  return getShipment(tx());
}

// Lines are only replaced when the caller actually sends them. An update that
// is just "it has arrived" must not empty the shipment, and a phone running a
// cached copy of the app is exactly the caller that would send no lines.
function updateShipment(id, input = {}, who = "") {
  const row = db.prepare("SELECT * FROM shipments WHERE id = ?").get(Number(id));
  if (!row) { const e = new Error("Shipment not found."); e.status = 404; throw e; }
  if (!String(who || "").trim()) { const e = new Error("Missing initials, so the change could not be traced."); e.status = 400; throw e; }
  const v = normaliseShipment({ ...shipmentRow(row), ...input });
  const lines = input.lines === undefined ? null : normaliseLines(input.lines);
  if (lines && !lines.length) { const e = new Error("A shipment needs at least one line on it."); e.status = 400; throw e; }
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE shipments SET invoice_no = ?, supplier_code = ?, supplier_name = ?,
                            bl_no = ?, container_no = ?, status = ?,
                            destination = ?, eta_sg = ?, eta_dest = ?, notes = ?,
                            updated_by = ?, updated_at = datetime('now','localtime')
        WHERE id = ?`
    ).run(v.invoice_no, v.supplier_code, v.supplier_name, v.bl_no, v.container_no,
          v.status, v.destination, v.eta_sg, v.eta_dest, v.notes,
          String(who).trim(), row.id);
    if (lines) writeLines(row.id, lines);
  });
  tx();
  return getShipment(row.id);
}

// ---- Where a machine is, and what that makes the slip -----------------------
//
// John's workflow, drawn out:
//
//   Open slip -> does this machine need a quotation?
//                  no  -> repair it
//                  yes -> call the customer -> repair it, or condemn it
//
// One field says where a machine is. The slip's status is WORKED OUT from its
// machines and never set directly, except closing, which is a deliberate act
// with a document reference. Before this, the slip's status was written in
// eight places and derived in others, so a slip could disagree with the
// machines on it and nobody could say which was right.
const MACHINE_STATES = new Set([
  "RECEIVED", "AWAITING_QUOTE", "QUOTED", "TO_REPAIR", "REPAIRED", "CONDEMNED",
]);
const DISPOSALS = new Set(["", "COLLECTED", "DISPOSED"]);

function machineOnSlip(slipNumber, machineId) {
  const slip = db.prepare("SELECT * FROM service_slips WHERE slip_number = ?").get(slipNumber);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }
  if (slip.status === "CLOSED") { const e = new Error("Slip is already closed."); e.status = 400; throw e; }
  const machine = db.prepare("SELECT * FROM slip_machines WHERE id = ? AND slip_id = ?")
    .get(machineId, slip.id);
  if (!machine) { const e = new Error("Machine not found on this slip."); e.status = 404; throw e; }
  return { slip, machine };
}

// A machine is finished with when it has been billed, or condemned and got out
// of the building. "Condemned" on its own is not finished: it is still here.
function machineSettled(m) {
  // Put back together for the customer (11 Dec 2026): it carries a charge, so
  // it is settled the way a repaired machine is - by going on an order.
  if (m.state === "CONDEMNED" && !reassembled(m)) return !!String(m.disposal || "").trim();
  return !!String(m.converted_at || "").trim();
}

// THE one place a slip's status comes from.
// The two statuses a PERSON sets, at the end of the slip's life. Everything
// before them is worked out from the machines; these are not, because nothing
// in this app can see AutoCount's invoice or the customer's car.
const MANUAL_SLIP_STATUSES = new Set(["INVOICED", "CLOSED"]);

// A slip's Sales Orders still waiting for their DO/CS/INV number.
// "Invoice Created" means NONE are (John, 7 Oct 2026): slip 00048 had its
// first order invoiced and a second raised five days later, and went on
// saying Invoice Created while the new order still needed its number.
function ordersAwaitingNumber(slipNumber) {
  return db.prepare(
    `SELECT COUNT(*) AS n FROM orders
      WHERE notes = ? AND TRIM(IFNULL(so_number, '')) != '' AND TRIM(IFNULL(closing_ref, '')) = ''`
  ).get(`S/S: ${slipNumber}`).n;
}

function deriveSlipStatus(slipId) {
  const slip = db.prepare("SELECT * FROM service_slips WHERE id = ?").get(slipId);
  // INVOICED stands only while every order has its number. An order still
  // waiting - one raised after the others were invoiced - puts the slip back
  // to what its machines say (SO Created, usually), and recording that number
  // makes it Invoice Created again (setSlipInvoiced).
  if (slip && slip.status === "INVOICED" && ordersAwaitingNumber(slip.slip_number) > 0) {
    db.prepare("UPDATE service_slips SET status = 'CONVERTED' WHERE id = ?").run(slip.id);
    slip.status = "CONVERTED";
  }
  // Both of these are deliberate acts by sales, and a later edit to a machine
  // must not quietly undo one. A slip that has been invoiced stays invoiced
  // even if somebody corrects a part on it afterwards.
  if (!slip || MANUAL_SLIP_STATUSES.has(slip.status)) return;
  const ms = db.prepare("SELECT * FROM slip_machines WHERE slip_id = ?").all(slipId);
  if (!ms.length) return;

  // Loose parts nobody has billed yet. A slip whose machines are all dealt
  // with is NOT finished while these are outstanding - calling it Converted is
  // how they would quietly never be charged for, since a converted slip is one
  // nobody looks at again.
  const extrasLeft = db.prepare(
    `SELECT COUNT(*) AS n FROM machine_parts
      WHERE slip_id = ? AND machine_id IS NULL
        AND (converted_at IS NULL OR converted_at = '')`
  ).get(slipId).n;

  const any = (f) => ms.some(f);
  let next;
  // QUOTING IS A MACHINE'S BUSINESS, NOT THE SLIP'S. John's call, Sep 2026.
  //
  // The slip used to take on the state of whichever machine was furthest from
  // done: one machine waiting to be quoted and the whole slip read "Need to
  // Quote", even with three others on the bench being repaired. That is not
  // what is happening to the slip - the slip is in progress - and it told the
  // workshop a machine was blocked when it was not.
  //
  // Sales have not lost the queue. The Need to Quote screen asks the MACHINES
  // now (see listSlips), which is a truer question anyway, and the slip lists
  // carry a count beside the status - "In Progress · 2 to quote".
  if (ms.every(machineSettled) && !extrasLeft) {
    // Everything dealt with. "SO Created" only if something actually went on
    // one: a slip of condemned machines, collected or disposed of with no
    // Sales Order at all (John, 1 Oct 2026 - they do not always need one),
    // would otherwise claim an order nobody raised. It reads Ready to close.
    next = any((m) => String(m.converted_at || "").trim()) ? "CONVERTED" : "READY_TO_CLOSE";
  } else if (any((m) => m.converted_at)) {
    // Some of it is on a Sales Order. Which of the two this is depends on
    // whether the workshop still has something to do:
    //
    //   All Repaired   every machine is finished or gone, and some are billed.
    //                  Nothing left for a technician; sales are mid-way through
    //                  raising the orders.
    //   Partial SO     a machine is still on the bench. Technicians keep the
    //                  slip on their list, and sales can still find it to
    //                  record the document for the batch that HAS gone out.
    //
    // Both of these sit ABOVE the condemned check below. Slip 00007 is why: it
    // had four machines on an order and two condemned ones nobody had signed
    // off, so it read "In Progress" and sales could not find it to invoice the
    // order they had already raised. A condemned machine still in the building
    // is not forgotten by this - closing refuses until it is accounted for.
    next = ms.every((m) => m.state === "REPAIRED" || reassembled(m) || machineSettled(m))
      ? "ALL_REPAIRED"
      : "PART_SO";
  } else if (any((m) => m.state === "CONDEMNED" && !reassembled(m) && !String(m.disposal || "").trim())) {
    // A condemned machine nobody has accounted for is still in the workshop and
    // still someone's job. With nothing billed there is no order to chase, so
    // the honest answer is that work is outstanding.
    next = "IN_PROGRESS";
  } else if (ms.every((m) => m.state === "REPAIRED" || reassembled(m) || machineSettled(m))) {
    // The workshop is finished and nothing has been billed yet. Its own status
    // rather than ALL_REPAIRED, which means "some of it is already on an
    // order" and is filtered out of the technicians' working list - a slip
    // that vanished the moment the last machine was ticked would leave a
    // mis-tick with no way back.
    next = "REPAIRED";
  } else if (any((m) => m.state !== "RECEIVED") || slipHasWork(slipId)) {
    next = "IN_PROGRESS";
  } else {
    next = "OPEN";
  }
  if (next !== slip.status) {
    db.prepare("UPDATE service_slips SET status = ? WHERE id = ?").run(next, slipId);
  }
}

function slipHasWork(slipId) {
  return db.prepare(
    `SELECT COUNT(*) AS n FROM slip_machines m
      WHERE m.slip_id = ?
        AND (IFNULL(m.labour_charge, 0) > 0
             OR TRIM(IFNULL(m.repair_comment, '')) != ''
             OR EXISTS (SELECT 1 FROM machine_parts p WHERE p.machine_id = m.id))`
  ).get(slipId).n > 0;
}

// Move one machine along. Every step in the drawing is this function.
// Why a machine was condemned - optional, both parts (John, 6 Oct 2026).
const CONDEMN_REASONS = new Set(["TOO_EXPENSIVE", "BEYOND_REPAIR", "OTHER"]);
// What the Sales Order says for each (his call: the quick reason prints, the
// typed note stays internal). No reason given: the line it always printed.
function condemnedNote(m) {
  const r = String((m && m.condemn_reason) || "").toUpperCase();
  return r === "TOO_EXPENSIVE" ? "*Condemned - too expensive to repair"
       : r === "BEYOND_REPAIR" ? "*Condemned - beyond repair"
       : r === "OTHER" ? "*Condemned"
       : CONDEMNED_NOTE;
}

// ONE QUOTE PER CHANGE (John, 6 Nov 2026). Once the customer has approved a
// quote - "Proceed with repair", or "No quote needed" - sending the same
// machine for quoting again is a mistake: it lands back on Sales' list and
// tells three people a machine is waiting that is not. So it is refused until
// something the customer would pay for has changed: a part added or removed,
// a quantity, a price, or the labour. His choices: anything that changes the
// price counts; it holds through Repaired; and nobody can override it.
//
// The fingerprint is what the customer said yes to, taken at that moment and
// kept on the machine (quoted_fp). Parts are named by item code, or by their
// description when they have none, and sorted, so the order they were added
// in does not matter.
function quoteFingerprint(machineId) {
  const m = db.prepare("SELECT labour_charge FROM slip_machines WHERE id = ?").get(machineId) || {};
  const money = (v) => (Number(v) || 0).toFixed(2);
  const parts = db.prepare(
    "SELECT item_code, description, variant, quantity, unit_price FROM machine_parts WHERE machine_id = ?"
  ).all(machineId).map((p) =>
    [String(p.item_code || "").trim() || "~" + String(p.description || "").trim(),
     String(p.variant || ""), String(Number(p.quantity) || 0), money(p.unit_price)].join("|")
  ).sort();
  return JSON.stringify({ parts, labour: money(m.labour_charge) });
}

const REQUOTE_LOCKED =
  "Quoted and approved - nothing has changed since. Add a part or change a price to quote it again.";

// Why this machine cannot be sent for quoting again, or "".
function requoteBlockReason(m) {
  if (!m || (m.state !== "TO_REPAIR" && m.state !== "REPAIRED")) return "";
  if (!String(m.quote_approved_at || "").trim() || !String(m.quoted_fp || "").trim()) return "";
  return quoteFingerprint(m.id) === m.quoted_fp ? REQUOTE_LOCKED : "";
}

// Machines approved before the fingerprint existed take theirs from their
// parts as they stand - the best record there is of what was agreed. Only
// those with none, so this does nothing once it has run.
try {
  const owed = db.prepare(
    `SELECT id FROM slip_machines
      WHERE TRIM(IFNULL(quote_approved_at, '')) <> '' AND TRIM(IFNULL(quoted_fp, '')) = ''
        AND state IN ('TO_REPAIR', 'REPAIRED')`
  ).all();
  const put = db.prepare("UPDATE slip_machines SET quoted_fp = ? WHERE id = ?");
  for (const r of owed) put.run(quoteFingerprint(r.id), r.id);
  if (owed.length) console.log(`[db] quote fingerprints recorded for ${owed.length} approved machine(s)`);
} catch (e) {
  console.error("[db] quote fingerprint backfill failed:", e.message);
}

function setMachineState(slipNumber, machineId, state, who = "", { reason, note, reassemble } = {}) {
  const st = String(state || "").toUpperCase();
  if (!MACHINE_STATES.has(st)) { const e = new Error("Invalid machine state."); e.status = 400; throw e; }
  const { slip, machine } = machineOnSlip(slipNumber, machineId);

  // Approved, and nothing has changed since: no second quote. Here rather
  // than at each button, so the technician's Save, Sales' button and an old
  // copy of the app are all refused the same way.
  if (st === "AWAITING_QUOTE" && machine.state !== "AWAITING_QUOTE") {
    const block = requoteBlockReason(machine);
    if (block) { const e = new Error(block); e.status = 409; throw e; }
  }

  // Leaving CONDEMNED clears the disposal with it: the machine is staying
  // after all, so how it was going to leave no longer means anything.
  const clearDisposal = machine.state === "CONDEMNED" && st !== "CONDEMNED";
  // The customer signed that THIS machine was beyond repair. Repairing it after
  // all is not what they put their name to, so the signature goes with the
  // decision rather than sitting there attesting to something untrue.
  if (clearDisposal) dropCondemnSignature(machine.id);
  // THE CUSTOMER SAID GO AHEAD, or took it back. A quoted machine moving to
  // TO_REPAIR is the customer's answer, and it is remembered on the machine
  // because "In Progress" is reached two other ways as well - a technician
  // saving half-done work, or taking back a finished tick - and on a
  // quote-first slip only the answered kind may be marked fully repaired.
  let approved = (machine.state === "QUOTED" || machine.state === "AWAITING_QUOTE") && st === "TO_REPAIR";
  // ALREADY REPAIRED (10 Dec 2026, John): the customer's yes to a machine the
  // technician finished before it was quoted finishes it. Repaired, with the
  // approval recorded, and the workshop has nothing more to do.
  let target = st;
  if (approved && Number(machine.pre_repaired) === 1) target = "REPAIRED";
  // The question only means anything while the machine is out for quoting.
  const keepPre = target === "AWAITING_QUOTE" || target === "QUOTED";
  const unapproved = st === "AWAITING_QUOTE" || st === "RECEIVED";
  // Condemning records why; leaving CONDEMNED clears it, like the disposal.
  // In the same statement as the state, so the history trigger sees it.
  const why = String(reason || "").toUpperCase();
  const condemnReason = st === "CONDEMNED" ? (CONDEMN_REASONS.has(why) ? why : "") : "";
  const condemnNote = st === "CONDEMNED" ? String(note || "").trim().slice(0, 300) : "";
  const touchReason = st === "CONDEMNED" || clearDisposal;
  // Put back together (11 Dec 2026): ticked in the Condemn window, or not.
  // Leaving CONDEMNED drops it with the reason; condemning again without the
  // tick leaves what was decided before.
  const putBack = st === "CONDEMNED" && reassemble === true ? 1
    : clearDisposal ? 0 : null;
  db.prepare(
    `UPDATE slip_machines
        SET state = ?, decided_by = ?, decided_at = datetime('now','localtime')
            ${clearDisposal ? ", disposal = '', disposal_at = '', disposal_by = ''" : ""}
            ${putBack === 1 ? ", reassemble = 1, reassemble_by = ?, reassemble_at = datetime('now','localtime')" : ""}
            ${putBack === 0 ? ", reassemble = 0, reassemble_by = '', reassemble_at = ''" : ""}
            ${approved ? ", quote_approved_at = datetime('now','localtime'), quoted_fp = ?" : ""}
            ${unapproved ? ", quote_approved_at = '', quoted_fp = ''" : ""}
            ${touchReason ? ", condemn_reason = ?, condemn_note = ?" : ""}
            ${keepPre ? "" : ", pre_repaired = 0"}
      WHERE id = ?`
  ).run(...[target, String(who || "").trim(),
            ...(putBack === 1 ? [String(who || "").trim()] : []),
            ...(approved ? [quoteFingerprint(machine.id)] : []),
            ...(touchReason ? [condemnReason, condemnNote] : []), machine.id]);
  deriveSlipStatus(slip.id);
  return getSlip(slipNumber);
}

// ---- Undoing a decision nobody meant to make ---------------------------------
//
// Slip 00053: a machine was sent for quoting and then marked quoted, by
// somebody who meant to press the button beside it. Nothing had been done to
// the machine - no parts, no labour, no comment - and there was no way back.
// Every action offered on a quoted machine moves it FORWARD ("Confirm Repair",
// "Send for quoting again"), so the only fix was to reach into the database.
//
// This is the way back, and it only exists while there is nothing to lose.
// The moment a technician records anything against the machine, the decision
// has been acted on and undoing it would be rewriting history rather than
// correcting a slip - so this refuses, and says what is in the way.
//
// Deliberately NOT part of setMachineState. That function moves a machine
// along and asks no questions, which is right for the eight buttons that use
// it; this one is a correction and has to be sure of itself first.
function machineWork(machineId) {
  const m = db.prepare("SELECT * FROM slip_machines WHERE id = ?").get(machineId);
  const parts = db.prepare("SELECT COUNT(*) AS n FROM machine_parts WHERE machine_id = ?").get(machineId).n;
  const found = [];
  if (parts) found.push(parts === 1 ? "1 part" : `${parts} parts`);
  if (Number(m.labour_charge) > 0) found.push("a labour charge");
  if (String(m.repair_comment || "").trim()) found.push("a repair comment");
  if (String(m.converted_at || "").trim()) found.push("a Sales Order");
  if (String(m.disposal || "").trim()) found.push("a disposal");
  return found;
}

function undoMachineDecision(slipNumber, machineId, who = "") {
  const { slip, machine } = machineOnSlip(slipNumber, machineId);
  if (machine.state === "RECEIVED") {
    const e = new Error("Nothing has been decided about this machine.");
    e.status = 409; throw e;
  }
  const work = machineWork(machine.id);
  if (work.length) {
    // Named, so the person reading it knows what to go and look at rather than
    // being told "no" by a screen that will not say why.
    const e = new Error(
      `This machine has ${work.join(", ")} recorded against it, so its status cannot be put back. ` +
      `Remove that first, or move it on with the buttons above.`
    );
    e.status = 409; throw e;
  }
  db.prepare(
    `UPDATE slip_machines
        SET state = 'RECEIVED', decided_by = ?, decided_at = datetime('now','localtime'),
            disposal = '', disposal_at = '', disposal_by = '', foc = 0, no_issue = 0,
            reassemble = 0, reassemble_by = '', reassemble_at = ''
      WHERE id = ?`
  ).run(String(who || "").trim(), machine.id);
  deriveSlipStatus(slip.id);
  return getSlip(slipNumber);
}

// PUT A MACHINE RIGHT, whatever state it is in and whatever is recorded
// against it. The one thing in the app that overrules the workflow.
//
// setMachineState() moves a machine ALONG and undoMachineDecision() puts it
// back only when nothing has been recorded. Neither could touch slip 00091: a
// fogger still marked Received, with no parts and no labour, carrying the
// comment "No servicing" - which counts as work, so the slip read In Progress
// and nothing in the app could say otherwise. John asked for this on
// 24 Sep 2026 after finding it.
//
// It refuses only on a CLOSED slip, which is a finished record, the same
// refusal every other edit makes.
//
// EVERYTHING IT UNDOES IS WRITTEN DOWN FIRST. A cleared comment is a
// technician's words being deleted by somebody else, and the amendment log is
// what stops that being silent - the old text is kept there and shown on the
// slip. Without it this would be the only destructive act in the app that
// leaves no trace.
function correctMachine(slipNumber, machineId, { state, clear_comment = false, clear_labour = false, who = "" } = {}) {
  // machineOnSlip() refuses a closed slip and a machine that is not on this
  // one, so neither is checked again here.
  const { slip, machine } = machineOnSlip(slipNumber, machineId);
  const st = String(state || machine.state).toUpperCase();
  if (!MACHINE_STATES.has(st)) { const e = new Error("Invalid machine state."); e.status = 400; throw e; }
  // A MACHINE ON A SALES ORDER IS FINISHED - repaired or condemned - since 30
  // Sep 2026, when only those could be put on one. Correcting it to anything
  // else is how slip 00080's EBZ3000 came to be billed AND "In Progress", with
  // no button anywhere to move it on (1 Oct 2026). So a billed machine is
  // corrected to one of the two, and the others are refused by name.
  if (String(machine.converted_at || "").trim() && st !== machine.state &&
      st !== "REPAIRED" && st !== "CONDEMNED") {
    const e = new Error(
      `${machine.machine_desc || "This machine"} is on ${machine.so_number || "a Sales Order"}, ` +
      "so it can only be Repaired or Condemned."
    );
    e.status = 400; throw e;
  }

  const name = machine.machine_desc || "Machine";
  const comment = String(machine.repair_comment || "").trim();
  const labour = Number(machine.labour_charge) || 0;
  const changes = [];
  if (st !== machine.state) changes.push([`${name} — status`, machine.state, st]);
  if (clear_comment && comment) changes.push([`${name} — repair comment`, comment, ""]);
  if (clear_labour && labour) changes.push([`${name} — labour charge`, labour.toFixed(2), "0.00"]);
  if (!changes.length) {
    const e = new Error("Nothing was changed."); e.status = 400; throw e;
  }

  // Leaving CONDEMNED clears the disposal with it, exactly as moving a machine
  // the ordinary way does - the machine is staying, so how it was going to
  // leave means nothing.
  const clearDisposal = machine.state === "CONDEMNED" && st !== "CONDEMNED";
  // The customer signed that THIS machine was beyond repair. Repairing it after
  // all is not what they put their name to, so the signature goes with the
  // decision rather than sitting there attesting to something untrue.
  if (clearDisposal) dropCondemnSignature(machine.id);
  const insertAmendment = db.prepare(
    `INSERT INTO slip_amendments (slip_id, field, before, after, changed_by) VALUES (?, ?, ?, ?, ?)`
  );
  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE slip_machines
          SET state = ?, decided_by = ?, decided_at = datetime('now','localtime')
              ${clearDisposal ? ", disposal = '', disposal_at = '', disposal_by = '', reassemble = 0, reassemble_by = '', reassemble_at = ''" : ""}
              ${clear_comment ? ", repair_comment = ''" : ""}
              ${clear_labour ? ", labour_charge = 0" : ""}
        WHERE id = ?`
    ).run(st, String(who || "").trim(), machine.id);
    for (const [field, before, after] of changes) {
      insertAmendment.run(slip.id, field, String(before), String(after), String(who || "").trim());
    }
  });
  tx();
  deriveSlipStatus(slip.id);
  return getSlip(slipNumber);
}

// Can this machine's status be put back? Answered here rather than in the app,
// so the button and the rule behind it cannot drift apart.
function canUndoMachine(machine) {
  return !!machine && machine.state !== "RECEIVED" && machineWork(machine.id).length === 0;
}

// A technician has pressed Save on a machine. If that machine was simply being
// worked on, it is now repaired.
//
// The states this WILL move: RECEIVED (came in, nobody has decided anything)
// and TO_REPAIR (the customer said go ahead). Those are the two that mean "in
// the workshop, being worked on", and finishing them is what Save means.
//
// The states it deliberately leaves alone, because moving them would lose a
// fact somebody else is waiting on:
//
//   AWAITING_QUOTE  sales have to ring the customer. Marking it repaired takes
//                   the slip off their Need to Quote list and nobody rings.
//   QUOTED          the customer has not said yes yet. Work may be recorded
//                   against it - a technician stripping it down to price the
//                   job - and that is not the same as the job being done.
//   CONDEMNED       the machine is beyond repair. Saving a note on it does not
//                   change that.
//   REPAIRED        already there.
//
// And it will not move a machine with NOTHING recorded on it. Opening a
// machine, pressing Save and walking away is not a repair, and a machine
// marked repaired with no parts, no labour and no note is a machine nobody
// can account for later.
//
// Returns { slip, moved } - moved says whether to tell the technician
// anything, since Save is pressed far more often than a machine is finished.
const AUTO_REPAIR_FROM = new Set(["RECEIVED", "TO_REPAIR"]);

function finishRepair(machineId, who = "") {
  const machine = db.prepare("SELECT * FROM slip_machines WHERE id = ?").get(machineId);
  if (!machine) { const e = new Error("Machine not found."); e.status = 404; throw e; }
  const slip = db.prepare("SELECT * FROM service_slips WHERE id = ?").get(machine.slip_id);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }

  const blocked =
    slip.status === "CLOSED" ||
    !!String(machine.converted_at || "").trim() ||
    !AUTO_REPAIR_FROM.has(machine.state) ||
    !machineHasWork(machine.id);
  if (blocked) return { slip: getSlip(slip.slip_number), moved: false };

  return { slip: setMachineState(slip.slip_number, machine.id, "REPAIRED", who), moved: true };
}

// SAVE, SAID THREE WAYS. John, 30 Sep 2026: the one Save button, which marked
// a machine repaired by itself, becomes three - not done yet, fully repaired,
// send for quotation - so the technician says what the save means instead of
// the app guessing from it.
//
//   progress  RECEIVED -> TO_REPAIR, once there is work on it. "In Progress"
//             finally means somebody has started: until now it was reached
//             only by the customer's go-ahead or by un-ticking a finished
//             machine, and 0 of 148 live machines were in it.
//   repaired  finishRepair() as before - with ONE new refusal. On a slip the
//             customer marked "quote first", a machine may not be called fully
//             repaired until the quote has been answered. quote_approved_at is
//             that answer; a technician's own "not done yet" does not set it.
//   quote     off to Sales, the same as the 报价 button always was.
//
// Returns { slip, moved, state } - moved says whether anything changed, since
// Save is pressed far more often than a machine moves.
const SAVE_OUTCOMES = new Set(["progress", "repaired", "quote", "no_issue"]);

// What a machine's own work comes to: labour plus its parts.
function machineCharge(machine) {
  const parts = db.prepare(
    "SELECT IFNULL(SUM(unit_price * quantity), 0) AS t FROM machine_parts WHERE machine_id = ?"
  ).get(machine.id).t;
  return (Number(machine.labour_charge) || 0) + (Number(parts) || 0);
}

function saveMachineWork(machineId, outcome, who = "", { foc = false, preRepaired = false } = {}) {
  const how = String(outcome || "").toLowerCase();
  if (!SAVE_OUTCOMES.has(how)) { const e = new Error("Say what the save means."); e.status = 400; throw e; }
  const machine = db.prepare("SELECT * FROM slip_machines WHERE id = ?").get(machineId);
  if (!machine) { const e = new Error("Machine not found."); e.status = 404; throw e; }
  const slip = db.prepare("SELECT * FROM service_slips WHERE id = ?").get(machine.slip_id);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }
  if (slip.status === "CLOSED") { const e = new Error("Slip is already closed."); e.status = 400; throw e; }
  const billed = !!String(machine.converted_at || "").trim();

  if (how === "quote") {
    if (machine.state === "CONDEMNED" || billed) {
      const e = new Error("This machine is past quoting."); e.status = 409; throw e;
    }
    const moved = machine.state !== "AWAITING_QUOTE";
    if (moved) setMachineState(slip.slip_number, machine.id, "AWAITING_QUOTE", who);
    // "Is this machine already repaired?" (10 Dec 2026). Yes counts only with
    // something on it for Sales to price - the app does not ask otherwise.
    db.prepare("UPDATE slip_machines SET pre_repaired = ? WHERE id = ?")
      .run(preRepaired && machineHasWork(machine.id) ? 1 : 0, machine.id);
    return { slip: getSlip(slip.slip_number), moved, state: "AWAITING_QUOTE" };
  }

  if (how === "no_issue") {
    // SAVE - NO PROBLEM (John, 9 Dec 2026). Checked, nothing wrong, nothing
    // done: finished at $0 like a free-of-charge repair, and the customer
    // signs for it when they collect (Close Service). Allowed on a "quote
    // first" slip - there is nothing to quote - but not on a machine Sales
    // are pricing or the customer is deciding on: that answer is theirs.
    if (machine.state === "CONDEMNED") {
      const e = new Error("This machine is condemned. Sales can put it back to repair if the customer changed their mind.");
      e.status = 409; throw e;
    }
    if (billed) { const e = new Error("This machine is already on a Sales Order."); e.status = 409; throw e; }
    if (machine.state === "AWAITING_QUOTE" || machine.state === "QUOTED") {
      const e = new Error("This machine is out for quoting. Sales record the customer's answer first.");
      e.status = 409; throw e;
    }
    // Nothing charged, and nothing fitted: a part on it means something WAS
    // wrong, even one not priced yet.
    const fitted = db.prepare("SELECT COUNT(*) AS n FROM machine_parts WHERE machine_id = ?").get(machine.id).n;
    if (fitted || machineCharge(machine) > 0) {
      const e = new Error("This machine has parts or labour on it. Remove them first, or save it as repaired.");
      e.status = 409; throw e;
    }
    db.prepare("UPDATE slip_machines SET foc = 1, no_issue = 1 WHERE id = ?").run(machine.id);
    const moved = machine.state !== "REPAIRED";
    return {
      slip: moved ? setMachineState(slip.slip_number, machine.id, "REPAIRED", who) : getSlip(slip.slip_number),
      moved, state: "REPAIRED",
    };
  }

  if (how === "repaired" && billed && machine.state !== "REPAIRED" && machine.state !== "CONDEMNED") {
    // BILLED BUT NOT FINISHED - three machines on the live book on 1 Oct 2026,
    // all put on an order before 30 Sep, when only a finished machine could
    // be. The order is already there, so the quote-first gate below has
    // nothing left to protect, and finishRepair() refuses anything billed.
    // Straight to Repaired: this is the button slip 00080 was missing.
    return {
      slip: setMachineState(slip.slip_number, machine.id, "REPAIRED", who),
      moved: true, state: "REPAIRED",
    };
  }

  if (how === "repaired") {
    // OUT LOUD, where the old Save was silent. finishRepair() quietly leaves a
    // machine alone when it cannot finish it, which was right for a button
    // that only meant "save": pressed on a machine out for quoting, it saved.
    // A button that SAYS "fully repaired" and then does nothing is a lie the
    // technician walks away believing.
    if (machine.state === "AWAITING_QUOTE" || machine.state === "QUOTED") {
      const e = new Error("This machine is out for quoting. Sales record the customer's answer first.");
      e.status = 409; throw e;
    }
    if (machine.state === "CONDEMNED") {
      const e = new Error("This machine is condemned. Sales can put it back to repair if the customer changed their mind.");
      e.status = 409; throw e;
    }
    if (billed) {
      const e = new Error("This machine is already on a Sales Order.");
      e.status = 409; throw e;
    }
    if (slip.quote_first && !String(machine.quote_approved_at || "").trim()) {
      const e = new Error(
        "The customer asked for a quote first. Send it for quotation, and mark it repaired once they have said yes."
      );
      e.status = 409; throw e;
    }
    // FREE OF CHARGE (9 Oct 2026, John). A repair that costs the customer
    // nothing, said so by the technician: repaired with nothing recorded, or
    // with only a note, and the Sales Order says "*No servicing (FOC)" or
    // "*FOC". Only at $0 - a machine with a charge on it is not free.
    if (foc) {
      if (machineCharge(machine) > 0) {
        const e = new Error("This machine has a charge on it, so it is not free of charge.");
        e.status = 409; throw e;
      }
      db.prepare("UPDATE slip_machines SET foc = 1, no_issue = 0 WHERE id = ?").run(machine.id);
      const moved = machine.state !== "REPAIRED";
      return {
        slip: moved ? setMachineState(slip.slip_number, machine.id, "REPAIRED", who) : getSlip(slip.slip_number),
        moved, state: "REPAIRED",
      };
    }
    // A plain "fully repaired" is not free of charge, whatever it was before.
    if (machine.foc || machine.no_issue) {
      db.prepare("UPDATE slip_machines SET foc = 0, no_issue = 0 WHERE id = ?").run(machine.id);
    }
    if (machine.state !== "REPAIRED" && !machineHasWork(machine.id)) {
      const e = new Error("Nothing has been recorded on this machine - add the parts, labour or a note first.");
      e.status = 409; throw e;
    }
    const r = finishRepair(machine.id, who);
    return { ...r, state: "REPAIRED" };
  }

  // progress
  const start = machine.state === "RECEIVED" && !billed && machineHasWork(machine.id);
  return {
    slip: start ? setMachineState(slip.slip_number, machine.id, "TO_REPAIR", who) : getSlip(slip.slip_number),
    moved: start, state: start ? "TO_REPAIR" : machine.state,
  };
}

// Something to show for the visit: a part, a labour charge, or a note. Same
// three things slipHasWork asks about, for one machine.
function machineHasWork(machineId) {
  return db.prepare(
    `SELECT COUNT(*) AS n FROM slip_machines m
      WHERE m.id = ?
        AND (IFNULL(m.labour_charge, 0) > 0
             OR TRIM(IFNULL(m.repair_comment, '')) != ''
             OR EXISTS (SELECT 1 FROM machine_parts p WHERE p.machine_id = m.id))`
  ).get(machineId).n > 0;
}

// Every machine at once - "quote all of them", "none of these need quoting".
function setAllMachineStates(slipNumber, state, who = "") {
  const st = String(state || "").toUpperCase();
  if (!MACHINE_STATES.has(st)) { const e = new Error("Invalid machine state."); e.status = 400; throw e; }
  const slip = db.prepare("SELECT * FROM service_slips WHERE slip_number = ?").get(slipNumber);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }
  if (slip.status === "CLOSED") { const e = new Error("Slip is already closed."); e.status = 400; throw e; }
  // Machines already dealt with are left alone: a machine on a Sales Order is
  // not sent back to be quoted because somebody pressed "quote all".
  const rows = db.prepare("SELECT * FROM slip_machines WHERE slip_id = ?").all(slip.id);
  const upd = db.prepare(
    "UPDATE slip_machines SET state = ?, decided_by = ?, decided_at = datetime('now','localtime') WHERE id = ?"
  );
  // The approval goes the way it does one machine at a time (6 Nov 2026):
  // "No quote needed" over a waiting machine records it, with what was agreed;
  // sending one back to be quoted withdraws it. Before this the slip-wide
  // buttons moved the state alone, so a machine re-quoted from here still
  // carried its old go-ahead.
  const approve = db.prepare(
    "UPDATE slip_machines SET quote_approved_at = datetime('now','localtime'), quoted_fp = ? WHERE id = ?"
  );
  const withdraw = db.prepare("UPDATE slip_machines SET quote_approved_at = '', quoted_fp = '' WHERE id = ?");
  const clearPre = db.prepare("UPDATE slip_machines SET pre_repaired = 0 WHERE id = ?");
  const clearPutBack = db.prepare(
    "UPDATE slip_machines SET reassemble = 0, reassemble_by = '', reassemble_at = '' WHERE id = ?");
  // "Quote all" leaves alone a machine whose quote was approved and has not
  // changed since - the rule requoteBlockReason() states - as it already
  // leaves the finished ones. If that is every machine it would have moved,
  // it says so rather than doing nothing silently.
  const open = rows.filter((m) => !machineSettled(m));
  const moving = st === "AWAITING_QUOTE"
    ? open.filter((m) => m.state === "AWAITING_QUOTE" || !requoteBlockReason(m)) : open;
  if (st === "AWAITING_QUOTE" && open.length && !moving.some((m) => m.state !== "AWAITING_QUOTE")) {
    const locked = open.find((m) => requoteBlockReason(m));
    if (locked) { const e = new Error(REQUOTE_LOCKED); e.status = 409; throw e; }
  }
  const tx = db.transaction(() => {
    for (const m of moving) {
      if (m.state === st) continue;
      // Already repaired before it was quoted: the yes finishes it, as it
      // does one machine at a time (10 Dec 2026).
      const quoting = m.state === "QUOTED" || m.state === "AWAITING_QUOTE";
      const to = st === "TO_REPAIR" && quoting && Number(m.pre_repaired) === 1 ? "REPAIRED" : st;
      upd.run(to, String(who || "").trim(), m.id);
      if (to !== "AWAITING_QUOTE" && to !== "QUOTED") clearPre.run(m.id);
      if (m.state === "CONDEMNED" && to !== "CONDEMNED") clearPutBack.run(m.id);
      if (st === "TO_REPAIR" && (m.state === "QUOTED" || m.state === "AWAITING_QUOTE")) approve.run(quoteFingerprint(m.id), m.id);
      if (st === "AWAITING_QUOTE" || st === "RECEIVED") withdraw.run(m.id);
    }
  });
  tx();
  deriveSlipStatus(slip.id);
  return getSlip(slipNumber);
}

// What happened to a condemned machine: back to the customer, or scrapped.
// WHERE A MACHINE WENT - now for every finished machine, not only condemned
// ones. John, 30 Sep 2026: customers collect a slip in portions, two of five,
// and until this the only record of a repaired machine leaving the building
// was the whole slip closing. 52 billed machines were sitting on the live
// book with no way to say which were still here.
//
// COLLECTED needs the Sales Order to exist: "customers should only be able to
// collect machines that are done, meaning their SO has been created already".
// DISPOSED stays what it was - a condemned machine we scrapped ourselves has
// no customer to hand it to and needs no order first.
function setMachineDisposal(slipNumber, machineId, disposal, who = "") {
  const d = String(disposal || "").toUpperCase();
  if (!DISPOSALS.has(d)) { const e = new Error("Invalid disposal."); e.status = 400; throw e; }
  const { slip, machine } = machineOnSlip(slipNumber, machineId);
  const finished = machine.state === "CONDEMNED" || machine.state === "REPAIRED";
  if (!finished) {
    const e = new Error("Only a repaired or condemned machine can be collected.");
    e.status = 400; throw e;
  }
  if (d === "DISPOSED" && machine.state !== "CONDEMNED") {
    const e = new Error("Only a condemned machine is disposed of.");
    e.status = 400; throw e;
  }
  // A REPAIRED machine is collected against its paperwork. A CONDEMNED one
  // need not have any: John, 1 Oct 2026 - condemned machines do not always
  // go on a Sales Order, and the customer taking one away is still the
  // answer to "where did it go". Their signature is still required, at close.
  if (d === "DISPOSED" && reassembled(machine)) {
    const e = new Error("It is being put back together for the customer. Untick that first if we are scrapping it.");
    e.status = 409; throw e;
  }
  if (d === "COLLECTED" && (machine.state !== "CONDEMNED" || reassembled(machine)) && !String(machine.converted_at || "").trim()) {
    const e = new Error("Put it on a Sales Order first - a machine is collected against its paperwork.");
    e.status = 409; throw e;
  }
  db.prepare(
    `UPDATE slip_machines
        SET disposal = ?, disposal_by = ?,
            disposal_at = CASE WHEN ? = '' THEN '' ELSE datetime('now','localtime') END
      WHERE id = ?`
  ).run(d, d ? String(who || "").trim() : "", d, machine.id);
  deriveSlipStatus(slip.id);
  return getSlip(slipNumber);
}

// PUT BACK TOGETHER, after condemning (11 Dec 2026, John). On a condemned
// machine not yet on a Sales Order: once it is on one, the $20 is billed and
// changing it here would make the order wrong. Not on one we scrapped.
function setMachineReassemble(slipNumber, machineId, on, who = "") {
  const { slip, machine } = machineOnSlip(slipNumber, machineId);
  if (machine.state !== "CONDEMNED") {
    const e = new Error("Only a condemned machine is put back together for the customer."); e.status = 409; throw e;
  }
  if (String(machine.converted_at || "").trim()) {
    const e = new Error("It is already on a Sales Order, so the charge cannot change here."); e.status = 409; throw e;
  }
  if (on && machine.disposal === "DISPOSED") {
    const e = new Error("It was disposed of - there is nothing to put back together."); e.status = 409; throw e;
  }
  const by = String(who || "").trim();
  db.prepare(
    `UPDATE slip_machines
        SET reassemble = ?, reassemble_by = ?,
            reassemble_at = CASE WHEN ? = 1 THEN datetime('now','localtime') ELSE '' END
      WHERE id = ?`
  ).run(on ? 1 : 0, on ? by : "", on ? 1 : 0, machine.id);
  if (!!on !== reassembled(machine)) {
    db.prepare(
      `INSERT INTO slip_amendments (slip_id, field, before, after, changed_by) VALUES (?, ?, ?, ?, ?)`
    ).run(slip.id, `${machine.machine_desc} — put back together ($${REASSEMBLY_CHARGE})`,
          on ? "No" : "Yes", on ? "Yes" : "No", by);
  }
  deriveSlipStatus(slip.id);
  return getSlip(slipNumber);
}

// ---- Reopening a machine for a second repair ---------------------------------
// John, 8 Oct 2026: a customer came to collect a machine already on an SO and
// a DO, and it had another fault. Sales or John reopen it; it goes back to the
// workshop on the SAME line.
//
// EVERYTHING ON IT STAYS, AND STAYS EDITABLE (John, same day): its parts, its
// labour and its comment. Only its billing is undone - off its SO, not
// collected - so when it is finished the new SO carries the first repair and
// the second together, and Sales move that whole SO to a new DO in AutoCount.
// The old SO and its DO are left exactly as they are, in `orders` and in
// AutoCount; machine_rounds records which one it was, who reopened it and why.
//
// Why it cannot be reopened, or "". One sentence for the button and the
// refusal alike, as quoteBlockReason.
//
// A CONDEMNED machine on an SO too (12 Oct 2026, John - for Chiu Yan and
// Carmen): the customer changed their mind after the order was raised. Its
// condemned note is cleared, so the new SO does not print it; the customer's
// condemn signature stays on record and stops mattering, since closing asks it
// only of a machine still condemned. Not one WE disposed of - it is gone - and
// not one with no SO, which has "Repair it after all" already.
function reopenBlockReason(slip, machine) {
  if (slip.status === "CLOSED") return "The slip is closed - a machine that comes back after that starts a new slip.";
  if (machine.state === "CONDEMNED" && machine.disposal === "DISPOSED") return "It was disposed of - there is nothing to repair.";
  if (machine.state !== "REPAIRED" && machine.state !== "CONDEMNED") return "Only a repaired or condemned machine can be reopened.";
  if (!String(machine.converted_at || "").trim()) {
    return machine.state === "CONDEMNED"
      ? "It is not on a Sales Order - use \"Repair it after all\"."
      : "It is not on a Sales Order yet - carry on with it as it is.";
  }
  return "";
}

function reopenMachine(slipNumber, machineId, { state = "TO_REPAIR", note = "", who = "" } = {}) {
  const { slip, machine } = machineOnSlip(slipNumber, machineId);
  const why = reopenBlockReason(slip, machine);
  if (why) { const e = new Error(why); e.status = 409; throw e; }
  const next = String(state || "").toUpperCase();
  if (next !== "TO_REPAIR" && next !== "AWAITING_QUOTE") {
    const e = new Error("A reopened machine goes to In Progress or Waiting to quote."); e.status = 400; throw e;
  }
  const by = String(who || "").trim();
  const reason = String(note || "").trim().slice(0, 300);
  const round = Number(machine.repair_round) || 1;

  db.transaction(() => {
    db.prepare(
      `INSERT INTO machine_rounds (machine_id, slip_id, round, so_number, converted_at, disposal, reopened_by, reopen_note, prev_state)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(machine.id, slip.id, round, machine.so_number || "", machine.converted_at, machine.disposal || "", by, reason, machine.state);

    // The trail: one line saying it was reopened and why, then the state and
    // (if it had been collected) the disposal changes, by their triggers.
    try {
      db.prepare(
        `INSERT INTO machine_status_history (machine_id, slip_id, field, from_value, to_value, who, note)
         VALUES (?, ?, 'reopen', ?, ?, ?, ?)`
      ).run(machine.id, slip.id, String(round), String(round + 1), by, reason);
    } catch (_) { /* no history table yet */ }

    db.prepare(
      `UPDATE slip_machines
          SET state = ?, decided_by = ?, decided_at = datetime('now','localtime'),
              converted_at = NULL, so_number = '', foc = 0, no_issue = 0,
              -- A new repair is a new quote, if it needs one.
              quoted_fp = '',
              disposal = '', disposal_by = '', disposal_at = '',
              -- A condemned machine is not condemned any more: its note would
              -- otherwise print on the new SO (12 Oct 2026).
              condemn_reason = '', condemn_note = '',
              reassemble = 0, reassemble_by = '', reassemble_at = '',
              repair_round = ?
        WHERE id = ?`
    ).run(next, by, round + 1, machine.id);

    // Invoice Created and Collected & Closed are set by hand and never worked
    // out again (MANUAL_SLIP_STATUSES) - a slip that had reached Invoice
    // Created is put back to be worked out from its machines, which now
    // include one back in the workshop.
    if (slip.status === "INVOICED") {
      db.prepare("UPDATE service_slips SET status = 'IN_PROGRESS' WHERE id = ?").run(slip.id);
    }
    deriveSlipStatus(slip.id);
  })();
  return getSlip(slipNumber);
}

// A machine's reopenings, oldest first, each with the SO it was on before and
// the DO/CS/INV that order had - for the screens to show under the machine.
function machineRounds(machineId) {
  let rounds = [];
  try {
    rounds = db.prepare("SELECT * FROM machine_rounds WHERE machine_id = ? ORDER BY round").all(machineId);
  } catch (_) { return []; }
  const order = db.prepare("SELECT closing_ref FROM orders WHERE so_number = ?");
  for (const r of rounds) {
    r.closing_ref = r.so_number ? ((order.get(r.so_number) || {}).closing_ref || "") : "";
  }
  return rounds;
}

// Which technicians worked on a machine, by the initials on their part rows -
// the only record of who touched it. A machine with nothing scanned yet has
// none, and the caller decides what to do about that.
// Only the technicians' codes, in order (28 Oct 2026): these initials are now
// printed in the notification's title, and a part John scanned at the counter
// does not make him one of them. With no users table, any initials.
function techniciansForMachine(machineId) {
  const codes = technicianCodes();
  return [...new Set(db.prepare(
    `SELECT DISTINCT technician FROM machine_parts
      WHERE machine_id = ? AND TRIM(IFNULL(technician, '')) != ''`
  ).all(machineId).map((r) => String(r.technician).trim()))]
    .filter((w) => !codes.size || codes.has(w)).sort();
}

// THE TECHNICIAN WHO FIRST WORKED ON A MACHINE (John, 6 Oct 2026): the one
// told when Sales confirm the repair. The earliest of: a part they added
// (machine_parts.created_at), or a status step they took (the history, kept
// since 2 Oct 2026) - a quote request, a save. Only technicians count: the
// initials are checked against the technicians' codes, so a part John scanned
// in at the counter does not make him "the technician". '' when nobody is
// recorded, and the caller tells every technician instead.
// The technicians' initials (WJ / XL / KM / R), from the people list. Empty
// only on a database with no users table.
function technicianCodes() {
  try {
    return new Set(db.prepare(
      "SELECT tech FROM app_users WHERE role = 'tech' AND TRIM(IFNULL(tech, '')) != ''"
    ).all().map((r) => String(r.tech).trim()));
  } catch (_) { return new Set(); }
}

// Initials to the technicians' own names (WJ -> 文建), for the notification
// (John, 10 Dec 2026: "WJ" at the end of the title went unnoticed). Initials
// with no name on the people list stay as they are.
// Anyone's initials, not only a technician's (11 Dec 2026): Carmen's parts
// carry "C", made the way the app makes them (initialsFor in app.js) - the
// technician code where there is one, else the first letter of each word of
// the name. Technicians win a clash; two others sharing initials stay initials.
function staffInitials(u) {
  const tech = String(u.tech || "").trim();
  if (tech) return tech;
  return String(u.name || "").split(/\s+/).filter(Boolean)
    .map((w) => [...w][0]).join("").toUpperCase().slice(0, 4);
}
function technicianNames(codes) {
  const byCode = new Map();
  try {
    const users = db.prepare("SELECT name, role, tech FROM app_users WHERE IFNULL(active, 1) = 1").all();
    const clash = new Set();
    for (const u of [...users].sort((a, b) => (a.role === "tech" ? 0 : 1) - (b.role === "tech" ? 0 : 1))) {
      const code = staffInitials(u);
      if (!code) continue;
      if (!byCode.has(code)) byCode.set(code, { name: String(u.name || "").trim(), tech: u.role === "tech" });
      else if (!byCode.get(code).tech) clash.add(code);
    }
    for (const c of clash) byCode.delete(c);
  } catch (_) { /* no users table */ }
  return (codes || []).map((c) => (byCode.get(String(c).trim()) || {}).name || String(c).trim());
}

// WHO PUT IN THE MACHINE'S FIRST PART (John, 11 Dec 2026), technician or not:
// the name the workshop's notifications carry. '' with no parts.
function firstPartBy(machineId) {
  const r = db.prepare(
    `SELECT technician FROM machine_parts
      WHERE machine_id = ? AND TRIM(IFNULL(technician, '')) != '' ORDER BY id LIMIT 1`
  ).get(machineId);
  return r ? String(r.technician).trim() : "";
}

function firstTechnicianForMachine(machineId) {
  // No users table: take any initials.
  const techCodes = technicianCodes();
  const isTech = (who) => !techCodes.size || techCodes.has(String(who || "").trim());
  const seen = [];
  for (const r of db.prepare(
    `SELECT technician AS who, created_at AS at FROM machine_parts
      WHERE machine_id = ? AND TRIM(IFNULL(technician, '')) != '' ORDER BY id`
  ).all(machineId)) {
    if (isTech(r.who)) { seen.push(r); break; }
  }
  try {
    for (const r of db.prepare(
      `SELECT who, changed_at AS at FROM machine_status_history
        WHERE machine_id = ? AND TRIM(IFNULL(who, '')) != '' ORDER BY id`
    ).all(machineId)) {
      if (isTech(r.who)) { seen.push(r); break; }
    }
  } catch (_) { /* no history table yet */ }
  seen.sort((a, b) => String(a.at || "").localeCompare(String(b.at || "")));
  return seen.length ? String(seen[0].who).trim() : "";
}

const slips = {
  firstTechnicianForMachine,
  technicianNames,
  firstPartBy,
  setMachineReassemble,
  REASSEMBLY_CHARGE,
  poTracking, poStatus, setPoStatus, PO_STATUSES,
  listShipments, getShipment, createShipment, updateShipment,
  allocatedByPo, receivedByPo, shipmentsForPo, SHIPMENT_STATUSES, DESTINATIONS,
  orderDocuments, recordOrderDocuments, billingDocument, autoInvoiceFromDocuments,
  slipsAwaitingDocuments,
  slipDeletable, deleteSlip,
  createSlip, freeSlipNumbers, listSlips, searchSlips, getSlip, getSlipSignature, addPartToMachine, addPartToSlip, setSlipExtrasNote, slipContacts, setPartQuantity, setPartPrice, setPartDescription, isFreeTextPart, setMachineComment, setMachineLabour, updateSlipDetails, addMachineToSlip, setMachineState, undoMachineDecision, setAllMachineStates, finishRepair, saveMachineWork, setMachineDisposal, reopenMachine, deriveSlipStatus, correctMachine,
  setCondemnSignature, getCondemnSignature, unsignedCondemned,
  setCollectionSignature, getCollectionSignature, unsignedNoIssue,
  setMachineIplModel,
  machineNeedsQuoteFirst, quoteAnswered, quoteBlockReason, techniciansForMachine, setSlipInvoiced, slipOrderRefs, createSlipOrder, quotationForSlip, issueQuotation, slipQuotations, quotationByRef, setQuotationDrive, getSlipOrder, getSlipOrders, setOrderAutocountDocNo, setOrderAutocountError, ordersAwaitingAutoCount, renameOrder, repairTemporarySoNumbers, setSlipDrive, closeSlip, closeTakenBack,
};

// ---- One-off: read the status of every open slip again ---------------------
//
// "Partial SO" is new, and a slip only re-derives its status when something on
// it changes. Without this, slip 00007 would go on saying "In Progress" until
// somebody touched a machine on it, and sales still could not find it to
// invoice the order they had already raised.
//
// Here rather than in db.js, which is where it was first written: db.js is
// required BY this file, so requiring this file back from there hands it a
// half-built module and the call quietly does nothing. Node says so - "
// Accessing non-existent property 'slips' of module exports inside circular
// dependency" - and it is the kind of warning that scrolls past. It ran, it
// changed nothing, and the slip stayed lost.
//
// Invoice Created only once every Sales Order has its number (7 Oct 2026):
// on every start, any invoiced slip with an order still waiting is read
// again - slip 00048 the day this went in. Cheap, and none on most days.
try {
  let fixed = 0;
  for (const r of db.prepare("SELECT id, slip_number FROM service_slips WHERE status = 'INVOICED'").all()) {
    if (ordersAwaitingNumber(r.slip_number) > 0) { deriveSlipStatus(r.id); fixed++; }
  }
  if (fixed) console.log(`[db] ${fixed} invoiced slip(s) with an order still waiting for its number: back to SO Created`);
} catch (e) {
  console.error("[db] invoiced-slip recheck failed:", e.message);
}

// The temporary SO numbers Activity kept showing - see the function.
try {
  const r = repairTemporarySoNumbers();
  if (r.steps || r.parts || r.rounds) {
    console.log(`[db] temporary SO numbers replaced: ${r.steps} activity step(s), ${r.parts} additional part(s), ${r.rounds} earlier repair(s)`);
  }
} catch (e) {
  console.error("[db] temporary SO number repair failed:", e.message);
}

// Guarded on there being no PART_SO row yet, so it happens once. CLOSED and
// INVOICED are never recomputed: those are a person's word about something
// outside this app.
try {
  const already = db.prepare("SELECT 1 FROM service_slips WHERE status = 'PART_SO' LIMIT 1").get();
  if (!already) {
    const open = db.prepare(
      "SELECT id FROM service_slips WHERE status NOT IN ('CLOSED', 'INVOICED')"
    ).all();
    let moved = 0;
    for (const r of open) {
      const before = db.prepare("SELECT status FROM service_slips WHERE id = ?").get(r.id).status;
      deriveSlipStatus(r.id);
      const after = db.prepare("SELECT status FROM service_slips WHERE id = ?").get(r.id).status;
      if (before !== after) moved++;
    }
    if (moved) console.log(`[db] re-read the status of ${moved} open slip(s)`);
  }
} catch (e) {
  console.error("[db] slip status re-read failed:", e.message);
}

module.exports = { findItem, listItems, createOrder, getOrder, slips };

// ---- Notes kept against a part ---------------------------------------------
// Read by everyone, written by Sales, Purchaser and Admin. Lookups are exact:
// a note on the wrong variant of a part is worse than no note.
function getPartNotes(codes) {
  const list = [...new Set((codes || []).map((c) => String(c || "").trim()).filter(Boolean))];
  if (!list.length) return {};
  const marks = list.map(() => "?").join(",");
  const rows = db.prepare(
    `SELECT item_code, note, updated_by, updated_at FROM part_notes WHERE item_code IN (${marks})`
  ).all(...list);
  const out = {};
  for (const r of rows) out[r.item_code] = r;
  return out;
}

function getPartNote(itemCode) {
  const code = String(itemCode || "").trim();
  if (!code) return null;
  return db.prepare("SELECT * FROM part_notes WHERE item_code = ?").get(code) || null;
}

function setPartNote(itemCode, note, who = "") {
  const code = String(itemCode || "").trim();
  if (!code) { const e = new Error("Missing item code."); e.status = 400; throw e; }
  const text = String(note === undefined || note === null ? "" : note)
    .replace(/[\r\n\t]+/g, " ").trim().slice(0, 300);

  // An empty note removes it. Keeping a blank row would show an empty comment
  // box on the part for ever.
  if (!text) {
    db.prepare("DELETE FROM part_notes WHERE item_code = ?").run(code);
    return { ok: true, item_code: code, note: "", removed: true };
  }
  db.prepare(
    `INSERT INTO part_notes (item_code, note, updated_by, updated_at)
     VALUES (?, ?, ?, datetime('now','localtime'))
     ON CONFLICT(item_code) DO UPDATE SET
       note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at`
  ).run(code, text, String(who || "").trim());
  return getPartNote(code);
}

const partNotes = { getPartNote, getPartNotes, setPartNote };
module.exports.partNotes = partNotes;

// ---- Alternative parts (22 Oct 2026) ---------------------------------------
// See part_alternatives in db.js. Exact item codes, like notes.
function listAlternatives(itemCode) {
  return db.prepare(
    "SELECT id, item_code, alt_code, created_by, created_at FROM part_alternatives WHERE item_code = ? ORDER BY id"
  ).all(String(itemCode || "").trim());
}

// { item_code: [alt_code, ...] } for many parts at once - one query for a whole
// list of search results.
function alternativesFor(codes) {
  const list = [...new Set((codes || []).map((c) => String(c || "").trim()).filter(Boolean))];
  if (!list.length) return {};
  const rows = db.prepare(
    `SELECT item_code, alt_code FROM part_alternatives WHERE item_code IN (${list.map(() => "?").join(",")}) ORDER BY id`
  ).all(...list);
  const out = {};
  for (const r of rows) (out[r.item_code] = out[r.item_code] || []).push(r.alt_code);
  return out;
}

function addAlternative(itemCode, altCode, who = "") {
  const code = String(itemCode || "").trim();
  const alt = String(altCode || "").trim();
  if (!code || !alt) { const e = new Error("Missing item code."); e.status = 400; throw e; }
  if (code === alt) { const e = new Error("A part cannot be its own alternative."); e.status = 400; throw e; }
  db.prepare(
    "INSERT OR IGNORE INTO part_alternatives (item_code, alt_code, created_by) VALUES (?, ?, ?)"
  ).run(code, alt, String(who || "").trim());
  return listAlternatives(code);
}

function removeAlternative(id) {
  const r = db.prepare("DELETE FROM part_alternatives WHERE id = ?").run(Number(id));
  if (!r.changes) { const e = new Error("That alternative was not found."); e.status = 404; throw e; }
  return { ok: true };
}

module.exports.partAlternatives = { listAlternatives, alternativesFor, addAlternative, removeAlternative };

// ---- The common jobs, as John keeps them ------------------------------------
// The strip of buttons on every machine sheet. Seeded from common-jobs.js by
// db.js; edited here and nowhere else, from a screen only John has. See the
// note on the table in db.js for what each column is for.
//
// A job is one of two kinds, and a row is exactly one of them: a LINE (a code,
// a price, a quantity) or a COMMENT (words written into the repair note).
// common-jobs.js's check() holds the strip to the same rule, so a row this
// accepts is a row the strip will draw.
const JOB_FAMILIES = (() => {
  const MT = require(require("path").join(__dirname, "..", "..", "frontend", "machine-types.js"));
  return Object.keys(MT.BY_TYPE).concat(["Fogger"]);
})();
// The ids share a column with the fogger tube types, so a job may not take
// one of theirs - see the note above zeroIsDeliberate() in common-jobs.js.
const TUBE_TYPES = (() => {
  try {
    const FT = require(require("path").join(__dirname, "..", "..", "frontend", "fogger-tubes.js"));
    return new Set((FT.list || []).map((t) => String(t.type)));
  } catch (_) { return new Set(); }
})();

function jobRow(r) {
  const out = {
    id: r.id, title: r.title,
    families: String(r.families || "").split(",").map((s) => s.trim()).filter(Boolean),
    hidden: !!r.hidden, sort_order: r.sort_order,
    updated_by: r.updated_by || "", updated_at: r.updated_at || "",
  };
  if (String(r.comment || "").trim()) out.comment = r.comment;
  else { out.code = r.item_code; out.price = Number(r.price); out.qty = Number(r.qty); }
  return out;
}

function listCommonJobs(includeHidden = false) {
  return db.prepare(
    `SELECT * FROM common_jobs ${includeHidden ? "" : "WHERE hidden = 0"} ORDER BY sort_order, id`
  ).all().map(jobRow);
}

// An id from a title: letters and digits, upper-cased, and unique - a second
// "Rethread" becomes RETHREAD2 rather than colliding with the first.
function jobIdFor(title) {
  const base = String(title || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 24) || "JOB";
  let id = base, n = 1;
  const taken = (x) => TUBE_TYPES.has(x) || !!db.prepare("SELECT 1 FROM common_jobs WHERE id = ?").get(x);
  while (taken(id)) id = `${base}${++n}`;
  return id;
}

function saveCommonJob(input, who = "") {
  const inp = input || {};
  const title = String(inp.title || "").trim();
  if (!title) { const e = new Error("Give the job a title - it is what the button says."); e.status = 400; throw e; }
  const comment = String(inp.comment || "").trim();
  const code = String(inp.code || inp.item_code || "").trim().toUpperCase().replace(/\s+/g, " ");
  const price = Number(inp.price), qty = Number(inp.qty);
  if (!comment) {
    if (!code) { const e = new Error("Give the job an item code, or make it a comment."); e.status = 400; throw e; }
    if (!(price >= 0)) { const e = new Error("The price has to be a number, zero or more."); e.status = 400; throw e; }
    if (!(qty > 0)) { const e = new Error("The quantity has to be more than zero."); e.status = 400; throw e; }
  }
  const fams = (Array.isArray(inp.families) ? inp.families : String(inp.families || "").split(","))
    .map((s) => String(s || "").trim()).filter(Boolean);
  const unknown = fams.filter((f) => JOB_FAMILIES.indexOf(f) === -1);
  if (unknown.length) {
    const e = new Error(`Not a machine family: ${unknown.join(", ")}.`); e.status = 400; throw e;
  }

  const id = String(inp.id || "").trim();
  const existing = id ? db.prepare("SELECT * FROM common_jobs WHERE id = ?").get(id) : null;
  if (id && !existing) { const e = new Error("That job no longer exists."); e.status = 404; throw e; }
  // One button per wording. Two jobs called the same thing would be two
  // identical buttons, and the technician has no way to tell which is which.
  const clash = db.prepare(
    "SELECT id FROM common_jobs WHERE LOWER(title) = LOWER(?) AND id != ?"
  ).get(title, id || "");
  if (clash) { const e = new Error(`There is already a job called "${title}".`); e.status = 409; throw e; }

  const cols = {
    title, item_code: comment ? "" : code, price: comment ? 0 : price, qty: comment ? 1 : qty,
    comment, families: fams.join(","), updated_by: String(who || "").trim(),
  };
  if (existing) {
    db.prepare(
      `UPDATE common_jobs SET title = @title, item_code = @item_code, price = @price, qty = @qty,
              comment = @comment, families = @families, updated_by = @updated_by,
              updated_at = datetime('now','localtime')
        WHERE id = @id`
    ).run({ ...cols, id });
    return jobRow(db.prepare("SELECT * FROM common_jobs WHERE id = ?").get(id));
  }
  const newId = jobIdFor(title);
  const next = (db.prepare("SELECT MAX(sort_order) AS m FROM common_jobs").get().m || 0) + 1;
  db.prepare(
    `INSERT INTO common_jobs (id, title, item_code, price, qty, comment, families, sort_order, updated_by)
     VALUES (@id, @title, @item_code, @price, @qty, @comment, @families, @sort_order, @updated_by)`
  ).run({ ...cols, id: newId, sort_order: next });
  return jobRow(db.prepare("SELECT * FROM common_jobs WHERE id = ?").get(newId));
}

// Hidden, never deleted: lines on slips carry the id.
function setCommonJobHidden(id, hidden, who = "") {
  const r = db.prepare("SELECT * FROM common_jobs WHERE id = ?").get(String(id || ""));
  if (!r) { const e = new Error("That job no longer exists."); e.status = 404; throw e; }
  db.prepare(
    "UPDATE common_jobs SET hidden = ?, updated_by = ?, updated_at = datetime('now','localtime') WHERE id = ?"
  ).run(hidden ? 1 : 0, String(who || "").trim(), r.id);
  return jobRow(db.prepare("SELECT * FROM common_jobs WHERE id = ?").get(r.id));
}

// The strip's order is the list's order. Ids not named keep their place
// after the named ones, so a stale screen cannot lose a job.
function reorderCommonJobs(ids) {
  const wanted = (Array.isArray(ids) ? ids : []).map((x) => String(x || "").trim()).filter(Boolean);
  const all = db.prepare("SELECT id FROM common_jobs ORDER BY sort_order, id").all().map((r) => r.id);
  const order = wanted.filter((x) => all.indexOf(x) !== -1).concat(all.filter((x) => wanted.indexOf(x) === -1));
  const upd = db.prepare("UPDATE common_jobs SET sort_order = ? WHERE id = ?");
  const tx = db.transaction(() => { order.forEach((x, i) => upd.run(i + 1, x)); });
  tx();
  return listCommonJobs(true);
}

const commonJobs = {
  list: listCommonJobs, save: saveCommonJob, setHidden: setCommonJobHidden,
  reorder: reorderCommonJobs, FAMILIES: JOB_FAMILIES,
};
module.exports.commonJobs = commonJobs;

// ---- A slip at a glance, for the counter -------------------------------------
// John, 1 Oct 2026: long-press a slip in Close Service for the company, who to
// call, every machine with its status and what its repair came to, and the
// total. Every machine rather than only repaired ones (his call): a slip in
// Close Service is often part-billed, and the customer asking about "the other
// one" should find it on the same card.
//
// WHAT A MACHINE CAME TO is its own figures on the slip - parts at their
// quantities plus labour - the same total its machine sheet shows. Not the
// Sales Order's: order_lines carry no machine, so its amounts cannot be split
// back out per machine. The two only differ where parts were edited after
// billing, which the machine sheet already warns about.
//
// A CONDEMNED machine is $0, whatever was priced on it before the customer
// said no - that is how it goes on the order (see test-condemned-on-order).
//
// GST is worked out here, by the quotation's own rule and rate, so the
// summary and the quotation the customer already has cannot disagree.
function slipSummary(slipNumber) {
  const slip = getSlip(slipNumber);
  if (!slip) { const e = new Error("Service slip not found."); e.status = 404; throw e; }
  const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
  const machines = (slip.machines || []).map((m) => {
    const parts = (m.parts || []).reduce((n, p) => n + (Number(p.unit_price) || 0) * (Number(p.quantity) || 0), 0);
    const cost = m.state === "CONDEMNED" ? condemnedLabour(m) : r2(parts + (Number(m.labour_charge) || 0));
    return {
      id: m.id, machine_desc: m.machine_desc, serial_no: m.serial_no || "",
      state: m.state, disposal: m.disposal || "", reassemble: reassembled(m),
      billed: !!String(m.converted_at || "").trim(), so_number: m.so_number || "",
      cost,
      no_issue: m.no_issue, pre_repaired: m.pre_repaired,
      // What was wrong and what was changed, for the call to the customer
      // (John, 24 Dec 2026). Names and quantities only - no part prices, his
      // choice. The English is the one Sales typed for the quotation, left out
      // once the technician has changed the comment it was written for.
      remarks: String(m.remarks || "").trim(),
      comment: String(m.repair_comment || "").trim(),
      comment_en: String(m.comment_en_src || "").trim() === String(m.repair_comment || "").trim()
        ? String(m.comment_en || "").trim() : "",
      parts: (m.parts || []).map((p) => ({
        quantity: Number(p.quantity) || 0,
        description: String(p.description || "").trim() || p.item_code || "",
      })),
      labour: m.state === "CONDEMNED" ? condemnedLabour(m) : r2(Number(m.labour_charge) || 0),
      condemn_reason: m.condemn_reason || "", condemn_note: m.condemn_note || "",
      rounds: m.rounds || [],
    };
  });
  const subtotal = r2(machines.reduce((n, m) => n + m.cost, 0));
  const gst = gstOn(subtotal, GST_RATE);
  return {
    slip_number: slip.slip_number, company: slip.company, status: slip.status,
    contact_name: slip.contact_name || "", contact_number: slip.contact_number || "",
    contact2_name: slip.contact2_name || "", contact2_number: slip.contact2_number || "",
    // John, 6 Oct 2026: the booklet's number and the slip's notes too.
    physical_ss: slip.physical_ss || "", notes: slip.notes || "",
    // Its Sales Orders and the DO/CS/INV recorded against each (John, 21 Oct
    // 2026) - the same list Close Service reads, oldest first.
    orders: (slip.orders || []).filter((o) => o.so_number)
      .map((o) => ({ so_number: o.so_number, closing_ref: o.closing_ref || "" })),
    machines, subtotal, gst_rate: GST_RATE, gst, total: r2(subtotal + gst),
  };
}
module.exports.slipSummary = slipSummary;

// ---- Closed slips: every machine on them is with the customer ---------------
// John, 1 Oct 2026: a slip that reads "Collected & Closed" means the customer
// has everything on it, so its machines should say "Repaired - With
// Customer". Since 30 Sep closeSlip() records exactly that as it closes; the
// slips closed BEFORE then never had it recorded - 29 repaired machines on the
// live book, slip 00015 among them.
//
// And four more that never reached Repaired at all: billed, and their slips
// closed, while their status still read Need Repair (00009, twice) or Waiting
// to quote (00033, 00040) - billed before only a finished machine could go on
// an order. They were billed and went home, so they are set to Repaired too;
// John's call.
//
// Dated and signed with the SLIP'S OWN closing, not today and not "system":
// the slip closed is the moment the machines left, and whoever closed it is
// who handed them over. Condemned machines are left alone - closing has
// always required their disposal to be recorded, and it is.
//
// Idempotent, and run on every start: the second time there is nothing left
// to do, so it costs one query. It writes only to CLOSED slips' billed
// machines, and only where nothing is recorded yet.
function backfillClosedSlips() {
  const rows = db.prepare(
    `SELECT m.id, m.state, m.disposal, s.closed_at, s.closed_by
       FROM slip_machines m JOIN service_slips s ON s.id = m.slip_id
      WHERE s.status = 'CLOSED'
        AND TRIM(IFNULL(m.converted_at, '')) != ''
        AND m.state != 'CONDEMNED'
        AND (m.state != 'REPAIRED' OR TRIM(IFNULL(m.disposal, '')) = '')`
  ).all();
  if (!rows.length) return { repaired: 0, collected: 0 };
  const setState = db.prepare(
    "UPDATE slip_machines SET state = 'REPAIRED', decided_by = ?, decided_at = ? WHERE id = ?");
  const setCollected = db.prepare(
    "UPDATE slip_machines SET disposal = 'COLLECTED', disposal_by = ?, disposal_at = ? WHERE id = ?");
  let repaired = 0, collected = 0;
  db.transaction(() => {
    for (const r of rows) {
      const when = String(r.closed_at || "").trim() || null;
      const who = String(r.closed_by || "").trim();
      if (r.state !== "REPAIRED") { setState.run(who, when, r.id); repaired++; }
      if (!String(r.disposal || "").trim()) { setCollected.run(who, when, r.id); collected++; }
    }
  })();
  console.log(`[db] closed slips: ${repaired} machine(s) set to Repaired, ${collected} marked collected`);
  return { repaired, collected };
}
try { backfillClosedSlips(); } catch (e) { console.error("[db] closed-slip backfill failed:", e.message); }
module.exports.backfillClosedSlips = backfillClosedSlips;

// ---- Replacement parts ------------------------------------------------------
// "The book says this part; we fit that one instead." Written by anyone,
// including technicians - they are the ones who find out at the bench, and a
// replacement that waits for the office to be told is a replacement nobody
// records. Validating the code is what makes that safe: see server.js, which
// refuses anything AutoCount does not hold, so the worst a wrong entry can be
// is the wrong REAL part rather than a code that leads nowhere.

// Both identities answer here. A replacement recorded while the original was
// unknown to AutoCount is keyed to the book; the day that part is added to the
// catalogue the sheet starts asking by item code, and the row must not vanish.
function getPartReplacements(key, iplKey = "") {
  const a = String(key || "").trim();
  const b = String(iplKey || "").trim();
  if (!a && !b) return [];
  const keys = [...new Set([a, b].filter(Boolean))];
  const marks = keys.map(() => "?").join(",");
  return db.prepare(
    `SELECT id, part_key, ipl_key, item_code, description, created_by, created_at
       FROM part_replacements
      WHERE part_key IN (${marks}) OR (ipl_key <> '' AND ipl_key IN (${marks}))
      ORDER BY created_at, id`
  ).all(...keys, ...keys);
}

// Which of these parts have a replacement - one question for a whole figure.
// Returns a count per key rather than the rows: the list only needs to know
// whether to draw the marker, and forty parts' worth of rows to decide forty
// booleans is a lot of answer for the question asked.
function countPartReplacements(keys) {
  const list = [...new Set((keys || []).map((k) => String(k || "").trim()).filter(Boolean))];
  if (!list.length) return {};
  const out = {};
  // Chunked because SQLite has a bound-variable ceiling (999 by default) and
  // each key is asked twice below. A figure never comes close, but a caller
  // asking about a whole book would, and failing then would be baffling.
  const CHUNK = 400;
  for (let i = 0; i < list.length; i += CHUNK) {
    const part = list.slice(i, i + CHUNK);
    const marks = part.map(() => "?").join(",");
    const rows = db.prepare(
      `SELECT part_key, ipl_key, COUNT(*) AS n
         FROM part_replacements
        WHERE part_key IN (${marks}) OR (ipl_key <> '' AND ipl_key IN (${marks}))
        GROUP BY part_key, ipl_key`
    ).all(...part, ...part);
    const want = new Set(part);
    for (const r of rows) {
      // Deduped: a replacement recorded while the original was unknown to
      // AutoCount has the SAME value in both columns, and counting it under
      // each would tell the list two replacements where there is one.
      for (const k of new Set([r.part_key, r.ipl_key])) {
        if (k && want.has(k)) out[k] = (out[k] || 0) + r.n;
      }
    }
  }
  return out;
}

function addPartReplacement({ part_key, ipl_key = "", item_code, description = "", who = "" }) {
  const key = String(part_key || "").trim();
  const code = String(item_code || "").trim();
  if (!key) { const e = new Error("Missing the part being replaced."); e.status = 400; throw e; }
  if (!code) { const e = new Error("Missing the replacement part."); e.status = 400; throw e; }
  if (key === code) {
    const e = new Error("A part cannot replace itself.");
    e.status = 400;
    throw e;
  }
  try {
    db.prepare(
      `INSERT INTO part_replacements (part_key, ipl_key, item_code, description, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, datetime('now','localtime'))`
    ).run(key, String(ipl_key || "").trim(), code,
          String(description || "").trim().slice(0, 200), String(who || "").trim());
  } catch (err) {
    // Already recorded. Saying so plainly beats an error that reads like a
    // failure, because the wanted state is the state we are already in.
    if (String(err.message || "").includes("UNIQUE")) {
      const e = new Error("That replacement is already recorded for this part.");
      e.status = 409;
      throw e;
    }
    throw err;
  }
  return getPartReplacements(key, ipl_key);
}

function deletePartReplacement(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) {
    const e = new Error("Missing which replacement to remove."); e.status = 400; throw e;
  }
  const row = db.prepare("SELECT * FROM part_replacements WHERE id = ?").get(n);
  if (!row) { const e = new Error("That replacement is no longer there."); e.status = 404; throw e; }
  db.prepare("DELETE FROM part_replacements WHERE id = ?").run(n);
  return { ok: true, removed: row };
}

// { item_code: [{ item_code, description }, ...] } - the replacements recorded
// in the parts books against these AutoCount items, for Find Part's "If out of
// stock, use" (John, 27 Oct 2026). Only by part_key: Find Part knows a part by
// its item code, and a replacement is keyed to the item code whenever the
// book's part resolved to one. One recorded against a part AutoCount does not
// hold is keyed to the book, and Find Part could never have shown that part.
function replacementsFor(codes) {
  const list = [...new Set((codes || []).map((c) => String(c || "").trim()).filter(Boolean))];
  if (!list.length) return {};
  const out = {};
  const CHUNK = 900;          // under SQLite's bound-variable ceiling
  for (let i = 0; i < list.length; i += CHUNK) {
    const part = list.slice(i, i + CHUNK);
    const rows = db.prepare(
      `SELECT part_key, item_code, description FROM part_replacements
        WHERE part_key IN (${part.map(() => "?").join(",")}) ORDER BY created_at, id`
    ).all(...part);
    for (const r of rows) {
      (out[r.part_key] = out[r.part_key] || []).push({ item_code: r.item_code, description: r.description || "" });
    }
  }
  return out;
}

const partReplacements = {
  getPartReplacements, countPartReplacements, addPartReplacement, deletePartReplacement, replacementsFor,
};
module.exports.partReplacements = partReplacements;

// ---- Part reorder requests ("Order more" / "Bulk Order" -> Orders list) -----
// Every request belongs to a batch: a bulk order is several parts submitted
// together and reviewed as ONE order, and a part ordered on its own is simply a
// batch of one. The purchaser's list groups by it, and "ordered" is marked per
// batch - which is how she works: one request, one Purchase Order.
function nextBatchId() {
  // Readable and unique: the highest id the table has seen, plus one. Two
  // people submitting at the same instant still differ, because the id is read
  // inside the same transaction that inserts the rows.
  const row = db.prepare("SELECT IFNULL(MAX(id), 0) + 1 AS n FROM part_requests").get();
  return "B" + row.n;
}

// Everything still waiting to be ordered for a part, oldest first.
//
// PENDING is exactly what is still on Iris's Orders list: it becomes ORDERED
// the moment she raises the purchase order, so this is "asked for and not yet
// bought" and nothing else.
//
// Matched with the spaces taken out and the case ignored, because the same
// part is written "SZEN 848C006700" and "SZEN848C006700" by different people
// and a request nobody can find is a part ordered twice.
function pendingRequestsFor(code) {
  const norm = String(code || "").replace(/\s+/g, "").toUpperCase();
  if (!norm) return [];
  return db.prepare(
    `SELECT * FROM part_requests
      WHERE status = 'PENDING'
        AND REPLACE(UPPER(item_code), ' ', '') = ?
      ORDER BY id`
  ).all(norm);
}

// The open request a part clashes with, if any. Shared by the single and bulk
// paths so the guard cannot drift between them - and now with the panel that
// warns about it BEFORE anybody types a quantity, so the warning and the
// refusal can never disagree about what counts as an open request.
function openRequestFor(code) {
  return pendingRequestsFor(code)[0];
}

// A5-A8 and MISC codes stand for something not in the catalogue, so on an
// order the typed description is the ONLY thing that says what to buy. An
// order reading "MISC - INDENT UNIT_PARTS x 2" tells the purchaser nothing.
//
// "Real" means: present, and not still the placeholder it came with - if it
// starts with MISC or is just the code back again, nobody has said anything.
function isPlaceholderLine(itemCode, flag) {
  // The flag comes from the client, which saw the CATALOGUE description before
  // staff replaced it - the only moment that fact is visible. The code test
  // stands on its own so an old app, or a direct API call, is still judged.
  return !!flag || isFreeTextPart(itemCode, "");
}

function describedEnough(itemCode, description, flag) {
  const text = String(description || "").trim();
  if (!isPlaceholderLine(itemCode, flag)) return true;  // ordinary part: catalogue name is fine
  if (!text) return false;
  const norm = (v) => String(v || "").trim().toUpperCase();
  if (norm(text) === norm(itemCode)) return false;
  return !norm(text).startsWith("MISC");
}

function describeError(itemCode) {
  const e = new Error(
    `${itemCode} is a placeholder code, so it needs a description saying what to order.`
  );
  e.status = 400;
  return e;
}

function clashMessage(existing) {
  const who = existing.requester || "someone";
  const when = String(existing.created_at || "").split(" ")[0];
  return `${existing.qty_requested} requested by ${who}${when ? " on " + when : ""}`;
}

// "How much was on the shelf when this was asked for", or nothing at all.
//
// Number(null) is 0, not NaN, so the obvious Number.isFinite check quietly
// turned "AutoCount has never heard of this" into "we have none left" - a real
// difference to a purchaser deciding whether to order today. Anything that is
// not actually a number stays null, and the app shows it as an em dash.
function stockSnap(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function createPartRequest({ item_code, description = "", qty_requested, requester = "", remarks = "", stock_at_request = null, free_text = false } = {}) {
  const code = String(item_code || "").trim();
  const qty = Number(qty_requested);
  if (!code) { const e = new Error("Part code is required."); e.status = 400; throw e; }
  if (!Number.isFinite(qty) || qty < 1) { const e = new Error("Order quantity must be at least 1."); e.status = 400; throw e; }

  const placeholder = isPlaceholderLine(code, free_text);
  if (!describedEnough(code, description, free_text)) throw describeError(code);

  // Failsafe: one open request per part, so the purchaser never orders the same
  // part twice because two people noticed the same empty shelf.
  //
  // NOT for the placeholder codes. Every indent part shares one code, so two
  // open requests against it are two DIFFERENT things to buy - refusing the
  // second would be refusing a real order because an unrelated one exists.
  if (!placeholder) {
    const existing = openRequestFor(code);
    if (existing) {
      const e = new Error(`This part already has an open request: ${clashMessage(existing)}.`);
      e.status = 409; throw e;
    }
  }

  const snap = stockSnap(stock_at_request);
  const info = db.prepare(
    `INSERT INTO part_requests (item_code, description, qty_requested, requester, remarks, batch_id, stock_at_request, free_text)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(code, String(description || ""), Math.floor(qty), String(requester || "").trim(),
        String(remarks || "").trim().slice(0, 500), nextBatchId(), snap, placeholder ? 1 : 0);
  return db.prepare("SELECT * FROM part_requests WHERE id = ?").get(info.lastInsertRowid);
}

// A whole order at once. All-or-nothing: if anything is wrong - a bad quantity,
// a part already requested, the same part twice in the cart - NOTHING is saved
// and every problem is reported together, so the person fixes the cart once
// rather than resubmitting to discover the next complaint.
function createPartRequestBatch({ items, requester = "", batch_remarks = "" } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) { const e = new Error("The order is empty."); e.status = 400; throw e; }
  if (list.length > 50) { const e = new Error("An order can hold at most 50 parts."); e.status = 400; throw e; }

  const problems = [];
  const seen = new Set();
  const cleaned = list.map((it, i) => {
    const code = String((it || {}).item_code || "").trim();
    const qty = Number((it || {}).qty_requested);
    const label = code || `line ${i + 1}`;
    if (!code) problems.push(`Line ${i + 1} has no part code.`);
    if (!Number.isFinite(qty) || qty < 1) problems.push(`${label}: quantity must be at least 1.`);
    const placeholder = code && isPlaceholderLine(code, (it || {}).free_text);
    if (code && !describedEnough(code, (it || {}).description, (it || {}).free_text)) {
      problems.push(`${label} is a placeholder code - type what to order.`);
    }
    // Both duplicate checks are skipped for placeholder codes: several indent
    // parts legitimately share one code, and they are told apart by their
    // descriptions, not by it.
    const norm = code.replace(/\s+/g, "").toUpperCase();
    if (norm && !placeholder && seen.has(norm)) problems.push(`${label} is in the order twice - combine the quantities.`);
    if (norm && !placeholder) seen.add(norm);
    if (code && !placeholder) {
      const existing = openRequestFor(code);
      if (existing) problems.push(`${label} already has an open request: ${clashMessage(existing)}.`);
    }
    const snap = stockSnap((it || {}).stock_at_request);
    return {
      code,
      qty: Math.floor(qty),
      description: String((it || {}).description || ""),
      remarks: String((it || {}).remarks || "").trim().slice(0, 500),
      snap: Number.isFinite(snap) ? snap : null,
      placeholder: !!placeholder,
    };
  });
  if (problems.length) {
    const e = new Error(problems.join("\n"));
    e.status = problems.some((t) => t.includes("open request")) ? 409 : 400;
    throw e;
  }

  const orderRemarks = String(batch_remarks || "").trim().slice(0, 500);
  const insert = db.prepare(
    `INSERT INTO part_requests (item_code, description, qty_requested, requester, remarks, batch_remarks, batch_id, stock_at_request, free_text)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const tx = db.transaction(() => {
    const batch = nextBatchId();
    for (const c of cleaned) {
      insert.run(c.code, c.description, c.qty, String(requester || "").trim(), c.remarks, orderRemarks, batch, c.snap, c.placeholder ? 1 : 0);
    }
    return batch;
  });
  const batch = tx();
  return db.prepare("SELECT * FROM part_requests WHERE batch_id = ? ORDER BY id").all(batch);
}

// Edit a pending order. Once marked Ordered it is the record of what was
// transferred to a Purchase Order, so editing is refused - undo does not
// exist for a document someone else has already keyed from.
function updatePartRequestBatch(batchId, { lines = [], batch_remarks } = {}) {
  const rows = db.prepare("SELECT * FROM part_requests WHERE batch_id = ?").all(String(batchId || ""));
  if (!rows.length) { const e = new Error("Order not found."); e.status = 404; throw e; }
  if (rows.some((r) => r.status !== "PENDING")) {
    const e = new Error("This order has already been marked Ordered and can no longer be edited.");
    e.status = 409; throw e;
  }

  const byId = new Map(rows.map((r) => [r.id, r]));
  const edits = Array.isArray(lines) ? lines : [];
  const removals = [];
  const changes = [];
  for (const l of edits) {
    const row = byId.get(Number((l || {}).id));
    if (!row) { const e = new Error("A line in the edit does not belong to this order."); e.status = 400; throw e; }
    if (l.remove) { removals.push(row.id); continue; }
    const qty = Number(l.qty_requested);
    if (!Number.isFinite(qty) || qty < 1) {
      const e = new Error(`${row.item_code}: quantity must be at least 1.`); e.status = 400; throw e;
    }
    // Only a placeholder line's description may be changed: an ordinary part's
    // name belongs to AutoCount, and rewriting it here would put a description
    // on the Purchase Order that matches nothing in the catalogue.
    const placeholder = isPlaceholderLine(row.item_code, row.free_text);
    let description = row.description;
    if (l.description !== undefined && placeholder) {
      description = String(l.description).trim().slice(0, 200);
      if (!describedEnough(row.item_code, description, row.free_text)) throw describeError(row.item_code);
    }
    changes.push({
      id: row.id, qty: Math.floor(qty),
      remarks: String(l.remarks || "").trim().slice(0, 500),
      description,
    });
  }
  if (removals.length >= rows.length) {
    const e = new Error("An order cannot lose every part - remove the whole request instead of its last line.");
    e.status = 400; throw e;
  }

  const upd = db.prepare("UPDATE part_requests SET qty_requested = ?, remarks = ?, description = ? WHERE id = ?");
  const del = db.prepare("DELETE FROM part_requests WHERE id = ?");
  const updOrder = db.prepare("UPDATE part_requests SET batch_remarks = ? WHERE batch_id = ?");
  const tx = db.transaction(() => {
    for (const c of changes) upd.run(c.qty, c.remarks, c.description, c.id);
    for (const id of removals) del.run(id);
    if (batch_remarks !== undefined) {
      updOrder.run(String(batch_remarks || "").trim().slice(0, 500), String(batchId));
    }
  });
  tx();
  return db.prepare("SELECT * FROM part_requests WHERE batch_id = ? ORDER BY id").all(String(batchId));
}

// Delete a whole order, whatever its status. The purchaser asked for this for
// the cases a status cannot express: a duplicate, a part ordered by mistake, a
// request that was cancelled by phone. Unlike editing - which is refused once
// Ordered, because that row is the record of a Purchase Order - deleting is
// deliberate destruction, so the frontend confirms and the caller is named in
// the log. The nightly backup is the way back if one goes wrong.
function deletePartRequestBatch(batchId, who = "") {
  const rows = db.prepare("SELECT * FROM part_requests WHERE batch_id = ?").all(String(batchId || ""));
  if (!rows.length) { const e = new Error("Order not found."); e.status = 404; throw e; }
  db.prepare("DELETE FROM part_requests WHERE batch_id = ?").run(String(batchId));
  const parts = rows.map((r) => `${r.qty_requested} x ${r.item_code}`).join(", ");
  console.log(`[orders] ${who || "?"} deleted ${rows[0].status} order ${batchId}: ${parts}`);
  return { ok: true, removed: rows.length };
}

// Everything a batch holds becomes ORDERED together - the purchaser transfers
// the whole request to one Purchase Order, so its parts move as one.
function markPartRequestBatchOrdered(batchId) {
  const rows = db.prepare("SELECT * FROM part_requests WHERE batch_id = ?").all(String(batchId || ""));
  if (!rows.length) { const e = new Error("Order not found."); e.status = 404; throw e; }
  db.prepare(
    `UPDATE part_requests
        SET status = 'ORDERED', ordered_at = datetime('now','localtime')
      WHERE batch_id = ? AND status = 'PENDING'`
  ).run(String(batchId));
  return { ok: true };
}

// CHANGING YOUR OWN REQUEST from Order more (John, 3 Nov 2026). The popup
// already said "10 waiting to be ordered - Carmen"; now Carmen can change the
// quantity or remark, or cancel it, from there - while it is still Need to
// Order, and only if it is hers. Anyone else's stays read-only in the popup;
// sales, Iris and admin edit those on the Orders screen as before.
//
// One LINE, not the whole order: a request made in Bulk Order shares its
// order with other parts, and changing the spark plug must not touch them.
// Cancelling the last line of an order removes the order with it.
function ownPendingRequest(id, requester) {
  const row = db.prepare("SELECT * FROM part_requests WHERE id = ?").get(Number(id));
  if (!row) { const e = new Error("That request is no longer there."); e.status = 404; throw e; }
  if (row.status !== "PENDING") {
    const e = new Error("This request has already been marked Ordered and can no longer be changed.");
    e.status = 409; throw e;
  }
  const who = String(requester || "").trim();
  if (!who || who !== String(row.requester || "").trim()) {
    const e = new Error(`Only ${row.requester || "the person who asked"} can change this request.`);
    e.status = 403; throw e;
  }
  return row;
}

function updateOwnPartRequest(id, requester, { qty_requested, remarks = "" } = {}) {
  const row = ownPendingRequest(id, requester);
  const qty = Number(qty_requested);
  if (!Number.isFinite(qty) || qty < 1) { const e = new Error("Order quantity must be at least 1."); e.status = 400; throw e; }
  db.prepare("UPDATE part_requests SET qty_requested = ?, remarks = ? WHERE id = ?")
    .run(Math.floor(qty), String(remarks || "").trim().slice(0, 500), row.id);
  console.log(`[orders] ${row.requester} changed request ${row.id} (${row.item_code}): ${row.qty_requested} -> ${Math.floor(qty)}`);
  return db.prepare("SELECT * FROM part_requests WHERE id = ?").get(row.id);
}

function cancelOwnPartRequest(id, requester) {
  const row = ownPendingRequest(id, requester);
  db.prepare("DELETE FROM part_requests WHERE id = ?").run(row.id);
  console.log(`[orders] ${row.requester} cancelled request ${row.id}: ${row.qty_requested} x ${row.item_code}`);
  return { ok: true };
}

function listPartRequests(status = "PENDING") {
  const s = String(status || "PENDING").toUpperCase();
  if (s === "ALL") {
    return db.prepare("SELECT * FROM part_requests ORDER BY id DESC").all();
  }
  return db.prepare("SELECT * FROM part_requests WHERE status = ? ORDER BY id DESC").all(s);
}

function markPartRequestOrdered(id) {
  const row = db.prepare("SELECT * FROM part_requests WHERE id = ?").get(id);
  if (!row) { const e = new Error("Request not found."); e.status = 404; throw e; }
  db.prepare("UPDATE part_requests SET status = 'ORDERED', ordered_at = datetime('now','localtime') WHERE id = ?").run(id);
  return { ok: true };
}

// THE SUPPLIER OF EACH ORDER LINE, for the Orders filter. John, 1 Oct 2026:
// Iris orders supplier by supplier. The brand AutoCount holds on the item is
// the grouping (his call) - SHUQ, SHCN and UHUQ all read HUSQVARNA there, and
// the M-coded parts carry theirs too, which no prefix could tell. Looked up
// once per row and kept, so the list stays a local read after the first time.
//
// lookup(codes) -> Map(code -> brand). A row whose code is not found, or a
// free-text line, is stored as '' and shows under "Other".
async function fillPartRequestBrands(rows, lookup) {
  const need = rows.filter((r) => r.brand === null || r.brand === undefined);
  if (!need.length) return rows;
  const codes = [...new Set(need.filter((r) => !r.free_text).map((r) => String(r.item_code || "").trim()).filter(Boolean))];
  let found = new Map();
  try {
    found = codes.length ? await lookup(codes) : new Map();
  } catch (e) {
    // AutoCount unreachable: show them as Other this time and ask again next
    // time, rather than storing a "none" that was never true.
    console.error("[part-requests] brand lookup failed:", e.message);
    for (const r of need) r.brand = "";
    return rows;
  }
  const set = db.prepare("UPDATE part_requests SET brand = ? WHERE id = ?");
  for (const r of need) {
    r.brand = String(found.get(String(r.item_code || "").trim()) || "").trim();
    set.run(r.brand, r.id);
  }
  return rows;
}

// The same question of the local items table, for when items are not read
// from AutoCount (tests, and the demo set-up).
function localItemBrands(codes) {
  const get = db.prepare("SELECT brand FROM items WHERE item_code = ?");
  const out = new Map();
  for (const c of codes) { const r = get.get(c); if (r && r.brand) out.set(c, r.brand); }
  return out;
}

const partRequests = { createPartRequest, createPartRequestBatch, listPartRequests, markPartRequestOrdered, markPartRequestBatchOrdered, updatePartRequestBatch, deletePartRequestBatch, updateOwnPartRequest, cancelOwnPartRequest, pendingRequestsFor, fillPartRequestBrands, localItemBrands };
module.exports.partRequests = partRequests;

// Fast count of pending reorder requests (for the Purchaser notification).
function countPendingPartRequests() {
  const row = db.prepare("SELECT COUNT(*) AS n FROM part_requests WHERE status = 'PENDING'").get();
  return row ? Number(row.n) : 0;
}
module.exports.partRequests.countPendingPartRequests = countPendingPartRequests;

