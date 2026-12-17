type Row = Record<string, unknown>;

// sales.payload.payments is updated atomically with sale_payments by the TPV,
// including corrections. saleAmount is the sale part, amount can include tips.
export function summarizeWatchPayments(sales: Row[]) {
  const totals = { efectivo: 0, tarjeta: 0, otros: 0 };
  let complete = true;
  for (const sale of sales) {
    const payload = (sale.payload || {}) as Row;
    const refund = sale.type === 'refund';
    const signed = (amount: number) => refund ? -Math.abs(amount) : amount;
    const target = signed(Math.round(Number(sale.total_amount || 0) * 100));
    if (!Number.isFinite(target)) throw new Error('Importe de venta no válido.');
    const payments = Array.isArray(payload.payments) && payload.payments.length
      ? payload.payments as Row[]
      : [{ method: sale.payment_method || payload.paymentMethod || '', saleAmount: target / 100 }];
    const buckets = { efectivo: 0, tarjeta: 0, otros: 0 };
    let valid = true;
    for (const payment of payments) {
      const base = payment.saleAmount ?? (Number(payment.amount) - Number(payment.tipAmount || 0));
      const amount = signed(Math.round(Number(base) * 100));
      if (!Number.isFinite(amount)) { valid = false; break; }
      const method = String(payment.method || sale.payment_method || payload.paymentMethod || '')
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      // Gift card and unresolved mixed payments are NOT bank card payments.
      const bucket = /regalo|gift|mixto|mixed/.test(method) ? 'otros'
        : /efectivo|cash/.test(method) ? 'efectivo'
        : /tarjeta|card/.test(method) ? 'tarjeta' : 'otros';
      buckets[bucket] += amount;
    }
    if (!valid || buckets.efectivo + buckets.tarjeta + buckets.otros !== target) {
      totals.otros += target;
      complete = false;
      continue;
    }
    for (const key of ['efectivo', 'tarjeta', 'otros'] as const) totals[key] += buckets[key];
  }
  return {
    efectivoImporte: totals.efectivo / 100,
    tarjetaImporte: totals.tarjeta / 100,
    otrosImporte: totals.otros / 100,
    desgloseCompleto: complete
  };
}
