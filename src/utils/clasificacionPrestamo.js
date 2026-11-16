'use strict';

const { aCentavos } = require('./montos');
const { calcularSaldoPrestamo } = require('./saldosPrestamo');

function clasificarPrestamo(prestamo, pagos = [], hoy = new Date()) {
  if (!prestamo.dias_duracion || !prestamo.fecha_inicio) {
    return { categoria_pago: 'sin_vencimiento', fecha_liquidacion: null };
  }

  const limite = new Date(`${prestamo.fecha_inicio}T00:00:00Z`);
  limite.setUTCDate(limite.getUTCDate() + Number(prestamo.dias_duracion) - 1);

  const deudaCentavos = aCentavos(calcularSaldoPrestamo(prestamo, pagos).total_deuda);
  let pagadoCentavos = 0;
  let fechaLiquidacion = null;

  for (const pago of [...pagos].sort((a, b) => String(a.fecha_pago).localeCompare(String(b.fecha_pago)))) {
    const montoCentavos = aCentavos(pago.monto);
    if (Number.isFinite(montoCentavos)) pagadoCentavos += montoCentavos;
    if (pagadoCentavos >= deudaCentavos) {
      fechaLiquidacion = new Date(`${pago.fecha_pago}T00:00:00Z`);
      break;
    }
  }

  if (fechaLiquidacion) {
    return {
      categoria_pago: fechaLiquidacion < limite ? 'anticipado' : fechaLiquidacion > limite ? 'tardio' : 'puntual',
      fecha_liquidacion: fechaLiquidacion.toISOString().slice(0, 10),
    };
  }

  const hoyFecha = hoy instanceof Date ? hoy.toISOString().slice(0, 10) : String(hoy).slice(0, 10);
  return {
    categoria_pago: new Date(`${hoyFecha}T00:00:00Z`) > limite ? 'vencido' : 'pendiente',
    fecha_liquidacion: null,
  };
}

module.exports = { clasificarPrestamo };
