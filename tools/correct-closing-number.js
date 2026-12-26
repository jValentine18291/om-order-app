// CORRECT A NUMBER THAT WAS TYPED WRONGLY WHEN A SLIP WAS CLOSED.
//
//   cd /d C:\om-order-app
//   node tools\correct-closing-number.js 00388 QT-00378 QT-00388
//   node tools\correct-closing-number.js 00388 QT-00378 QT-00388 --apply
//
// RUN THIS ON THE SERVER. Without --apply it only looks and reports.
//
// Slip 00388, 26 Dec 2026: closed with QT-00378 typed where QT-00388 was
// meant. A closed slip takes no more changes in the app, so this puts the
// number right on the slip and on the Sales Order it was typed against.
//
// Both numbers have to be given: it changes only what holds the wrong one, so
// a mistyped slip number, or a second run, changes nothing. The slip stays
// closed, and who closed it and when are left as they are. AutoCount is not
// touched.
const path = require("path");

const [slipNo, wrong, right] = process.argv.slice(2)
  .filter((a) => !a.startsWith("--")).map((s) => String(s || "").trim().toUpperCase());
const apply = process.argv.includes("--apply");
if (!slipNo || !wrong || !right) {
  console.log("\n  Usage: node tools\\correct-closing-number.js <slip> <wrong number> <right number> [--apply]\n");
  process.exit(2);
}

try { require(path.resolve(__dirname, "..", "backend", "serviceEnv.js")).load(); }
catch (e) { console.log("  (could not read the service settings: " + e.message + ")"); }

const db = require(path.resolve(__dirname, "..", "backend", "db.js"));
const say = (s = "") => console.log("  " + s);
function stop(why) { say(""); say("NOT CHANGED: " + why); say(""); process.exit(1); }
const same = (v) => String(v || "").trim().toUpperCase() === wrong;

console.log("");
const slip = db.prepare("SELECT * FROM service_slips WHERE slip_number = ?").get(slipNo);
if (!slip) stop(`there is no service slip ${slipNo}.`);
const orders = db.prepare("SELECT * FROM orders WHERE notes = ? ORDER BY id").all(`S/S: ${slipNo}`);

say(`Slip ${slip.slip_number}   ${slip.company}   ${slip.status}`);
say(`  number on the slip:   ${slip.closing_ref || "(none)"}`);
for (const o of orders) say(`  number on ${o.so_number}: ${o.closing_ref || "(none)"}`);

if (slip.status !== "CLOSED") stop("this slip is not closed - correct the number in the app.");
const hits = orders.filter((o) => same(o.closing_ref));
if (!hits.length && !same(slip.closing_ref)) stop(`${wrong} is not on slip ${slipNo}.`);

say("");
if (!apply) {
  say(`This would change ${wrong} to ${right}. Run it again with --apply to do it.`);
  say("Nothing has been changed.");
  console.log("");
  process.exit(0);
}

db.transaction(() => {
  if (same(slip.closing_ref)) db.prepare("UPDATE service_slips SET closing_ref = ? WHERE id = ?").run(right, slip.id);
  for (const o of hits) db.prepare("UPDATE orders SET closing_ref = ? WHERE id = ?").run(right, o.id);
})();
const now = db.prepare("SELECT closing_ref FROM service_slips WHERE id = ?").get(slip.id);
say(`DONE: slip ${slipNo} now shows ${now.closing_ref}${hits.length ? ` (${hits.map((o) => o.so_number).join(", ")})` : ""}.`);
console.log("");
