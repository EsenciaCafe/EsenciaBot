// Variables used by Scriptable.
// icon-color: deep-brown; icon-glyph: coffee;
// Esencia · hoy. Sin claves dentro del script. Solo lectura.
const ENDPOINT = 'https://tbqvypdxcgeofsmiqmuo.supabase.co/functions/v1/esencia-watch-summary';
const TOKEN_KEY = 'esencia.widget.token.v1';
const CACHE_KEY = 'esencia.widget.summary.v1';
const ZONE = 'Atlantic/Canary';

function dayKey(date) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(date);
  const get = type => parts.find(part => part.type === type).value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function euro(value) {
  return new Intl.NumberFormat('es-ES', {
    style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2
  }).format(value).replace(/\u00a0/g, ' ');
}

function validSummary(data, now = new Date()) {
  if (!data || data.fecha !== dayKey(now)) return false;
  if (!['vendidoImporte', 'vaciadoImporte', 'tarjetaImporte', 'efectivoImporte', 'otrosImporte']
    .every(key => typeof data[key] === 'number' && Number.isFinite(data[key]))) return false;
  const updated = new Date(data.actualizado).getTime();
  return Number.isFinite(updated) && dayKey(new Date(updated)) === data.fecha
    && updated <= now.getTime() + 60000 && now.getTime() - updated < 60 * 60000;
}

async function fetchSummary(token) {
  const req = new Request(ENDPOINT);
  req.headers = { 'X-Esencia-Watch-Token': token, 'Cache-Control': 'no-cache' };
  req.timeoutInterval = 12;
  req.onRedirect = () => null;
  let data;
  try { data = await req.loadJSON(); } catch (_) {
    const status = req.response && req.response.statusCode;
    throw new Error(status === 401 || status === 403 ? 'AUTH' : 'DATA');
  }
  const status = req.response && req.response.statusCode;
  if (status === 401 || status === 403) throw new Error('AUTH');
  if (status !== 200 || !validSummary(data)) throw new Error('DATA');
  return data;
}

async function configureToken() {
  const dialog = new Alert();
  dialog.title = 'Conectar Esencia';
  dialog.message = 'Pega la clave privada del widget/reloj (WATCH_TOKEN). Se guarda en el llavero, no en el script. Los importes serán visibles en la pantalla bloqueada.';
  dialog.addSecureTextField('Clave privada');
  dialog.addAction('Conectar');
  dialog.addCancelAction('Cancelar');
  if (await dialog.presentAlert() < 0) return false;
  const token = dialog.textFieldValue(0).trim();
  if (!/^[a-f0-9]{64}$/.test(token)) {
    await notice('Clave no válida', 'Copia únicamente el valor después de WATCH_TOKEN=, sin espacios.');
    return false;
  }
  try {
    const data = await fetchSummary(token);
    Keychain.set(TOKEN_KEY, token);
    Keychain.set(CACHE_KEY, JSON.stringify(data));
    return true;
  } catch (error) {
    await notice('No se pudo conectar', error.message === 'AUTH'
      ? 'La clave no está autorizada. Revisa el valor copiado.'
      : 'No se pudo obtener el resumen. Revisa la conexión y vuelve a ejecutar el script.');
    return false;
  }
}

async function notice(title, message) {
  const dialog = new Alert();
  dialog.title = title;
  dialog.message = message;
  dialog.addAction('Aceptar');
  await dialog.presentAlert();
}

async function getState() {
  if (!Keychain.contains(TOKEN_KEY)) return { error: 'Abre Scriptable', detail: 'Conecta Esencia primero' };
  try {
    const data = await fetchSummary(Keychain.get(TOKEN_KEY));
    // A storage failure should not hide a successful live response.
    try { Keychain.set(CACHE_KEY, JSON.stringify(data)); } catch (_) {}
    return { data, cached: false };
  } catch (error) {
    if (error.message === 'AUTH') {
      if (Keychain.contains(CACHE_KEY)) Keychain.remove(CACHE_KEY);
      return { error: 'Revisa la clave', detail: 'Abre Esencia en Scriptable' };
    }
    try {
      const cached = Keychain.contains(CACHE_KEY) ? JSON.parse(Keychain.get(CACHE_KEY)) : null;
      if (validSummary(cached)) return { data: cached, cached: true };
    } catch (_) {}
    return { error: 'Sin datos actuales', detail: 'Toca para reintentar' };
  }
}

function stamp(data) {
  const [, month, day] = data.fecha.split('-');
  const time = new Intl.DateTimeFormat('es-ES', { timeZone: ZONE, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .format(new Date(data.actualizado));
  return `${day}/${month} ${time}`;
}

function line(widget, text, size, bold = false) {
  const item = widget.addText(text);
  item.font = bold ? Font.boldSystemFont(size) : Font.systemFont(size);
  item.lineLimit = 1;
  item.minimumScaleFactor = 0.65;
  return item;
}

function makeWidget(state, family = 'accessoryRectangular', mode = '') {
  const widget = new ListWidget();
  widget.refreshAfterDate = new Date(Date.now() + 5 * 60000);
  widget.url = `scriptable:///run?scriptName=${encodeURIComponent(Script.name())}`;
  widget.setPadding(2, 0, 2, 0);
  widget.spacing = 1;
  const data = state.data;
  if (!data) {
    line(widget, family === 'accessoryInline' ? `Esencia · ${state.error}` : state.error, 12, true);
    if (family !== 'accessoryInline') line(widget, state.detail, 10);
    return widget;
  }
  const header = `${state.cached ? 'CACHÉ' : 'ESENCIA'} · ${stamp(data)}`;
  if (family === 'accessoryInline') {
    line(widget, `${stamp(data)}${state.cached ? ' CACHÉ' : ''} · V ${euro(data.vendidoImporte)} · Vac ${euro(data.vaciadoImporte)}`, 11);
  } else if (family === 'accessoryCircular') {
    line(widget, 'Usa formato', 10);
    line(widget, 'rectangular', 10, true);
  } else {
    line(widget, header, 9);
    if (mode === 'pagos') {
      line(widget, `Tarjeta ${euro(data.tarjetaImporte)}`, 13, true);
      line(widget, `Efectivo ${euro(data.efectivoImporte)}`, 12);
      line(widget, `Otros ${euro(data.otrosImporte)}${data.desgloseCompleto === false ? ' *' : ''}`, 10);
    } else {
      line(widget, `Vendido ${euro(data.vendidoImporte)}`, 13, true);
      line(widget, `Vaciado ${euro(data.vaciadoImporte)}`, 12);
      const extra = data.otrosImporte !== 0 || data.desgloseCompleto === false ? ' *' : '';
      line(widget, `T ${euro(data.tarjetaImporte)} · E ${euro(data.efectivoImporte)}${extra}`, 10);
    }
  }
  return widget;
}

async function main() {
  if (config.runsInApp && !Keychain.contains(TOKEN_KEY)) await configureToken();
  let state;
  try { state = await getState(); } catch (_) {
    state = { error: 'Desbloquea el iPhone', detail: 'Abre Scriptable y reintenta' };
  }
  const mode = String(args.widgetParameter || '').trim().toLowerCase();
  const widget = makeWidget(state, config.widgetFamily || 'accessoryRectangular', mode);
  Script.setWidget(widget);
  if (config.runsInApp) {
    const menu = new Alert();
    menu.title = 'Esencia · hoy';
    menu.message = state.data
      ? `${stamp(state.data)} · Canarias${state.cached ? ' · CACHÉ, no actualizado' : ''}\n\nVendido: ${euro(state.data.vendidoImporte)}\nVaciado: ${euro(state.data.vaciadoImporte)}\nTarjeta: ${euro(state.data.tarjetaImporte)}\nEfectivo: ${euro(state.data.efectivoImporte)}\nOtros/sin asignar: ${euro(state.data.otrosImporte)}\n\nVentas netas de devoluciones, sin propinas. Los vaciados no son dinero cobrado.${state.data.desgloseCompleto === false ? '\n* Hay pagos sin desglose fiable; consulta el TPV.' : ''}`
      : `${state.error}. ${state.detail}.`;
    menu.addAction('Ver widget');
    menu.addAction('Cambiar clave');
    menu.addCancelAction('Cerrar');
    const choice = await menu.presentAlert();
    if (choice === 0) await widget.presentAccessoryRectangular();
    if (choice === 1) await configureToken();
  }
  Script.complete();
}

await main();
