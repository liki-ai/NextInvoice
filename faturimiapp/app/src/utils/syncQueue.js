/**
 * The version a waiting change is sent with. The server drops a change made to an older version than its
 * own, which protects what was done on the web meanwhile. Its version also moves with every change this
 * phone sends, though, so of several edits to one invoice only the first would be kept. `versions` holds
 * what the server answered to this phone's own changes: a change that follows them is made on top of them.
 */
export function withVersion(change, versions) {
  const own = versions[change.id];
  if (!change.baseUpdatedAt || !own || own <= change.baseUpdatedAt) return change;
  return { ...change, baseUpdatedAt: own };
}

/** The server's version of an invoice after a change of this phone went in; a dropped change gives none. */
export function versionAfter(change, response) {
  if (change.collection !== 'invoices' || response?.results?.some((item) => item?.conflict)) return null;
  return (response?.snapshot?.invoices || []).find((item) => item.id === change.id)?.updatedAt || null;
}
