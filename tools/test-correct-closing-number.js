// CORRECTING A NUMBER TYPED WRONGLY WHEN A SLIP WAS CLOSED.
// Run against a throwaway database, never the real one:
//
//   node tools/test-correct-closing-number.js C:/temp/scratch.db
//
// Slip 00388, 26 Dec 2026. Checked: looking changes nothing; --apply changes
// the slip and its order and leaves status, who and when alone; another slip
// holding the same number is untouched; a second run, a wrong old number, an
// open slip and an unknown slip are all refused.
const path = require("path");
const { spawnSync } = require("child_process");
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
const db = require(path.resolve(__dirname, "..", "backend", "db.js"));

let failures = 0;
function check(what, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (expected ${JSON.stringify(want)})`}`);
}
const run = (...args) => spawnSync(process.execPath,
  [path.join(__dirname, "correct-closing-number.js"), ...args],
  { env: { ...process.env, OM_DB_PATH: target }, encoding: "utf8" });

const at = "2026-12-26 10:34:23";
function seed(no, so, ref, status) {
  db.prepare(`INSERT INTO service_slips (slip_number, company, status, closing_ref, closed_by, closed_at, invoiced_by, invoiced_at)
              VALUES (?, 'Closing Test Pte Ltd', ?, ?, 'C', ?, 'C', ?)`).run(no, status, ref, at, at);
  db.prepare("INSERT INTO orders (so_number, notes, closing_ref, invoiced_by, invoiced_at) VALUES (?, ?, ?, 'C', ?)")
    .run(so, `S/S: ${no}`, ref, at);
}
const slip = (no) => db.prepare("SELECT status, closing_ref, closed_by, closed_at, invoiced_by, invoiced_at FROM service_slips WHERE slip_number = ?").get(no);
const order = (so) => db.prepare("SELECT closing_ref, invoiced_by, invoiced_at FROM orders WHERE so_number = ?").get(so);
const row = (ref, status = "CLOSED") => ({ status, closing_ref: ref, closed_by: "C", closed_at: at, invoiced_by: "C", invoiced_at: at });

seed("90388", "SO-T-1", "QT-00378", "CLOSED");
seed("90389", "SO-T-2", "QT-00378", "CLOSED");
seed("90390", "SO-T-3", "QT-00378", "INVOICED");

let r = run("90388", "QT-00378", "QT-00388");
check("looking exits cleanly", r.status, 0);
check("looking says nothing changed", /Nothing has been changed/.test(r.stdout), true);
check("looking changes nothing", slip("90388"), row("QT-00378"));

r = run("90388", "QT-00999", "QT-00388", "--apply");
check("a wrong old number is refused", [r.status, slip("90388").closing_ref], [1, "QT-00378"]);

r = run("90388", "qt-00378", "qt-00388", "--apply");
check("applying exits cleanly", r.status, 0);
check("the slip has the right number, the rest as it was", slip("90388"), row("QT-00388"));
check("so has its order", order("SO-T-1"), { closing_ref: "QT-00388", invoiced_by: "C", invoiced_at: at });
check("another slip with the same number is untouched", [slip("90389").closing_ref, order("SO-T-2").closing_ref], ["QT-00378", "QT-00378"]);

r = run("90388", "QT-00378", "QT-00388", "--apply");
check("a second run is refused", [r.status, slip("90388").closing_ref], [1, "QT-00388"]);
r = run("90390", "QT-00378", "QT-00388", "--apply");
check("an open slip is refused", [r.status, slip("90390").closing_ref], [1, "QT-00378"]);
check("an unknown slip is refused", run("99999", "QT-00378", "QT-00388", "--apply").status, 1);
check("missing numbers are refused", run("90388", "QT-00378").status, 2);

console.log(failures ? `\n${failures} FAILED` : "\nAll passed");
process.exit(failures ? 1 : 0);
