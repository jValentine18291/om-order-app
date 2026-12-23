// data/autocountQuotationSave.js
// ============================================================================
// SAVE TO AUTOCOUNT: a quotation from the Sales card becomes a real QT
// (John, 23 Dec 2026: "Go ahead and build Save to AutoCount").
//
// The document itself is built and checked in autocountQuotation.js - the test
// run John approved. This file only writes it, and it is the one place that
// does. In ONE transaction, so all of it lands or none does:
//
//   1. AutoCount's own quotation counter (DocNoFormatYearlyNumber), its row
//      locked, gives the number and is moved past it - so a colleague saving
//      a quotation in AutoCount in the same second gets the next one;
//   2. the document keys are reserved from AutoCount's shared key counter,
//      exactly as the Sales Order writer does;
//   3. the heading and every line go in;
//   4. what went in is counted and added up, and must equal what was built.
//
// Nothing here ever changes or deletes a quotation that exists.
//
// WAS IT SAVED? The quotation's Guid is chosen, and kept in the app, before
// AutoCount is asked. If the network drops at the worst moment - after the
// save, before the answer - findByGuid() settles it, instead of somebody
// saving it a second time.
// ============================================================================
const conn = require("./autocountConnection");
const so = require("./autocountSalesOrder");
const qt = require("./autocountQuotation");

const RETRY = /duplicate|primary key|unique|deadlock/i;   // nothing was kept: safe to try again

function refuse(problems) {
  const e = new Error(problems.join(" "));
  e.status = 409; e.problems = problems; e.notSaved = true;
  return e;
}

// The number, taken for good (as good as the transaction it is in).
async function takeNumber(run, date) {
  const ask = async (sql, params) => (await run(sql, params)).recordset || [];
  const n = await qt.nextNumber(ask, date, { lock: true });
  if (!n.docNo) throw refuse([n.why || "AutoCount's quotation counter could not be read."]);
  const col = `M${date.getMonth() + 1}NextNumber`;
  const r = await run(`UPDATE DocNoFormatYearlyNumber SET ${col} = @n WHERE AutoKey = @k`, { n: n.next, k: n.key });
  // The row is found by its primary key, so this is one or something is wrong.
  if (r.rowsAffected !== 1) throw new Error("AutoCount's quotation counter could not be moved on.");
  return n.docNo;
}

async function save(quote, { who, guid, today = new Date(), query = conn.query, inTransaction = conn.inTransaction } = {}) {
  const b = await qt.build(quote, { who, today, query });
  const problems = b.problems.concat(b.problems.length ? [] : await qt.preflight(b, query));
  if (problems.length) throw refuse(problems);
  const date = b.header.DocDate, money = (n) => Math.round(Number(n) * 100) / 100;

  for (let attempt = 1; ; attempt++) {
    try {
      return await inTransaction(async (run) => {
        const docNo = await takeNumber(run, date);
        const docKey = await so.reserveKeys(run, 1 + b.rows.length);
        const now = new Date();
        const h = so.insertSql("QT", { DocKey: docKey, ...b.header, DocNo: docNo, Guid: guid,
          LastModified: now, CreatedTimeStamp: now });
        await run(h.sql, h.params);
        for (const row of so.keyedRows(b.rows, docKey)) {
          const q = so.insertSql("QTDTL", row);
          await run(q.sql, q.params);
        }
        const [got] = (await run(
          `SELECT (SELECT COUNT(*) FROM QTDTL WHERE DocKey = @k) AS n,
                  (SELECT ISNULL(SUM(SubTotal), 0) FROM QTDTL WHERE DocKey = @k AND ItemCode IS NOT NULL) AS t,
                  (SELECT NetTotal FROM QT WHERE DocKey = @k) AS net`, { k: docKey })).recordset;
        if (Number(got.n) !== b.rows.length || money(got.t) !== b.total || money(got.net) !== b.net) {
          throw new Error(`AutoCount kept ${got.n} lines and ${got.net} instead of ${b.rows.length} and ${b.net}, so nothing was saved.`);
        }
        return { doc_no: docNo, doc_key: docKey, lines: b.rows.length, warnings: b.warnings,
          login: b.header.CreatedUserID, agent: b.header.SalesAgent, totals: { ex_tax: b.total, tax: b.tax, net: b.net } };
      });
    } catch (e) {
      if (e.notSaved || attempt >= 4 || !RETRY.test(e.message || "")) throw e;
    }
  }
}

// The quotation the app sent under this Guid, if AutoCount has it.
async function findByGuid(guid, query = conn.query) {
  const [r] = await query("SELECT DocNo, DocKey FROM QT WHERE Guid = @g", { g: guid });
  return r ? { doc_no: String(r.DocNo), doc_key: Number(r.DocKey) } : null;
}

module.exports = { save, findByGuid };
