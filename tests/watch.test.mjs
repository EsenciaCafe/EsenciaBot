import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.Deno = {
  env: { get: name => ({
    SUPABASE_URL: 'https://sales.example',
    SUPABASE_SERVICE_ROLE_KEY: 'service-test',
    AUDIT_SUPABASE_URL: 'https://audit.example',
    AUDIT_SUPABASE_SECRET_KEY: 'audit-test'
  })[name] || '' },
  serve: () => { throw new Error('Import must not start a server'); }
};
const { loadWatchSummary } = await import('../supabase/functions/telegram-sales-bot/index.ts');
const { summarizeWatchPayments } = await import('../supabase/functions/esencia-watch-summary/payments.ts');
const { handleWatchRequest, tokenHash } = await import('../supabase/functions/esencia-watch-summary/index.ts');
const token = 'a'.repeat(64);
const hash = await tokenHash(token);
const request = (suffix = '', value = token, method = 'GET') => new Request(`https://watch.example/${suffix}`, {
  method, headers: value ? { 'X-Esencia-Watch-Token': value } : {}
});

test('private credential, read-only methods, no URL tokens, no queries', async () => {
  let queries = 0;
  const loader = async () => { queries++; return { vendido: '10,00 €' }; };
  for (const [req, expected] of [
    [request('', ''), 401],
    [request('', 'b'.repeat(64)), 401],
    [request(`?token=${token}`, ''), 401],
    [request('', token, 'POST'), 405],
    [request('?date=2020-01-01'), 400]
  ]) assert.equal((await handleWatchRequest(req, hash, loader)).status, expected);
  assert.equal((await handleWatchRequest(request(), '', loader)).status, 503);
  assert.equal(queries, 0);
  const response = await handleWatchRequest(request(), hash, loader);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Cache-Control'), /no-store/);
  assert.deepEqual(await response.json(), { vendido: '10,00 €' });
  assert.equal(queries, 1);
});

test('errors never disclose internals or look like zero totals', async () => {
  const response = await handleWatchRequest(request(), hash, async () => { throw new Error('secret internals'); });
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.deepEqual(Object.keys(body), ['error']);
  assert.doesNotMatch(JSON.stringify(body), /secret internals/);
});

test('Canary summer midnight, net refunds, excludes annulled sales and test voids', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    calls.push(url);
    if (url.hostname === 'audit.example') {
      assert.equal(url.searchParams.get('business_date'), 'eq.2026-07-21');
      return Response.json([
        { event_id: 'counted', total_amount: 8.5, item_units: 3, counts_in_statistics: true },
        { event_id: 'test', total_amount: 500, item_units: 100, counts_in_statistics: false }
      ]);
    }
    assert.equal(url.searchParams.get('closed_at'), 'gte.2026-07-20T22:00:00.000Z');
    return Response.json([
      { id: 'today', total_amount: 20, closed_at: '2026-07-20T23:10:00Z' },
      { id: 'refund', type: 'refund', total_amount: -3, closed_at: '2026-07-20T23:20:00Z' },
      { id: 'yesterday', total_amount: 900, closed_at: '2026-07-20T22:59:59Z' },
      { id: 'tomorrow', total_amount: 900, closed_at: '2026-07-21T23:00:00Z' },
      { id: 'voided', total_amount: 900, closed_at: '2026-07-20T23:10:00Z', payload: { voided: true } }
    ]);
  });
  const result = await loadWatchSummary(new Date('2026-07-20T23:30:00Z'));
  assert.equal(result.fecha, '2026-07-21');
  assert.equal(result.vendidoImporte, 17);
  assert.equal(result.vaciadoImporte, 8.5);
  assert.equal(result.tickets, 1);
  assert.equal(result.vaciados, 1);
  assert.equal(result.efectivoImporte + result.tarjetaImporte + result.otrosImporte, result.vendidoImporte);
  assert.match(result.vendido, /17,00\s*€/);
  assert.match(result.vaciado, /8,50\s*€/);
  assert.equal(calls.length, 2);
  assert.equal(result.actualizado, '2026-07-20T23:30:00.000Z');
});

test('winter midnight and DST fallback select the correct calendar day', async t => {
  let expectedDate;
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname === 'audit.example') assert.equal(url.searchParams.get('business_date'), `eq.${expectedDate}`);
    return Response.json([]);
  });
  for (const [instant, date] of [
    ['2026-01-20T23:30:00Z', '2026-01-20'],
    ['2026-01-21T00:00:00Z', '2026-01-21'],
    ['2026-10-25T00:30:00Z', '2026-10-25'],
    ['2026-10-25T01:30:00Z', '2026-10-25']
  ]) {
    expectedDate = date;
    const result = await loadWatchSummary(new Date(instant));
    assert.equal(result.fecha, date);
    assert.equal(result.vendidoImporte, 0);
    assert.equal(result.vaciadoImporte, 0);
  }
});

test('paginates sales and voids beyond 1000 rows', async t => {
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    const offset = Number(url.searchParams.get('offset'));
    const count = offset === 0 ? 1000 : 1;
    return Response.json(Array.from({ length: count }, (_, i) => url.hostname === 'audit.example'
      ? { event_id: `v${offset + i}`, total_amount: 2, item_units: 1, counts_in_statistics: true }
      : { id: `s${offset + i}`, total_amount: 3, closed_at: '2026-01-20T12:00:00Z' }));
  });
  const result = await loadWatchSummary(new Date('2026-01-20T12:30:00Z'));
  assert.equal(result.vendidoImporte, 3003);
  assert.equal(result.vaciadoImporte, 2002);
  assert.equal(result.tickets, 1001);
  assert.equal(result.vaciados, 1001);
});

test('refuses truncated audit instead of returning partial totals', async t => {
  t.mock.method(globalThis, 'fetch', async input => new URL(input).hostname === 'audit.example'
    ? Response.json(Array.from({ length: 1000 }, () => ({ total_amount: 1, counts_in_statistics: true })))
    : Response.json([]));
  await assert.rejects(loadWatchSummary(new Date('2026-01-20T12:00:00Z')), /incompleto/);
});

test('payment split: mixed payments, tips, signed refunds, gifts and unknown methods', () => {
  const result = summarizeWatchPayments([
    { total_amount: 30, payload: { payments: [
      { method: 'Efectivo', saleAmount: 10, amount: 10 },
      { method: 'Tarjeta', saleAmount: 20, amount: 23, tipAmount: 3 }
    ] } },
    { total_amount: -5, type: 'refund', payment_method: 'Tarjeta' },
    { total_amount: 2, type: 'refund', payload: { payments: [{ method: 'cash', amount: 2 }] } },
    { total_amount: 4, payment_method: 'Tarjeta regalo' },
    { total_amount: 3, payment_method: 'Mixto (2 pagos)' },
    { total_amount: 1, payment_method: '' },
    { total_amount: 6, payload: { payments: [{ method: 'card', amount: 7, tipAmount: 1 }] } }
  ]);
  assert.deepEqual(result, { efectivoImporte: 8, tarjetaImporte: 21, otrosImporte: 8, desgloseCompleto: true });
});

test('inconsistent payment amounts are unassigned, never fabricated cash/card', () => {
  const result = summarizeWatchPayments([
    { total_amount: 20, payload: { payments: [{ method: 'Tarjeta', amount: 25 }] } },
    { total_amount: 5, payload: { payments: [{ method: 'Efectivo', amount: 'invalid' }] } },
    { total_amount: 0.3, payload: { payments: [{ method: 'Tarjeta', saleAmount: 0.1 }, { method: 'cash', saleAmount: 0.2 }] } }
  ]);
  assert.deepEqual(result, { efectivoImporte: 0.2, tarjetaImporte: 0.1, otrosImporte: 25, desgloseCompleto: false });
});
