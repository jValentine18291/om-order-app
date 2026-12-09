// SAVE - NO PROBLEM. Run against a throwaway database:
//
//   node tools/test-no-issue.js C:/temp/scratch.db
//
// John, 9 Dec 2026: a fourth save button on a machine, "Save - No Problem".
// The machine was checked and nothing was wrong: it is finished at $0, and the
// customer signs in the app when they collect it, before the slip can close.
// - With other machines on a Sales Order, it goes on that order as usual at
//   $0 with "*No issue found (FOC)".
// - When nothing on the slip is billed, there is no Sales Order: the slip
//   goes to Close Service tagged FOC and is closed there without an invoice.
// - Only at $0, and allowed on a "quote first" slip.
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
async function refused(what, fn, like) {
  try { await fn(); check(what, "allowed", "refused"); }
  catch (e) { check(what, like.test(e.message) ? "refused" : e.message, "refused"); }
}
const sig = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
const slipWith = (company, machines, extra = {}) => data.slips.createSlip({
  company, contact_name: "A", contact_number: "1", signature: sig,
  machines: machines.map((desc) => ({ desc })), ...extra });
const notes = async (so) => (await data.orders.getOrder(so)).lines
  .map((l) => l.description).filter((d) => /^\*/.test(d || ""));
const inCloseList = async (n) => (await data.slips.listSlips("repaired")).some((s) => s.slip_number === n);

(async () => {
  console.log("-- the only machine on the slip --");
  const s = await slipWith("ALONE", ["353 Chainsaw - 1/1"]);
  const [a] = s.machines.map((m) => m.id);
  let r = await data.slips.saveMachineWork(a, "no_issue", "WJ");
  const ma = r.slip.machines.find((m) => m.id === a);
  check("finished: Repaired, free of charge, no problem found",
    [r.state, ma.foc, ma.no_issue], ["REPAIRED", 1, 1]);
  check("the slip goes to Close Service", await inCloseList(s.slip_number), true);
  const listed = (await data.slips.listSlips("repaired")).find((x) => x.slip_number === s.slip_number);
  check("and the list knows it is FOC", listed.machines.map((m) => [m.foc, m.no_issue]), [[1, 1]]);
  await refused("it cannot close before the customer signs",
    () => data.slips.closeSlip(s.slip_number, "", "CA", { noInvoice: true }), /not signed for yet: 353 Chainsaw/);
  r = await data.slips.setCollectionSignature(s.slip_number, { image: sig, who: "CA" });
  check("the signature is recorded, without its picture",
    [!!r.collection_signature, r.collection_signature.signed_by, r.machines[0].no_issue_signed], [true, "CA", true]);
  check("the picture can be read back", (await data.slips.getCollectionSignature(s.slip_number)).image, sig);
  r = await data.slips.closeSlip(s.slip_number, "", "CA", { noInvoice: true });
  check("then it closes without an invoice, the machine collected",
    [r.status, Number(r.closed_no_invoice), r.machines[0].disposal], ["CLOSED", 1, "COLLECTED"]);

  console.log("\n-- with another machine that is billed --");
  const t = await slipWith("MIXED", ["525BX - 1/2", "HBZ260 - 2/2"]);
  const [b, c] = t.machines.map((m) => m.id);
  await data.slips.saveMachineWork(b, "no_issue", "WJ");
  await data.slips.setMachineLabour(c, 40);
  await data.slips.saveMachineWork(c, "repaired", "WJ");
  const so = await data.slips.createSlipOrder(t.slip_number, [b, c], "CA");
  const lines = (await data.orders.getOrder(so.so_number)).lines;
  check("on the order with its usual details", lines.some((l) => /525BX.*S\/S: 0*\d+ - 1\/2/.test(l.description || "")), true);
  check("saying so", (await notes(so.so_number)).includes("*No issue found (FOC)"), true);
  check("and not the other FOC wording", (await notes(so.so_number)).includes("*No servicing (FOC)"), false);
  check("the order is only the other machine's charge", (await data.orders.getOrder(so.so_number)).total_amount, 40);
  await data.slips.setSlipInvoiced(t.slip_number, "DO-1", "CA");
  await refused("closing still waits for the customer's signature",
    () => data.slips.closeSlip(t.slip_number, "DO-1", "CA"), /not signed for yet: 525BX/);
  await data.slips.setCollectionSignature(t.slip_number, { image: sig, who: "CA" });
  r = await data.slips.closeSlip(t.slip_number, "DO-1", "CA");
  check("signed, it closes the ordinary way", r.status, "CLOSED");

  console.log("\n-- only at $0 --");
  const u = await slipWith("PAID", ["M1 - 1/1", "M2 - 2/2"]);
  const [d, e] = u.machines.map((m) => m.id);
  await data.slips.setMachineLabour(d, 20);
  await refused("not with labour on it", () => data.slips.saveMachineWork(d, "no_issue", "WJ"), /parts or labour/);
  await data.slips.addPartToMachine(e, { item_code: "X1", description: "Spark plug", unit_price: 0, quantity: 1, technician: "WJ" });
  await refused("not with a part on it, even an unpriced one",
    () => data.slips.saveMachineWork(e, "no_issue", "WJ"), /parts or labour/);

  console.log("\n-- a repair note is kept --");
  const v = await slipWith("NOTE", ["M3 - 1/1"]);
  const [f] = v.machines.map((m) => m.id);
  await data.slips.setMachineComment(f, "Tested, runs fine");
  r = await data.slips.saveMachineWork(f, "no_issue", "WJ");
  check("allowed, with the note", [r.state, r.slip.machines[0].repair_comment], ["REPAIRED", "Tested, runs fine"]);

  console.log("\n-- quote first --");
  const w = await slipWith("QUOTE", ["M4 - 1/1", "M5 - 2/2"], { quote_first: true });
  const [g, h] = w.machines.map((m) => m.id);
  r = await data.slips.saveMachineWork(g, "no_issue", "WJ");
  check("allowed on a quote-first slip: nothing to quote", r.state, "REPAIRED");
  await data.slips.saveMachineWork(h, "quote", "WJ");
  await refused("but not on a machine Sales are pricing",
    () => data.slips.saveMachineWork(h, "no_issue", "WJ"), /out for quoting/);

  console.log("\n-- changed afterwards --");
  const x = await slipWith("AFTER", ["M6 - 1/1"]);
  const [k] = x.machines.map((m) => m.id);
  await data.slips.saveMachineWork(k, "no_issue", "WJ");
  await data.slips.setMachineState(x.slip_number, k, "TO_REPAIR", "KS");
  await data.slips.setMachineLabour(k, 15);
  r = await data.slips.saveMachineWork(k, "repaired", "WJ");
  const mk = r.slip.machines[0];
  check("repaired for real after all: no longer FOC or no-problem", [mk.foc, mk.no_issue], [0, 0]);
  try { r = await data.slips.closeSlip(x.slip_number, "", "CA", { noInvoice: true }); }
  catch (err) { r = { error: err.message }; }
  check("and no signature is asked for", /not signed for yet/.test(r.error || ""), false);

  console.log("\n-- a signature only covers what it was given for --");
  const y = await slipWith("LATER", ["M7 - 1/2", "M8 - 2/2"]);
  const [m7, m8] = y.machines.map((m) => m.id);
  await data.slips.saveMachineWork(m7, "no_issue", "WJ");
  await data.slips.setCollectionSignature(y.slip_number, { image: sig, who: "CA" });
  await data.slips.saveMachineWork(m8, "no_issue", "WJ");
  await refused("a machine marked after they signed still needs one",
    () => data.slips.closeSlip(y.slip_number, "", "CA", { noInvoice: true }), /not signed for yet: M8/);
  await refused("nothing to sign for on a slip without one",
    () => data.slips.setCollectionSignature(u.slip_number, { image: sig, who: "CA" }), /nothing to sign for/);

  console.log(failures ? `\n${failures} FAILED\n` : "\nall passed\n");
  process.exit(failures ? 1 : 0);
})();
