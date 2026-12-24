import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, AppState } from 'react-native';
import { KEYS, getJson, setJson } from '../storage/storage';
import { DEFAULT_COMPANY_PROFILE, DEFAULT_SETTINGS, DEFAULT_PLAN, currentApiBaseUrl } from '../storage/defaults';
import { generateId } from '../utils/id';
import { I18nProvider } from '../i18n/I18nContext';
import { planUsage } from '../storage/plan';
import { apiRequest } from '../api/client';
import { computeTotals } from '../pdf/invoiceTemplates';
import { translations } from '../i18n/translations';
import { shouldUploadProfile, signInPlan, profileIsCustom } from '../utils/accountSwitch';
import { freeInvoiceNumber, mergeNumbers } from '../utils/invoiceNumber';
import { parseLooseDate } from '../utils/document';
import { versionAfter, withVersion } from '../utils/syncQueue';

const AppContext = createContext(null);

// The server answered and said no; anything else (offline, timeouts, a lapsed session) is retried.
function isRefusal(err) {
  return err.status >= 400 && err.status < 500 && ![401, 408, 429].includes(err.status);
}

function normalizePlan(raw) {
  const next = { ...DEFAULT_PLAN, ...(raw || {}) };
  if (next.plan === 'premium' && next.expiresAt) {
    const expires = new Date(next.expiresAt).getTime();
    if (Number.isFinite(expires) && expires <= Date.now()) {
      return { ...DEFAULT_PLAN };
    }
  }
  return next;
}

export function AppProvider({ children }) {
  const [loading, setLoading] = useState(true);
  const [companyProfile, setCompanyProfile] = useState(DEFAULT_COMPANY_PROFILE);
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [invoices, setInvoices] = useState([]);
  const [obligations, setObligations] = useState([]);
  const [clients, setClients] = useState([]);
  const [catalogItems, setCatalogItems] = useState([]);
  const [plan, setPlan] = useState(DEFAULT_PLAN);
  const [token, setToken] = useState(null);
  const [user, setUser] = useState(null);
  // The person's role in the company; kept while a session has expired, as the data is.
  const [role, setRole] = useState(null);
  // Numbers of the company's invoices this phone does not hold (see mergeNumbers).
  const [numbers, setNumbers] = useState([]);
  const [syncQueue, setSyncQueue] = useState([]);
  const [syncState, setSyncState] = useState({ status: 'pending', lastSyncedAt: null, error: null });
  const [migratedUserId, setMigratedUserId] = useState(null);
  const flushing = useRef(false);
  // The queue as it is right now. Several changes are often made in one go (saved, issued, marked sent),
  // before the state above has caught up, and each has to be added to the ones before it.
  const queueRef = useRef([]);
  // The phone's data belongs to an account even while its session has expired, so changes made
  // then are queued and reach the web once the owner signs in again.
  const linked = Boolean(token || migratedUserId);

  useEffect(() => {
    (async () => {
      const [
        profile,
        storedSettings,
        storedInvoices,
        storedObligations,
        storedPlan,
        storedClients,
        storedItems,
        storedToken,
        storedUser,
        storedQueue,
        storedSync,
        storedMigrated,
        storedRole,
        storedNumbers,
      ] = await Promise.all([
        getJson(KEYS.COMPANY_PROFILE, DEFAULT_COMPANY_PROFILE),
        getJson(KEYS.SETTINGS, DEFAULT_SETTINGS),
        getJson(KEYS.INVOICES, []),
        getJson(KEYS.OBLIGATIONS, []),
        getJson(KEYS.PLAN, DEFAULT_PLAN),
        getJson(KEYS.CLIENTS, []),
        getJson(KEYS.ITEMS, []),
        getJson(KEYS.AUTH_TOKEN, null),
        getJson(KEYS.AUTH_USER, null),
        getJson(KEYS.SYNC_QUEUE, []),
        getJson(KEYS.SYNC_STATE, { status: 'pending', lastSyncedAt: null, error: null }),
        getJson(KEYS.MIGRATED_USER_ID, null),
        getJson(KEYS.ROLE, null),
        getJson(KEYS.NUMBERS, []),
      ]);
      setCompanyProfile({ ...DEFAULT_COMPANY_PROFILE, ...profile });
      setSettings({ ...DEFAULT_SETTINGS, ...storedSettings, apiBaseUrl: currentApiBaseUrl(storedSettings?.apiBaseUrl) });
      setInvoices(storedInvoices);
      setObligations(Array.isArray(storedObligations) ? storedObligations : []);
      setClients(Array.isArray(storedClients) ? storedClients : []);
      setCatalogItems(Array.isArray(storedItems) ? storedItems : []);
      setPlan(normalizePlan(storedPlan));
      setToken(storedToken);
      setUser(storedUser);
      queueRef.current = Array.isArray(storedQueue) ? storedQueue : [];
      setSyncQueue(queueRef.current);
      setSyncState(storedSync || { status: 'pending', lastSyncedAt: null, error: null });
      setMigratedUserId(storedMigrated);
      setRole(storedRole);
      setNumbers(Array.isArray(storedNumbers) ? storedNumbers : []);
      setLoading(false);
    })();
  }, []);

  const persistSync = useCallback(async (next) => {
    setSyncState(next);
    await setJson(KEYS.SYNC_STATE, next);
  }, []);

  const saveQueue = useCallback(async (next) => {
    queueRef.current = next;
    setSyncQueue(next);
    await setJson(KEYS.SYNC_QUEUE, next);
  }, []);

  const enqueue = useCallback(async (change) => {
    const item = { opId: generateId(), ...change };
    await saveQueue([...queueRef.current, item]);
    await persistSync({ ...syncState, status: 'pending', error: null });
    return item;
  }, [saveQueue, syncState, persistSync]);

  const saveNumbers = useCallback(async (next) => {
    setNumbers(next);
    await setJson(KEYS.NUMBERS, next);
  }, []);

  const applySnapshot = useCallback(async (snap) => {
    if (!snap) return;
    if (snap.role) {
      setRole(snap.role);
      await setJson(KEYS.ROLE, snap.role);
    }
    if (Array.isArray(snap.invoices)) {
      setInvoices(snap.invoices);
      await setJson(KEYS.INVOICES, snap.invoices);
      // Sent only to someone who does not get all of the company's invoices.
      await saveNumbers(Array.isArray(snap.numbers) ? snap.numbers : []);
    }
    if (Array.isArray(snap.obligations)) {
      setObligations(snap.obligations);
      await setJson(KEYS.OBLIGATIONS, snap.obligations);
    }
    if (Array.isArray(snap.clients)) {
      setClients(snap.clients);
      await setJson(KEYS.CLIENTS, snap.clients);
    }
    if (Array.isArray(snap.items)) {
      setCatalogItems(snap.items);
      await setJson(KEYS.ITEMS, snap.items);
    }
    if (snap.profile) {
      const next = { ...DEFAULT_COMPANY_PROFILE, ...snap.profile };
      setCompanyProfile(next);
      await setJson(KEYS.COMPANY_PROFILE, next);
      if (snap.profile.language) {
        setSettings((prev) => {
          const merged = { ...prev, language: snap.profile.language };
          setJson(KEYS.SETTINGS, merged);
          return merged;
        });
      }
    }
  }, [saveNumbers]);

  // Numbers taken since the last sync, asked for when an invoice is about to be written. Offline, the
  // phone goes by what it has and the server settles the number later.
  const refreshNumbers = useCallback(async () => {
    if (!token) return;
    try {
      const res = await apiRequest(settings.apiBaseUrl, token, '/api/invoices/numbers');
      if (Array.isArray(res?.numbers)) await saveNumbers(res.numbers);
    } catch {
      // The next sync brings them.
    }
  }, [token, settings.apiBaseUrl, saveNumbers]);

  const numbering = useMemo(() => mergeNumbers(numbers, invoices), [numbers, invoices]);

  /** The number this invoice goes out with once issued. */
  const numberToIssue = useCallback(
    (invoice) => freeInvoiceNumber(invoice.number, numbering, invoice.id, parseLooseDate(invoice.date) || new Date()),
    [numbering],
  );

  const flushQueue = useCallback(async () => {
    if (!token || flushing.current) return;
    flushing.current = true;
    let done = false;
    try {
      const refused = [];
      const versions = {};
      let snap = null;
      // Changes made while others are on their way join the queue and go up in the same run. The server's
      // copy replaces the phone's only once nothing is waiting, or it would undo what was just typed.
      while (queueRef.current.length || !snap) {
        const item = queueRef.current[0];
        if (!item) {
          snap = await apiRequest(settings.apiBaseUrl, token, '/api/sync');
          if (queueRef.current.length) snap = null;
          else await applySnapshot(snap);
          continue;
        }
        snap = null;
        let res = null;
        try {
          res = await apiRequest(settings.apiBaseUrl, token, '/api/sync', {
            method: 'POST',
            body: { opId: item.opId, changes: [withVersion(item, versions)] },
          });
          const version = versionAfter(item, res);
          if (version) versions[item.id] = version;
        } catch (err) {
          // A change the server turns down (an issued invoice deleted, say) would be turned down on
          // every retry and hold back everything queued after it. It is dropped, the server's
          // version comes back with the snapshot below, and the owner is told why.
          if (!isRefusal(err)) throw err;
          refused.push(err);
        }
        await saveQueue(queueRef.current.filter((waiting) => waiting.opId !== item.opId));
      }
      await persistSync({ status: 'synced', lastSyncedAt: new Date().toISOString(), error: null });
      done = true;
      if (refused.length) {
        const copy = (translations[settings.language] || translations.sq).sync;
        const reasons = [...new Set(refused.map((err) => copy[err.code] || err.message))];
        Alert.alert(copy.refusedTitle, reasons.join('\n\n'));
      }
    } catch (err) {
      await persistSync({ status: 'error', lastSyncedAt: syncState.lastSyncedAt, error: err.message });
      if (err.status === 401) {
        setToken(null);
        setUser(null);
        await setJson(KEYS.AUTH_TOKEN, null);
        await setJson(KEYS.AUTH_USER, null);
      }
    } finally {
      flushing.current = false;
    }
    // Something was changed in the last moment of the run, when it no longer looked at the queue.
    if (done && queueRef.current.length) await flushQueue();
  }, [token, settings.apiBaseUrl, settings.language, applySnapshot, saveQueue, persistSync, syncState.lastSyncedAt]);

  useEffect(() => {
    if (!loading && token) void flushQueue();
  }, [loading, token, syncQueue.length]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active' && token) void flushQueue();
    });
    return () => sub.remove();
  }, [token, flushQueue]);

  // Sends everything on this phone to the signed-in account. Whatever the server does not take
  // stays in the sync queue, so it is retried rather than lost.
  const uploadLocalData = useCallback(async (nextToken, includeProfile) => {
    const changes = [];
    if (includeProfile) changes.push({ collection: 'profile', op: 'upsert', id: 'profile', body: companyProfile });
    for (const client of clients) changes.push({ collection: 'clients', op: 'upsert', id: client.id, body: client });
    for (const item of catalogItems) changes.push({ collection: 'items', op: 'upsert', id: item.id, body: item });
    for (const inv of invoices) changes.push({ collection: 'invoices', op: 'upsert', id: inv.id, body: inv });
    for (const item of obligations) changes.push({ collection: 'obligations', op: 'upsert', id: item.id, body: item });
    const waiting = [];
    for (const change of changes) {
      const item = { opId: generateId(), ...change };
      try {
        await apiRequest(settings.apiBaseUrl, nextToken, '/api/sync', { method: 'POST', body: { opId: item.opId, changes: [item] } });
      } catch (err) {
        if (err.status === 401) throw err;
        waiting.push(item);
      }
    }
    return waiting;
  }, [companyProfile, clients, catalogItems, invoices, obligations, settings.apiBaseUrl]);

  const askAboutLocalData = useCallback(() => {
    const copy = (translations[settings.language] || translations.sq).auth;
    return new Promise((resolve) => {
      Alert.alert(
        copy.localDataTitle,
        copy.localDataBody,
        [
          { text: copy.localDataDiscard, style: 'destructive', onPress: () => resolve('replace') },
          { text: copy.localDataUpload, onPress: () => resolve('upload') },
        ],
        { cancelable: false },
      );
    });
  }, [settings.language]);

  // Hands the phone's copy of the data over to the account that just signed in. Returns how many
  // changes are still waiting to reach the server.
  const adoptAccount = useCallback(async (nextUser, nextToken, isNewAccount) => {
    const serverState = await apiRequest(settings.apiBaseUrl, nextToken, '/api/sync');
    const hasLocalData = invoices.length + clients.length + catalogItems.length + obligations.length > 0 || profileIsCustom(companyProfile);
    let plan = signInPlan({
      migratedUserId,
      nextUserId: nextUser.id,
      hasLocalData,
      isNewAccount,
    });
    if (plan === 'keep') return queueRef.current.length;
    if (plan === 'ask') plan = await askAboutLocalData();

    let waiting = [];
    if (plan === 'upload') {
      waiting = await uploadLocalData(nextToken, shouldUploadProfile(companyProfile, serverState?.profile));
    }
    // Changes queued for the previous account are either uploaded above or deliberately dropped.
    await saveQueue(waiting);
    if (waiting.length === 0) {
      await applySnapshot(plan === 'upload' ? await apiRequest(settings.apiBaseUrl, nextToken, '/api/sync') : serverState);
    }
    await setJson(KEYS.MIGRATED_USER_ID, nextUser.id);
    setMigratedUserId(nextUser.id);
    return waiting.length;
  }, [migratedUserId, companyProfile, clients, catalogItems, invoices, obligations, settings.apiBaseUrl, applySnapshot, saveQueue, askAboutLocalData, uploadLocalData]);

  const startSession = useCallback(async (res, { isNewAccount = false } = {}) => {
    // The data is settled before the session becomes visible, so the background sync cannot
    // send the previous account's queue to this one in the meantime.
    const waiting = await adoptAccount(res.user, res.token, isNewAccount);
    if (res.user?.plan === 'premium') {
      const next = normalizePlan({
        plan: 'premium',
        platform: res.user.billingSource || 'server',
        expiresAt: res.user.planExpiresAt || null,
        updatedAt: new Date().toISOString(),
      });
      setPlan(next);
      await setJson(KEYS.PLAN, next);
    }
    await persistSync(
      waiting > 0
        ? { status: 'pending', lastSyncedAt: syncState.lastSyncedAt, error: null }
        : { status: 'synced', lastSyncedAt: new Date().toISOString(), error: null },
    );
    await setJson(KEYS.AUTH_TOKEN, res.token);
    await setJson(KEYS.AUTH_USER, res.user);
    setToken(res.token);
    setUser(res.user);
  }, [adoptAccount, persistSync, syncState.lastSyncedAt]);

  const login = useCallback(async (email, password) => {
    const res = await apiRequest(settings.apiBaseUrl, null, '/api/auth/login', {
      method: 'POST',
      body: { email, password },
    });
    await startSession(res);
  }, [settings.apiBaseUrl, startSession]);

  const signup = useCallback(async (email, password, extras = {}) => {
    const res = await apiRequest(settings.apiBaseUrl, null, '/api/auth/signup', {
      method: 'POST',
      body: { email, password, language: settings.language, industry: extras.industry },
    });
    await startSession(res, { isNewAccount: true });
  }, [settings.apiBaseUrl, settings.language, startSession]);

  // Signing out leaves the phone as a fresh install: the account's data stays on the server and
  // comes back on the next sign-in; anything made in the meantime is offered to a new account
  // only. Changes the server has not taken yet are only dropped after asking.
  const logout = useCallback(async () => {
    await flushQueue();
    const pending = await getJson(KEYS.SYNC_QUEUE, []);
    if (Array.isArray(pending) && pending.length > 0) {
      const copy = translations[settings.language] || translations.sq;
      const confirmed = await new Promise((resolve) => {
        Alert.alert(copy.auth.logoutPendingTitle, copy.auth.logoutPendingBody, [
          { text: copy.common.cancel, style: 'cancel', onPress: () => resolve(false) },
          { text: copy.docs.logout, style: 'destructive', onPress: () => resolve(true) },
        ]);
      });
      if (!confirmed) return;
    }
    const emptySync = { status: 'pending', lastSyncedAt: null, error: null };
    setToken(null);
    setUser(null);
    setMigratedUserId(null);
    setRole(null);
    setNumbers([]);
    queueRef.current = [];
    setSyncQueue([]);
    setSyncState(emptySync);
    setInvoices([]);
    setObligations([]);
    setClients([]);
    setCatalogItems([]);
    setCompanyProfile(DEFAULT_COMPANY_PROFILE);
    await Promise.all([
      setJson(KEYS.AUTH_TOKEN, null),
      setJson(KEYS.AUTH_USER, null),
      setJson(KEYS.MIGRATED_USER_ID, null),
      setJson(KEYS.ROLE, null),
      setJson(KEYS.NUMBERS, []),
      setJson(KEYS.SYNC_QUEUE, []),
      setJson(KEYS.SYNC_STATE, emptySync),
      setJson(KEYS.INVOICES, []),
      setJson(KEYS.OBLIGATIONS, []),
      setJson(KEYS.CLIENTS, []),
      setJson(KEYS.ITEMS, []),
      setJson(KEYS.COMPANY_PROFILE, DEFAULT_COMPANY_PROFILE),
    ]);
    // A store subscription belongs to this phone; a plan bought on the web belongs to the account.
    if (!['iap', 'ios', 'apple', 'android', 'google'].includes(plan?.platform)) {
      setPlan(DEFAULT_PLAN);
      await setJson(KEYS.PLAN, DEFAULT_PLAN);
    }
  }, [flushQueue, settings.language, plan?.platform]);

  const updateCompanyProfile = useCallback(async (partial) => {
    const next = { ...companyProfile, ...partial };
    setCompanyProfile(next);
    await setJson(KEYS.COMPANY_PROFILE, next);
    if (linked) await enqueue({ collection: 'profile', op: 'upsert', id: 'profile', body: next });
  }, [companyProfile, linked, enqueue]);

  const updateSettings = useCallback(async (partial) => {
    setSettings((prev) => {
      const next = { ...prev, ...partial };
      setJson(KEYS.SETTINGS, next);
      return next;
    });
  }, []);

  const setLanguage = useCallback((language) => updateSettings({ language }), [updateSettings]);
  const setApiBaseUrl = useCallback((apiBaseUrl) => updateSettings({ apiBaseUrl }), [updateSettings]);

  const persistPlan = useCallback(async (next) => {
    const normalized = normalizePlan(next);
    setPlan(normalized);
    await setJson(KEYS.PLAN, normalized);
    return normalized;
  }, []);

  const setPlanFromPurchase = useCallback(
    async (payload) =>
      persistPlan({
        plan: 'premium',
        productId: payload.productId || null,
        originalTransactionId: payload.originalTransactionId || null,
        expiresAt: payload.expiresAt || null,
        platform: payload.platform || null,
        updatedAt: new Date().toISOString(),
      }),
    [persistPlan],
  );

  const refreshAccountPlan = useCallback(async () => {
    if (!token) return null;
    const res = await apiRequest(settings.apiBaseUrl, token, '/api/billing/me');
    const account = res?.user || null;
    if (account) {
      setUser(account);
      await setJson(KEYS.AUTH_USER, account);
      if (account.plan === 'premium') {
        await persistPlan({
          plan: 'premium',
          productId: plan?.productId || null,
          originalTransactionId: plan?.originalTransactionId || null,
          expiresAt: account.planExpiresAt || plan?.expiresAt || null,
          platform: account.billingSource || plan?.platform || 'server',
          updatedAt: new Date().toISOString(),
        });
      }
    }
    return account;
  }, [token, settings.apiBaseUrl, persistPlan, plan]);

  const clearPlan = useCallback(async () => persistPlan(DEFAULT_PLAN), [persistPlan]);

  const usage = useMemo(() => planUsage(plan?.plan, invoices), [plan, invoices]);

  const addInvoice = useCallback(
    async (invoice) => {
      const currentUsage = planUsage(plan?.plan, invoices);
      if (!currentUsage.canCreate) {
        const err = new Error('PLAN_LIMIT');
        err.code = 'PLAN_LIMIT';
        throw err;
      }
      const withId = {
        ...invoice,
        id: invoice.id || generateId(),
        createdAt: invoice.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      setInvoices((prev) => {
        const next = [withId, ...prev.filter((item) => item.id !== withId.id)];
        setJson(KEYS.INVOICES, next);
        return next;
      });
      if (linked) await enqueue({ collection: 'invoices', op: 'upsert', id: withId.id, body: withId });
      return withId;
    },
    [plan, invoices, linked, enqueue],
  );

  const updateInvoice = useCallback(async (id, partial) => {
    // Never older than the version it is made on, also on a phone whose clock is behind.
    const held = invoices.find((inv) => inv.id === id)?.updatedAt || '';
    const now = new Date().toISOString();
    const updatedAt = held > now ? held : now;
    setInvoices((prev) => {
      const next = prev.map((inv) => (inv.id === id ? { ...inv, ...partial, updatedAt } : inv));
      setJson(KEYS.INVOICES, next);
      return next;
    });
    // Queued whatever the state above has got to: React may run its updater only later.
    if (linked) await enqueue({ collection: 'invoices', op: 'upsert', id, body: partial, baseUpdatedAt: updatedAt });
  }, [invoices, linked, enqueue]);

  const deleteInvoice = useCallback(async (id) => {
    setInvoices((prev) => {
      const next = prev.filter((inv) => inv.id !== id);
      setJson(KEYS.INVOICES, next);
      return next;
    });
    setObligations((prev) => {
      const next = prev.map((item) => (item.relatedInvoiceId === id ? { ...item, relatedInvoiceId: '' } : item));
      setJson(KEYS.OBLIGATIONS, next);
      return next;
    });
    if (linked) await enqueue({ collection: 'invoices', op: 'delete', id });
  }, [linked, enqueue]);

  const issueInvoice = useCallback(async (id) => {
    setInvoices((prev) => {
      const next = prev.map((inv) =>
        inv.id === id && inv.lifecycle !== 'issued'
          ? { ...inv, number: numberToIssue(inv), lifecycle: 'issued', issuedAt: inv.issuedAt || new Date().toISOString() }
          : inv,
      );
      setJson(KEYS.INVOICES, next);
      return next;
    });
    if (linked) await enqueue({ collection: 'invoices', op: 'issue', id, body: {} });
  }, [linked, enqueue, numberToIssue]);

  const correctInvoice = useCallback(async (id, body) => {
    setInvoices((prev) => {
      const next = prev.map((inv) => {
        if (inv.id !== id) return inv;
        const items = body.items ?? inv.items;
        const discount = body.discount === undefined ? inv.discount : body.discount;
        const notes = body.notes === undefined ? inv.notes : body.notes;
        // Same arithmetic as the server, so the list shows the right total before the next sync.
        const totals = computeTotals(items, discount, body.taxRate === undefined ? inv.taxRate : body.taxRate);
        return {
          ...inv,
          items,
          discount,
          notes,
          subtotal: totals.subtotal,
          taxRate: totals.taxRate,
          pricesIncludeTax: body.pricesIncludeTax === undefined ? inv.pricesIncludeTax : body.pricesIncludeTax,
          taxAmount: totals.taxAmount,
          total: totals.total,
          updatedAt: new Date().toISOString(),
        };
      });
      setJson(KEYS.INVOICES, next);
      return next;
    });
    if (linked) {
      await enqueue({
        collection: 'invoices',
        op: 'correct',
        id,
        body: {
          items: body.items,
          discount: body.discount,
          taxRate: body.taxRate,
          pricesIncludeTax: body.pricesIncludeTax,
          notes: body.notes,
          reason: body.reason,
        },
      });
    }
  }, [linked, enqueue]);

  const cancelInvoice = useCallback(async (id, reason) => {
    setInvoices((prev) => {
      const next = prev.map((inv) =>
        inv.id === id
          ? { ...inv, lifecycle: 'cancelled', status: 'cancelled', cancelReason: reason, cancelledAt: new Date().toISOString() }
          : inv,
      );
      setJson(KEYS.INVOICES, next);
      return next;
    });
    if (linked) await enqueue({ collection: 'invoices', op: 'cancel', id, body: { reason } });
  }, [linked, enqueue]);

  const addInvoicePayment = useCallback(async (id, payment) => {
    const saved = { ...payment, id: payment.id || generateId(), opId: payment.opId || generateId() };
    setInvoices((prev) => {
      const next = prev.map((inv) => (inv.id === id ? { ...inv, payments: [...(inv.payments || []), saved] } : inv));
      setJson(KEYS.INVOICES, next);
      return next;
    });
    if (linked) await enqueue({ collection: 'invoices', op: 'payment', id, body: saved, opId: saved.opId });
  }, [linked, enqueue]);

  const voidInvoicePayment = useCallback(async (id, paymentId, reason) => {
    setInvoices((prev) => {
      const next = prev.map((inv) =>
        inv.id === id
          ? {
              ...inv,
              payments: (inv.payments || []).map((item) =>
                item.id === paymentId ? { ...item, voidedAt: new Date().toISOString(), voidReason: reason } : item,
              ),
            }
          : inv,
      );
      setJson(KEYS.INVOICES, next);
      return next;
    });
    if (linked) await enqueue({ collection: 'invoices', op: 'voidPayment', id, body: { paymentId, reason } });
  }, [linked, enqueue]);

  const addObligation = useCallback(async (obligation) => {
    const withId = { ...obligation, id: obligation.id || generateId(), createdAt: new Date().toISOString() };
    setObligations((prev) => {
      const next = [withId, ...prev];
      setJson(KEYS.OBLIGATIONS, next);
      return next;
    });
    if (linked) await enqueue({ collection: 'obligations', op: 'upsert', id: withId.id, body: withId });
    return withId;
  }, [linked, enqueue]);

  const updateObligation = useCallback(async (id, partial) => {
    setObligations((prev) => {
      const next = prev.map((item) => (item.id === id ? { ...item, ...partial, updatedAt: new Date().toISOString() } : item));
      setJson(KEYS.OBLIGATIONS, next);
      return next;
    });
    if (linked) await enqueue({ collection: 'obligations', op: 'upsert', id, body: partial });
  }, [linked, enqueue]);

  const deleteObligation = useCallback(async (id) => {
    setObligations((prev) => {
      const next = prev.filter((item) => item.id !== id);
      setJson(KEYS.OBLIGATIONS, next);
      return next;
    });
    if (linked) await enqueue({ collection: 'obligations', op: 'delete', id });
  }, [linked, enqueue]);

  const addObligationPayment = useCallback(async (id, payment) => {
    const saved = { ...payment, id: payment.id || generateId(), opId: payment.opId || generateId() };
    setObligations((prev) => {
      const next = prev.map((item) => (item.id === id ? { ...item, payments: [...(item.payments || []), saved] } : item));
      setJson(KEYS.OBLIGATIONS, next);
      return next;
    });
    if (linked) await enqueue({ collection: 'obligations', op: 'payment', id, body: saved, opId: saved.opId });
  }, [linked, enqueue]);

  const voidObligationPayment = useCallback(async (id, paymentId, reason) => {
    setObligations((prev) => {
      const next = prev.map((item) =>
        item.id === id
          ? {
              ...item,
              payments: (item.payments || []).map((payment) =>
                payment.id === paymentId ? { ...payment, voidedAt: new Date().toISOString(), voidReason: reason } : payment,
              ),
            }
          : item,
      );
      setJson(KEYS.OBLIGATIONS, next);
      return next;
    });
    if (linked) await enqueue({ collection: 'obligations', op: 'voidPayment', id, body: { paymentId, reason } });
  }, [linked, enqueue]);

  const addClient = useCallback(async (client) => {
    const saved = { ...client, id: client.id || generateId(), createdAt: new Date().toISOString() };
    setClients((prev) => {
      const next = [saved, ...prev.filter((item) => item.id !== saved.id)];
      setJson(KEYS.CLIENTS, next);
      return next;
    });
    if (linked) await enqueue({ collection: 'clients', op: 'upsert', id: saved.id, body: saved });
    return saved;
  }, [linked, enqueue]);

  const updateClient = useCallback(async (id, partial) => {
    let saved = null;
    setClients((prev) => {
      const next = prev.map((item) => (item.id === id ? { ...item, ...partial } : item));
      saved = next.find((item) => item.id === id);
      setJson(KEYS.CLIENTS, next);
      return next;
    });
    if (linked) await enqueue({ collection: 'clients', op: 'upsert', id, body: partial });
    return saved;
  }, [linked, enqueue]);

  const deleteClient = useCallback(async (id) => {
    setClients((prev) => {
      const next = prev.filter((item) => item.id !== id);
      setJson(KEYS.CLIENTS, next);
      return next;
    });
    if (linked) await enqueue({ collection: 'clients', op: 'delete', id });
  }, [linked, enqueue]);

  const addCatalogItem = useCallback(async (item) => {
    const saved = { ...item, id: item.id || generateId(), createdAt: new Date().toISOString() };
    setCatalogItems((prev) => {
      const next = [saved, ...prev.filter((row) => row.id !== saved.id)];
      setJson(KEYS.ITEMS, next);
      return next;
    });
    if (linked) await enqueue({ collection: 'items', op: 'upsert', id: saved.id, body: saved });
    return saved;
  }, [linked, enqueue]);

  const updateCatalogItem = useCallback(async (id, partial) => {
    let saved = null;
    setCatalogItems((prev) => {
      const next = prev.map((item) => (item.id === id ? { ...item, ...partial } : item));
      saved = next.find((item) => item.id === id);
      setJson(KEYS.ITEMS, next);
      return next;
    });
    if (linked) await enqueue({ collection: 'items', op: 'upsert', id, body: partial });
    return saved;
  }, [linked, enqueue]);

  const deleteCatalogItem = useCallback(async (id) => {
    setCatalogItems((prev) => {
      const next = prev.filter((item) => item.id !== id);
      setJson(KEYS.ITEMS, next);
      return next;
    });
    if (linked) await enqueue({ collection: 'items', op: 'delete', id });
  }, [linked, enqueue]);

  const value = useMemo(
    () => ({
      loading,
      companyProfile,
      updateCompanyProfile,
      settings,
      updateSettings,
      setLanguage,
      setApiBaseUrl,
      invoices,
      numbering,
      numberToIssue,
      refreshNumbers,
      addInvoice,
      updateInvoice,
      deleteInvoice,
      issueInvoice,
      correctInvoice,
      cancelInvoice,
      addInvoicePayment,
      voidInvoicePayment,
      obligations,
      addObligation,
      updateObligation,
      deleteObligation,
      addObligationPayment,
      voidObligationPayment,
      clients,
      addClient,
      updateClient,
      deleteClient,
      catalogItems,
      addCatalogItem,
      updateCatalogItem,
      deleteCatalogItem,
      plan,
      usage,
      setPlanFromPurchase,
      refreshAccountPlan,
      clearPlan,
      token,
      user,
      role,
      accountLinked: Boolean(migratedUserId),
      login,
      signup,
      logout,
      syncState,
      flushQueue,
    }),
    [
      loading,
      companyProfile,
      updateCompanyProfile,
      settings,
      updateSettings,
      setLanguage,
      setApiBaseUrl,
      invoices,
      numbering,
      numberToIssue,
      refreshNumbers,
      addInvoice,
      updateInvoice,
      deleteInvoice,
      issueInvoice,
      correctInvoice,
      cancelInvoice,
      addInvoicePayment,
      voidInvoicePayment,
      obligations,
      addObligation,
      updateObligation,
      deleteObligation,
      addObligationPayment,
      voidObligationPayment,
      clients,
      addClient,
      updateClient,
      deleteClient,
      catalogItems,
      addCatalogItem,
      updateCatalogItem,
      deleteCatalogItem,
      plan,
      usage,
      setPlanFromPurchase,
      refreshAccountPlan,
      clearPlan,
      token,
      user,
      role,
      migratedUserId,
      login,
      signup,
      logout,
      syncState,
      flushQueue,
    ],
  );

  return (
    <AppContext.Provider value={value}>
      <I18nProvider language={settings.language}>{children}</I18nProvider>
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useApp must be used within an AppProvider');
  }
  return ctx;
}
