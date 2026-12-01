'use strict';

// Calcula las fechas estimadas de pago de las cuotas tasa cero con la misma regla de ciclo
// que el calendario (billingCycleForPagoMonth): la compra entra al primer corte que la incluye
// (corte de su mes si dia(compra) <= dia_corte; si no, el mes siguiente) y la primera cuota
// vence en el pago de ese corte (mismo mes si dia_pago > dia_corte; si no, el siguiente).
// Las demás cuotas vencen mes a mes. Los días inexistentes se limitan al fin de mes.

function ultimoDia(year, monthIndex) {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function fechaIso(year, monthIndex, dia) {
  const base = new Date(Date.UTC(year, monthIndex, 1));
  const y = base.getUTCFullYear();
  const m = base.getUTCMonth();
  return new Date(Date.UTC(y, m, Math.min(dia, ultimoDia(y, m)))).toISOString().split('T')[0];
}

function calcFechasCuotas(fechaCompra, diaCorte, diaPago, totalCuotas) {
  const [year, month, day] = String(fechaCompra).slice(0, 10).split('-').map(Number);
  const monthIndex = month - 1;
  const corteMismoMes = day <= Math.min(diaCorte, ultimoDia(year, monthIndex));
  const corteMonth = monthIndex + (corteMismoMes ? 0 : 1);
  const primerPagoMonth = corteMonth + (diaPago <= diaCorte ? 1 : 0);

  const fechas = [];
  for (let i = 0; i < totalCuotas; i++) fechas.push(fechaIso(year, primerPagoMonth + i, diaPago));
  return fechas;
}

module.exports = { calcFechasCuotas };
