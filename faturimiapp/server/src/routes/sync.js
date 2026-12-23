const express = require('express');
const { authRequired, managerRequired } = require('../auth');
const { applySync, snapshotForUser, getInvoice, getClient, exportBackup, restoreBackup } = require('../store');

const router = express.Router();
router.use(authRequired);

function sendError(res, err) {
  const map = {
    RESTORE_CONFIRM: [400, 'Restore requires confirm: "RESTORE".'],
    RESTORE_EMPTY: [400, 'Backup data is missing.'],
    RESTORE_CHECKSUM: [400, 'Backup checksum does not match.'],
    UNKNOWN_CHANGE: [400, 'Unknown sync change.'],
    RECORD_GONE: [409, 'This is no longer in the account (deleted or moved), so the change was not saved.'],
    PLAN_LIMIT: [402, 'Free plan includes 10 invoices per month. Upgrade to Premium for unlimited invoices.'],
    ISSUED_LOCKED: [409, 'Issued invoices cannot be edited silently. Use correction or cancel.'],
    CANCELLED_LOCKED: [409, 'Cancelled invoices cannot be changed.'],
    ISSUED_DELETE: [409, 'Issued invoices cannot be deleted. Cancel them instead.'],
    CANCEL_REASON: [400, 'A cancel reason is required.'],
    CORRECT_REASON: [400, 'A correction reason is required.'],
    CLIENT_NAME: [400, 'Client name is required.'],
    AMOUNT_INVALID: [400, 'Enter a valid payment amount.'],
    AMOUNT_EXCEEDS: [400, 'Payment cannot exceed the remaining amount.'],
    DATE_REQUIRED: [400, 'Payment date is required.'],
    VOID_REASON: [400, 'A reason is required to correct a payment.'],
    DRAFT_PAYMENT: [409, 'Issue the invoice before recording a payment.'],
    PAYMENTS_EXCEED: [400, 'Correction would make recorded payments exceed the new total.'],
    INVOICER_ONLY: [403, 'Your role in the company can only write and send invoices.'],
    MANAGER_ONLY: [403, 'Only an administrator of the company can do this.'],
  };
  const mapped = map[err.message];
  if (!mapped) throw err;
  return res.status(mapped[0]).json({ error: mapped[1], code: err.message, remaining: err.remaining, usage: err.usage });
}

/**
 * An invoicer's phone holds the invoices they wrote; everyone else's holds all of the company's. The role
 * goes along, so that a phone already signed in follows when an administrator changes it.
 */
function snapshotFor(user) {
  return { ...snapshotForUser(user.id, user.role === 'invoicer' ? { onlyBy: user.accountId } : {}), role: user.role };
}

/**
 * Throws for a change the person may not make, by the same rules as on the web: company details are for
 * the owner and administrators, and an invoicer writes, sends and deletes their own invoices and adds clients.
 */
function checkChange(user, change) {
  const { collection, op, id } = change;
  const body = change.body || {};
  if (collection === 'profile' && user.role !== 'owner' && user.role !== 'admin') {
    throw new Error(user.role === 'invoicer' ? 'INVOICER_ONLY' : 'MANAGER_ONLY');
  }
  if (user.role !== 'invoicer') return;
  if (collection === 'clients' && op === 'upsert' && !getClient(user.id, id)) return;
  if (collection === 'invoices' && ['upsert', 'issue', 'delete'].includes(op)) {
    const invoice = getInvoice(user.id, id);
    // Someone else's invoice answers as if it were not there.
    if (invoice && invoice.createdBy !== user.accountId) throw new Error('RECORD_GONE');
    // Payments and cancelling are not theirs, whichever way they arrive.
    const settles = ['paid', 'cancelled'].includes(body.status) || body.lifecycle === 'cancelled' || (Array.isArray(body.payments) && body.payments.length > 0);
    if (!settles) return;
  }
  throw new Error('INVOICER_ONLY');
}

router.get('/', (req, res) => {
  res.json(snapshotFor(req.user));
});

router.post('/', (req, res) => {
  try {
    const author = { createdBy: req.user.accountId, createdByEmail: req.user.email };
    const result = applySync(req.user.id, req.body || {}, author, (change) => checkChange(req.user, change));
    res.json({ ...result, snapshot: snapshotFor(req.user) });
  } catch (err) {
    sendError(res, err);
  }
});

router.get('/backup', (req, res) => {
  res.json(exportBackup(req.user.id));
});

router.post('/backup/restore', managerRequired, (req, res) => {
  try {
    const restored = restoreBackup(req.user.id, req.body || {});
    res.json(restored);
  } catch (err) {
    sendError(res, err);
  }
});

module.exports = router;
