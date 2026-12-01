'use strict';

const { Op } = require('sequelize');
const db = require('../models');
const { Tarjeta, CompraNormal, CompraTasaCero, CuotaMensual, CreditoRecibido, CuotaCredito, Cuenta, Transaccion, sequelize } = db;
const { calcularSaldosTarjeta } = require('../utils/saldosTarjeta');
const { bloquearRegistros } = require('../utils/bloqueos');

function monthRange(year, month) {
  const lastDay     = new Date(year, month, 0).getDate();
  const paddedMonth = String(month).padStart(2, '0');
  return {
    lastDay,
    fechaInicio: `${year}-${paddedMonth}-01`,
    fechaFin:    `${year}-${paddedMonth}-${String(lastDay).padStart(2, '0')}`,
  };
}

function lastDayOfMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function shiftYearMonth(year, month, deltaMonths) {
  const base = new Date(Date.UTC(year, month - 1 + deltaMonths, 1));
  return { year: base.getUTCFullYear(), month: base.getUTCMonth() + 1 };
}

function clampDay(year, month, day) {
  return Math.min(day, lastDayOfMonth(year, month));
}

function dateOnlyUTC(year, month, day) {
  return new Date(Date.UTC(year, month - 1, day)).toISOString().split('T')[0];
}

function billingCycleForPagoMonth(year, month, diaCorte, diaPago) {
  const corteActualYM = diaPago <= diaCorte ? shiftYearMonth(year, month, -1) : { year, month };

  const corteActualDay  = clampDay(corteActualYM.year, corteActualYM.month, diaCorte);

  const corteAnteriorYM   = shiftYearMonth(corteActualYM.year, corteActualYM.month, -1);
  const corteAnteriorDay  = clampDay(corteAnteriorYM.year, corteAnteriorYM.month, diaCorte);
  const corteAnteriorDate = new Date(Date.UTC(corteAnteriorYM.year, corteAnteriorYM.month - 1, corteAnteriorDay));

  const fechaInicioDate = new Date(corteAnteriorDate.getTime());
  fechaInicioDate.setUTCDate(fechaInicioDate.getUTCDate() + 1);

  return {
    fechaInicio: fechaInicioDate.toISOString().split('T')[0],
    fechaFin:    dateOnlyUTC(corteActualYM.year, corteActualYM.month, corteActualDay),
  };
}

// Cuotas pendientes de créditos tomados sobre una tarjeta que vencen en el rango.
function cuotasCreditoPendientes(tarjetaId, fechaInicio, fechaFin, transaction) {
  return CuotaCredito.findAll({
    where: { estado: 'pendiente', fecha_estimada: { [Op.between]: [fechaInicio, fechaFin] } },
    include: [{
      model: CreditoRecibido, as: 'credito',
      where: { tarjeta_id: tarjetaId, estado: 'activo' }, required: true,
      attributes: ['id', 'nombre', 'num_cuotas'],
    }],
    order: [['fecha_estimada', 'ASC']],
    transaction,
  });
}

// GET /api/calendario?year=YYYY&month=MM
const getCalendario = async (req, res, next) => {
  try {
    const year  = parseInt(req.query.year)  || new Date().getFullYear();
    const month = parseInt(req.query.month) || (new Date().getMonth() + 1);
    const { lastDay, fechaInicio, fechaFin } = monthRange(year, month);

    const tarjetas = await Tarjeta.findAll({ order: [['nombre', 'ASC']] });

    const events = [];
    for (const t of tarjetas) {
      events.push({
        type:           'corte',
        day:            Math.min(t.dia_corte, lastDay),
        tarjeta_id:     t.id,
        tarjeta_nombre: t.nombre,
        banco:          t.banco,
      });

      const diaPago = Math.min(t.dia_pago, lastDay);
      const ciclo   = billingCycleForPagoMonth(year, month, t.dia_corte, t.dia_pago);

      const normalesPendientes = await CompraNormal.findAll({
        where: {
          tarjeta_id: t.id,
          estado: 'pendiente',
          fecha_compra: { [Op.between]: [ciclo.fechaInicio, ciclo.fechaFin] },
        },
        attributes: ['monto'],
      });
      const pendingNormales = normalesPendientes.length;
      const montoNormales   = normalesPendientes.reduce((s, c) => s + parseFloat(c.monto), 0);

      const cuotasPendientes = await CuotaMensual.findAll({
        where: { estado: 'pendiente', fecha_estimada_pago: { [Op.between]: [fechaInicio, fechaFin] } },
        include: [{
          model: CompraTasaCero, as: 'compra_tasa_cero',
          where: { tarjeta_id: t.id, estado: 'activa' }, required: true,
        }],
        attributes: ['monto_cuota'],
      });
      const cuotasEnMes = cuotasPendientes.length;
      const montoCuotas = cuotasPendientes.reduce((s, c) => s + parseFloat(c.monto_cuota), 0);

      const creditosPendientes = await cuotasCreditoPendientes(t.id, fechaInicio, fechaFin);
      const cuotasCredito      = creditosPendientes.length;
      const montoCreditos      = creditosPendientes.reduce((s, c) => s + parseFloat(c.monto_total_cuota), 0);

      events.push({
        type:             'pago',
        day:              diaPago,
        tarjeta_id:       t.id,
        tarjeta_nombre:   t.nombre,
        banco:            t.banco,
        cuenta_pago_id:   t.cuenta_pago_id ?? null,
        tiene_pendientes: pendingNormales > 0 || cuotasEnMes > 0 || cuotasCredito > 0,
        pendientes_count: pendingNormales + cuotasEnMes + cuotasCredito,
        monto_total:      parseFloat((montoNormales + montoCuotas + montoCreditos).toFixed(2)),
      });
    }

    res.json({ year, month, tarjetas, events });
  } catch (err) { next(err); }
};

// GET /api/calendario/pago/detalle?tarjeta_id=X&year=YYYY&month=MM
const getDetallePago = async (req, res, next) => {
  try {
    const { tarjeta_id, year, month } = req.query;
    if (!tarjeta_id || !year || !month) return res.status(400).json({ error: 'Faltan parámetros' });

    const tarjeta = await Tarjeta.findByPk(tarjeta_id);
    if (!tarjeta) return res.status(404).json({ error: 'Tarjeta no encontrada' });

    const yearInt  = parseInt(year);
    const monthInt = parseInt(month);
    const { fechaInicio, fechaFin } = monthRange(yearInt, monthInt);
    const ciclo = billingCycleForPagoMonth(yearInt, monthInt, tarjeta.dia_corte, tarjeta.dia_pago);

    const compras_normales = await CompraNormal.findAll({
      where: {
        tarjeta_id,
        fecha_compra: { [Op.between]: [ciclo.fechaInicio, ciclo.fechaFin] },
      },
      order: [['fecha_compra', 'ASC']],
    });

    const cuotas = await CuotaMensual.findAll({
      where: { estado: 'pendiente', fecha_estimada_pago: { [Op.between]: [fechaInicio, fechaFin] } },
      include: [{
        model: CompraTasaCero, as: 'compra_tasa_cero',
        where: { tarjeta_id, estado: 'activa' }, required: true,
        attributes: ['id', 'nombre', 'total_cuotas'],
      }],
      order: [['fecha_estimada_pago', 'ASC']],
    });

    const cuotas_credito = await cuotasCreditoPendientes(tarjeta.id, fechaInicio, fechaFin);

    const total_normales = parseFloat(compras_normales.filter(c => c.estado === 'pendiente').reduce((s, c) => s + parseFloat(c.monto), 0).toFixed(2));
    const total_cuotas   = parseFloat(cuotas.reduce((s, c) => s + parseFloat(c.monto_cuota), 0).toFixed(2));
    const total_creditos = parseFloat(cuotas_credito.reduce((s, c) => s + parseFloat(c.monto_total_cuota), 0).toFixed(2));

    res.json({
      tarjeta,
      ciclo_inicio:    ciclo.fechaInicio,
      ciclo_fin:       ciclo.fechaFin,
      compras_normales,
      cuotas,
      cuotas_credito,
      total_normales,
      total_cuotas,
      total_creditos,
      total: parseFloat((total_normales + total_cuotas + total_creditos).toFixed(2)),
    });
  } catch (err) { next(err); }
};

// POST /api/calendario/pago/confirmar  { tarjeta_id, year, month, cuenta_id? }
const confirmarPago = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const { tarjeta_id, year, month } = req.body;
    if (!tarjeta_id || !year || !month) {
      await t.rollback();
      return res.status(400).json({ error: 'Faltan parámetros' });
    }

    const yearInt  = parseInt(year);
    const monthInt = parseInt(month);
    const { fechaInicio, fechaFin } = monthRange(yearInt, monthInt);

    const tarjetas = await bloquearRegistros(Tarjeta, [tarjeta_id], t);
    const tarjeta = tarjetas.get(Number(tarjeta_id));
    if (!tarjeta) {
      await t.rollback();
      return res.status(404).json({ error: 'Tarjeta no encontrada' });
    }

    // Use explicitly provided cuenta_id, or fall back to the card's default payment account
    const cuenta_id = req.body.cuenta_id || tarjeta.cuenta_pago_id || null;

    const ciclo = billingCycleForPagoMonth(yearInt, monthInt, tarjeta.dia_corte, tarjeta.dia_pago);

    // Fetch pending records to compute total within the transaction
    const compras_pendientes = await CompraNormal.findAll({
      where: {
        tarjeta_id,
        estado: 'pendiente',
        fecha_compra: { [Op.between]: [ciclo.fechaInicio, ciclo.fechaFin] },
      },
      transaction: t,
    });

    const cuotas = await CuotaMensual.findAll({
      where: { estado: 'pendiente', fecha_estimada_pago: { [Op.between]: [fechaInicio, fechaFin] } },
      include: [{
        model: CompraTasaCero, as: 'compra_tasa_cero',
        where: { tarjeta_id, estado: 'activa' }, required: true,
      }],
      transaction: t,
    });

    const cuotasCredito = await cuotasCreditoPendientes(tarjeta.id, fechaInicio, fechaFin, t);

    const total_normales = compras_pendientes.reduce((s, c) => s + parseFloat(c.monto), 0);
    const total_cuotas   = cuotas.reduce((s, c) => s + parseFloat(c.monto_cuota), 0);
    const total_creditos = cuotasCredito.reduce((s, c) => s + parseFloat(c.monto_total_cuota), 0);
    const total          = parseFloat((total_normales + total_cuotas + total_creditos).toFixed(2));

    // Validate cuenta when there is something to pay
    if (total > 0 && !cuenta_id) {
      await t.rollback();
      return res.status(422).json({ error: 'Se debe seleccionar una cuenta desde donde realizar el pago.' });
    }
    let cuentaPago = null;
    if (cuenta_id) {
      const cuentas = await bloquearRegistros(Cuenta, [cuenta_id], t);
      cuentaPago = cuentas.get(Number(cuenta_id));
      if (!cuentaPago) {
        await t.rollback();
        return res.status(404).json({ error: 'Cuenta no encontrada' });
      }
    }

    // C1 — Validar saldo disponible antes de debitar
    if (total > 0 && cuenta_id) {
      const { saldo_actual } = await Cuenta.calcularSaldo(cuentaPago.id, sequelize, t);
      if (total > saldo_actual) {
        await t.rollback();
        return res.status(422).json({
          error: `Saldo insuficiente. Disponible: $${saldo_actual.toFixed(2)}, requerido: $${total.toFixed(2)}`,
        });
      }
    }

    // Mark compras normales as paid
    const [updatedNormales] = await CompraNormal.update(
      { estado: 'pagada' },
      {
        where: {
          tarjeta_id,
          estado: 'pendiente',
          fecha_compra: { [Op.between]: [ciclo.fechaInicio, ciclo.fechaFin] },
        },
        transaction: t,
      },
    );

    // Mark cuotas as paid and close completed tasa-cero purchases
    for (const cuota of cuotas) {
      await cuota.update(
        { estado: 'pagada', fecha_pago: new Date().toISOString().split('T')[0] },
        { transaction: t }
      );

      const restantes = await CuotaMensual.count({
        where: { tasa_cero_id: cuota.tasa_cero_id, estado: 'pendiente' },
        transaction: t,
      });
      if (restantes === 0) {
        await CompraTasaCero.update(
          { estado: 'finalizada' },
          { where: { id: cuota.tasa_cero_id }, transaction: t },
        );
      }
    }

    // Marcar cuotas de créditos sobre tarjeta y cerrar los créditos completos
    const hoy = new Date().toISOString().split('T')[0];
    for (const cuota of cuotasCredito) {
      await cuota.update({ estado: 'pagada', fecha_pago: hoy }, { transaction: t });
      const restantes = await CuotaCredito.count({
        where: { credito_id: cuota.credito_id, estado: 'pendiente' },
        transaction: t,
      });
      if (restantes === 0) {
        await CreditoRecibido.update({ estado: 'pagado' }, { where: { id: cuota.credito_id }, transaction: t });
      }
    }

    // Create egreso transaction in the selected account
    if (total > 0 && cuenta_id) {
      const MESES = ['Enero','Febrero','Marzo','Abril','Mayo','Junio','Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'];
      await Transaccion.create({
        cuenta_id:       parseInt(cuenta_id),
        tipo:            'egreso',
        monto:           total,
        descripcion:     `Pago tarjeta ${tarjeta.nombre} — ${MESES[monthInt - 1]} ${yearInt}`,
        fecha:           new Date().toISOString().split('T')[0],
        referencia_tipo: 'pago_tarjeta',
        referencia_id:   parseInt(tarjeta_id),
        usuario_id:      req.usuario?.id || null,
      }, { transaction: t });
    }

    await t.commit();

    const saldos = await calcularSaldosTarjeta(sequelize, tarjeta.id);

    res.json({
      ok:               true,
      normales_pagadas: updatedNormales,
      cuotas_pagadas:   cuotas.length,
      cuotas_credito_pagadas: cuotasCredito.length,
      total_pagado:     total,
      saldos,
    });
  } catch (err) {
    await t.rollback();
    next(err);
  }
};

module.exports = { getCalendario, getDetallePago, confirmarPago };
