// SENT FOR QUOTATION, ALREADY REPAIRED. Run against a throwaway database:
//
//   node tools/test-pre-repaired.js C:/temp/scratch.db
//
// John, 10 Dec 2026: some customers only want to know the price, and the
// technician has judged it cheap enough to repair already. "Save - send for
// quotation" now asks "Is this machine already repaired?".
// - Yes: it is quoted as usual, tagged Repaired. The customer's yes takes it
//   straight to Repaired - not In Progress - and no technician is told; Sales
//   create the Sales Order.
// - No: as before. The yes puts it In Progress and tells the technician.
// - Declined (condemned): the technician is told to remove the parts.
// Push is faked, so this checks who WOULD be told, and what.
const path = require("path");
const http = require("http");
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
process.env.PORT = String(19000 + Math.floor(Math.random() * 1000));

// ---- Push, faked: every message is written down instead of sent ------------
const sent = [];
const pushPath = path.resolve(__dirname, "..", "backend", "push.js");
require.cache[pushPath] = { id: pushPath, filename: pushPath, loaded: true, exports: {
  publicKey: "", init: () => {}, subscribe: () => {}, unsubscribe: () => {}, countFor: () => 0, testOne: async () => {},
  notify: async (_db, roles, p) => { sent.push({ to: "roles:" + roles.join(","), ...p }); },
  notifyTechs: async (_db, techs, p) => { sent.push({ to: "techs:" + techs.join(","), ...p }); },
  notifyUsers: async (_db, ids, p) => { sent.push({ to: "users:" + ids.join(","), ...p }); },
} };

const data = require(path.resolve(__dirname, "..", "backend", "data", "dataSource.js"));

let failures = 0;
function check(what, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (expected ${JSON.stringify(want)})`}`);
}
function call(method, url, body) {
  return new Promise((ok, no) => {
    const payload = body ? JSON.stringify(body) : "";
    const req = http.request({ host: "127.0.0.1", port: process.env.PORT, path: url, method,
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } }, (res) => {
      let s = ""; res.on("data", (d) => s += d);
      res.on("end", () => { try { ok({ status: res.statusCode, body: JSON.parse(s) }); } catch (e) { ok({ status: res.statusCode, body: s }); } });
    });
    req.on("error", no);
    req.end(payload);
  });
}
const settle = () => new Promise((r) => setTimeout(r, 150));
const sig = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";
const machine = (slip, id) => slip.machines.find((m) => m.id === id);

async function slipWithWork(company, extra = {}) {
  const s = await data.slips.createSlip({ company, contact_name: "A", contact_number: "1", signature: sig,
    machines: [{ desc: "353 Chainsaw - 1/1" }], ...extra });
  const id = s.machines[0].id;
  await data.slips.addPartToMachine(id, { item_code: "P1", description: "Chain", unit_price: 25, quantity: 1, technician: "WJ" });
  return { no: s.slip_number, id };
}
const answer = (no, id, state, role = "sales", who = "CA") =>
  call("PATCH", `/api/slips/${no}/machines/${id}/state`, { state, who, role });

(async () => {
  require(path.resolve(__dirname, "..", "backend", "server.js"));
  await new Promise((r) => setTimeout(r, 800));

  console.log("-- Yes, already repaired --");
  const a = await slipWithWork("YES CO");
  let r = await call("POST", `/api/machines/${a.id}/save`, { outcome: "quote", who: "WJ", pre_repaired: true });
  check("sent for quoting, tagged already repaired",
    [r.body.state, machine(r.body.slip, a.id).pre_repaired], ["AWAITING_QUOTE", 1]);
  await data.slips.setMachineState(a.no, a.id, "QUOTED", "CA");
  check("still tagged once quoted", machine(await data.slips.getSlip(a.no), a.id).pre_repaired, 1);
  await settle(); sent.length = 0;
  r = await answer(a.no, a.id, "TO_REPAIR");
  const ma = machine(r.body, a.id);
  check("the customer's yes finishes it: Repaired, not In Progress", ma.state, "REPAIRED");
  check("with the approval recorded, and the tag done with",
    [!!String(ma.quote_approved_at || "").trim(), ma.pre_repaired], [true, 0]);
  await settle();
  check("and nobody in the workshop is told", sent.filter((x) => x.to.startsWith("techs:")).length, 0);
  const so = await data.slips.createSlipOrder(a.no, [a.id], "CA");
  check("Sales can create the Sales Order", [!!so.so_number, (await data.orders.getOrder(so.so_number)).total_amount], [true, 25]);

  console.log("\n-- Yes, and a technician rang the customer --");
  const b = await slipWithWork("TECH RANG");
  await call("POST", `/api/machines/${b.id}/save`, { outcome: "quote", who: "WJ", pre_repaired: true });
  await settle(); sent.length = 0;
  r = await answer(b.no, b.id, "TO_REPAIR", "tech", "WJ");
  await settle();
  check("Repaired", machine(r.body, b.id).state, "REPAIRED");
  check("Sales are told it is ready for the Sales Order",
    sent.map((x) => [x.to, /already repaired, ready for the Sales Order/.test(x.body)]),
    [["roles:sales,purchaser,admin", true]]);

  console.log("\n-- No --");
  const c = await slipWithWork("NO CO");
  r = await call("POST", `/api/machines/${c.id}/save`, { outcome: "quote", who: "WJ", pre_repaired: false });
  check("sent for quoting, not tagged", machine(r.body.slip, c.id).pre_repaired, 0);
  await settle(); sent.length = 0;
  r = await answer(c.no, c.id, "TO_REPAIR");
  await settle();
  check("the yes puts it In Progress, as before", machine(r.body, c.id).state, "TO_REPAIR");
  check("and the technician is told to go ahead",
    sent.map((x) => [x.to, /go ahead with the repair/.test(x.body)]), [["techs:WJ", true]]);
  check("naming the technician, not the salesperson (John, 10 Dec 2026)",
    sent.map((x) => [x.title, x.body]),
    [["Repair: 353 Chainsaw - 1/1 · 文建", `${c.no} · NO CO · the customer says go ahead with the repair`]]);

  console.log("\n-- Yes, but nothing recorded --");
  const e = await data.slips.createSlip({ company: "EMPTY", contact_name: "A", contact_number: "1", signature: sig,
    machines: [{ desc: "M - 1/1" }] });
  r = await call("POST", `/api/machines/${e.machines[0].id}/save`, { outcome: "quote", who: "WJ", pre_repaired: true });
  check("nothing to price, so not tagged", machine(r.body.slip, e.machines[0].id).pre_repaired, 0);

  console.log("\n-- Yes, then the customer declines --");
  const d = await slipWithWork("DECLINED");
  await call("POST", `/api/machines/${d.id}/save`, { outcome: "quote", who: "WJ", pre_repaired: true });
  await settle(); sent.length = 0;
  r = await call("PATCH", `/api/slips/${d.no}/machines/${d.id}/state`,
    { state: "CONDEMNED", who: "CA", role: "sales", reason: "TOO_EXPENSIVE" });
  await settle();
  check("condemned, the tag done with", [machine(r.body, d.id).state, machine(r.body, d.id).pre_repaired], ["CONDEMNED", 0]);
  check("the technician is told to remove the parts",
    sent.map((x) => [x.to, /remove the parts before it goes back/.test(x.body)]), [["techs:WJ", true]]);

  console.log("\n-- the slip-wide buttons follow the same rule --");
  const f = await data.slips.createSlip({ company: "BULK", contact_name: "A", contact_number: "1", signature: sig,
    machines: [{ desc: "M1 - 1/2" }, { desc: "M2 - 2/2" }] });
  const [f1, f2] = f.machines.map((m) => m.id);
  await data.slips.setMachineLabour(f1, 30);
  await data.slips.setMachineLabour(f2, 30);
  await data.slips.saveMachineWork(f1, "quote", "WJ", { preRepaired: true });
  await data.slips.saveMachineWork(f2, "quote", "WJ", { preRepaired: false });
  r = await data.slips.setAllMachineStates(f.slip_number, "TO_REPAIR", "CA");
  check("already repaired -> Repaired, the other -> In Progress",
    [machine(r, f1).state, machine(r, f2).state, machine(r, f1).pre_repaired], ["REPAIRED", "TO_REPAIR", 0]);

  console.log("\n-- a quote-first slip --");
  const g = await slipWithWork("QUOTE FIRST", { quote_first: true });
  await data.slips.saveMachineWork(g.id, "quote", "WJ", { preRepaired: true });
  r = await data.slips.setMachineState(g.no, g.id, "TO_REPAIR", "CA");
  check("the yes is the answer the gate waits for: Repaired, and billable",
    machine(r, g.id).state, "REPAIRED");
  const so2 = await data.slips.createSlipOrder(g.no, [g.id], "CA");
  check("on a Sales Order", !!so2.so_number, true);

  console.log(failures ? `\n${failures} FAILED\n` : "\nall passed\n");
  process.exit(failures ? 1 : 0);
})();
