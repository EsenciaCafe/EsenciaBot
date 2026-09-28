import { loadWatchSummary } from '../telegram-sales-bot/index.ts';

const headers = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'private, no-store, max-age=0',
  'X-Content-Type-Options': 'nosniff'
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers });
}

export async function tokenHash(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');
}

function equalHash(a: string, b: string) {
  let difference = a.length ^ b.length;
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

export async function handleWatchRequest(
  request: Request,
  expectedHash = Deno.env.get('ESENCIA_WATCH_TOKEN_HASH') || '',
  loadSummary = loadWatchSummary
) {
  if (request.method !== 'GET') return json({ error: 'Solo lectura: utiliza GET.' }, 405);
  if (!/^[a-f0-9]{64}$/.test(expectedHash)) {
    return json({ error: 'Conexión del reloj no configurada.' }, 503);
  }
  // Do not accept URL tokens: they leak into histories, access logs and shares.
  const token = request.headers.get('X-Esencia-Watch-Token') || '';
  if (!/^[a-f0-9]{64}$/.test(token) || !equalHash(await tokenHash(token), expectedHash)) {
    return json({ error: 'Acceso no autorizado.' }, 401);
  }
  if (new URL(request.url).search) {
    return json({ error: 'Este acceso solo permite consultar hoy, sin parámetros.' }, 400);
  }
  try {
    return json(await loadSummary());
  } catch {
    // A database outage must never look like zero sales or zero voids.
    return json({ error: 'No se pudo obtener el resumen completo. Inténtalo de nuevo.' }, 503);
  }
}

if (import.meta.main) Deno.serve(request => handleWatchRequest(request));
