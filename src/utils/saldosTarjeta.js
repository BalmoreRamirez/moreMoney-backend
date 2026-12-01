'use strict';

function resumirSaldosTarjeta({ limite_credito, sum_normales, sum_tasa_cero, sum_cuotas_pagadas, sum_creditos_capital = 0 }) {
  // Se opera en centavos para evitar errores de punto flotante (p. ej. 500 - 300.10 = 199.89999…).
  const centavos = valor => Math.round(parseFloat(valor) * 100);
  const limite = centavos(limite_credito);
  const gastado = centavos(sum_normales) + centavos(sum_tasa_cero) - centavos(sum_cuotas_pagadas)
    + centavos(sum_creditos_capital);
  const saldo_gastado = Math.max(0, gastado);
  return {
    limite_credito: limite / 100,
    saldo_gastado: saldo_gastado / 100,
    saldo_disponible: (limite - saldo_gastado) / 100,
  };
}

async function calcularSaldosTarjeta(sequelize, tarjetaId, transaction = null) {
  const [[row]] = await sequelize.query(
    `SELECT
       t.limite_credito,
       COALESCE((SELECT SUM(cn.monto) FROM compras_normales cn
                 WHERE cn.tarjeta_id = :id AND cn.estado = 'pendiente'), 0) AS sum_normales,
       COALESCE((SELECT SUM(ctc.monto_total) FROM compras_tasa_cero ctc
                 WHERE ctc.tarjeta_id = :id AND ctc.estado = 'activa'), 0) AS sum_tasa_cero,
       COALESCE((SELECT SUM(cm.monto_cuota) FROM cuotas_mensuales cm
                 INNER JOIN compras_tasa_cero ctc ON cm.tasa_cero_id = ctc.id
                 WHERE ctc.tarjeta_id = :id AND ctc.estado = 'activa' AND cm.estado = 'pagada'), 0) AS sum_cuotas_pagadas,
       -- Créditos sobre tarjeta: capital aún no pagado (se libera al pagar cada cuota).
       COALESCE((SELECT SUM(cc.capital_cuota) FROM cuotas_credito cc
                 INNER JOIN creditos_recibidos cr ON cc.credito_id = cr.id
                 WHERE cr.tarjeta_id = :id AND cc.estado = 'pendiente'), 0) AS sum_creditos_capital
     FROM tarjetas t WHERE t.id = :id`,
    { replacements: { id: tarjetaId }, transaction },
  );

  if (!row) {
    const error = new Error('Tarjeta no encontrada');
    error.status = 404;
    throw error;
  }

  return resumirSaldosTarjeta(row);
}

module.exports = { calcularSaldosTarjeta, resumirSaldosTarjeta };
