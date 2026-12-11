// PUT BACK TOGETHER - a condemned machine the customer takes back (John, 11 Dec 2026).
// Run against a throwaway database, never the real one:
//
//   node tools/test-reassemble.js C:/temp/scratch.db
//
// Ticked in the Condemn window, or switched on the machine later until it is
// on a Sales Order. It puts $20 labour on the machine's service line, with
// "*Reassembled for collection" under the condemned note, and the slip has to
// be billed: no closing without an invoice, no collecting before the SO. The
// technicians who worked on it are told, by name. Also (same day): a machine
// condemned after quoting names its technician even when it has no parts.
const path = require("path");
const fs = require("fs");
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
const { translate } = require(path.resolve(__dirname, "..", "backend", "notify-i18n.js"));

let failures = 0;
function check(what, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (expected ${JSON.stringify(want)})`}`);
}
async function refused(what, fn, re) {
  try { await fn(); check(what, "allowed", "refused"); }
  catch (e) { check(what, re.test(e.message) ? "refused" : e.message, "refused"); }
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

async function slipWithPart(company, tech = "WJ") {
  const s = await data.slips.createSlip({ company, contact_name: "A", contact_number: "1", signature: sig,
    machines: [{ desc: "435 Chainsaw - 1/1" }] });
  const id = s.machines[0].id;
  if (tech) await data.slips.addPartToMachine(id, { item_code: "P1", description: "Chain", unit_price: 25, quantity: 1, technician: tech });
  return { no: s.slip_number, id };
}
const state = (no, id, st, extra = {}, role = "sales", who = "CA") =>
  call("PATCH", `/api/slips/${no}/machines/${id}/state`, { state: st, who, role, ...extra });
const putBack = (no, id, on, role = "sales", who = "CA") =>
  call("PATCH", `/api/slips/${no}/machines/${id}/reassemble`, { on, who, role });

(async () => {
  require(path.resolve(__dirname, "..", "backend", "server.js"));
  await new Promise((r) => setTimeout(r, 800));

  console.log("-- ticked in the Condemn window, after a quote --");
  const a = await slipWithPart("TAKE BACK CO");
  await data.slips.setMachineState(a.no, a.id, "AWAITING_QUOTE", "WJ");
  await data.slips.setMachineState(a.no, a.id, "QUOTED", "CA");
  await settle(); sent.length = 0;
  let r = await state(a.no, a.id, "CONDEMNED", { reason: "TOO_EXPENSIVE", reassemble: true });
  await settle();
  check("condemned, to be put back together", [machine(r.body, a.id).state, machine(r.body, a.id).reassemble], ["CONDEMNED", 1]);
  check("the technician is told, by name, to put it back together",
    sent.filter((x) => x.to.startsWith("techs:")).map((x) => [x.to, x.title, x.body]),
    [["techs:WJ", "Condemn: 435 Chainsaw - 1/1 · 文建", `${a.no} · TAKE BACK CO · the customer says no - put it back together for collection`]]);
  check("in Chinese", translate(sent.find((x) => x.to === "techs:WJ").body, "zh"),
    `${a.no} · TAKE BACK CO · 客户不要维修 - 请装回去，客户要取回`);
  check("the slip waits to be billed", (await data.slips.getSlip(a.no)).status, "REPAIRED");
  await refused("it cannot close without an invoice",
    () => data.slips.closeSlip(a.no, "", "CA", { noInvoice: true }), /put back together for \$20/);
  await refused("nor be taken back with no order",
    () => data.slips.closeTakenBack(a.no, "CA"), /put back together for \$20/);
  await refused("nor be collected before its Sales Order",
    () => data.slips.setMachineDisposal(a.no, a.id, "COLLECTED", "CA"), /Sales Order first/);
  await refused("nor be scrapped while it is being put back together",
    () => data.slips.setMachineDisposal(a.no, a.id, "DISPOSED", "CA"), /Untick that first/);

  const so = await data.slips.createSlipOrder(a.no, [a.id], "CA");
  const order = await data.orders.getOrder(so.so_number);
  const lines = (order.lines || []).map((l) => [l.item_code || "", l.description, Number(l.unit_price) || 0]);
  check("on the Sales Order: $20 labour on the service line", [lines[0][0].startsWith("A"), lines[0][2]], [true, 20]);
  check("the condemned note, then what the $20 is for",
    lines.filter((l) => /^\*/.test(l[1])).map((l) => l[1]),
    ["*Condemned - too expensive to repair", "*Reassembled for collection"]);
  check("and the order is $20", Number(order.total_amount), 20);
  await refused("once on the order, the charge stays",
    () => data.slips.setMachineReassemble(a.no, a.id, false, "CA"), /already on a Sales Order/);
  await data.slips.setCondemnSignature(a.no, a.id, { image: sig, who: "CA" });
  await data.slips.setSlipInvoiced(a.no, "DO-1", "CA");
  const closed = await data.slips.closeSlip(a.no, "DO-1", "CA");
  check("it closes the usual way, collected", [closed.status, machine(closed, a.id).disposal], ["CLOSED", "COLLECTED"]);

  console.log("\n-- condemned without it: as before --");
  const b = await slipWithPart("NO TAKE BACK");
  await data.slips.setMachineState(b.no, b.id, "CONDEMNED", "CA");
  const sob = await data.slips.createSlipOrder(b.no, [b.id], "CA");
  check("$0 on the order", Number((await data.orders.getOrder(sob.so_number)).total_amount), 0);

  console.log("\n-- switched on later, on the machine --");
  const c = await slipWithPart("LATER CO", "XL");
  await data.slips.setMachineState(c.no, c.id, "CONDEMNED", "CA");
  check("condemned and nothing else is IN PROGRESS (to settle)", (await data.slips.getSlip(c.no)).status, "IN_PROGRESS");
  await settle(); sent.length = 0;
  r = await putBack(c.no, c.id, true);
  await settle();
  check("on", [r.status, machine(r.body, c.id).reassemble], [200, 1]);
  check("the technician is told",
    sent.map((x) => [x.to, x.title, translate(x.body, "zh")]),
    [["techs:XL", "Put back together: 435 Chainsaw - 1/1 · 小刘", `${c.no} · LATER CO · 客户要取回 - 请装回去`]]);
  check("and the slip waits to be billed", (await data.slips.getSlip(c.no)).status, "REPAIRED");
  check("recorded in the slip's history",
    (await data.slips.getSlip(c.no)).amendments
      ? (await data.slips.getSlip(c.no)).amendments.some((x) => /put back together/.test(x.field)) : "no amendments on the slip", true);
  sent.length = 0;
  r = await putBack(c.no, c.id, false, "tech", "XL");
  await settle();
  check("off again - by a technician, nobody told", [machine(r.body, c.id).reassemble, sent.length], [0, 0]);
  r = await putBack(c.no, c.id, true, "tech", "XL");
  await settle();
  check("on by the technician themselves: nobody told", sent.length, 0);
  r = await state(c.no, c.id, "TO_REPAIR");
  check("repairing it after all drops it", [machine(r.body, c.id).state, machine(r.body, c.id).reassemble], ["TO_REPAIR", 0]);
  r = await putBack(c.no, c.id, true);
  check("only a condemned machine", r.status, 409);

  console.log("\n-- condemned at the bench by Sales, ticked --");
  const d = await slipWithPart("BENCH CO", "KM");
  await data.slips.setMachineState(d.no, d.id, "TO_REPAIR", "CA");
  await settle(); sent.length = 0;
  await state(d.no, d.id, "CONDEMNED", { reassemble: true });
  await settle();
  check("the technician and Sales are both told",
    sent.map((x) => [x.to, x.title]).sort(),
    [["roles:sales,purchaser,admin", "Condemned: 435 Chainsaw - 1/1"], ["techs:KM", "Condemn: 435 Chainsaw - 1/1 · 康民"]]);

  console.log("\n-- condemned after a quote, no parts: still named (John, 11 Dec 2026) --");
  const e = await slipWithPart("NO PARTS", "");
  await data.slips.setMachineState(e.no, e.id, "AWAITING_QUOTE", "R");
  await data.slips.setMachineState(e.no, e.id, "QUOTED", "CA");
  await settle(); sent.length = 0;
  await state(e.no, e.id, "CONDEMNED");
  await settle();
  check("the technician who sent it for quoting is told, by name",
    sent.map((x) => [x.to, x.title]), [["techs:R", "Condemn: 435 Chainsaw - 1/1 · Ray"]]);

  console.log("\n-- named for whoever put in the first part, technician or not (John, 11 Dec 2026) --");
  const g = await slipWithPart("RENTOKIL", "C");
  await data.slips.setMachineState(g.no, g.id, "CONDEMNED", "J");
  await settle(); sent.length = 0;
  await putBack(g.no, g.id, true, "admin", "J");
  await settle();
  check("Carmen's parts only: every technician is told, and it says Carmen",
    sent.map((x) => [x.to, x.title]), [["techs:", "Put back together: 435 Chainsaw - 1/1 · Carmen"]]);
  const h = await slipWithPart("COUNTER FIRST", "J");
  await data.slips.addPartToMachine(h.id, { item_code: "P2", description: "Plug", unit_price: 4, quantity: 1, technician: "WJ" });
  await data.slips.setMachineState(h.no, h.id, "AWAITING_QUOTE", "WJ");
  await data.slips.setMachineState(h.no, h.id, "QUOTED", "CA");
  await settle(); sent.length = 0;
  await state(h.no, h.id, "TO_REPAIR");
  await settle();
  check("John's part first: 文建 is told, and it says John",
    sent.map((x) => [x.to, x.title]), [["techs:WJ", "Repair: 435 Chainsaw - 1/1 · John"]]);

  console.log("\n-- a technician condemns, ticked: Sales hear of the $20 --");
  const f = await slipWithPart("TECH CO");
  await data.slips.setMachineState(f.no, f.id, "AWAITING_QUOTE", "WJ");
  await settle(); sent.length = 0;
  await state(f.no, f.id, "CONDEMNED", { reason: "TOO_EXPENSIVE", reassemble: true }, "tech", "WJ");
  await settle();
  check("Sales are told", sent.map((x) => [x.to, x.body]),
    [["roles:sales,purchaser,admin", `${f.no} · TECH CO · WJ: customer says too expensive - condemned, put back together ($20)`]]);

  console.log("\n-- the app's copy of the charge --");
  const app = fs.readFileSync(path.resolve(__dirname, "..", "frontend", "app.js"), "utf8");
  check("matches the server's", Number((app.match(/const REASSEMBLY_CHARGE = (\d+);/) || [])[1]), data.slips.REASSEMBLY_CHARGE);
  check("the Condemn window has the tick",
    /id="cond-reassemble"/.test(fs.readFileSync(path.resolve(__dirname, "..", "frontend", "index.html"), "utf8")), true);

  console.log(failures ? `\n${failures} FAILED` : "\nAll passed.");
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
