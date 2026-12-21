// app-functions.js
// ============================================================================
// The buttons on the home screen, what each one is called, and which of them
// each job gets by default.
//
// EDIT THIS FILE when a function is added, renamed or moved between jobs.
// Nothing else needs changing: the home screen draws from it, the Functions
// sheet on Admin -> People & devices lists from it, and the server validates
// against it.
//
// Shared with the backend the same way service-items.js and machine-types.js
// are - one file, required by node and loaded by the browser - because the
// alternative is the server and the app disagreeing about what "quote" means,
// silently, in one of them.
//
// A PERSON'S OWN LIST OVERRIDES THEIR JOB'S. John asked for that in Sep 2026:
// a technician who also does the purchasing gets that one extra button without
// being made a Purchaser. Somebody with no list of their own follows their
// job, which is how everybody starts and how most people stay - so the
// defaults below are still the thing that matters most.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.OM_FUNCTIONS = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // In the order they appear on the home screen, which is the order the
  // Functions sheet lists them in - so ticking down the list matches what the
  // person will see.
  //
  // CARDS (21 Dec 2026, John). The home screen is now up to four square cards
  // - Service Slips, Accounts, Purchaser, Admin - and every function belongs
  // to one or two of them. "requests" (Orders) is on both Service Slips and
  // Purchaser, because John's table gives it to Sales AND to the purchaser.
  // Purchase Orders and Shipments left Service Slips for the Purchaser card.
  // "stock" is Stock Watch, in the app since 21 Dec 2026 (stock-watch.js).
  // "accsales" opens the old Sales & Accounting dashboard (8447) until step 3
  // moves it in.
  const FUNCTIONS = [
    { id: "new",      label: "New Service",     hint: "Register a customer's machines", cards: ["service"] },
    { id: "open",     label: "Open Service",    hint: "Scan parts onto a service slip", cards: ["service"] },
    { id: "close",    label: "Close Service",   hint: "Record the invoice, then collection", cards: ["service"] },
    { id: "view",     label: "View Slips",      hint: "Look up any slip", cards: ["service"] },
    { id: "find",     label: "Find Part",       hint: "Search the catalogue and stock", cards: ["service"] },
    { id: "ipl",      label: "IPL",             hint: "Parts diagrams", cards: ["service"] },
    { id: "quote",    label: "Need to Quote",   hint: "What is waiting to be priced", cards: ["service"] },
    { id: "bulk",     label: "Bulk Order",      hint: "Order several parts at once", cards: ["service"] },
    // The Sales card (John, 21 Dec 2026): building a quotation in the new
    // design, and looking up the ones already in AutoCount - which moved here
    // from Service Slips.
    { id: "qtnew",    label: "New Quotation",   hint: "Units and parts, with a note under each", cards: ["sales"] },
    { id: "qt",       label: "Quotations",      hint: "What we have quoted, from AutoCount", cards: ["sales"] },
    { id: "requests", label: "Orders",          hint: "Part requests from the workshop", cards: ["service", "purchaser"] },
    { id: "po",       label: "Purchase Orders", hint: "What is on order and when it lands", cards: ["purchaser"] },
    { id: "ship",     label: "Shipments",       hint: "Incoming shipments", cards: ["purchaser"] },
    { id: "stock",    label: "Stock Watch",     hint: "Low stock, top sellers, discontinue list", cards: ["purchaser"] },
    { id: "accsales", label: "Sales & Accounting", hint: "Sales by month, type and item, and margin", cards: ["accounts"] },
  ];

  const IDS = FUNCTIONS.map((f) => f.id);

  // The cards, in John's order. "admin" holds no handed-out functions: it is
  // there for whoever has the Admin job (People & devices) and for John's own
  // tools (Common jobs, Download logs).
  const CARDS = [
    { id: "service",   label: "Service Slips", hint: "Slips, parts and quotes" },
    { id: "sales",     label: "Sales",         hint: "Quotations" },
    { id: "accounts",  label: "Accounts",      hint: "Sales reports" },
    { id: "purchaser", label: "Purchaser",     hint: "Orders, shipments, stock" },
    { id: "admin",     label: "Admin",         hint: "People and devices" },
  ];

  // JOBS (21 Dec 2026, John's table). A person can have more than one - Kee
  // Seng is Manager and Admin, Shirley Manager and Accounts.
  const JOBS = [
    { id: "manager",   label: "Manager" },
    { id: "admin",     label: "Admin" },
    { id: "accounts",  label: "Accounts" },
    { id: "purchaser", label: "Purchaser" },
    { id: "sales",     label: "Sales" },
    { id: "logistics", label: "Logistics" },
    { id: "tech",      label: "Technician" },
  ];
  const JOB_IDS = JOBS.map((j) => j.id);

  // What each job gets. John's table, 21 Dec 2026, with two answers of his:
  // technicians keep Bulk Order, and Logistics (Alvin) gets the Sales list,
  // Quotations included. Manager is "all except Admin functions" - and the
  // Admin functions are not on this list at all, so all of it is right.
  //
  // The Sales card (21 Dec 2026): New Quotation joins the Sales list, so it
  // goes to Sales, Purchaser, Accounts, Managers and Admin - John's list.
  // Logistics keeps the Sales list WITHOUT the Sales card: Alvin loses the
  // quotation lookup ("Alvin loses the lookup", John).
  const SALES = ["new", "open", "close", "view", "find", "ipl", "quote", "bulk", "qtnew", "qt", "requests"];
  const JOB_FUNCTIONS = {
    sales:     SALES,
    logistics: SALES.filter((id) => id !== "qt" && id !== "qtnew"),
    tech:      ["open", "view", "find", "ipl", "bulk"],
    purchaser: SALES.concat(["po", "ship", "stock"]),
    accounts:  SALES.concat(["accsales"]),
    manager:   IDS.slice(),
    admin:     IDS.slice(),
  };

  // Who had which jobs on the day jobs arrived - John's table. Used to set the
  // database up once, and as the answer for a person the database has not
  // been asked about (the server with logins off knows only an id).
  const SEED_JOBS = {
    keeseng: ["manager", "admin"], khoon: ["manager"], chansing: ["manager", "admin"],
    shirley: ["manager", "accounts"], iris: ["purchaser"], john: ["admin"],
    carmen: ["sales"], chiuyan: ["sales"], alvin: ["logistics"],
    wenjian: ["tech"], xiaoliu: ["tech"], kangmin: ["tech"], ray: ["tech"],
  };

  // The old single job, for anybody with no jobs recorded.
  const ROLE_TO_JOB = { sales: "sales", tech: "tech", purchaser: "purchaser", admin: "admin" };

  function cleanJobs(list) {
    if (!Array.isArray(list)) return [];
    return JOB_IDS.filter((id) => list.includes(id));
  }

  function jobsOf(user) {
    if (!user) return [];
    const own = cleanJobs(user.jobs);
    if (own.length) return own;
    const seeded = SEED_JOBS[String(user.id || "")];
    if (seeded && !user.role) return seeded.slice();
    const j = ROLE_TO_JOB[user.role];
    if (j) return [j];
    return seeded ? seeded.slice() : [];
  }

  // THE WORKFLOW ROLE - the one word every route, notification and price rule
  // in the app already keys off. Worked out from the jobs, so none of that
  // had to change: a Manager is "admin" to the workflow, exactly as Uncle
  // Khoon and Shirley were before; what a Manager does NOT get is the Admin
  // card, which goes by the job, not by this.
  function roleForJobs(jobs) {
    const j = cleanJobs(jobs);
    if (j.includes("admin") || j.includes("manager")) return "admin";
    if (j.includes("purchaser")) return "purchaser";
    if (j.includes("sales") || j.includes("logistics") || j.includes("accounts")) return "sales";
    if (j.includes("tech")) return "tech";
    return "";
  }

  // What the person's jobs give, put together, in home-screen order.
  function defaultsFor(user) {
    const jobs = jobsOf(user);
    return IDS.filter((id) => jobs.some((j) => (JOB_FUNCTIONS[j] || []).includes(id)));
  }

  // The old name, kept for whatever still asks by job: one job's own list.
  const ROLE_DEFAULTS = {
    sales: JOB_FUNCTIONS.sales, tech: JOB_FUNCTIONS.tech,
    purchaser: JOB_FUNCTIONS.purchaser, admin: JOB_FUNCTIONS.admin,
  };

  // The Admin job: People & devices, on the server as well as on the screen.
  function isAdmin(user) { return jobsOf(user).includes("admin"); }

  // WHO MAY DO THE THINGS THAT OVERRULE THE WORKFLOW.
  //
  // John alone, by his own request - correcting a machine's status on
  // 24 Sep 2026, deleting a slip on the 25th. Not "admins": there are six of
  // those, and these are the two places in the app that can overwrite what a
  // technician recorded, or remove a customer's slip outright.
  //
  // A LIST rather than a comparison, so adding a second person is one word
  // here and nothing else anywhere. The cost of it being one person is that
  // nobody can do either while he is away - his call, and worth remembering
  // the day somebody is waiting.
  //
  // TWO FUNCTIONS OVER ONE LIST, not one function. They are different powers
  // that happen to belong to the same person today, and the day they do not,
  // splitting them is a second list rather than an untangling.
  const KEYHOLDERS = ["john"];
  const isKeyholder = (user) => !!user && KEYHOLDERS.includes(String(user.id || ""));

  function canCorrect(user) { return isKeyholder(user); }
  function canDeleteSlips(user) { return isKeyholder(user); }
  // The common jobs strip - what the buttons are, cost, and which machines
  // they are on. John alone, his call on 30 Sep 2026 ("mine alone for now").
  // A price typed here reaches a customer's invoice with nothing in between.
  function canEditCommonJobs(user) { return isKeyholder(user); }
  // The logs workbook - every record the app keeps, customers' numbers and
  // who-did-what included. John alone, his call on 2 Oct 2026.
  function canDownloadLogs(user) { return isKeyholder(user); }
  // QUOTATIONS. By person from 23 Oct 2026; a function like any other since
  // 21 Dec 2026, on the Sales card - every job but Technician and Logistics
  // (Alvin had it for a day, until the lookup moved to the Sales card).
  function canViewQuotations(user) {
    return !!user && functionsFor(user).includes("qt");
  }

  // The repair sheet was behind a per-person list while John tried it, 25 to
  // 26 Sep 2026. He green-lit it for everyone, so the list is gone rather than
  // left pointing at all of them: a flag nobody remembers how to turn off is a
  // second layout to maintain. The way back is the git history, not a switch.

  // WHO GETS THE SPLIT REPAIR SCREEN - the parts book beside the machine, on a
  // tablet held landscape.
  //
  // John alone while he tries it on his iPad, his call on 26 Sep 2026. It also
  // needs the screen to be wide and landscape, which the app checks itself, so
  // nobody on a phone sees it whatever this list says.
  //
  // TO GIVE IT TO EVERYONE, make usesSplitSheet() return true and delete the
  // list - the same way the repair sheet itself went wide a day earlier.
  const SPLIT_TRIAL = ["john"];
  function usesSplitSheet(user) {
    return !!user && SPLIT_TRIAL.includes(String(user.id || ""));
  }

  // "People & devices" is deliberately NOT here. It is not a job function that
  // can be handed out - it is the screen that hands the others out, and it
  // belongs to admins by virtue of being an admin. Putting it on this list
  // would let it be ticked for somebody who could then hand themselves
  // anything, which is not a permission, it is the end of them.

  // What this person actually gets. A person with no jobs gets nothing
  // rather than defaulting to Sales: quietly handing out somebody else's
  // functions is worse than an empty screen.
  function functionsFor(user) {
    if (!user) return [];
    const own = user.functions;
    // Only a real list counts. null, undefined, "" and [] all mean "follow the
    // job" - and [] meaning that is deliberate: a person ticked down to
    // nothing would otherwise be indistinguishable from a person nobody has
    // touched, and the second is far more common.
    if (Array.isArray(own) && own.length) return own.filter((id) => IDS.includes(id));
    return defaultsFor(user);
  }

  // Is this list the jobs' own, or has somebody changed it? What the Users
  // screen uses to say "the usual buttons" instead of listing fourteen ticks.
  function isDefault(user) {
    const own = user && user.functions;
    if (!Array.isArray(own) || !own.length) return true;
    const base = defaultsFor(user);
    if (own.length !== base.length) return false;
    return base.every((id) => own.includes(id));
  }

  // Keep only ids that exist, in the order the home screen uses them, so a
  // stored list can never carry something that is not a button any more.
  function clean(list) {
    if (!Array.isArray(list)) return [];
    return IDS.filter((id) => list.includes(id));
  }

  // WHICH CARDS THE HOME SCREEN SHOWS, in John's order. A card is there when
  // the person has something on it. One card means no card screen at all:
  // Sales and technicians go straight into Service Slips (John).
  //
  // Purchaser goes by Purchase Orders, Shipments and Stock Watch - not by
  // Orders, which Sales have on Service Slips and which alone would give
  // Carmen a card with one button on it that she already has.
  function cardsFor(user) {
    const fns = functionsFor(user);
    const out = [];
    if (fns.some((id) => fnCards(id).includes("service"))) out.push("service");
    if (fns.some((id) => fnCards(id).includes("sales"))) out.push("sales");
    if (fns.includes("accsales")) out.push("accounts");
    if (fns.some((id) => ["po", "ship", "stock"].includes(id))) out.push("purchaser");
    if (isAdmin(user) || canEditCommonJobs(user) || canDownloadLogs(user)) out.push("admin");
    return out;
  }
  function fnCards(id) {
    const f = FUNCTIONS.find((x) => x.id === id);
    return f ? f.cards : [];
  }

  return { FUNCTIONS, IDS, ROLE_DEFAULTS, functionsFor, isDefault, clean,
           CARDS, JOBS, JOB_IDS, JOB_FUNCTIONS, SEED_JOBS, jobsOf, cleanJobs, roleForJobs,
           defaultsFor, isAdmin, cardsFor, fnCards,
           KEYHOLDERS, canCorrect, canDeleteSlips, canEditCommonJobs, canDownloadLogs,
           canViewQuotations,
           SPLIT_TRIAL, usesSplitSheet };
});
