// OPEN SERVICE'S FOUR CHIPS (John, 10 Dec 2026).
// Run against a throwaway database, never the real one:
//
//   node tools/test-open-service-filter.js C:/temp/scratch.db
//
// Open Service filters its list by Waiting on quote, Waiting on customer, In
// Progress and Not started - View Slips' labels. Those are worked out in the
// app from each machine's state and, for a machine nobody has decided on,
// whether any work is written on it. Checked: the list Open Service reads
// carries that (has_work), and the app's label rules give each slip the right
// chips, a slip with two machines at two stages under both.
const path = require("path");
const fs = require("fs");
const vm = require("vm");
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

// The app's own label rules, lifted out of app.js and run here.
const app = fs.readFileSync(path.resolve(__dirname, "..", "frontend", "app.js"), "utf8");
const grab = (start, end) => {
  const i = app.indexOf(start);
  const j = app.indexOf(end, i);
  if (i < 0 || j < 0) throw new Error("app.js changed shape: " + start);
  return app.slice(i, j);
};
const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(grab("const SLIP_LABELS = [", "// Which labels a slip earns") +
  grab("function slipLabels(s) {", "function slipLabelPill(") +
  "this.slipLabels = slipLabels;", ctx);
const keys = ["quote", "cust", "work", "new"];
const chips = (s) => ctx.slipLabels(s).filter((k) => keys.includes(k));

const sig = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
(async () => {
  const s = await data.slips.createSlip({
    company: "FOUR CHIPS", contact_name: "A", contact_number: "1", signature: sig,
    machines: [{ desc: "A" }, { desc: "B" }],
  });
  const [a, b] = s.machines.map((m) => m.id);
  const row = async () => (await data.slips.listSlips("working")).find((x) => x.slip_number === s.slip_number);

  let r = await row();
  check("the list carries has_work", r.machines.map((m) => m.has_work), [0, 0]);
  check("nothing done: Not started", chips(r), ["new"]);

  await data.slips.addPartToMachine(a, { item_code: "P1", description: "Plug", unit_price: 4, quantity: 1, technician: "WJ" });
  r = await row();
  check("a part on one machine: In Progress and Not started", chips(r), ["work", "new"]);

  await data.slips.setMachineState(s.slip_number, a, "AWAITING_QUOTE", "WJ");
  r = await row();
  check("sent for quoting: Waiting on quote", chips(r), ["quote", "new"]);

  await data.slips.setMachineState(s.slip_number, a, "QUOTED", "CA");
  await data.slips.setMachineLabour(b, 30);
  r = await row();
  check("quoted, and labour on the other: Waiting on customer and In Progress", chips(r), ["cust", "work"]);

  await data.slips.setMachineState(s.slip_number, a, "TO_REPAIR", "CA");
  r = await row();
  check("the customer said yes: In Progress", chips(r), ["work"]);

  // The screen: four chips after All, from the label table.
  check("Open Service's chips are those four",
    /const OS_FILTER_KEYS = \["quote", "cust", "work", "new"\];/.test(app), true);
  check("the cards show the labels", /\$\{slipLabelPill\(s, "vs-status"\)\}/.test(app), true);

  console.log(failures ? `\n${failures} FAILED` : "\nAll passed.");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
