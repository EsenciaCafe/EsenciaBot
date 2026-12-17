import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = readFileSync(new URL('../scriptable/Esencia Hoy.js', import.meta.url), 'utf8');
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const run = new AsyncFunction('env', `const {Request, Keychain, Alert, ListWidget, Font, Script, config, args} = env;\n${source}\nreturn {validSummary, dayKey, makeWidget};`);
const tokenKey = 'esencia.widget.token.v1';
const cacheKey = 'esencia.widget.summary.v1';
const token = 'a'.repeat(64);
function fixture() {
  const now = new Date();
  return {
    fecha: new Intl.DateTimeFormat('en-CA', { timeZone: 'Atlantic/Canary', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now),
    actualizado: now.toISOString(), vendidoImporte: 1234.56, vaciadoImporte: 35,
    tarjetaImporte: 1000, efectivoImporte: 234.56, otrosImporte: 0, desgloseCompleto: true
  };
}
function runtime({ data = fixture(), status = 200, failure = false, credential = token, cached, family = 'accessoryRectangular', mode = '', app = false } = {}) {
  const storage = new Map();
  if (credential) storage.set(tokenKey, credential);
  if (cached) storage.set(cacheKey, JSON.stringify(cached));
  const result = { storage, requests: [], alerts: [], widget: null, complete: false };
  result.env = {
    Request: class {
      constructor(url) { this.url = url; result.requests.push(this); }
      async loadJSON() { this.response = { statusCode: status }; if (failure) throw new Error('network'); return data; }
    },
    Keychain: { contains: key => storage.has(key), get: key => storage.get(key), set: (key, value) => storage.set(key, value), remove: key => storage.delete(key) },
    Alert: class {
      constructor() { result.alerts.push(this); this.actions = []; }
      addSecureTextField() { this.secureField = true; }
      addAction(title) { this.actions.push(title); }
      addCancelAction() {}
      async presentAlert() { return this.secureField ? 0 : -1; }
      textFieldValue() { return token; }
    },
    ListWidget: class {
      constructor() { this.lines = []; }
      addText(text) { const item = { text }; this.lines.push(item); return item; }
      setPadding(...padding) { this.padding = padding; }
      async presentAccessoryRectangular() {}
    },
    Font: { systemFont: size => ({ size }), boldSystemFont: size => ({ size, bold: true }) },
    Script: { name: () => 'Esencia Hoy', setWidget: widget => { result.widget = widget; }, complete: () => { result.complete = true; } },
    config: { runsInApp: app, runsInWidget: !app, widgetFamily: family },
    args: { widgetParameter: mode }
  };
  result.text = () => result.widget.lines.map(line => line.text).join('\n');
  return result;
}

test('rectangular renders all four metrics, requests private endpoint without URL token', async () => {
  const r = runtime();
  await run(r.env);
  assert.equal(r.widget.lines.length, 4);
  assert.match(r.text(), /Vendido 1234,56 €/);
  assert.match(r.text(), /Vaciado 35,00 €/);
  assert.match(r.text(), /T 1000,00 € · E 234,56 €/);
  assert.equal(r.requests[0].headers['X-Esencia-Watch-Token'], token);
  assert.equal(new URL(r.requests[0].url).search, '');
  assert.equal(r.requests[0].onRedirect(), null);
  assert.ok(r.widget.refreshAfterDate > new Date());
  assert.equal(r.complete, true);
});

test('zero is valid; missing or non-numeric fields never render as zero', async () => {
  const data = fixture();
  Object.keys(data).filter(key => key.endsWith('Importe')).forEach(key => { data[key] = 0; });
  const r = runtime({ data });
  await run(r.env);
  assert.match(r.text(), /Vendido 0,00 €/);
  delete data.tarjetaImporte;
  const broken = runtime({ data });
  await run(broken.env);
  assert.match(broken.text(), /Sin datos actuales/);
  assert.doesNotMatch(broken.text(), /0,00/);
});

test('network failure shows same-day recent cache explicitly', async () => {
  const r = runtime({ failure: true, cached: fixture() });
  await run(r.env);
  assert.match(r.text(), /^CACHÉ/);
  assert.match(r.text(), /Vendido/);
});

test('yesterday and cache older than an hour cannot pass as today', async () => {
  for (const cached of [
    { ...fixture(), fecha: '2000-01-01' },
    { ...fixture(), actualizado: new Date(Date.now() - 61 * 60000).toISOString() }
  ]) {
    const r = runtime({ failure: true, cached });
    await run(r.env);
    assert.match(r.text(), /Sin datos actuales/);
    assert.doesNotMatch(r.text(), /Vendido/);
  }
});

test('revoked token clears cache, including errors thrown while loading JSON', async () => {
  for (const failure of [false, true]) {
    const r = runtime({ status: 401, failure, cached: fixture() });
    await run(r.env);
    assert.match(r.text(), /Revisa la clave/);
    assert.equal(r.storage.has(cacheKey), false);
  }
});

test('unconfigured widget does not request anything or prompt while locked', async () => {
  const r = runtime({ credential: '' });
  await run(r.env);
  assert.equal(r.requests.length, 0);
  assert.equal(r.alerts.length, 0);
  assert.match(r.text(), /Conecta Esencia/);
});

test('setup prompts securely and stores token only after valid response', async () => {
  const r = runtime({ credential: '', app: true });
  await run(r.env);
  assert.equal(r.alerts[0].secureField, true);
  assert.equal(r.storage.get(tokenKey), token);
  assert.doesNotMatch(JSON.stringify(r.alerts), new RegExp(token));
  const denied = runtime({ credential: '', app: true, status: 401 });
  await run(denied.env);
  assert.equal(denied.storage.has(tokenKey), false);
});

test('payment view exposes other methods; inline uses one line', async () => {
  const r = runtime({ mode: 'pagos', data: { ...fixture(), otrosImporte: 5 } });
  await run(r.env);
  assert.match(r.text(), /Otros 5,00 €/);
  const inline = runtime({ family: 'accessoryInline' });
  await run(inline.env);
  assert.equal(inline.widget.lines.length, 1);
});

test('Canary date handles summer rollover independently of phone timezone', async () => {
  const { dayKey } = await run(runtime().env);
  assert.equal(dayKey(new Date('2026-07-20T23:15:00Z')), '2026-07-21');
  assert.equal(dayKey(new Date('2026-01-20T23:15:00Z')), '2026-01-20');
});
