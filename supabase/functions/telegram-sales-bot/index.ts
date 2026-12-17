// Bot privado de Esencia: ventas del TPV y auditoría externa de vaciados.
import { summarizeWatchPayments } from '../esencia-watch-summary/payments.ts';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || '';
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const SUPABASE_SECRET_KEYS = Deno.env.get('SUPABASE_SECRET_KEYS') || '';
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') || '';
const SUPABASE_PUBLISHABLE_KEYS = Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') || '';
const AUDIT_SUPABASE_URL = Deno.env.get('AUDIT_SUPABASE_URL') || '';
const AUDIT_SUPABASE_SECRET_KEY = Deno.env.get('AUDIT_SUPABASE_SECRET_KEY') || '';
const TELEGRAM_BOT_TOKEN = Deno.env.get('TELEGRAM_BOT_TOKEN') || '';
const TELEGRAM_WEBHOOK_SECRET = Deno.env.get('TELEGRAM_WEBHOOK_SECRET') || '';
const TELEGRAM_WEB_APP_URL = Deno.env.get('TELEGRAM_WEB_APP_URL') ||
  'https://esenciacafe.github.io/EsenciaBot/';
const TELEGRAM_ALLOWED_USER_IDS = new Set(
  (Deno.env.get('TELEGRAM_ALLOWED_USER_IDS') || '')
    .split(',')
    .map(value => value.trim())
    .filter(Boolean)
);

const BUSINESS_TIME_ZONE = 'Atlantic/Canary';
const TELEGRAM_API = `https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}`;
const WEB_APP_AUTH_MAX_AGE_SECONDS = 60 * 60;
const SUPABASE_SERVER_KEY = namedEnvironmentKey(SUPABASE_SECRET_KEYS) ||
  SUPABASE_SERVICE_ROLE_KEY;

type JsonRecord = Record<string, unknown>;
type Period = 'today' | 'yesterday' | 'month' | `date:${string}` | `range:${string}:${string}`;

const MONTH_NUMBERS: Record<string, number> = {
  enero: 1,
  febrero: 2,
  marzo: 3,
  abril: 4,
  mayo: 5,
  junio: 6,
  julio: 7,
  agosto: 8,
  septiembre: 9,
  setiembre: 9,
  octubre: 10,
  noviembre: 11,
  diciembre: 12
};

function namedEnvironmentKey(raw: string, name = 'default') {
  try {
    const values = JSON.parse(raw) as Record<string, string>;
    return String(values?.[name] || '');
  } catch {
    return '';
  }
}

function supabaseApiHeaders(key: string): Record<string, string> {
  const headers: Record<string, string> = { apikey: key };
  if (!key.startsWith('sb_secret_') && !key.startsWith('sb_publishable_')) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

export const mainKeyboard = {
  inline_keyboard: [
    ...(TELEGRAM_WEB_APP_URL
      ? [[{ text: '📱 Abrir panel', web_app: { url: TELEGRAM_WEB_APP_URL } }]]
      : []),
    [
      { text: '📊 Hoy', callback_data: 'summary:today' },
      { text: '📅 Ayer', callback_data: 'summary:yesterday' }
    ],
    [
      { text: '🗓 Este mes', callback_data: 'summary:month' },
      { text: '🏆 Top', callback_data: 'picker:top' }
    ],
    [
      { text: '💶 Caja', callback_data: 'picker:cash' },
      { text: '🗑️ Vaciados', callback_data: 'picker:voids' }
    ],
    [
      { text: '🔎 Buscar producto', callback_data: 'prompt:product' },
      { text: 'ℹ️ Ayuda', callback_data: 'help:main' }
    ]
  ]
};

const PRODUCT_PROMPT_MARKER = '🔎 Buscar producto';
const DATE_PROMPT_MARKERS: Record<string, string> = {
  top: '🏆 Top · otra fecha',
  cash: '💶 Caja · otra fecha',
  voids: '🗑️ Vaciados · otra fecha'
};

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-telegram-bot-api-secret-token',
      'Access-Control-Allow-Methods': 'POST, OPTIONS'
    }
  });
}

function normalize(value = '') {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[¿?¡!,.;:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function localParts(value: Date | string) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(new Date(value));
  return Object.fromEntries(parts.map(part => [part.type, part.value]));
}

function localDateKey(value: Date | string) {
  const parts = localParts(value);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function shiftDateKey(dateKey: string, days: number) {
  const [year, month, day] = dateKey.split('-').map(Number);
  const shifted = new Date(Date.UTC(year, month - 1, day + days, 12));
  return shifted.toISOString().slice(0, 10);
}

function dateKeyFor(year: number, month: number, day: number) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return '';
  const candidate = new Date(Date.UTC(year, month - 1, day, 12));
  if (
    candidate.getUTCFullYear() !== year ||
    candidate.getUTCMonth() !== month - 1 ||
    candidate.getUTCDate() !== day
  ) return '';
  return [
    String(year).padStart(4, '0'),
    String(month).padStart(2, '0'),
    String(day).padStart(2, '0')
  ].join('-');
}

export function explicitDatePeriod(text: string, now: Date = new Date()): Period | null {
  const normalized = normalize(text);
  const todayParts = localParts(now);
  const currentYear = Number(todayParts.year);
  const currentMonth = Number(todayParts.month);

  const numeric = normalized.match(/\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{2,4}))?\b/);
  if (numeric) {
    const yearNumber = numeric[3]
      ? Number(numeric[3].length === 2 ? `20${numeric[3]}` : numeric[3])
      : currentYear;
    const key = dateKeyFor(yearNumber, Number(numeric[2]), Number(numeric[1]));
    return key ? `date:${key}` : null;
  }

  const monthNames = Object.keys(MONTH_NUMBERS).join('|');
  const named = normalized.match(
    new RegExp(`\\b(\\d{1,2})\\s+de\\s+(${monthNames})(?:\\s+de\\s+(\\d{4}))?\\b`)
  );
  if (named) {
    const key = dateKeyFor(
      Number(named[3] || currentYear),
      MONTH_NUMBERS[named[2]],
      Number(named[1])
    );
    return key ? `date:${key}` : null;
  }

  const dayOnly = normalized.match(/\b(?:el\s+)?dia\s+(\d{1,2})(?:\s+del\s+mes\s+pasado)?\b/);
  if (dayOnly) {
    const previousMonth = normalized.includes('mes pasado');
    const monthAnchor = previousMonth
      ? new Date(Date.UTC(currentYear, currentMonth - 2, 15))
      : new Date(Date.UTC(currentYear, currentMonth - 1, 15));
    const key = dateKeyFor(
      monthAnchor.getUTCFullYear(),
      monthAnchor.getUTCMonth() + 1,
      Number(dayOnly[1])
    );
    return key ? `date:${key}` : null;
  }

  return null;
}

export function periodFor(text: string): Period {
  const raw = String(text || '').toLowerCase();
  const normalized = normalize(text);
  const explicit = explicitDatePeriod(text);
  if (explicit) return explicit;
  if (normalized.includes('ayer') || raw.endsWith(':yesterday')) return 'yesterday';
  if (
    normalized.includes('mes') ||
    normalized.includes('mensual') ||
    raw.endsWith(':month')
  ) return 'month';
  return 'today';
}

export function periodLabel(period: Period) {
  if (period.startsWith('range:')) {
    const { from, to } = periodDateRange(period);
    const format = (date: string) => new Intl.DateTimeFormat('es-ES', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC'
    }).format(new Date(`${date}T12:00:00Z`));
    return from === to ? `el ${format(from)}` : `del ${format(from)} al ${format(to)}`;
  }
  if (period.startsWith('date:')) {
    const [year, month, day] = period.slice(5).split('-').map(Number);
    return `el ${new Intl.DateTimeFormat('es-ES', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC'
    }).format(new Date(Date.UTC(year, month - 1, day, 12)))}`;
  }
  if (period === 'yesterday') return 'ayer';
  if (period === 'month') return 'este mes';
  return 'hoy';
}

export function belongsToPeriod(value: string, period: Period) {
  const rowKey = localDateKey(value);
  const today = localDateKey(new Date());
  if (period.startsWith('range:')) {
    const { from, to } = periodDateRange(period);
    return rowKey >= from && rowKey <= to;
  }
  if (period.startsWith('date:')) return rowKey === period.slice(5);
  if (period === 'yesterday') return rowKey === shiftDateKey(today, -1);
  if (period === 'month') return rowKey.slice(0, 7) === today.slice(0, 7);
  return rowKey === today;
}

function periodDateRange(period: Period) {
  const today = localDateKey(new Date());
  if (period.startsWith('range:')) {
    const [, from, to] = period.split(':');
    return { from, to };
  }
  if (period.startsWith('date:')) {
    const date = period.slice(5);
    return { from: date, to: date };
  }
  if (period === 'yesterday') {
    const yesterday = shiftDateKey(today, -1);
    return { from: yesterday, to: yesterday };
  }
  if (period === 'month') return { from: `${today.slice(0, 7)}-01`, to: today };
  return { from: today, to: today };
}

function money(value: number) {
  return new Intl.NumberFormat('es-ES', {
    style: 'currency',
    currency: 'EUR',
    minimumFractionDigits: 2
  }).format(Number(value || 0));
}

function round(value: number) {
  return Number(Number(value || 0).toFixed(2));
}

function escapeHtml(value: unknown) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function bytesToHex(bytes: ArrayBuffer) {
  return [...new Uint8Array(bytes)]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('');
}

async function hmacSha256(key: Uint8Array, value: string) {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    key,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return await crypto.subtle.sign(
    'HMAC',
    cryptoKey,
    new TextEncoder().encode(value)
  );
}

function constantTimeHexEqual(left: string, right: string) {
  if (left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return difference === 0;
}

export async function validateTelegramWebAppData(initData: string, now = new Date()) {
  if (!initData || initData.length > 10000) {
    throw new Error('Autorización de Telegram no válida.');
  }

  const params = new URLSearchParams(initData);
  const receivedHash = params.get('hash') || '';
  if (!/^[a-f0-9]{64}$/i.test(receivedHash)) {
    throw new Error('Autorización de Telegram no válida.');
  }

  params.delete('hash');
  const dataCheckString = [...params.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${value}`)
    .join('\n');
  const secretKey = new Uint8Array(await hmacSha256(
    new TextEncoder().encode('WebAppData'),
    TELEGRAM_BOT_TOKEN
  ));
  const calculatedHash = bytesToHex(await hmacSha256(secretKey, dataCheckString));
  if (!constantTimeHexEqual(calculatedHash.toLowerCase(), receivedHash.toLowerCase())) {
    throw new Error('Autorización de Telegram no válida.');
  }

  const authDate = Number(params.get('auth_date') || 0);
  const ageSeconds = Math.floor(now.getTime() / 1000) - authDate;
  if (!Number.isInteger(authDate) || ageSeconds < -300 || ageSeconds > WEB_APP_AUTH_MAX_AGE_SECONDS) {
    throw new Error('La sesión de Telegram ha caducado. Vuelve a abrir el panel.');
  }

  let user: JsonRecord;
  try {
    user = JSON.parse(params.get('user') || '') as JsonRecord;
  } catch {
    throw new Error('Usuario de Telegram no válido.');
  }
  const userId = String(user.id || '');
  if (!TELEGRAM_ALLOWED_USER_IDS.has(userId)) {
    throw new Error('Este usuario no está autorizado para consultar el TPV.');
  }
  return { userId, user };
}

function paymentBucket(method: string) {
  const value = normalize(method);
  if (value.includes('efectivo')) return 'cash';
  if (value.includes('regalo') || value.includes('gift')) return 'gift';
  return 'card';
}

async function rest(path: string, params: Record<string, string>) {
  const url = new URL(`${SUPABASE_URL}/rest/v1/${path}`);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  const response = await fetch(url, {
    headers: supabaseApiHeaders(SUPABASE_SERVER_KEY)
  });
  if (!response.ok) {
    console.error('[telegram-sales-bot] Supabase', response.status, await response.text());
    throw new Error('No se pudieron consultar las ventas.');
  }
  return await response.json() as JsonRecord[];
}

async function auditRest(
  path: string,
  params: Record<string, string> = {},
  init: RequestInit = {}
) {
  const url = new URL(`${AUDIT_SUPABASE_URL}/rest/v1/${path}`);
  Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, value));
  const response = await fetch(url, {
    ...init,
    headers: {
      ...supabaseApiHeaders(AUDIT_SUPABASE_SECRET_KEY),
      'Content-Type': 'application/json',
      ...(init.headers || {})
    }
  });
  if (!response.ok) {
    console.error('[telegram-sales-bot] Auditoría', response.status, await response.text());
    throw new Error('No se pudo consultar el registro de auditoría.');
  }
  if (response.status === 204) return null;
  return await response.json();
}

async function loadVoidOrders(period: Period, countedOnly = true) {
  const { from, to } = periodDateRange(period);
  return await auditRest('voided_orders', {
    select: 'event_id,total_amount,item_units,business_date,counts_in_statistics',
    business_date: from === to ? `eq.${from}` : `gte.${from}`,
    ...(from === to ? {} : { and: `(business_date.lte.${to})` }),
    ...(countedOnly ? { counts_in_statistics: 'eq.true' } : {}),
    order: 'occurred_at.desc',
    limit: '5000'
  }) as JsonRecord[];
}

export async function loadVoidLines(period: Period) {
  const orders = await loadVoidOrders(period);
  const eventIds = orders.map(row => String(row.event_id)).filter(Boolean);
  if (eventIds.length === 0) return [];
  const chunks: string[][] = [];
  for (let index = 0; index < eventIds.length; index += 100) {
    chunks.push(eventIds.slice(index, index + 100));
  }
  const results = await Promise.all(chunks.map(ids => auditRest('voided_order_lines', {
    select: 'event_id,item_id,product_key,name,quantity,total_amount,selected_options',
    event_id: `in.(${ids.map(id => `"${id.replaceAll('"', '')}"`).join(',')})`,
    limit: '10000'
  }) as Promise<JsonRecord[]>));
  return results.flat();
}

export function validatedDateRange(rawFrom: unknown, rawTo: unknown) {
  const today = localDateKey(new Date());
  const defaultFrom = `${today.slice(0, 7)}-01`;
  const from = String(rawFrom || defaultFrom);
  const to = String(rawTo || today);
  const validDate = (value: string) => {
    const [year, month, day] = value.split('-').map(Number);
    return dateKeyFor(year, month, day) === value;
  };
  if (!validDate(from) || !validDate(to) || from > to) {
    throw new Error('El intervalo de fechas no es válido.');
  }
  const span = Math.floor(
    (Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000
  );
  if (span > 1826) {
    throw new Error('El intervalo máximo es de cinco años.');
  }
  return { from, to };
}

async function loadVoidRangeRows(
  from: string,
  to: string,
  select: string,
  limit: number,
  offset: number
) {
  return await auditRest('voided_orders', {
    select,
    business_date: from === to ? `eq.${from}` : `gte.${from}`,
    ...(from === to ? {} : { and: `(business_date.lte.${to})` }),
    order: 'occurred_at.desc',
    limit: String(limit),
    offset: String(offset)
  }) as JsonRecord[];
}

async function loadVoidRangeSummary(from: string, to: string) {
  const batchSize = 1000;
  const maximumRows = 10000;
  const totals = { counted: 0, excluded: 0, amount: 0, units: 0, truncated: false };

  for (let offset = 0; offset < maximumRows; offset += batchSize) {
    const rows = await loadVoidRangeRows(
      from,
      to,
      'event_id,total_amount,item_units,counts_in_statistics',
      batchSize,
      offset
    );
    rows.forEach(order => {
      if (order.counts_in_statistics === false) {
        totals.excluded += 1;
        return;
      }
      totals.counted += 1;
      totals.amount += Number(order.total_amount || 0);
      totals.units += Number(order.item_units || 0);
    });
    if (rows.length < batchSize) break;
    if (offset + batchSize >= maximumRows) totals.truncated = true;
  }

  return {
    ...totals,
    amount: round(totals.amount),
    units: Number(totals.units.toFixed(3))
  };
}

export async function loadVoidHistory(rawFrom: unknown, rawTo: unknown, rawPage: unknown) {
  const { from, to } = validatedDateRange(rawFrom, rawTo);
  const page = Math.max(0, Math.min(500, Math.floor(Number(rawPage) || 0)));
  const pageSize = 20;
  const [pageRows, summary] = await Promise.all([
    loadVoidRangeRows(
      from,
      to,
      'event_id,occurred_at,business_date,order_name,order_type,staff_name,total_amount,item_units,counts_in_statistics,statistics_excluded_at,statistics_excluded_by',
      pageSize + 1,
      page * pageSize
    ),
    loadVoidRangeSummary(from, to)
  ]);
  const hasMore = pageRows.length > pageSize;
  const orders = pageRows.slice(0, pageSize);
  const eventIds = orders.map(order => String(order.event_id)).filter(Boolean);
  const lines = eventIds.length
    ? await auditRest('voided_order_lines', {
      select: 'event_id,line_index,item_id,product_key,name,quantity,total_amount,selected_options',
      event_id: `in.(${eventIds.map(id => `"${id.replaceAll('"', '')}"`).join(',')})`,
      order: 'event_id.asc,line_index.asc',
      limit: '2000'
    }) as JsonRecord[]
    : [];
  const linesByEvent = new Map<string, JsonRecord[]>();
  lines.forEach(line => {
    const eventId = String(line.event_id || '');
    const current = linesByEvent.get(eventId) || [];
    current.push(line);
    linesByEvent.set(eventId, current);
  });

  return {
    from,
    to,
    page,
    pageSize,
    hasMore,
    summary,
    orders: orders.map(order => ({
      ...order,
      lines: linesByEvent.get(String(order.event_id)) || []
    }))
  };
}

async function recordVoidEvent(event: JsonRecord) {
  return await auditRest('rpc/record_voided_order', {}, {
    method: 'POST',
    body: JSON.stringify({ p_event: event })
  }) as JsonRecord;
}

export async function setVoidStatisticsStatus(
  eventId: string,
  countsInStatistics: boolean,
  actor: string
) {
  if (!/^EMPTY-[A-Za-z0-9-]{8,80}$/.test(eventId)) {
    throw new Error('Identificador de vaciado no válido.');
  }
  const rows = await auditRest('voided_orders', {
    select: 'event_id,counts_in_statistics',
    event_id: `eq.${eventId}`
  }, {
    method: 'PATCH',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({
      counts_in_statistics: countsInStatistics,
      statistics_excluded_at: countsInStatistics ? null : new Date().toISOString(),
      statistics_excluded_by: countsInStatistics ? null : actor.slice(0, 80)
    })
  }) as JsonRecord[];
  if (!Array.isArray(rows) || rows.length !== 1) {
    throw new Error('No se encontró el vaciado.');
  }
  return rows[0];
}

async function loadSales(period: Period) {
  const { from, to } = periodDateRange(period);
  const since = `${shiftDateKey(from, -1)}T22:00:00.000Z`;
  const until = `${shiftDateKey(to, 1)}T02:00:00.000Z`;
  const batchSize = 1000;
  const maximumRows = 25000;
  const rows: JsonRecord[] = [];
  for (let offset = 0; offset <= maximumRows; offset += batchSize) {
    const batch = await rest('sales', {
      select: 'id,type,total_amount,payment_method,closed_at,created_at,payload',
      closed_at: `gte.${since}`,
      and: `(closed_at.lte.${until})`,
      order: 'closed_at.desc',
      limit: String(batchSize),
      offset: String(offset)
    });
    rows.push(...batch);
    if (batch.length < batchSize) break;
    if (offset + batchSize >= maximumRows) {
      throw new Error('El intervalo contiene demasiadas ventas. Acota las fechas para obtener un resumen exacto.');
    }
  }
  return rows.filter(row => {
    const payload = (row.payload || {}) as JsonRecord;
    const occurredAt = String(payload.createdAt || row.closed_at || row.created_at || '');
    return payload.voided !== true && occurredAt && belongsToPeriod(occurredAt, period);
  });
}

// Read-only, daily aggregate for the watch. Freeze the date once so that requests
// spanning midnight cannot combine sales and voids from different days.
export async function loadWatchSummary(now = new Date()) {
  const date = localDateKey(now);
  const [sales, voids] = await Promise.all([
    loadSales(`date:${date}`),
    loadVoidRangeSummary(date, date)
  ]);
  if (voids.truncated) throw new Error('Resumen de vaciados incompleto.');
  const summary = summarize(sales);
  return {
    fecha: date,
    zonaHoraria: BUSINESS_TIME_ZONE,
    actualizado: now.toISOString(),
    vendido: money(summary.net),
    vaciado: money(voids.amount),
    vendidoImporte: summary.net,
    vaciadoImporte: voids.amount,
    ...summarizeWatchPayments(sales),
    tickets: summary.tickets,
    vaciados: voids.counted
  };
}

export async function loadDetails(period: Period) {
  const sales = await loadSales(period);
  const saleIds = sales.map(row => String(row.id)).filter(Boolean);
  if (saleIds.length === 0) return { sales, lines: [], payments: [] };

  const chunks: string[][] = [];
  for (let index = 0; index < saleIds.length; index += 100) {
    chunks.push(saleIds.slice(index, index + 100));
  }

  const lines: JsonRecord[] = [];
  const payments: JsonRecord[] = [];
  for (let index = 0; index < chunks.length; index += 10) {
    const group = chunks.slice(index, index + 10);
    const results = await Promise.all(group.flatMap(ids => {
      const idFilter = `in.(${ids.map(id => `"${id.replaceAll('"', '')}"`).join(',')})`;
      return [
        rest('sale_lines', {
          select: 'sale_id,item_id,name,quantity,total_amount,selected_options',
          sale_id: idFilter,
          limit: '10000'
        }),
        rest('sale_payments', {
          select: 'sale_id,method,amount',
          sale_id: idFilter,
          limit: '10000'
        })
      ];
    }));
    results.forEach((rows, resultIndex) =>
      (resultIndex % 2 === 0 ? lines : payments).push(...rows)
    );
  }
  return { sales, lines, payments };
}

function summarize(sales: JsonRecord[], payments: JsonRecord[] = []) {
  const saleIds = new Set(
    sales.filter(row => String(row.type || 'sale') !== 'refund').map(row => String(row.id))
  );
  const refundRows = sales.filter(row => String(row.type || '') === 'refund');
  const gross = sales
    .filter(row => String(row.type || 'sale') !== 'refund')
    .reduce((sum, row) => sum + Number(row.total_amount || 0), 0);
  const refunds = refundRows.reduce((sum, row) => sum + Math.abs(Number(row.total_amount || 0)), 0);
  const paymentTotals = { cash: 0, card: 0, gift: 0 };

  if (payments.length > 0) {
    payments
      .filter(row => saleIds.has(String(row.sale_id)))
      .forEach(row => {
        paymentTotals[paymentBucket(String(row.method || ''))] += Number(row.amount || 0);
      });
  } else {
    sales.filter(row => saleIds.has(String(row.id))).forEach(row => {
      const payload = (row.payload || {}) as JsonRecord;
      const rowPayments = Array.isArray(payload.payments) ? payload.payments as JsonRecord[] : [];
      if (rowPayments.length > 0) {
        rowPayments.forEach(payment => {
          const amount = Number(payment.amount ?? payment.saleAmount ?? 0);
          paymentTotals[paymentBucket(String(payment.method || ''))] += amount;
        });
      } else {
        paymentTotals[paymentBucket(String(row.payment_method || ''))] += Number(row.total_amount || 0);
      }
    });
  }

  const tickets = saleIds.size;
  const net = gross - refunds;
  return {
    tickets,
    gross: round(gross),
    refunds: round(refunds),
    net: round(net),
    average: tickets ? round(net / tickets) : 0,
    payments: {
      cash: round(paymentTotals.cash),
      card: round(paymentTotals.card),
      gift: round(paymentTotals.gift)
    }
  };
}

export function summarizePancakeToppings(
  sales: JsonRecord[],
  lines: JsonRecord[],
  voidLines: JsonRecord[] = []
) {
  const completedSaleIds = new Set(
    sales
      .filter(row => String(row.type || 'sale') !== 'refund')
      .map(row => String(row.id))
  );
  const soldPancakeLines = lines.filter(row =>
    completedSaleIds.has(String(row.sale_id)) && normalize(String(row.name || '')).includes('pancake')
  );
  const voidPancakeLines = voidLines.filter(row =>
    normalize(String(row.name || '')).includes('pancake')
  );
  const soldPancakeServings = soldPancakeLines.reduce(
    (sum, row) => sum + Math.max(0, Number(row.quantity || 0)),
    0
  );
  const voidPancakeServings = voidPancakeLines.reduce(
    (sum, row) => sum + Math.max(0, Number(row.quantity || 0)),
    0
  );
  const pancakeServings = soldPancakeServings + voidPancakeServings;
  const toppings = new Map<string, {
    name: string;
    soldUnits: number;
    voidUnits: number;
    soldAmount: number;
    voidAmount: number;
  }>();
  const addTopping = (name: string, units: number, amount: number, isVoid: boolean) => {
    const normalizedName = normalize(name);
    const isPlain = ['plane', 'plain', 'sin topping', 'sin toppings'].includes(normalizedName);
    const label = isPlain ? 'Sin Topping' : String(name || 'Topping').trim();
    const key = isPlain ? 'sin-topping' : normalize(label);
    const current = toppings.get(key) || {
      name: label,
      soldUnits: 0,
      voidUnits: 0,
      soldAmount: 0,
      voidAmount: 0
    };
    if (isVoid) {
      current.voidUnits += units;
      current.voidAmount += amount;
    } else {
      current.soldUnits += units;
      current.soldAmount += amount;
    }
    toppings.set(key, current);
  };

  const addLineToppings = (line: JsonRecord, isVoid: boolean) => {
    const lineQuantity = Math.max(0, Number(line.quantity || 0));
    const selectedOptions = Array.isArray(line.selected_options)
      ? line.selected_options as JsonRecord[]
      : [];
    if (selectedOptions.length === 0) {
      addTopping('Sin Topping', lineQuantity, 0, isVoid);
      return;
    }
    selectedOptions.forEach(option => {
      const optionQuantity = Math.max(0, Number(option.qty ?? option.quantity ?? 1));
      const units = lineQuantity * optionQuantity;
      addTopping(
        String(option.name || 'Topping'),
        units,
        units * Math.max(0, Number(option.price || 0)),
        isVoid
      );
    });
  };
  soldPancakeLines.forEach(line => addLineToppings(line, false));
  voidPancakeLines.forEach(line => addLineToppings(line, true));

  return {
    pancakeServings: Number(pancakeServings.toFixed(3)),
    soldPancakeServings: Number(soldPancakeServings.toFixed(3)),
    voidPancakeServings: Number(voidPancakeServings.toFixed(3)),
    items: [...toppings.values()]
      .map(item => {
        const units = item.soldUnits + item.voidUnits;
        return {
          name: item.name,
          soldUnits: Number(item.soldUnits.toFixed(3)),
          voidUnits: Number(item.voidUnits.toFixed(3)),
          units: Number(units.toFixed(3)),
          percentage: pancakeServings ? round(units / pancakeServings * 100) : 0,
          soldAmount: round(item.soldAmount),
          voidAmount: round(item.voidAmount),
          amount: round(item.soldAmount + item.voidAmount)
        };
      })
      .sort((left, right) => right.units - left.units || left.name.localeCompare(right.name, 'es'))
  };
}

function canonicalModifierName(rawName: string, productName: string) {
  const value = normalize(rawName);
  const isPancake = normalize(productName).includes('pancake');
  if (['plane', 'plain', 'sin topping', 'sin toppings', 'sin modificador'].includes(value)) {
    return isPancake ? 'Sin Topping' : 'Sin modificador';
  }
  const aliases: Record<string, string> = {
    frio: 'Frío',
    'sin nata': 'Sin Nata',
    'leche avena': 'Leche de Avena',
    'leche de avena': 'Leche de Avena',
    caloente: 'Caliente',
    caliente: 'Caliente'
  };
  return aliases[value] || String(rawName || 'Modificador').trim();
}

type ModifierAggregate = {
  key: string;
  name: string;
  soldUnits: number;
  voidUnits: number;
  units: number;
  soldAmount: number;
  voidAmount: number;
  amount: number;
};

type ProductModifierAggregate = {
  key: string;
  name: string;
  soldUnits: number;
  voidUnits: number;
  units: number;
  hasObservedModifiers: boolean;
  modifiers: Map<string, ModifierAggregate>;
};

export function aggregateProductModifiers(
  sales: JsonRecord[],
  lines: JsonRecord[],
  voidLines: JsonRecord[] = []
) {
  const completedSaleIds = new Set(
    sales
      .filter(row => String(row.type || 'sale') !== 'refund')
      .map(row => String(row.id))
  );
  const products = new Map<string, ProductModifierAggregate>();

  const addLine = (line: JsonRecord, isVoid: boolean) => {
    if (!isVoid && !completedSaleIds.has(String(line.sale_id))) return;
    const productName = String(line.name || 'Artículo').trim();
    const productKey = normalize(productName);
    const lineQuantity = Math.max(0, Number(line.quantity || 0));
    const product = products.get(productKey) || {
      key: productKey,
      name: productName,
      soldUnits: 0,
      voidUnits: 0,
      units: 0,
      hasObservedModifiers: false,
      modifiers: new Map<string, ModifierAggregate>()
    };
    if (isVoid) product.voidUnits += lineQuantity;
    else product.soldUnits += lineQuantity;
    product.units = product.soldUnits + product.voidUnits;
    const selectedOptions = Array.isArray(line.selected_options)
      ? line.selected_options as JsonRecord[]
      : [];
    if (selectedOptions.length > 0) product.hasObservedModifiers = true;
    const options = selectedOptions.length > 0
      ? selectedOptions
      : [{ name: normalize(productName).includes('pancake') ? 'Sin Topping' : 'Sin modificador', qty: 1, price: 0 }];

    options.forEach(option => {
      const modifierName = canonicalModifierName(String(option.name || ''), productName);
      const modifierKey = normalize(modifierName);
      const optionQuantity = Math.max(0, Number(option.qty ?? option.quantity ?? 1));
      const units = lineQuantity * optionQuantity;
      const modifier = product.modifiers.get(modifierKey) || {
        key: modifierKey,
        name: modifierName,
        soldUnits: 0,
        voidUnits: 0,
        units: 0,
        soldAmount: 0,
        voidAmount: 0,
        amount: 0
      };
      const amount = units * Math.max(0, Number(option.price || 0));
      if (isVoid) {
        modifier.voidUnits += units;
        modifier.voidAmount += amount;
      } else {
        modifier.soldUnits += units;
        modifier.soldAmount += amount;
      }
      modifier.units = modifier.soldUnits + modifier.voidUnits;
      modifier.amount = modifier.soldAmount + modifier.voidAmount;
      product.modifiers.set(modifierKey, modifier);
    });
    products.set(productKey, product);
  };
  lines.forEach(line => addLine(line, false));
  voidLines.forEach(line => addLine(line, true));

  return products;
}

function percentageChange(current: number, previous: number) {
  if (previous === 0) return current > 0 ? null : 0;
  return round((current - previous) / previous * 100);
}

export function compareProductModifiers(
  current: Map<string, ProductModifierAggregate>,
  previous: Map<string, ProductModifierAggregate>
) {
  const productKeys = new Set([...current.keys(), ...previous.keys()]);
  return [...productKeys]
    .filter(key => current.get(key)?.hasObservedModifiers || previous.get(key)?.hasObservedModifiers)
    .map(key => {
      const currentProduct = current.get(key);
      const previousProduct = previous.get(key);
      const currentUnits = currentProduct?.units || 0;
      const previousUnits = previousProduct?.units || 0;
      const modifierKeys = new Set([
        ...(currentProduct?.modifiers.keys() || []),
        ...(previousProduct?.modifiers.keys() || [])
      ]);
      const modifiers = [...modifierKeys].map(modifierKey => {
        const currentModifier = currentProduct?.modifiers.get(modifierKey);
        const previousModifier = previousProduct?.modifiers.get(modifierKey);
        const units = currentModifier?.units || 0;
        const previousModifierUnits = previousModifier?.units || 0;
        return {
          key: modifierKey,
          name: currentModifier?.name || previousModifier?.name || 'Modificador',
          soldUnits: Number((currentModifier?.soldUnits || 0).toFixed(3)),
          voidUnits: Number((currentModifier?.voidUnits || 0).toFixed(3)),
          units: Number(units.toFixed(3)),
          previousUnits: Number(previousModifierUnits.toFixed(3)),
          percentage: currentUnits ? round(units / currentUnits * 100) : 0,
          trendPercentage: percentageChange(units, previousModifierUnits),
          amount: round(currentModifier?.amount || 0)
        };
      }).sort((left, right) => right.units - left.units || left.name.localeCompare(right.name, 'es'));
      return {
        key,
        name: currentProduct?.name || previousProduct?.name || 'Artículo',
        soldUnits: Number((currentProduct?.soldUnits || 0).toFixed(3)),
        voidUnits: Number((currentProduct?.voidUnits || 0).toFixed(3)),
        units: Number(currentUnits.toFixed(3)),
        previousUnits: Number(previousUnits.toFixed(3)),
        trendPercentage: percentageChange(currentUnits, previousUnits),
        modifiers
      };
    })
    .sort((left, right) => right.units - left.units || left.name.localeCompare(right.name, 'es'));
}

export async function loadModifierAnalysis(rawFrom?: unknown, rawTo?: unknown) {
  const { from, to } = validatedDateRange(rawFrom, rawTo);
  const days = Math.floor(
    (Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000
  ) + 1;
  const previousTo = shiftDateKey(from, -1);
  const previousFrom = shiftDateKey(previousTo, -(days - 1));
  const [currentDetails, previousDetails, currentVoidLines, previousVoidLines] = await Promise.all([
    loadDetails(`range:${from}:${to}`),
    loadDetails(`range:${previousFrom}:${previousTo}`),
    loadVoidLines(`range:${from}:${to}`),
    loadVoidLines(`range:${previousFrom}:${previousTo}`)
  ]);
  const current = aggregateProductModifiers(currentDetails.sales, currentDetails.lines, currentVoidLines);
  const previous = aggregateProductModifiers(previousDetails.sales, previousDetails.lines, previousVoidLines);
  return {
    from,
    to,
    previousFrom,
    previousTo,
    products: compareProductModifiers(current, previous)
  };
}

export function webPeriod(value: unknown, rawFrom?: unknown, rawTo?: unknown): Period {
  const period = String(value || 'today');
  if (period === 'range') {
    const { from, to } = validatedDateRange(rawFrom, rawTo);
    return `range:${from}:${to}`;
  }
  if (period === 'today' || period === 'yesterday' || period === 'month') return period;
  if (period.startsWith('date:')) {
    const date = period.slice(5);
    const [year, month, day] = date.split('-').map(Number);
    if (dateKeyFor(year, month, day) === date) return `date:${date}`;
  }
  throw new Error('El periodo solicitado no es válido.');
}

export async function loadWebOverview(rawPeriod: unknown, rawFrom?: unknown, rawTo?: unknown) {
  const period = webPeriod(rawPeriod, rawFrom, rawTo);
  const [{ sales, lines, payments }, allVoidOrders, voidLines] = await Promise.all([
    loadDetails(period),
    loadVoidOrders(period, false),
    loadVoidLines(period)
  ]);
  const salesSummary = summarize(sales, payments);
  const countedVoidOrders = allVoidOrders.filter(order => order.counts_in_statistics !== false);
  const voidSummary = countedVoidOrders.reduce((result, order) => {
    result.amount += Number(order.total_amount || 0);
    result.units += Number(order.item_units || 0);
    return result;
  }, { amount: 0, units: 0 });

  return {
    period,
    label: periodLabel(period),
    sales: salesSummary,
    voids: {
      counted: countedVoidOrders.length,
      excluded: allVoidOrders.length - countedVoidOrders.length,
      amount: round(voidSummary.amount),
      units: Number(voidSummary.units.toFixed(3))
    },
    toppings: summarizePancakeToppings(sales, lines, voidLines),
    top: combinedProductRows(sales, lines, voidLines)
      .filter(row => row.quantity > 0)
      .slice(0, 10)
      .map(row => ({
        ...row,
        soldTotal: round(row.soldTotal),
        voidTotal: round(row.voidTotal),
        total: round(row.total)
      }))
  };
}

async function handleWebApp(body: JsonRecord) {
  let identity: { userId: string; user: JsonRecord };
  try {
    identity = await validateTelegramWebAppData(String(body.initData || ''));
  } catch (error) {
    return jsonResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'Acceso no autorizado.'
    }, 401);
  }

  try {
    const action = String(body.action || 'overview');
    if (action === 'overview') {
      return jsonResponse({
        ok: true,
        user: {
          id: identity.userId,
          firstName: String(identity.user.first_name || '').slice(0, 80)
        },
        data: await loadWebOverview(body.period, body.from, body.to)
      });
    }
    if (action === 'void_history') {
      return jsonResponse({
        ok: true,
        data: await loadVoidHistory(body.from, body.to, body.page)
      });
    }
    if (action === 'modifier_analysis') {
      return jsonResponse({
        ok: true,
        data: await loadModifierAnalysis(body.from, body.to)
      });
    }
    return jsonResponse({ ok: false, error: 'Acción no reconocida.' }, 400);
  } catch (error) {
    console.error('[telegram-sales-bot] Error en la Mini App', error);
    return jsonResponse({
      ok: false,
      error: error instanceof Error ? error.message : 'No se pudo cargar el panel.'
    }, 400);
  }
}

function summaryMessage(period: Period, sales: JsonRecord[]) {
  const summary = summarize(sales);
  return [
    `📊 <b>Ventas ${periodLabel(period)}</b>`,
    '',
    `Neto: <b>${money(summary.net)}</b>`,
    `Tickets: <b>${summary.tickets}</b>`,
    `Ticket medio: <b>${money(summary.average)}</b>`,
    summary.refunds ? `Bruto: ${money(summary.gross)} · Devoluciones: ${money(summary.refunds)}` : ''
  ].filter(Boolean).join('\n');
}

function cashMessage(period: Period, sales: JsonRecord[], payments: JsonRecord[]) {
  const summary = summarize(sales, payments);
  return [
    `💶 <b>Cobros ${periodLabel(period)}</b>`,
    '',
    `Efectivo: <b>${money(summary.payments.cash)}</b>`,
    `Tarjeta: <b>${money(summary.payments.card)}</b>`,
    `Tarjeta regalo: <b>${money(summary.payments.gift)}</b>`,
    `Total registrado: <b>${money(
      summary.payments.cash + summary.payments.card + summary.payments.gift
    )}</b>`
  ].join('\n');
}

function productRows(sales: JsonRecord[], lines: JsonRecord[]) {
  const direction = new Map(
    sales.map(row => [String(row.id), String(row.type || 'sale') === 'refund' ? -1 : 1])
  );
  const grouped = new Map<string, { name: string; quantity: number; total: number }>();
  lines.forEach(line => {
    const multiplier = direction.get(String(line.sale_id));
    if (!multiplier) return;
    const key = normalize(String(line.name || 'Artículo'));
    const current = grouped.get(key) || {
      name: String(line.name || 'Artículo'),
      quantity: 0,
      total: 0
    };
    current.quantity += multiplier * Number(line.quantity || 0);
    current.total += multiplier * Number(line.total_amount || 0);
    grouped.set(key, current);
  });
  return [...grouped.values()].sort((a, b) => b.quantity - a.quantity);
}

function voidProductRows(lines: JsonRecord[]) {
  const grouped = new Map<string, { name: string; quantity: number; total: number }>();
  lines.forEach(line => {
    const key = String(line.product_key || normalize(String(line.name || 'Artículo')));
    const current = grouped.get(key) || {
      name: String(line.name || 'Artículo'),
      quantity: 0,
      total: 0
    };
    current.quantity += Number(line.quantity || 0);
    current.total += Number(line.total_amount || 0);
    grouped.set(key, current);
  });
  return [...grouped.values()].sort((a, b) => b.quantity - a.quantity);
}

export function combinedProductRows(
  sales: JsonRecord[],
  lines: JsonRecord[],
  voidLines: JsonRecord[]
) {
  const grouped = new Map<string, {
    name: string;
    soldQuantity: number;
    soldTotal: number;
    voidQuantity: number;
    voidTotal: number;
    quantity: number;
    total: number;
  }>();

  productRows(sales, lines).forEach(row => {
    const key = normalize(row.name);
    grouped.set(key, {
      name: row.name,
      soldQuantity: row.quantity,
      soldTotal: row.total,
      voidQuantity: 0,
      voidTotal: 0,
      quantity: row.quantity,
      total: row.total
    });
  });

  voidProductRows(voidLines).forEach(row => {
    const key = normalize(row.name);
    const current = grouped.get(key) || {
      name: row.name,
      soldQuantity: 0,
      soldTotal: 0,
      voidQuantity: 0,
      voidTotal: 0,
      quantity: 0,
      total: 0
    };
    current.voidQuantity += row.quantity;
    current.voidTotal += row.total;
    current.quantity += row.quantity;
    current.total += row.total;
    grouped.set(key, current);
  });

  return [...grouped.values()].sort((a, b) => b.quantity - a.quantity);
}

export function topMessage(
  period: Period,
  sales: JsonRecord[],
  lines: JsonRecord[],
  voidLines: JsonRecord[]
) {
  const rows = combinedProductRows(sales, lines, voidLines)
    .filter(row => row.quantity > 0)
    .slice(0, 10);
  if (!rows.length) return `No hay artículos vendidos ni vaciados ${periodLabel(period)}.`;
  return [
    `🏆 <b>Top de artículos ${periodLabel(period)}</b>`,
    '',
    ...rows.map((row, index) =>
      `${index + 1}. <b>${escapeHtml(row.name)}</b> — <b>${row.quantity.toLocaleString('es-ES')} uds.</b> · ${money(row.total)}` +
      ` (${row.soldQuantity.toLocaleString('es-ES')} vendidas + ${row.voidQuantity.toLocaleString('es-ES')} vaciadas)`
    )
  ].join('\n');
}

function matchingProducts(
  query: string,
  rows: Array<{ name: string; quantity: number; total: number }>
) {
  const words = normalize(query).split(' ').filter(word => word.length > 1);
  return rows.filter(row => {
    const name = normalize(row.name);
    return words.every(word => name.includes(word));
  });
}

export function productMessage(
  query: string,
  period: Period,
  sales: JsonRecord[],
  lines: JsonRecord[],
  voidLines: JsonRecord[]
) {
  const saleMatches = matchingProducts(query, productRows(sales, lines));
  const voidMatches = matchingProducts(query, voidProductRows(voidLines));
  if (!saleMatches.length && !voidMatches.length) {
    return `No encontré ventas ni vaciados de “${escapeHtml(query)}” ${periodLabel(period)}. Prueba con una parte más corta del nombre.`;
  }
  const soldQuantity = saleMatches.reduce((sum, row) => sum + row.quantity, 0);
  const soldTotal = saleMatches.reduce((sum, row) => sum + row.total, 0);
  const voidQuantity = voidMatches.reduce((sum, row) => sum + row.quantity, 0);
  const voidTotal = voidMatches.reduce((sum, row) => sum + row.total, 0);
  const names = [...new Set([...saleMatches, ...voidMatches].map(row => row.name))];
  return [
    `🔎 <b>${escapeHtml(query)}</b> · ${periodLabel(period)}`,
    '',
    `Ventas cobradas: <b>${soldQuantity.toLocaleString('es-ES')} uds.</b> · <b>${money(soldTotal)}</b>`,
    `Vaciados: <b>${voidQuantity.toLocaleString('es-ES')} uds.</b> · <b>${money(voidTotal)}</b>`,
    `Total registrado: <b>${(soldQuantity + voidQuantity).toLocaleString('es-ES')} uds.</b> · <b>${money(soldTotal + voidTotal)}</b>`,
    names.length > 1
      ? `Coincidencias: ${names.slice(0, 5).map(name => escapeHtml(name)).join(', ')}`
      : ''
  ].filter(Boolean).join('\n');
}

function helpMessage() {
  return [
    '👋 <b>Asistente privado de Esencia</b>',
    '',
    TELEGRAM_WEB_APP_URL ? 'Pulsa <b>Abrir panel</b> para ver el histórico completo y el detalle de cada vaciado.' : '',
    'Usa los botones o pregúntame directamente:',
    '• “¿Cuánto hemos vendido hoy?”',
    '• “¿Cuántos mini pancakes se vendieron el día 20?”',
    '• “¿Cuántos latte se vendieron el 20/07?”',
    '• “Top de productos este mes”',
    '• “Caja de ayer”',
    '',
    'Pulsa <b>Buscar producto</b> para que te guíe paso a paso.',
    'Con <code>/menu</code> puedes recuperar siempre el menú principal.'
  ].join('\n');
}

export function inferProductQuery(originalText: string) {
  const monthNames = Object.keys(MONTH_NUMBERS).join('|');
  let text = normalize(originalText)
    .replace(/\b(cuantos|cuantas|cuanto|cuanta|que cantidad de|unidades de)\b/g, ' ')
    .replace(/\b(se vendieron|vendimos|hemos vendido|se han vendido|ventas de|venta de)\b/g, ' ')
    .replace(/\b(?:el\s+)?dia\s+\d{1,2}(?:\s+del\s+mes\s+pasado)?\b/g, ' ')
    .replace(/\b\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?\b/g, ' ')
    .replace(new RegExp(`\\b\\d{1,2}\\s+de\\s+(?:${monthNames})(?:\\s+de\\s+\\d{4})?\\b`, 'g'), ' ')
    .replace(/\b(hoy|ayer|este mes|del mes|en el mes)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.startsWith('/producto')) text = text.slice('/producto'.length).trim();
  return text;
}

function intentFor(text: string) {
  const raw = String(text || '').toLowerCase();
  if (raw.startsWith('summary:')) return 'summary';
  if (raw.startsWith('cash:')) return 'cash';
  if (raw.startsWith('top:')) return 'top';
  if (raw.startsWith('voids:')) return 'voids';
  const normalized = normalize(text);
  if (/^\/?(start|ayuda|help)\b/.test(normalized)) return 'help';
  if (
    normalized.startsWith('/vaciados') ||
    /\b(vaciad[ao]s?|vaciaron|vaciadas|vaciados|pedidos borrados|mesas borradas)\b/.test(normalized)
  ) return 'voids';
  if (normalized.startsWith('/caja') || /\b(efectivo|tarjeta|metodos de pago|cobros|caja)\b/.test(normalized)) return 'cash';
  if (normalized.startsWith('/top') || /\b(mas vendido|mas vendidos|top de|ranking)\b/.test(normalized)) return 'top';
  if (normalized.startsWith('/producto') || /\b(cuantos|cuantas|cantidad|unidades|ventas de)\b/.test(normalized)) return 'product';
  if (/^\/?(hoy|ayer|mes)\b/.test(normalized) || /\b(cuanto hemos vendido|ventas de hoy|resumen|ticket medio|tickets)\b/.test(normalized)) return 'summary';
  return 'unknown';
}

async function telegram(method: string, body: JsonRecord) {
  const response = await fetch(`${TELEGRAM_API}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!response.ok) {
    const detail = await response.text();
    console.error('[telegram-sales-bot] Telegram', response.status, detail);
    throw new Error(`Telegram rechazó ${method}.`);
  }
  const payload = await response.json() as JsonRecord;
  if (payload.ok !== true) throw new Error(`Telegram rechazó ${method}.`);
  return payload.result;
}

async function answer(chatId: number, text: string, replyMarkup: JsonRecord = mainKeyboard) {
  await telegram('sendMessage', {
    chat_id: chatId,
    text,
    parse_mode: 'HTML',
    reply_markup: replyMarkup
  });
}

export function periodPickerKeyboard(action: 'top' | 'cash' | 'voids') {
  return {
    inline_keyboard: [
      [
        { text: '📊 Hoy', callback_data: `${action}:today` },
        { text: '📅 Ayer', callback_data: `${action}:yesterday` },
        { text: '🗓 Mes', callback_data: `${action}:month` }
      ],
      [
        { text: '📆 Otra fecha', callback_data: `prompt:${action}-date` },
        { text: '⬅️ Menú', callback_data: 'menu:main' }
      ]
    ]
  };
}

function pickerTitle(action: string) {
  if (action === 'cash') return '💶 <b>Caja</b>';
  if (action === 'voids') return '🗑️ <b>Vaciados</b>';
  return '🏆 <b>Top de artículos</b>';
}

async function sendPeriodPicker(chatId: number, action: 'top' | 'cash' | 'voids') {
  await answer(
    chatId,
    `${pickerTitle(action)}\n\nElige el periodo que quieres consultar:`,
    periodPickerKeyboard(action)
  );
}

async function sendGuidedPrompt(chatId: number, marker: string, instruction: string) {
  await answer(chatId, [
    `<b>${marker}</b>`,
    '',
    instruction,
    '',
    'También puedes cancelar pulsando <code>/menu</code>.'
  ].join('\n'), {
    force_reply: true,
    input_field_placeholder: 'Escribe aquí…',
    selective: true
  });
}

export function guidedReplyText(message: JsonRecord, originalText: string) {
  if (/^\/?menu\b/.test(normalize(originalText))) return '/menu';
  const replyTo = message.reply_to_message as JsonRecord | undefined;
  const prompt = String(replyTo?.text || '');
  if (prompt.includes(PRODUCT_PROMPT_MARKER)) return `/producto ${originalText}`;
  const action = Object.entries(DATE_PROMPT_MARKERS)
    .find(([, marker]) => prompt.includes(marker))?.[0];
  if (action === 'cash') return `/caja ${originalText}`;
  if (action === 'voids') return `/vaciados ${originalText}`;
  if (action === 'top') return `/top ${originalText}`;
  return originalText;
}

async function configureTelegramCommands() {
  await telegram('setMyCommands', {
    commands: [
      { command: 'hoy', description: 'Resumen de hoy' },
      { command: 'ayer', description: 'Resumen de ayer' },
      { command: 'mes', description: 'Resumen del mes' },
      { command: 'top', description: 'Productos más registrados' },
      { command: 'caja', description: 'Desglose de cobros' },
      { command: 'producto', description: 'Buscar un producto' },
      { command: 'vaciados', description: 'Consultar vaciados' },
      { command: 'menu', description: 'Abrir el menú principal' },
      { command: 'ayuda', description: 'Ver ejemplos y ayuda' }
    ]
  });
  if (TELEGRAM_WEB_APP_URL) {
    await telegram('setChatMenuButton', {
      menu_button: {
        type: 'web_app',
        text: 'Panel',
        web_app: { url: TELEGRAM_WEB_APP_URL }
      }
    });
  }
}

export function voidStatisticsKeyboard(eventId: string, countsInStatistics: boolean) {
  const callbackData = `vs:${countsInStatistics ? '0' : '1'}:${eventId}`;
  if (new TextEncoder().encode(callbackData).length > 64) return { inline_keyboard: [] };
  return {
    inline_keyboard: [[{
      text: countsInStatistics
        ? '🚫 No contar en estadísticas'
        : '↩️ Volver a contar',
      callback_data: callbackData
    }]]
  };
}

export async function voidsMessage(period: Period) {
  const allOrders = await loadVoidOrders(period, false);
  const orders = allOrders.filter(order => order.counts_in_statistics !== false);
  const excluded = allOrders.length - orders.length;
  const totals = orders.reduce((result, order) => {
    result.amount += Number(order.total_amount || 0);
    result.units += Number(order.item_units || 0);
    return result;
  }, { amount: 0, units: 0 });
  return [
    `🗑️ <b>Pedidos vaciados ${periodLabel(period)}</b>`,
    '',
    `Vaciados: <b>${orders.length}</b>`,
    `Importe: <b>${money(totals.amount)}</b>`,
    `Artículos: <b>${totals.units.toLocaleString('es-ES')}</b>`,
    excluded ? `No contabilizados: <b>${excluded}</b>` : ''
  ].filter(Boolean).join('\n');
}

export function cashClosureMessage(
  closure: JsonRecord,
  sales: JsonRecord[],
  lines: JsonRecord[],
  payments: JsonRecord[],
  allVoidOrders: JsonRecord[],
  voidLines: JsonRecord[]
) {
  const businessDate = String(closure.businessDate || '');
  const period = `date:${businessDate}` as Period;
  const salesSummary = summarize(sales, payments);
  const countedVoids = allVoidOrders.filter(order => order.counts_in_statistics !== false);
  const excludedVoids = allVoidOrders.length - countedVoids.length;
  const voidTotals = countedVoids.reduce((result, order) => {
    result.amount += Number(order.total_amount || 0);
    result.units += Number(order.item_units || 0);
    return result;
  }, { amount: 0, units: 0 });
  const top = combinedProductRows(sales, lines, voidLines)
    .filter(row => row.quantity > 0)
    .slice(0, 5);
  const closedAt = String(closure.closedAt || '');
  const staffName = String(closure.staffName || '').slice(0, 80);
  const notes = String(closure.notes || '').trim().slice(0, 300);

  return [
    '🔒 <b>Cierre de caja realizado</b>',
    '',
    `<b>${periodLabel(period)}</b> · Turno ${Number(closure.shiftNumber || 1)}`,
    staffName ? `Responsable: ${escapeHtml(staffName)}` : '',
    closedAt ? `Hora: ${new Intl.DateTimeFormat('es-ES', {
      timeZone: BUSINESS_TIME_ZONE,
      dateStyle: 'short',
      timeStyle: 'short'
    }).format(new Date(closedAt))}` : '',
    '',
    '📊 <b>Ventas del día</b>',
    `Neto: <b>${money(salesSummary.net)}</b>`,
    `Tickets: <b>${salesSummary.tickets}</b> · Ticket medio: <b>${money(salesSummary.average)}</b>`,
    salesSummary.refunds
      ? `Bruto: ${money(salesSummary.gross)} · Devoluciones: ${money(salesSummary.refunds)}`
      : '',
    `Efectivo: ${money(salesSummary.payments.cash)} · Tarjeta: ${money(salesSummary.payments.card)}`,
    salesSummary.payments.gift ? `Tarjeta regalo: ${money(salesSummary.payments.gift)}` : '',
    '',
    '🗑️ <b>Vaciados contabilizados</b>',
    `Pedidos: <b>${countedVoids.length}</b> · Artículos: <b>${voidTotals.units.toLocaleString('es-ES')}</b>`,
    `Importe: <b>${money(voidTotals.amount)}</b>`,
    excludedVoids ? `No contabilizados: <b>${excludedVoids}</b>` : '',
    top.length ? '🏆 <b>Top del día</b>' : '',
    ...top.map((row, index) =>
      `${index + 1}. ${escapeHtml(row.name)} — ${row.quantity.toLocaleString('es-ES')} uds.` +
      ` (${row.soldQuantity.toLocaleString('es-ES')} vendidas + ${row.voidQuantity.toLocaleString('es-ES')} vaciadas)`
    ),
    '',
    '💰 <b>Arqueo del turno cerrado</b>',
    `Efectivo contado: <b>${money(Number(closure.countedCash || 0))}</b>`,
    `Diferencia efectivo: <b>${money(Number(closure.cashDifference || 0))}</b>`,
    `Cierre BBVA: <b>${money(Number(closure.bbvaTotal || 0))}</b>`,
    `Diferencia BBVA: <b>${money(Number(closure.cardDifference || 0))}</b>`,
    notes ? `Notas: ${escapeHtml(notes)}` : ''
  ].filter(line => line !== '').join('\n');
}

async function handleCashClosed(body: JsonRecord) {
  const closureId = String(body.closureId || '');
  const businessDate = String(body.businessDate || '');
  const shiftNumber = Number(body.shiftNumber || 0);
  const [year, month, day] = businessDate.split('-').map(Number);

  if (
    !/^closure-[A-Za-z0-9-]{8,100}$/.test(closureId) ||
    dateKeyFor(year, month, day) !== businessDate ||
    !Number.isInteger(shiftNumber) || shiftNumber < 1 || shiftNumber > 99
  ) {
    return jsonResponse({ ok: false, error: 'Evento de cierre no válido.' }, 400);
  }

  const closureRows = await rest('cash_closures', {
    select: 'id,business_date,shift_number,counted_cash,cash_difference,bbva_total,card_difference,staff_name,notes,closed_at',
    id: `eq.${closureId}`,
    business_date: `eq.${businessDate}`,
    shift_number: `eq.${shiftNumber}`,
    limit: '1'
  });
  if (closureRows.length !== 1) {
    return jsonResponse({ ok: false, error: 'El cierre no existe en el TPV.' }, 404);
  }
  const row = closureRows[0];
  const closure = {
    businessDate: row.business_date,
    shiftNumber: row.shift_number,
    closedAt: row.closed_at,
    staffName: row.staff_name,
    countedCash: row.counted_cash,
    cashDifference: row.cash_difference,
    bbvaTotal: row.bbva_total,
    cardDifference: row.card_difference,
    notes: row.notes
  };
  const period = `date:${businessDate}` as Period;
  const [{ sales, lines, payments }, allVoidOrders, voidLines] = await Promise.all([
    loadDetails(period),
    loadVoidOrders(period, false),
    loadVoidLines(period)
  ]);
  const text = cashClosureMessage(closure, sales, lines, payments, allVoidOrders, voidLines);
  const notificationMessageIds: Array<{ chatId: number; messageId: number }> = [];

  for (const userId of TELEGRAM_ALLOWED_USER_IDS) {
    const chatId = Number(userId);
    if (!chatId) continue;
    const notification = await telegram('sendMessage', {
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      reply_markup: mainKeyboard
    }) as JsonRecord;
    notificationMessageIds.push({
      chatId,
      messageId: Number(notification.message_id || 0)
    });
  }
  return jsonResponse({ ok: true, notificationMessageIds });
}

async function isTpvInvocation(request: Request) {
  const authorization = request.headers.get('authorization') || '';
  const apiKey = request.headers.get('apikey') || '';
  const allowedKeys = new Set<string>();
  if (SUPABASE_ANON_KEY) allowedKeys.add(SUPABASE_ANON_KEY);
  try {
    const publishableKeys = JSON.parse(SUPABASE_PUBLISHABLE_KEYS) as Record<string, string>;
    Object.values(publishableKeys || {}).filter(Boolean).forEach(key => allowedKeys.add(key));
  } catch {
    // Older projects may not expose the publishable key dictionary.
  }
  const bearer = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (allowedKeys.has(bearer) || allowedKeys.has(apiKey)) return true;

  const candidate = apiKey || bearer;
  if (!candidate || candidate.length > 1000 || (apiKey && bearer && apiKey !== bearer)) return false;
  try {
    const validationUrl = new URL(`${SUPABASE_URL}/rest/v1/sales`);
    validationUrl.searchParams.set('select', 'id');
    validationUrl.searchParams.set('limit', '0');
    const validation = await fetch(validationUrl, {
      headers: supabaseApiHeaders(candidate)
    });
    return validation.ok;
  } catch {
    return false;
  }
}

async function handleTicketCleared(body: JsonRecord) {
  const eventId = String(body.eventId || '');
  const occurredAt = String(body.occurredAt || '');
  const orderName = String(body.orderName || 'Pedido').slice(0, 80);
  const staffName = String(body.staffName || '').slice(0, 80);
  const items = Array.isArray(body.items) ? body.items.slice(0, 100) as JsonRecord[] : [];
  const total = round(Number(body.total || 0));

  if (!/^EMPTY-[A-Za-z0-9-]{8,80}$/.test(eventId) ||
      !occurredAt || Number.isNaN(new Date(occurredAt).getTime()) ||
      !Number.isFinite(total) || total < 0 || total > 100000 ||
      items.length === 0) {
    return jsonResponse({ ok: false, error: 'Evento de vaciado no válido.' }, 400);
  }

  const cleanItems = items.map(item => ({
    itemId: String(item.itemId || '').slice(0, 120),
    productKey: normalize(String(item.name || 'Artículo')).slice(0, 180),
    name: String(item.name || 'Artículo').slice(0, 120),
    quantity: Math.max(0, Number(item.quantity || 0)),
    total: round(Math.max(0, Number(item.total || 0))),
    selectedOptions: Array.isArray(item.selectedOptions)
      ? (item.selectedOptions as JsonRecord[]).slice(0, 30).map(option => ({
        name: String(option.name || '').slice(0, 120),
        quantity: Math.max(0, Number(option.quantity || 0))
      }))
      : []
  })).filter(item => item.quantity > 0);
  if (cleanItems.length === 0) {
    return jsonResponse({ ok: false, error: 'El pedido no contiene artículos válidos.' }, 400);
  }

  const itemLines = cleanItems.slice(0, 40).map(item =>
    `• ${escapeHtml(item.name)} × ${item.quantity.toLocaleString('es-ES')} — ${money(item.total)}`
  );
  if (cleanItems.length > 40) itemLines.push(`• …y ${cleanItems.length - 40} líneas más`);

  const auditResult = await recordVoidEvent({
    eventId,
    occurredAt,
    orderName,
    orderType: String(body.orderType || 'direct').slice(0, 40),
    staffName,
    total,
    items: cleanItems
  });
  if (auditResult.inserted !== true) {
    return jsonResponse({ ok: true, duplicate: true, notificationMessageIds: [] });
  }

  const notificationMessageIds: Array<{ chatId: number; messageId: number }> = [];
  for (const userId of TELEGRAM_ALLOWED_USER_IDS) {
    const chatId = Number(userId);
    if (!chatId) continue;
    try {
      const notification = await telegram('sendMessage', {
        chat_id: chatId,
        text: [
          '🗑️ <b>Pedido vaciado en el TPV</b>',
          '',
          `<b>${escapeHtml(orderName)}</b> · ${money(total)}`,
          staffName ? `Empleado: ${escapeHtml(staffName)}` : '',
          `Hora: ${new Intl.DateTimeFormat('es-ES', {
            timeZone: BUSINESS_TIME_ZONE,
            dateStyle: 'short',
            timeStyle: 'short'
          }).format(new Date(occurredAt))}`,
          '',
          ...itemLines
        ].filter(Boolean).join('\n'),
        parse_mode: 'HTML',
        reply_markup: voidStatisticsKeyboard(eventId, true)
      }) as JsonRecord;
      notificationMessageIds.push({
        chatId,
        messageId: Number(notification.message_id || 0)
      });
    } catch (error) {
      console.error(`[telegram-sales-bot] Auditoría guardada, pero falló el aviso a ${chatId}`, error);
    }
  }
  return jsonResponse({ ok: true, notificationMessageIds });
}

export async function handleTelegramSalesBotRequest(request: Request) {
  if (request.method === 'OPTIONS') return jsonResponse({ ok: true });
  if (request.method !== 'POST') return jsonResponse({ error: 'Método no permitido.' }, 405);
  if (!SUPABASE_URL || !SUPABASE_SERVER_KEY ||
      !AUDIT_SUPABASE_URL || !AUDIT_SUPABASE_SECRET_KEY || !TELEGRAM_BOT_TOKEN ||
      !TELEGRAM_WEBHOOK_SECRET || TELEGRAM_ALLOWED_USER_IDS.size === 0) {
    console.error('[telegram-sales-bot] Faltan secretos obligatorios.');
    return jsonResponse({ error: 'Bot no configurado.' }, 503);
  }

  let body: JsonRecord;
  try {
    body = await request.json() as JsonRecord;
  } catch {
    return jsonResponse({ error: 'JSON no válido.' }, 400);
  }

  if (body.type === 'web_app') {
    return await handleWebApp(body);
  }

  if (body.type === 'ticket_cleared') {
    if (!await isTpvInvocation(request)) return jsonResponse({ error: 'Acceso no autorizado.' }, 401);
    try {
      return await handleTicketCleared(body);
    } catch (error) {
      console.error('[telegram-sales-bot] No se pudo registrar o notificar el vaciado', error);
      return jsonResponse({ ok: false, error: 'No se pudo registrar el vaciado.' }, 502);
    }
  }

  if (body.type === 'cash_closed') {
    if (!await isTpvInvocation(request)) return jsonResponse({ error: 'Acceso no autorizado.' }, 401);
    try {
      return await handleCashClosed(body);
    } catch (error) {
      console.error('[telegram-sales-bot] No se pudo enviar el resumen del cierre', error);
      return jsonResponse({ ok: false, error: 'No se pudo enviar el resumen del cierre.' }, 502);
    }
  }

  const webhookSecret = request.headers.get('X-Telegram-Bot-Api-Secret-Token') || '';
  if (webhookSecret !== TELEGRAM_WEBHOOK_SECRET) {
    return jsonResponse({ error: 'Acceso no autorizado.' }, 401);
  }

  try {
    const update = body;
    const callback = update.callback_query as JsonRecord | undefined;
    const message = (callback?.message || update.message) as JsonRecord | undefined;
    const from = (callback?.from || message?.from) as JsonRecord | undefined;
    const userId = String(from?.id || '');
    const chat = message?.chat as JsonRecord | undefined;
    const chatId = Number(chat?.id || 0);
    const isCallback = Boolean(callback?.id);

    if (!chatId || !userId) return jsonResponse({ ok: true });
    if (!isCallback && (from?.is_bot === true || !message?.text)) {
      return jsonResponse({ ok: true });
    }
    if (!TELEGRAM_ALLOWED_USER_IDS.has(userId)) {
      console.warn(`[telegram-sales-bot] Usuario no autorizado: ${userId}`);
      if (callback?.id) {
        await telegram('answerCallbackQuery', {
          callback_query_id: callback.id,
          text: 'Usuario no autorizado.',
          show_alert: true
        });
      } else {
        await answer(chatId, '⛔ Este usuario no está autorizado para consultar el TPV.');
      }
      return jsonResponse({ ok: true });
    }

    let text = String(callback?.data || message?.text || '');
    if (!callback && message) text = guidedReplyText(message, text);
    const voidStatus = text.match(/^vs:([01]):(EMPTY-[A-Za-z0-9-]{8,80})$/);
    if (callback?.id && voidStatus) {
      const countsInStatistics = voidStatus[1] === '1';
      try {
        await setVoidStatisticsStatus(voidStatus[2], countsInStatistics, userId);
        await telegram('answerCallbackQuery', {
          callback_query_id: callback.id,
          text: countsInStatistics
            ? 'Este vaciado vuelve a contar.'
            : 'Vaciado excluido de las estadísticas.'
        });
        await telegram('editMessageReplyMarkup', {
          chat_id: chatId,
          message_id: Number(message?.message_id || 0),
          reply_markup: voidStatisticsKeyboard(voidStatus[2], countsInStatistics)
        });
      } catch (error) {
        console.error('[telegram-sales-bot] No se pudo cambiar el estado estadístico', error);
        await telegram('answerCallbackQuery', {
          callback_query_id: callback.id,
          text: 'No se pudo cambiar. Inténtalo de nuevo.',
          show_alert: true
        });
      }
      return jsonResponse({ ok: true });
    }

    const picker = text.match(/^picker:(top|cash|voids)$/);
    if (callback?.id && picker) {
      await telegram('answerCallbackQuery', { callback_query_id: callback.id });
      await sendPeriodPicker(chatId, picker[1] as 'top' | 'cash' | 'voids');
      return jsonResponse({ ok: true });
    }

    const datePrompt = text.match(/^prompt:(top|cash|voids)-date$/);
    if (callback?.id && datePrompt) {
      await telegram('answerCallbackQuery', { callback_query_id: callback.id });
      const action = datePrompt[1];
      await sendGuidedPrompt(
        chatId,
        DATE_PROMPT_MARKERS[action],
        'Escribe la fecha. Ejemplos: <code>día 20</code>, <code>20/07</code> o <code>20 de julio</code>.'
      );
      return jsonResponse({ ok: true });
    }

    if (callback?.id && text === 'prompt:product') {
      await telegram('answerCallbackQuery', { callback_query_id: callback.id });
      await sendGuidedPrompt(
        chatId,
        PRODUCT_PROMPT_MARKER,
        'Escribe el producto y, si quieres, el periodo. Ejemplos: <code>latte ayer</code> o <code>mini pancakes día 20</code>.'
      );
      return jsonResponse({ ok: true });
    }

    if (callback?.id && (text === 'menu:main' || text === 'help:main')) {
      await telegram('answerCallbackQuery', { callback_query_id: callback.id });
      await answer(
        chatId,
        text === 'help:main' ? helpMessage() : 'Elige qué quieres consultar:',
        mainKeyboard
      );
      return jsonResponse({ ok: true });
    }

    if (callback?.id) {
      await telegram('answerCallbackQuery', { callback_query_id: callback.id });
    }

    const normalizedText = normalize(text);
    if (/^\/?menu\b/.test(normalizedText)) {
      await answer(chatId, 'Elige qué quieres consultar:', mainKeyboard);
      return jsonResponse({ ok: true });
    }
    if (/^\/?start\b/.test(normalizedText)) {
      try {
        await configureTelegramCommands();
      } catch (error) {
        console.error('[telegram-sales-bot] No se pudo actualizar el menú de comandos', error);
      }
    }
    if (/^\/top$/.test(normalizedText)) {
      await sendPeriodPicker(chatId, 'top');
      return jsonResponse({ ok: true });
    }
    if (/^\/caja$/.test(normalizedText)) {
      await sendPeriodPicker(chatId, 'cash');
      return jsonResponse({ ok: true });
    }
    if (/^\/vaciados$/.test(normalizedText)) {
      await sendPeriodPicker(chatId, 'voids');
      return jsonResponse({ ok: true });
    }
    if (/^\/producto$/.test(normalizedText)) {
      await sendGuidedPrompt(
        chatId,
        PRODUCT_PROMPT_MARKER,
        'Escribe el producto y, si quieres, el periodo. Ejemplos: <code>latte ayer</code> o <code>mini pancakes día 20</code>.'
      );
      return jsonResponse({ ok: true });
    }

    const intent = intentFor(text);
    const period = periodFor(text);
    let reply = '';

    if (intent === 'help' || intent === 'unknown') {
      reply = intent === 'help'
        ? helpMessage()
        : `No he entendido esa consulta.\n\n${helpMessage()}`;
    } else if (intent === 'summary') {
      reply = summaryMessage(period, await loadSales(period));
    } else if (intent === 'voids') {
      reply = await voidsMessage(period);
    } else {
      const { sales, lines, payments } = await loadDetails(period);
      if (intent === 'cash') reply = cashMessage(period, sales, payments);
      if (intent === 'top') {
        reply = topMessage(period, sales, lines, await loadVoidLines(period));
      }
      if (intent === 'product') {
        const query = inferProductQuery(text);
        reply = query
          ? productMessage(query, period, sales, lines, await loadVoidLines(period))
          : 'Indica el artículo. Por ejemplo: <code>/producto minipancakes</code>';
      }
    }

    await answer(chatId, reply);
    return jsonResponse({ ok: true });
  } catch (error) {
    console.error('[telegram-sales-bot] Error inesperado', error);
    return jsonResponse({ ok: true });
  }
}

if (import.meta.main) Deno.serve(handleTelegramSalesBotRequest);
