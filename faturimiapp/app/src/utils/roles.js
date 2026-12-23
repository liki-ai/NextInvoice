// What each role may do, by the same rules as on the web. The server checks them again on every sync.
// Without an account there is no role, and whoever holds the phone does everything.

/** Writes, sends and deletes the drafts of their own invoices, and adds clients; nothing else. */
export function isInvoicer(role) {
  return role === 'invoicer';
}

/** Company details and the subscription are for the owner and administrators. */
export function canManageCompany(role) {
  return !role || role === 'owner' || role === 'admin';
}
