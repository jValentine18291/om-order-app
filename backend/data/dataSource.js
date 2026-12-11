// data/dataSource.js
// ============================================================================
// DATA SOURCE SELECTOR — the single place that decides where data comes from.
//
// Two independent switches via environment variables:
//
//   ITEMS_SOURCE   = "sqlite" (default) | "autocount"   <- item lookups
//   DATA_SOURCE    = "sqlite" (default)                 <- orders + service slips
//
// Why separate? Items can safely be READ from AutoCount, while service slips
// and order writes stay on SQLite (writing into AutoCount needs the official
// AutoCount API/SDK). The typical production config on the office server is:
//   ITEMS_SOURCE=autocount   (read real items/prices)
//   DATA_SOURCE=sqlite       (slips + orders stay local)
//
// AutoCount also needs its AUTOCOUNT_DB_* connection vars — see
// data/autocountConnection.js.
// ============================================================================

const sqliteRepo = require("./sqliteRepo");

// AutoCount repo is loaded lazily, only if selected — so a missing mssql driver
// or config never breaks the default SQLite path.
function loadRepo(name) {
  if (name === "sqlite") return sqliteRepo;
  if (name === "autocount") return require("./autocountRepo");
  throw new Error(`[dataSource] Unknown source "${name}". Use "sqlite" or "autocount".`);
}

const ITEMS_SOURCE = (process.env.ITEMS_SOURCE || "sqlite").toLowerCase();
const DATA_SOURCE = (process.env.DATA_SOURCE || "sqlite").toLowerCase();

const itemsRepo = loadRepo(ITEMS_SOURCE);
const dataRepo = loadRepo(DATA_SOURCE);

console.log(`[dataSource] items from "${ITEMS_SOURCE}", orders+slips from "${DATA_SOURCE}"`);

// ----------------------------------------------------------------------------
// Items come from itemsRepo; orders and service slips from dataRepo. This lets
// items be read from AutoCount while all writes stay safely on SQLite.
module.exports = {
  items: {
    findItem: (...a) => itemsRepo.findItem(...a),
    listItems: (...a) => itemsRepo.listItems(...a),
  },
  // The common jobs John keeps. Always the SQLite side: they are the
  // workshop's own table, whatever the catalogue is read from.
  jobs: {
    list: (...a) => dataRepo.commonJobs.list(...a),
    save: (...a) => dataRepo.commonJobs.save(...a),
    setHidden: (...a) => dataRepo.commonJobs.setHidden(...a),
    reorder: (...a) => dataRepo.commonJobs.reorder(...a),
    families: () => dataRepo.commonJobs.FAMILIES,
  },
  orders: {
    createOrder: (...a) => dataRepo.createOrder(...a),
    getOrder: (...a) => dataRepo.getOrder(...a),
  },
  slips: {
    createSlip: (...a) => dataRepo.slips.createSlip(...a),
    freeSlipNumbers: (...a) => dataRepo.slips.freeSlipNumbers(...a),
    slipSummary: (...a) => dataRepo.slipSummary(...a),
    listSlips: (...a) => dataRepo.slips.listSlips(...a),
    searchSlips: (...a) => dataRepo.slips.searchSlips(...a),
    getSlip: (...a) => dataRepo.slips.getSlip(...a),
    getSlipSignature: (...a) => dataRepo.slips.getSlipSignature(...a),
    addPartToMachine: (...a) => dataRepo.slips.addPartToMachine(...a),
    // Parts belonging to the slip rather than to any machine on it.
    addPartToSlip: (...a) => dataRepo.slips.addPartToSlip(...a),
    setSlipExtrasNote: (...a) => dataRepo.slips.setSlipExtrasNote(...a),
    // Who can be reached about a slip - the one list the send route,
    // the Sales Order and the printed slip all read.
    slipContacts: (...a) => dataRepo.slips.slipContacts(...a),
    setPartQuantity: (...a) => dataRepo.slips.setPartQuantity(...a),
    setPartPrice: (...a) => dataRepo.slips.setPartPrice(...a),
    setPartDescription: (...a) => dataRepo.slips.setPartDescription(...a),
    setMachineComment: (...a) => dataRepo.slips.setMachineComment(...a),
    setMachineLabour: (...a) => dataRepo.slips.setMachineLabour(...a),
    updateSlipDetails: (...a) => dataRepo.slips.updateSlipDetails(...a),
    addMachineToSlip: (...a) => dataRepo.slips.addMachineToSlip(...a),
    setMachineState: (...a) => dataRepo.slips.setMachineState(...a),
    undoMachineDecision: (...a) => dataRepo.slips.undoMachineDecision(...a),
    correctMachine: (...a) => dataRepo.slips.correctMachine(...a),
    // Which parts book a machine uses, once somebody has said.
    setMachineIplModel: (...a) => dataRepo.slips.setMachineIplModel(...a),
    // The customer's own signature on a machine being condemned.
    setCondemnSignature: (...a) => dataRepo.slips.setCondemnSignature(...a),
    getCondemnSignature: (...a) => dataRepo.slips.getCondemnSignature(...a),
    // The customer signing on collection for "No Problem" machines (9 Dec 2026).
    setCollectionSignature: (...a) => dataRepo.slips.setCollectionSignature(...a),
    getCollectionSignature: (...a) => dataRepo.slips.getCollectionSignature(...a),
    // Why a machine cannot go on a Sales Order yet - the picker and the server
    // refuse with the same sentence.
    quoteBlockReason: (...a) => dataRepo.slips.quoteBlockReason(...a),
    slipDeletable: (...a) => dataRepo.slips.slipDeletable(...a),
    deleteSlip: (...a) => dataRepo.slips.deleteSlip(...a),
    orderDocuments: (...a) => dataRepo.slips.orderDocuments(...a),
    billingDocument: (...a) => dataRepo.slips.billingDocument(...a),
    recordOrderDocuments: (...a) => dataRepo.slips.recordOrderDocuments(...a),
    autoInvoiceFromDocuments: (...a) => dataRepo.slips.autoInvoiceFromDocuments(...a),
    slipsAwaitingDocuments: (...a) => dataRepo.slips.slipsAwaitingDocuments(...a),
    setAllMachineStates: (...a) => dataRepo.slips.setAllMachineStates(...a),
    finishRepair: (...a) => dataRepo.slips.finishRepair(...a),
    saveMachineWork: (...a) => dataRepo.slips.saveMachineWork(...a),
    setMachineDisposal: (...a) => dataRepo.slips.setMachineDisposal(...a),
    setMachineReassemble: (...a) => dataRepo.slips.setMachineReassemble(...a),
    REASSEMBLY_CHARGE: dataRepo.slips.REASSEMBLY_CHARGE,
    reopenMachine: (...a) => dataRepo.slips.reopenMachine(...a),
    techniciansForMachine: (...a) => dataRepo.slips.techniciansForMachine(...a),
    firstTechnicianForMachine: (...a) => dataRepo.slips.firstTechnicianForMachine(...a),
    technicianNames: (...a) => dataRepo.slips.technicianNames(...a),
    firstPartBy: (...a) => dataRepo.slips.firstPartBy(...a),
    createSlipOrder: (...a) => dataRepo.slips.createSlipOrder(...a),
    quotationForSlip: (...a) => dataRepo.slips.quotationForSlip(...a),
    issueQuotation: (...a) => dataRepo.slips.issueQuotation(...a),
    slipQuotations: (...a) => dataRepo.slips.slipQuotations(...a),
    quotationByRef: (...a) => dataRepo.slips.quotationByRef(...a),
    setQuotationDrive: (...a) => dataRepo.slips.setQuotationDrive(...a),
    getSlipOrder: (...a) => dataRepo.slips.getSlipOrder(...a),
    getSlipOrders: (...a) => dataRepo.slips.getSlipOrders(...a),
    setOrderAutocountDocNo: (...a) => dataRepo.slips.setOrderAutocountDocNo(...a),
    renameOrder: (...a) => dataRepo.slips.renameOrder(...a),
    setOrderAutocountError: (...a) => dataRepo.slips.setOrderAutocountError(...a),
    ordersAwaitingAutoCount: (...a) => dataRepo.slips.ordersAwaitingAutoCount(...a),
    setSlipDrive: (...a) => dataRepo.slips.setSlipDrive(...a),
    setSlipInvoiced: (...a) => dataRepo.slips.setSlipInvoiced(...a),
    closeSlip: (...a) => dataRepo.slips.closeSlip(...a),
    closeTakenBack: (...a) => dataRepo.slips.closeTakenBack(...a),
  },
  // Purchase orders. The ORDER comes from AutoCount; this is only the app's
  // own note of whether it has been sent, so it is always the SQLite repo -
  // never dataRepo, which could be pointed elsewhere.
  purchaseOrders: {
    tracking: (...a) => sqliteRepo.slips.poTracking(...a),
    status: (...a) => sqliteRepo.slips.poStatus(...a),
    setStatus: (...a) => sqliteRepo.slips.setPoStatus(...a),
  },
  // Shipments are entirely the app's own - AutoCount knows nothing about a
  // container or an ETA - so always the SQLite repo.
  shipments: {
    list: (...a) => sqliteRepo.slips.listShipments(...a),
    get: (...a) => sqliteRepo.slips.getShipment(...a),
    create: (...a) => sqliteRepo.slips.createShipment(...a),
    update: (...a) => sqliteRepo.slips.updateShipment(...a),
    allocatedByPo: (...a) => sqliteRepo.slips.allocatedByPo(...a),
    receivedByPo: (...a) => sqliteRepo.slips.receivedByPo(...a),
    forPo: (...a) => sqliteRepo.slips.shipmentsForPo(...a),
  },
  notes: {
    getPartNote: (...a) => sqliteRepo.partNotes.getPartNote(...a),
    getPartNotes: (...a) => sqliteRepo.partNotes.getPartNotes(...a),
    setPartNote: (...a) => sqliteRepo.partNotes.setPartNote(...a),
  },
  // What to use when a part is out of stock (22 Oct 2026). Local, like notes.
  alternatives: {
    list: (...a) => sqliteRepo.partAlternatives.listAlternatives(...a),
    forCodes: (...a) => sqliteRepo.partAlternatives.alternativesFor(...a),
    add: (...a) => sqliteRepo.partAlternatives.addAlternative(...a),
    remove: (...a) => sqliteRepo.partAlternatives.removeAlternative(...a),
  },
  // Which part we fit instead. Local, like the notes: AutoCount holds what a
  // part IS, never what this workshop does when it cannot be had.
  replacements: {
    get: (...a) => sqliteRepo.partReplacements.getPartReplacements(...a),
    counts: (...a) => sqliteRepo.partReplacements.countPartReplacements(...a),
    add: (...a) => sqliteRepo.partReplacements.addPartReplacement(...a),
    remove: (...a) => sqliteRepo.partReplacements.deletePartReplacement(...a),
    // Shown with the alternatives in Find Part (27 Oct 2026).
    forCodes: (...a) => sqliteRepo.partReplacements.replacementsFor(...a),
  },
  requests: {
    createPartRequest: (...a) => sqliteRepo.partRequests.createPartRequest(...a),
    createPartRequestBatch: (...a) => sqliteRepo.partRequests.createPartRequestBatch(...a),
    listPartRequests: (...a) => sqliteRepo.partRequests.listPartRequests(...a),
    markPartRequestOrdered: (...a) => sqliteRepo.partRequests.markPartRequestOrdered(...a),
    markPartRequestBatchOrdered: (...a) => sqliteRepo.partRequests.markPartRequestBatchOrdered(...a),
    updatePartRequestBatch: (...a) => sqliteRepo.partRequests.updatePartRequestBatch(...a),
    updateOwnPartRequest: (...a) => sqliteRepo.partRequests.updateOwnPartRequest(...a),
    cancelOwnPartRequest: (...a) => sqliteRepo.partRequests.cancelOwnPartRequest(...a),
    deletePartRequestBatch: (...a) => sqliteRepo.partRequests.deletePartRequestBatch(...a),
    countPendingPartRequests: (...a) => sqliteRepo.partRequests.countPendingPartRequests(...a),
    pendingRequestsFor: (...a) => sqliteRepo.partRequests.pendingRequestsFor(...a),
    // Each line's brand, from wherever items are read: AutoCount on the
    // office server, the local items table otherwise.
    fillBrands: (rows) => sqliteRepo.partRequests.fillPartRequestBrands(rows,
      ITEMS_SOURCE === "autocount"
        ? (codes) => require("./autocountRepo").getItemBrands(codes)
        : async (codes) => sqliteRepo.partRequests.localItemBrands(codes)),
  },
};
