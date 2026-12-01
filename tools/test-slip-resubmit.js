// ONE FORM, ONE SLIP.
// Run against a throwaway database, never the real one:
//
//   node tools/test-slip-resubmit.js C:/temp/scratch.db
//
// John, 1 Dec 2026: slips 00387, 00388 and 00389 were one customer's two
// chainsaws, registered three times over five minutes by tapping Register on
// a form that stayed filled in after it had worked. The phone now sends an id
// for the form; the same form sent again returns the slip it already made.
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
const form = (extra) => ({
  company: "PRINCE'S LANDSCAPE (1988) PTE LTD", contact_name: "A", contact_number: "1",
  signature: sig, physical_ss: "37331",
  machines: [{ desc: "353 Chainsaw", serial: "" }, { desc: "353 Chainsaw", serial: "" }],
  ...extra,
});
const count = async () => (await data.slips.listSlips("all")).length;

(async () => {
  console.log("-- the same form, Register tapped three times --");
  const before = await count();
  const a = await data.slips.createSlip(form({ submit_id: "form-00387-aaaa" }));
  const b = await data.slips.createSlip(form({ submit_id: "form-00387-aaaa" }));
  const c = await data.slips.createSlip(form({ submit_id: "form-00387-aaaa" }));
  check("one slip, not three", (await count()) - before, 1);
  check("every Register is told the same number", [b.slip_number, c.slip_number], [a.slip_number, a.slip_number]);
  check("the first is new, the others say they are repeats", [!!a.repeat, !!b.repeat, !!c.repeat], [false, true, true]);
  check("and a repeat is the whole slip", b.machines.length, 2);

  console.log("\n-- a retry that had picked its number from the unused list --");
  // The number is taken - by this form's own first Register. The retry must
  // get its slip back, not "that number is taken".
  // A real gap behind the counter, made the way the numbering test makes one.
  const spare = await data.slips.createSlip(form({}));
  const gap = spare.slip_number;
  require(path.resolve(__dirname, "..", "backend", "db.js"))
    .prepare("DELETE FROM service_slips WHERE slip_number = ?").run(gap);
  const p1 = await data.slips.createSlip(form({ submit_id: "form-picked-bbbb", slip_number: gap }));
  let err = "";
  let p2 = null;
  try { p2 = await data.slips.createSlip(form({ submit_id: "form-picked-bbbb", slip_number: gap })); }
  catch (e) { err = e.message; }
  check("the picked number was used", p1.slip_number, gap);
  check("the retry gets it back, not an error", [p2 && p2.slip_number, err], [gap, ""]);

  console.log("\n-- a different form is a different slip --");
  const n1 = await count();
  const d = await data.slips.createSlip(form({ submit_id: "form-another-cccc" }));
  check("a new id makes a new slip", [(await count()) - n1, d.slip_number !== a.slip_number], [1, true]);

  console.log("\n-- a phone on an older copy of the app sends no id --");
  const n2 = await count();
  await data.slips.createSlip(form({}));
  await data.slips.createSlip(form({}));
  check("it behaves as it always did", (await count()) - n2, 2);

  console.log("\n-- an id that is not one is ignored, not trusted --");
  const n3 = await count();
  await data.slips.createSlip(form({ submit_id: "x" }));
  await data.slips.createSlip(form({ submit_id: "x" }));
  await data.slips.createSlip(form({ submit_id: "'; DROP TABLE service_slips;--" }));
  check("too short or odd characters: treated as no id", (await count()) - n3, 3);

  console.log("\n-- a refused form leaves nothing behind to match --");
  let refused = "";
  try { await data.slips.createSlip(form({ submit_id: "form-unsigned-dddd", signature: "" })); }
  catch (e) { refused = e.message; }
  const fixed = await data.slips.createSlip(form({ submit_id: "form-unsigned-dddd" }));
  check("refused the first time", /signature/i.test(refused), true);
  check("and registers properly once it is put right", !!fixed.repeat, false);

  console.log(failures ? `\n${failures} FAILED\n` : "\nall passed\n");
  process.exit(failures ? 1 : 0);
})();
