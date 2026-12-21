// Jobs, and the cards on the first screen (21 Dec 2026, John's table).
//
//   node tools/test-role-cards.js C:/temp/scratch.db
//
// John: "when they first open the app and click on their name, the homepage
// should show different main cards depending on their roles" -
//   Manager & Admin   4 cards: Service Slips, Accounts, Purchaser, Admin
//   Accounts          Service Slips & Accounts
//   Purchaser         Service Slips & Purchaser
//   Sales, Technician straight into Service Slips
// plus his answers: a Manager-only person gets no Admin card, Alvin is
// Logistics (Sales buttons, Quotations included), technicians keep Bulk Order,
// and Purchase Orders and Shipments leave Sales and the technicians.
//
// WHAT IS CHECKED, worst consequence first
//  1. Upgrading an existing database puts everybody on the table ONCE, and
//     moves Alvin's notifications with his job.
//  2. Nobody can be left with no job, and the last Admin cannot stop being one.
//  3. People & devices goes by the Admin JOB on the server, not the workflow
//     role - so Uncle Khoon, a Manager, is refused it.
//  4. Each person gets the cards in the table.
const path = require("path");
const fs = require("fs");
const { execFileSync } = require("child_process");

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

let failures = 0;
function check(what, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failures++;
  console.log(`${ok ? "  ok  " : " FAIL "} ${what}: ${JSON.stringify(got)}${ok ? "" : ` (expected ${JSON.stringify(want)})`}`);
}
function throws(what, fn, wantStatus) {
  try { fn(); failures++; console.log(` FAIL  ${what}: it was allowed`); }
  catch (e) {
    const ok = !wantStatus || e.status === wantStatus;
    if (!ok) failures++;
    console.log(`${ok ? "  ok  " : " FAIL "} ${what}: ${e.status} ${e.message}`);
  }
}

const root = path.resolve(__dirname, "..");
const FN = require(path.join(root, "frontend", "app-functions.js"));

// ---- 1. an existing database, as the live one is the day this ships --------
// Made the way the live one looks: no jobs column, Alvin an admin, people on
// their own button lists, a phone of Alvin's subscribed as admin. Then the
// app opens it, in a process of its own, exactly as a restart would.
console.log("-- 1. upgrading a database that has no jobs yet --");
{
  const first = require(path.join(root, "backend", "db"));
  // push.js's table, made here rather than by loading push.js, which would
  // write itself a key file if this checkout has none.
  first.exec(`CREATE TABLE IF NOT EXISTS push_subscriptions (
    endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
    user_id TEXT NOT NULL DEFAULT '', role TEXT NOT NULL DEFAULT '',
    tech TEXT NOT NULL DEFAULT '', lang TEXT NOT NULL DEFAULT '')`);
  first.exec("ALTER TABLE app_users DROP COLUMN jobs");
  first.prepare("UPDATE app_users SET role = 'admin' WHERE id = 'alvin'").run();
  first.prepare("UPDATE app_users SET functions = ? WHERE id = 'ray'")
    .run(JSON.stringify(["open", "view", "find", "ipl", "bulk", "po", "ship"]));
  first.prepare("UPDATE app_users SET functions = ? WHERE id = 'alvin'")
    .run(JSON.stringify(["new", "open", "close", "view", "find", "ipl", "quote", "bulk"]));
  first.prepare(`INSERT INTO push_subscriptions (endpoint, p256dh, auth, user_id, role, tech, lang)
                 VALUES ('https://push.example/alvin', 'k', 'a', 'alvin', 'admin', '', 'en')`).run();
  // Left open: the module has no close, and SQLite lets the next process in.
}
const log = execFileSync(process.execPath, ["-e", `require(${JSON.stringify(path.join(root, "backend", "db"))})`],
  { env: { ...process.env, OM_DB_PATH: target }, encoding: "utf8" });
check("the upgrade says what it did", /jobs set for 13 people; own button lists cleared for: (ray, alvin|alvin, ray)/.test(log), true);

const auth = require(path.join(root, "backend", "auth"));
const db = require(path.join(root, "backend", "db"));
const of = (id) => auth.listUsers().find((u) => u.id === id) || {};

check("Alvin is Logistics", of("alvin").effective_jobs, ["logistics"]);
check("so the workflow knows him as sales", of("alvin").role, "sales");
check("and his phone is told as sales, not admin",
  db.prepare("SELECT role FROM push_subscriptions WHERE user_id = 'alvin'").get().role, "sales");
check("the hand-made lists are gone, so the table applies", [of("ray").functions, of("alvin").functions], [null, null]);
check("Ray keeps Bulk Order and loses Purchase Orders and Shipments", of("ray").effective_functions,
  ["open", "view", "find", "ipl", "bulk"]);
// The lookup moved to the Sales card, which Alvin does not get (21 Dec 2026).
check("Alvin has no Quotations and no Sales card", [of("alvin").effective_functions.includes("qt"), of("alvin").effective_functions.includes("qtnew")], [false, false]);
const again = execFileSync(process.execPath, ["-e", `require(${JSON.stringify(path.join(root, "backend", "db"))})`],
  { env: { ...process.env, OM_DB_PATH: target }, encoding: "utf8" });
check("and it happens once: a second start leaves things alone", /jobs set/.test(again), false);

console.log("\n-- 4. the cards, person by person --");
const TABLE = {
  keeseng:  [["manager", "admin"],    "admin",     ["service", "sales", "accounts", "purchaser", "admin"]],
  khoon:    [["manager"],             "admin",     ["service", "sales", "accounts", "purchaser"]],
  chansing: [["manager", "admin"],    "admin",     ["service", "sales", "accounts", "purchaser", "admin"]],
  shirley:  [["manager", "accounts"], "admin",     ["service", "sales", "accounts", "purchaser"]],
  iris:     [["purchaser"],           "purchaser", ["service", "sales", "purchaser"]],
  john:     [["admin"],               "admin",     ["service", "sales", "accounts", "purchaser", "admin"]],
  carmen:   [["sales"],               "sales",     ["service", "sales"]],
  chiuyan:  [["sales"],               "sales",     ["service", "sales"]],
  alvin:    [["logistics"],           "sales",     ["service"]],
  wenjian:  [["tech"],                "tech",      ["service"]],
  ray:      [["tech"],                "tech",      ["service"]],
};
for (const [id, [jobs, role, cards]] of Object.entries(TABLE)) {
  const u = of(id);
  check(`${u.name}: jobs, role, cards`, [u.effective_jobs, u.role, u.cards], [jobs, role, cards]);
}
check("Sales and Purchaser have no Purchase Orders or Shipments on Service Slips - Sales have none at all",
  ["po", "ship"].some((f) => of("carmen").effective_functions.includes(f)), false);
check("the purchaser has them, on her Purchaser card",
  ["po", "ship", "stock"].every((f) => of("iris").effective_functions.includes(f)), true);
check("Accounts on its own: Service Slips, Sales and Accounts",
  FN.cardsFor({ id: "x", jobs: ["accounts"] }), ["service", "sales", "accounts"]);
check("Orders alone does not make a Purchaser card",
  FN.cardsFor({ id: "x", jobs: ["sales"], functions: ["requests"] }), ["service"]);
check("a technician given Shipments gets the card it is on",
  FN.cardsFor({ id: "x", jobs: ["tech"], functions: ["open", "ship"] }), ["service", "purchaser"]);

console.log("\n-- 2. changing somebody's jobs --");
let r = auth.setUserJobs("carmen", ["sales", "accounts"]);
check("Carmen given Accounts gets the Accounts card", r.cards, ["service", "sales", "accounts"]);
check("and stays sales to the workflow", r.role, "sales");
r = auth.setUserJobs("alvin", ["purchaser"]);
check("a change of job moves his phone's notifications too",
  db.prepare("SELECT role FROM push_subscriptions WHERE user_id = 'alvin'").get().role, "purchaser");
r = auth.setUserJobs("alvin", ["logistics", "nonsense"]);
check("made-up jobs are dropped", r.effective_jobs, ["logistics"]);
throws("nobody is left with no job", () => auth.setUserJobs("ray", []), 400);
throws("nor with nothing but nonsense", () => auth.setUserJobs("ray", ["chef"]), 400);
throws("a person who does not exist", () => auth.setUserJobs("nobody", ["sales"]), 404);
for (const id of ["keeseng", "chansing"]) auth.setUserJobs(id, ["manager"]);
throws("the last Admin cannot be taken off Admin", () => auth.setUserJobs("john", ["manager"]), 409);
check("so John is still one", of("john").effective_jobs, ["admin"]);
db.prepare("UPDATE app_users SET active = 0 WHERE id = 'chansing'").run();
auth.setUserJobs("chansing", ["manager", "admin"]);
throws("and somebody who has left does not count as the other one", () => auth.setUserJobs("john", ["manager"]), 409);
db.prepare("UPDATE app_users SET active = 1 WHERE id = 'chansing'").run();
check("with an Admin still here, John could be changed", auth.setUserJobs("john", ["manager", "admin"]).cards.length, 5);

console.log("\n-- 3. People & devices is the Admin job's, on the server --");
check("Uncle Khoon, a Manager, is not an admin", FN.isAdmin(of("khoon")), false);
check("Chan Sing, Manager and Admin, is", FN.isAdmin(of("chansing")), true);
const server = fs.readFileSync(path.join(root, "backend", "server.js"), "utf8");
check("needAdmin asks the job, not the workflow role",
  /function needAdmin\(req, res\) \{\s*if \(req\.user && require\("\.\.\/frontend\/app-functions\.js"\)\.isAdmin\(req\.user\)\) return true;/.test(server), true);
check("the jobs route is behind it",
  /app\.post\("\/api\/admin\/users\/:id\/jobs", \(req, res\) => \{\s*if \(!needAdmin\(req, res\)\) return;/.test(server), true);
check("a session carries the jobs", auth.sessionUser(auth.createSession("khoon", "t")).effective_jobs, ["manager"]);

console.log("\n-- the screens --");
const html = fs.readFileSync(path.join(root, "frontend", "index.html"), "utf8");
check("four cards, in John's order",
  [...html.matchAll(/class="hub-card[^"]*" data-card="([a-z]+)"/g)].map((m) => m[1]),
  ["service", "sales", "accounts", "purchaser", "admin"]);
const app = fs.readFileSync(path.join(root, "frontend", "app.js"), "utf8");
check("one card means straight into Service Slips",
  /return myCards\(\)\.length > 1 \? "hub" : "home";/.test(app), true);
check("Purchase Orders and Shipments are no longer on Service Slips", (() => {
  const at = html.indexOf('id="screen-home"');
  const svc = html.slice(at, html.indexOf("<section", at + 1));
  return /data-go="(po|ship)"/.test(svc);
})(), false);

console.log(failures ? `\n${failures} FAILED\n` : "\nall passed\n");
process.exit(failures ? 1 : 0);
