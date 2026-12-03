'use strict';

// Cronograma de amortización de créditos recibidos (SPEC-029).

function sumarFechaMeses(fechaStr, meses) {
  const [year, month, day] = fechaStr.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + meses, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.toISOString().slice(0, 10);
}

function generarCuotasSimple(capital, tasa, n, fechaInicio) {
  const cap = parseFloat(capital);
  const r   = parseFloat(tasa);
  // Si redondear hacia arriba deja la última cuota negativa, se usa el piso en centavos.
  let capitalCuota  = parseFloat((cap / n).toFixed(2));
  if (capitalCuota * (n - 1) > cap + 1e-9) capitalCuota = Math.floor(cap * 100 / n + 1e-9) / 100;
  const interesCuota  = parseFloat((cap * r).toFixed(2));
  const totalCuota    = parseFloat((capitalCuota + interesCuota).toFixed(2));

  return Array.from({ length: n }, (_, i) => ({
    numero_cuota:      i + 1,
    capital_cuota:     i === n - 1
      ? parseFloat((cap - capitalCuota * (n - 1)).toFixed(2))
      : capitalCuota,
    interes_cuota:     interesCuota,
    monto_total_cuota: totalCuota,
    fecha_estimada:    sumarFechaMeses(fechaInicio, i + 1),
    estado:            'pendiente',
  }));
}

function generarCuotasCompuesto(capital, tasa, n, fechaInicio) {
  const cap = parseFloat(capital);
  const r   = parseFloat(tasa);

  const cuotaFija = r === 0
    ? parseFloat((cap / n).toFixed(2))
    : parseFloat((cap * r * Math.pow(1 + r, n) / (Math.pow(1 + r, n) - 1)).toFixed(2));

  let saldo = cap;
  return Array.from({ length: n }, (_, i) => {
    const esUltima     = i === n - 1;
    const interesCuota = parseFloat((saldo * r).toFixed(2));
    // B1: Última cuota absorbe el saldo restante para evitar error acumulado de redondeo
    // Tope: el capital nunca es negativo ni deja menos de $0.01 por cada cuota restante.
    const maximo       = parseFloat((saldo - 0.01 * (n - 1 - i)).toFixed(2));
    const bruto        = parseFloat((cuotaFija - interesCuota).toFixed(2));
    const capitalCuota = esUltima
      ? parseFloat(saldo.toFixed(2))
      : Math.max(0.01, Math.min(bruto, maximo));
    const totalCuota   = esUltima || capitalCuota !== bruto
      ? parseFloat((capitalCuota + interesCuota).toFixed(2))
      : cuotaFija;
    saldo = parseFloat((saldo - capitalCuota).toFixed(2));

    return {
      numero_cuota:      i + 1,
      capital_cuota:     capitalCuota,
      interes_cuota:     interesCuota,
      monto_total_cuota: totalCuota,
      fecha_estimada:    sumarFechaMeses(fechaInicio, i + 1),
      estado:            'pendiente',
    };
  });
}

// Cada cuota necesita al menos $0.01 de capital (SPEC-029); devuelve el mensaje de error o null.
function validarCapitalPorCuotas(capital, numCuotas) {
  const centavos = Math.round(parseFloat(capital) * 100);
  const n = Number(numCuotas);
  if (Number.isFinite(centavos) && Number.isInteger(n) && n > 0 && centavos < n) {
    return 'El capital es demasiado bajo para ese número de cuotas: cada cuota debe tener al menos $0.01 de capital.';
  }
  return null;
}

module.exports = { validarCapitalPorCuotas, sumarFechaMeses, generarCuotasSimple, generarCuotasCompuesto };
