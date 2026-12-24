// A SLIP AT A GLANCE - the long-press card in Close Service.
// Run against a throwaway database, never the real one:
//
//   node tools/test-slip-summary.js C:/temp/scratch.db
//
// John, 1 Oct 2026: company, who to call, every machine with its status and
// what its repair came to before GST, then Subtotal, GST 9% and Total, and
// whether each machine is with the customer or still here.
//
// Checked: a machine's figure is its parts at their quantities plus labour; a
// condemned machine is $0 whatever was priced on it; GST is the quotation's
// rule (9% of the rounded subtotal, rounded); collected shows as COLLECTED;
// a slip that does not exist is a 404, not a crash.
const path = require("path");
const target = process.argv[2];
const live = path.resolve(__dirname, "..", "backend", "om_orders.db");
if (!target) {
  console.error("Give a scratch database path, e.g. node " + path.basename(__filename) + " C:/temp/scratch.db");
  process.exit(2);
}
if (path.resolve(target) === live) {
  console.error("Refusing to run against the live database: " + live);
  process.exit(2);
}
process.env.OM_DB_PATH = target;
const data = require(path.resolve(__dirname, "..", "backend", "data", "dataSource.js"));

let failures = 0;
function check(what, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (expected ${JSON.stringify(want)})`}`);
}
const sig = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";

(async () => {
  const s = await data.slips.createSlip({
    company: "Summary Test Pte Ltd", contact_name: "Mr Tan", contact_number: "91234567",
    contact2_name: "Ms Lim", contact2_number: "98765432", signature: sig,
    machines: [
      { desc: "EBZ5100", serial: "S1" },
      { desc: "MS180", serial: "" },
      { desc: "HBZ260EZ", serial: "S3" },
    ],
  });
  const [a, b, c] = s.machines.map((m) => m.id);

  // A: two plugs at 4.35 and 25.50 labour = 34.20, repaired, billed, collected.
  await data.slips.addPartToMachine(a, { item_code: "WS7F", description: "Spark plug", unit_price: 4.35, quantity: 2, technician: "WJ" });
  await data.slips.setMachineLabour(a, 25.5);
  await data.slips.setMachineState(s.slip_number, a, "REPAIRED", "WJ");
  // B: priced, then condemned - $0.
  await data.slips.addPartToMachine(b, { item_code: "CARB", description: "Carburettor", unit_price: 88, quantity: 1, technician: "WJ" });
  await data.slips.setMachineState(s.slip_number, b, "CONDEMNED", "JT");
  // C: in progress, one part, no labour.
  await data.slips.addPartToMachine(c, { item_code: "FLT", description: "Air filter", unit_price: 7.1, quantity: 1, technician: "WJ" });
  await data.slips.setMachineState(s.slip_number, c, "TO_REPAIR", "JT");

  await data.slips.createSlipOrder(s.slip_number, [a, b], "KS");
  await data.slips.setMachineDisposal(s.slip_number, a, "COLLECTED", "CY");

  const sum = data.slips.slipSummary(s.slip_number);
  check("company", sum.company, "Summary Test Pte Ltd");
  check("both contacts", [sum.contact_name, sum.contact_number, sum.contact2_name, sum.contact2_number],
    ["Mr Tan", "91234567", "Ms Lim", "98765432"]);
  check("every machine, in slip order", sum.machines.map((m) => m.machine_desc), ["EBZ5100", "MS180", "HBZ260EZ"]);
  check("parts x quantity + labour", sum.machines[0].cost, 34.2);
  check("condemned is $0", sum.machines[1].cost, 0);
  check("in progress counts its parts so far", sum.machines[2].cost, 7.1);
  check("states", sum.machines.map((m) => m.state), ["REPAIRED", "CONDEMNED", "TO_REPAIR"]);
  check("collected or still here", sum.machines.map((m) => m.disposal), ["COLLECTED", "", ""]);
  check("subtotal", sum.subtotal, 41.3);
  check("GST 9% of the subtotal, rounded", sum.gst, 3.72);
  check("total", sum.total, 45.02);
  check("rate", sum.gst_rate, 0.09);
  // The Sales Order, slip-wide and per machine (John, 21 Oct 2026).
  const so = sum.machines[0].so_number;
  check("its Sales Order, with no DO yet", sum.orders, [{ so_number: so, closing_ref: "" }]);
  check("and on each machine on it", sum.machines.map((m) => m.so_number), [so, so, ""]);
  await data.slips.setSlipInvoiced(s.slip_number, "DO-2610-0198", "KS");
  check("its DO once recorded", data.slips.slipSummary(s.slip_number).orders, [{ so_number: so, closing_ref: "DO-2610-0198" }]);

  // GST in whole cents, as AutoCount has it, and the same everywhere it shows
  // (John, 24 Dec 2026). 9% of 52.50 is 4.725: AutoCount charges 4.73.
  const Q = require("../frontend/quote-calc.js");
  check("the slip total w/ GST on screen is the summary's", Q.withGst(sum.subtotal), sum.total);
  check("a machine w/ GST", [135.5, 80, 52.5, 79.5, 26.5, 0].map(Q.withGst), [147.7, 87.2, 57.23, 86.66, 28.89, 0]);
  const t = await data.slips.createSlip({ company: "Cent Test", contact_name: "A", contact_number: "91234567", signature: sig, machines: [{ desc: "MS180", serial: "" }] });
  {
    const m = data.slips.getSlip(t.slip_number).machines[0].id;
    await data.slips.setMachineLabour(m, 52.5);
    check("the summary's GST does not lose AutoCount's cent", data.slips.slipSummary(t.slip_number).total, 57.23);
  }
  const app = require("fs").readFileSync(require("path").join(__dirname, "..", "frontend", "app.js"), "utf8");
  check("both totals on every screen that shows a machine's cost",
    [/class="vs-m-amt">.*gstLine\(mAmount\)/, /Machine total \(w\/ GST\)/, /class="sum-m-cost">.*gstLine\(m\.cost\)/, /mm-total-gst"\)\.innerHTML = gstLine\(mt\)/,
     /os-machine-total-gst"\)\.innerHTML = gstLine/, /gstLine\(slipAmount\)/].map((r) => r.test(app)), [true, true, true, true, true, true]);

  // What was wrong and what was changed, for the call to the customer (John,
  // 24 Dec 2026): the customer's words, the technician's, the parts by name and
  // quantity with no price on any of them, and the labour.
  const u = await data.slips.createSlip({
    company: "Repair Details Test", contact_name: "A", contact_number: "91234567", signature: sig,
    machines: [{ desc: "BK3410", serial: "", remarks: "Cannot start" }, { desc: "K10-SP", serial: "" },
               { desc: "MS180", serial: "" }, { desc: "EBZ5100", serial: "" }],
  });
  const [r1, r2, r3, r4] = u.machines.map((m) => m.id);
  await data.slips.addPartToMachine(r1, { item_code: "PULLEY", description: "Starter pulley", unit_price: 12, quantity: 2, technician: "WJ" });
  await data.slips.addPartToMachine(r1, { item_code: "TUBE", description: "Tube S310", unit_price: 100, quantity: 0.08, technician: "WJ" });
  await data.slips.setMachineLabour(r1, 55);
  await data.slips.setMachineComment(r1, "Nylon 不要太长");
  data.slips.issueQuotation(u.slip_number, { english: { [r1]: "Keep the nylon line short" } });
  await data.slips.setMachineState(u.slip_number, r1, "REPAIRED", "WJ");
  await data.slips.addPartToMachine(r3, { item_code: "CARB", description: "Carburettor", unit_price: 88, quantity: 1, technician: "WJ" });
  await data.slips.setMachineLabour(r3, 40);
  await data.slips.setMachineState(u.slip_number, r3, "CONDEMNED", "JT", { reason: "TOO_EXPENSIVE", note: "buying new" });
  await data.slips.setMachineLabour(r4, 30);
  await data.slips.setMachineState(u.slip_number, r4, "REPAIRED", "WJ");
  await data.slips.createSlipOrder(u.slip_number, [r4], "KS");
  await data.slips.reopenMachine(u.slip_number, r4, { note: "Leaking fuel", who: "KS" });
  {
    const [m1, m2, m3, m4] = data.slips.slipSummary(u.slip_number).machines;
    check("what the customer reported, blank when nobody wrote it", [m1.remarks, m2.remarks], ["Cannot start", ""]);
    check("the technician's own words, and Sales' English", [m1.comment, m1.comment_en], ["Nylon 不要太长", "Keep the nylon line short"]);
    check("parts by name and quantity, no price sent", m1.parts,
      [{ quantity: 2, description: "Starter pulley" }, { quantity: 0.08, description: "Tube S310" }]);
    check("labour", [m1.labour, m2.labour], [55, 0]);
    check("condemned: why, and no labour charged", [m3.condemn_reason, m3.condemn_note, m3.labour, m3.parts.length], ["TOO_EXPENSIVE", "buying new", 0, 1]);
    check("reopened: why", m4.rounds.map((r) => r.reopen_note), ["Leaking fuel"]);
    await data.slips.setMachineComment(r1, "Nylon ok");
    check("English for an older comment is not shown", data.slips.slipSummary(u.slip_number).machines[0].comment_en, "");
  }
  // Only a finished repair may say its parts were changed.
  check("parts heading by state", /m\.state === "REPAIRED" \|\| isPreRepaired\(m\) \? "Parts changed"\s+: m\.state === "CONDEMNED" \? "Parts quoted, not changed" : "Parts listed so far"/.test(app), true);

  let status = 0;
  try { data.slips.slipSummary("99999"); } catch (e) { status = e.status; }
  check("unknown slip is a 404", status, 404);

  console.log(failures ? `\n${failures} FAILED` : "\nAll passed.");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
