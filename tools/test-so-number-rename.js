// ONE ORDER, ONE NUMBER - in the Activity as well (John, 22 Dec 2026).
//
//   node tools/test-so-number-rename.js C:/temp/scratch.db
//
// Slip 00362 showed SO-2026-00463, which is no Sales Order in AutoCount. The
// order itself was fine, SO-2612-082: the app gives an order a temporary
// number, then takes AutoCount's. The machine's "SO Created" step kept the
// temporary one, and Activity, finding no step with the real number, drew a
// second. All 244 steps on the live server were like that.
const path = require("path");
const target = process.argv[2];
const live = path.resolve(__dirname, "..", "backend", "om_orders.db");
if (!target) { console.error("Give a scratch database path, e.g. node " + path.basename(__filename) + " C:/temp/scratch.db"); process.exit(2); }
if (path.resolve(target) === live) { console.error("Refusing to run against the live database: " + live); process.exit(2); }
process.env.OM_DB_PATH = target;
const { slips } = require(path.resolve(__dirname, "..", "backend", "data", "sqliteRepo.js"));
const db = require(path.resolve(__dirname, "..", "backend", "db.js"));

let failures = 0;
function check(what, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (expected ${JSON.stringify(want)})`}`);
}
const sig = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
const steps = (no) => slips.getSlip(no).machines.flatMap((m) => m.history.filter((h) => h.field === "so").map((h) => h.to_value));
// The line in app.js that draws a second step when none has the real number.
const drawsSecond = (no) => slips.getSlip(no).machines
  .some((m) => m.so_number && !m.history.some((h) => h.field === "so" && h.to_value === m.so_number));

function billed(desc) {
  const s = slips.createSlip({ company: "ELITE PEST TEST", signature: sig, machines: [{ desc }] });
  slips.setMachineLabour(s.machines[0].id, 40);
  slips.setMachineState(s.slip_number, s.machines[0].id, "REPAIRED", "XL");
  const o = slips.createSlipOrder(s.slip_number, [s.machines[0].id], { who: "XL" });
  return { no: s.slip_number, machine: s.machines[0].id, temp: o.so_number };
}
const sent = (from, to) => { slips.setOrderAutocountDocNo(from, to); return slips.renameOrder(from, to); };

console.log("-- an order that reaches AutoCount --");
const a = billed("K10SP");
check("it starts on a temporary number", /^SO-20\d\d-\d{5}$/.test(a.temp), true);
sent(a.temp, "SO-2612-082");
check("Activity has AutoCount's number, once", steps(a.no), ["SO-2612-082"]);
check("so no second step is drawn", drawsSecond(a.no), false);
check("who and what it was billed as are kept",
  slips.getSlip(a.no).machines[0].history.filter((h) => h.field === "so").map((h) => [h.who, h.from_value]), [["XL", "REPAIRED"]]);

console.log("\n-- additional parts and an earlier repair go with it --");
const b = billed("W80P");
db.prepare("INSERT INTO machine_rounds (machine_id, slip_id, round, so_number) SELECT id, slip_id, 1, ? FROM slip_machines WHERE id = ?").run(b.temp, b.machine);
db.prepare("INSERT INTO machine_parts (machine_id, item_code, description, quantity, so_number) VALUES (?, 'X', 'X', 1, ?)").run(b.machine, b.temp);
sent(b.temp, "SO-2612-083");
check("both", [db.prepare("SELECT so_number AS n FROM machine_rounds WHERE machine_id = ?").get(b.machine).n,
  db.prepare("SELECT so_number AS n FROM machine_parts WHERE machine_id = ? AND item_code = 'X'").get(b.machine).n], ["SO-2612-083", "SO-2612-083"]);

console.log("\n-- the ones left behind before the fix --");
const set = db.prepare("UPDATE machine_status_history SET to_value = ? WHERE field = 'so' AND machine_id = ?");
const partSet = db.prepare("UPDATE machine_parts SET so_number = ? WHERE machine_id = ? AND item_code = 'X'");
const waiting = billed("NOT SENT");
const stranger = billed("OTHER SLIP");
sent(stranger.temp, "SO-2612-084");
set.run(a.temp, a.machine); set.run(b.temp, b.machine); partSet.run(b.temp, b.machine);
set.run(a.temp, stranger.machine);              // a number belonging to another slip's order
check("as it was: the 00362 fault", [steps(a.no), drawsSecond(a.no)], [[a.temp], true]);
check("two steps and one part repaired", slips.repairTemporarySoNumbers(), { steps: 2, parts: 1, rounds: 0 });
check("each with its own order's number", [steps(a.no), steps(b.no)], [["SO-2612-082"], ["SO-2612-083"]]);
check("an order not in AutoCount yet keeps its temporary number", steps(waiting.no), [waiting.temp]);
check("a number that is not this slip's is never guessed at", steps(stranger.no), [a.temp]);
check("a second start changes nothing", slips.repairTemporarySoNumbers(), { steps: 0, parts: 0, rounds: 0 });

console.log("\n-- what Activity draws (app.js itself) --");
const fs = require("fs");
const src = fs.readFileSync(path.resolve(__dirname, "..", "frontend", "app.js"), "utf8").replace(/\r\n/g, "\n");
const cut = (a, b) => src.slice(src.indexOf(a), src.indexOf("\n}\n", src.indexOf(b)) + 2);
const draw = new Function("escapeHtml", "formatDate", "CONDEMN_REASON_LABEL",
  cut("const MACHINE_STATE = {", "function machinePill(") + "\n" + cut("function vsStepLabel(", "function vsActivityHtml(") +
  "\nreturn vsActivityHtml;")((x) => String(x), (t) => String(t).slice(0, 10), {});
const drawn = (no) => draw(slips.getSlip(no).machines[0]);
const count = (html, re) => (html.match(re) || []).length;
check("sent: AutoCount's number once, one step, no temporary number",
  [count(drawn(a.no), /SO-2612-082/g), count(drawn(a.no), /SO Created/g), /SO-20\d\d-\d{5}/.test(drawn(a.no))], [1, 1, false]);
check("not sent: says so, once, without the temporary number",
  [count(drawn(waiting.no), /Not in AutoCount yet/g), count(drawn(waiting.no), /SO Created/g), /SO-20\d\d-\d{5}/.test(drawn(waiting.no))], [1, 1, false]);

console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
