// The invoicer role, through the API itself, against a store in a throwaway folder.
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nextinvoice-invoicer-'));
process.env.JWT_SECRET = process.env.JWT_SECRET || 'invoicer-test';
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'invoicer-test';
delete process.env.DATABASE_URL;
delete process.env.RENDER;

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const store = require('./store');
const { signToken } = require('./auth');

let server;
let base;
const tokens = {};
let ownerInvoice;

async function call(who, method, url, body) {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: { Authorization: `Bearer ${tokens[who]}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

const draft = (name) => ({ client: { fullName: name }, items: [{ description: 'Service', quantity: 1, unitPrice: 50 }], date: '2026-11-12', lifecycle: 'draft' });

test.before(async () => {
  await store.initStore();
  const owner = await store.createUser({ email: 'owner@tretek.test', passwordHash: 'x', language: 'sq' });
  store.setUserPlan(owner.id, 'premium');
  const invoicer = await store.addMember(owner.id, { email: 'sales@tretek.test', passwordHash: 'x', role: 'invoicer' });
  const member = await store.addMember(owner.id, { email: 'member@tretek.test', passwordHash: 'x', role: 'member' });
  Object.assign(tokens, { owner: signToken(owner), invoicer: signToken(invoicer), member: signToken(member) });
  ownerInvoice = store.addInvoice(owner.id, draft('Owner Client'), { createdBy: owner.id });

  const app = express();
  app.use(express.json());
  for (const name of ['invoices', 'clients', 'items', 'obligations', 'profile', 'team', 'sync']) app.use(`/api/${name}`, require(`./routes/${name}`));
  app.use('/api/auth', require('./routes/auth'));
  await new Promise((resolve) => {
    server = app.listen(0, resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => server.close());

test('an invoicer has that role in the session', async () => {
  const me = await call('invoicer', 'GET', '/api/auth/me');
  assert.equal(me.status, 200);
  assert.equal(me.body.user.role, 'invoicer');
});

test('an invoicer writes an invoice and a client, and sees only the invoices they wrote', async () => {
  const client = await call('invoicer', 'POST', '/api/clients', { fullName: 'Sales Client' });
  assert.equal(client.status, 201);
  const created = await call('invoicer', 'POST', '/api/invoices', { ...draft('Sales Client'), createdBy: 'someone-else' });
  assert.equal(created.status, 201);
  const list = await call('invoicer', 'GET', '/api/invoices');
  assert.deepEqual(list.body.invoices.map((item) => item.id), [created.body.invoice.id]);
  // Written by the person signed in, whatever the request says.
  const ownerList = await call('owner', 'GET', '/api/invoices');
  assert.equal(ownerList.body.invoices.length, 2);
  assert.equal(ownerList.body.invoices.find((item) => item.id === created.body.invoice.id).createdBy, store.findUserByEmail('sales@tretek.test').id);

  const issued = await call('invoicer', 'POST', `/api/invoices/${created.body.invoice.id}/issue`);
  assert.equal(issued.status, 200);
  const shared = await call('invoicer', 'POST', `/api/invoices/${created.body.invoice.id}/share`);
  assert.equal(shared.status, 200);
  // The creator stays put when the invoice is changed.
  await call('invoicer', 'PUT', `/api/invoices/${created.body.invoice.id}`, { notes: 'x', createdBy: 'someone-else' });
  assert.equal((await call('invoicer', 'GET', `/api/invoices/${created.body.invoice.id}`)).body.invoice.createdBy, store.findUserByEmail('sales@tretek.test').id);
});

test('another person\'s invoice is not there for an invoicer', async () => {
  assert.equal((await call('invoicer', 'GET', `/api/invoices/${ownerInvoice.id}`)).status, 404);
  assert.equal((await call('invoicer', 'PUT', `/api/invoices/${ownerInvoice.id}`, { notes: 'x' })).status, 404);
  assert.equal((await call('invoicer', 'DELETE', `/api/invoices/${ownerInvoice.id}`)).status, 404);
  assert.equal((await call('invoicer', 'POST', `/api/invoices/${ownerInvoice.id}/issue`)).status, 404);
  assert.equal((await call('owner', 'GET', `/api/invoices/${ownerInvoice.id}`)).status, 200);
});

test('an invoicer reaches nothing beyond writing and sending invoices', async () => {
  const id = ownerInvoice.id;
  const refused = [
    ['GET', '/api/obligations'],
    ['GET', '/api/team'],
    ['GET', '/api/sync/backup'],
    ['POST', '/api/sync/backup/restore', {}],
    ['PUT', '/api/profile', {}],
    ['POST', '/api/invoices/mark-paid', { ids: [id] }],
    ['POST', '/api/invoices/import', {}],
    ['POST', '/api/invoices/remind', {}],
    ['POST', `/api/invoices/${id}/cancel`, { reason: 'x' }],
    ['POST', `/api/invoices/${id}/payments`, { amount: 1, date: '2026-11-12' }],
    ['PUT', '/api/clients/abc', { fullName: 'x' }],
    ['DELETE', '/api/clients/abc'],
    ['POST', '/api/items', { name: 'x' }],
  ];
  for (const [method, url, body] of refused) {
    const res = await call('invoicer', method, url, body);
    assert.equal(res.status, 403, `${method} ${url}`);
    assert.equal(res.body.code, 'INVOICER_ONLY');
  }
  for (const url of ['/api/profile', '/api/clients', '/api/items']) assert.equal((await call('invoicer', 'GET', url)).status, 200, url);
});

test('a plain user still sees every invoice and the rest of the app', async () => {
  assert.equal((await call('member', 'GET', '/api/invoices')).body.invoices.length, 2);
  assert.equal((await call('member', 'GET', '/api/obligations')).status, 200);
});

test('an invoicer is proposed the next number after everyone\'s invoices', async () => {
  const owners = await call('owner', 'POST', '/api/invoices', { ...draft('Owner Client'), number: 'NOV-007', lifecycle: 'issued' });
  assert.equal(owners.status, 201);
  const numbers = await call('invoicer', 'GET', '/api/invoices/numbers');
  assert.equal(numbers.status, 200);
  assert.ok(numbers.body.numbers.some((item) => item.number === 'NOV-007'));
  // Whatever number an invoicer sends, an issued invoice never takes one already used.
  const clash = await call('invoicer', 'POST', '/api/invoices', { ...draft('Sales Client'), number: 'NOV-007', lifecycle: 'issued' });
  assert.equal(clash.status, 201);
  assert.notEqual(clash.body.invoice.number, 'NOV-007');
});

// ---- the phone, which works through /api/sync --------------------------------------------------

let nextOp = 0;
const sync = (who, change) => call(who, 'POST', '/api/sync', { opId: `op-${(nextOp += 1)}`, changes: [change] });
const accountOf = (email) => store.findUserByEmail(email).id;

test('an invoicer\'s phone gets their own invoices, the clients and everyone\'s numbers, and no purchases', async () => {
  assert.equal((await call('owner', 'POST', '/api/obligations', { vendor: 'Supplier', amount: 10, date: '2026-11-12' })).status, 201);
  const snap = await call('invoicer', 'GET', '/api/sync');
  assert.equal(snap.status, 200);
  assert.ok(snap.body.invoices.length > 0);
  assert.ok(snap.body.invoices.every((item) => item.createdBy === accountOf('sales@tretek.test')));
  assert.deepEqual(snap.body.obligations, []);
  assert.equal(snap.body.role, 'invoicer');
  assert.ok(snap.body.clients.some((item) => item.fullName === 'Sales Client'));
  assert.ok(snap.body.numbers.some((item) => item.number === 'NOV-007'));

  const all = await call('member', 'GET', '/api/sync');
  assert.ok(all.body.invoices.length > snap.body.invoices.length);
  assert.equal(all.body.obligations.length, 1);
});

test('an invoicer writes, issues, marks sent, attaches a proof and deletes a draft from the phone', async () => {
  const made = await sync('invoicer', { collection: 'invoices', op: 'upsert', id: 'phone-a', body: { ...draft('Phone Client'), createdBy: 'someone-else' } });
  assert.equal(made.status, 200);
  assert.equal(made.body.snapshot.invoices.find((item) => item.id === 'phone-a').createdBy, accountOf('sales@tretek.test'));
  // The answer holds no more than the snapshot does.
  assert.ok(made.body.snapshot.invoices.every((item) => item.createdBy === accountOf('sales@tretek.test')));
  assert.equal((await sync('invoicer', { collection: 'invoices', op: 'issue', id: 'phone-a', body: {} })).status, 200);
  assert.equal((await sync('invoicer', { collection: 'invoices', op: 'upsert', id: 'phone-a', body: { sent: true } })).status, 200);
  assert.equal((await sync('invoicer', { collection: 'invoices', op: 'upsert', id: 'phone-a', body: { proofName: 'a.pdf' } })).status, 200);
  const saved = (await call('invoicer', 'GET', '/api/invoices/phone-a')).body.invoice;
  assert.equal(saved.lifecycle, 'issued');
  assert.equal(saved.sent, true);
  assert.equal(saved.proofName, 'a.pdf');

  await sync('invoicer', { collection: 'invoices', op: 'upsert', id: 'phone-b', body: draft('Phone Client') });
  assert.equal((await sync('invoicer', { collection: 'invoices', op: 'delete', id: 'phone-b' })).status, 200);
  assert.equal((await call('invoicer', 'GET', '/api/invoices/phone-b')).status, 404);
});

test('an invoice written and corrected on the phone keeps whether its prices were typed with VAT', async () => {
  const items = (unitPrice) => [{ id: 'l', description: 'Service', quantity: '1', unitPrice }];
  const made = { ...draft('Vat Client'), items: items(41.52542373), taxRate: 18, pricesIncludeTax: true, lifecycle: 'issued' };
  assert.equal((await sync('owner', { collection: 'invoices', op: 'upsert', id: 'phone-vat', body: made })).status, 200);
  const read = async () => (await call('owner', 'GET', '/api/invoices/phone-vat')).body.invoice;
  let saved = await read();
  assert.deepEqual([saved.subtotal, saved.taxAmount, saved.total, saved.pricesIncludeTax], [41.53, 7.47, 49, true]);

  const correct = (body) => sync('owner', { collection: 'invoices', op: 'correct', id: 'phone-vat', body: { reason: 'x', ...body } });
  assert.equal((await correct({ items: items(100), pricesIncludeTax: false })).status, 200);
  saved = await read();
  assert.deepEqual([saved.total, saved.pricesIncludeTax], [118, false]);
  // The web's correction does not say how the prices were typed: it stays as it was.
  assert.equal((await correct({ items: items(50) })).status, 200);
  assert.equal((await read()).pricesIncludeTax, false);
});

test('a client added on the phone is accepted, also when the same change is sent twice', async () => {
  const change = { opId: 'client-once', changes: [{ collection: 'clients', op: 'upsert', id: 'phone-client', body: { fullName: 'Phone Client' } }] };
  assert.equal((await call('invoicer', 'POST', '/api/sync', change)).status, 200);
  assert.equal((await call('invoicer', 'POST', '/api/sync', change)).status, 200);
});

test('the phone lets an invoicer do nothing the web does not', async () => {
  const refused = [
    { collection: 'invoices', op: 'cancel', id: 'phone-a', body: { reason: 'x' } },
    { collection: 'invoices', op: 'correct', id: 'phone-a', body: { reason: 'x', items: [] } },
    { collection: 'invoices', op: 'payment', id: 'phone-a', body: { amount: 1, date: '2026-11-12' } },
    { collection: 'invoices', op: 'voidPayment', id: 'phone-a', body: { paymentId: 'x', reason: 'x' } },
    { collection: 'invoices', op: 'upsert', id: 'phone-a', body: { status: 'paid' } },
    { collection: 'invoices', op: 'upsert', id: 'phone-c', body: { ...draft('Phone Client'), payments: [{ id: 'p', amount: 50, date: '2026-11-12' }] } },
    { collection: 'clients', op: 'upsert', id: 'phone-client', body: { fullName: 'Renamed' } },
    { collection: 'clients', op: 'delete', id: 'phone-client' },
    { collection: 'items', op: 'upsert', id: 'i', body: { description: 'x' } },
    { collection: 'items', op: 'delete', id: 'i' },
    { collection: 'obligations', op: 'upsert', id: 'o', body: { vendor: 'x', amount: 1 } },
    { collection: 'profile', op: 'upsert', id: 'profile', body: { companyName: 'Changed' } },
  ];
  for (const change of refused) {
    const res = await sync('invoicer', change);
    assert.equal(res.status, 403, `${change.collection} ${change.op}`);
    assert.equal(res.body.code, 'INVOICER_ONLY');
  }
  for (const [op, body] of [['upsert', { notes: 'x' }], ['issue', {}], ['delete', {}]]) {
    const res = await sync('invoicer', { collection: 'invoices', op, id: ownerInvoice.id, body });
    assert.equal(res.body.code, 'RECORD_GONE', op);
  }
  assert.equal((await call('owner', 'GET', `/api/invoices/${ownerInvoice.id}`)).body.invoice.lifecycle, 'draft');
  // One refused change saves none of those sent with it.
  await call('invoicer', 'POST', '/api/sync', {
    opId: 'mixed',
    changes: [{ collection: 'clients', op: 'upsert', id: 'mixed-client', body: { fullName: 'Mixed' } }, refused[0]],
  });
  assert.equal((await call('owner', 'GET', '/api/clients/mixed-client')).status, 404);
});

test('company details change from the phone only for the owner and administrators', async () => {
  const change = (name) => ({ collection: 'profile', op: 'upsert', id: 'profile', body: { companyName: name } });
  const member = await sync('member', change('By member'));
  assert.equal(member.status, 403);
  assert.equal(member.body.code, 'MANAGER_ONLY');
  assert.equal((await sync('member', { collection: 'invoices', op: 'payment', id: 'phone-a', body: { amount: 5, date: '2026-11-12' } })).status, 200);
  const owner = await sync('owner', change('Tretek Test'));
  assert.equal(owner.status, 200);
  assert.equal(owner.body.snapshot.profile.companyName, 'Tretek Test');
});
