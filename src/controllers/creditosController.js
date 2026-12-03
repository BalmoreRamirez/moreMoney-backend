'use strict';

const db = require('../models');
const { CreditoRecibido, CuotaCredito, Cuenta, Tarjeta, Transaccion, sequelize } = db;
const { bloquearRegistros } = require('../utils/bloqueos');
const { calcularSaldosTarjeta } = require('../utils/saldosTarjeta');
const { calcFechasCuotas } = require('../utils/fechasCuotas');

// ─── helpers ────────────────────────────────────────────────────────────────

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
  const capitalCuota  = parseFloat((cap / n).toFixed(2));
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
    const capitalCuota = esUltima
      ? parseFloat(saldo.toFixed(2))
      : parseFloat((cuotaFija - interesCuota).toFixed(2));
    const totalCuota   = esUltima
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

// Tabla de amortización; en tarjeta, las fechas siguen el ciclo de corte y pago (DEC-007).
function construirCuotas({ tipo_interes, capital, tasa_mensual, num_cuotas, fecha_inicio }, tarjeta) {
  const cuotas = tipo_interes === 'simple'
    ? generarCuotasSimple(capital, tasa_mensual, num_cuotas, fecha_inicio)
    : generarCuotasCompuesto(capital, tasa_mensual, num_cuotas, fecha_inicio);
  if (tarjeta) {
    const fechas = calcFechasCuotas(fecha_inicio, tarjeta.dia_corte, tarjeta.dia_pago, Number(num_cuotas));
    cuotas.forEach((q, i) => { q.fecha_estimada = fechas[i]; });
  }
  return cuotas;
}

function descripcionIngreso(tarjeta, nombre) {
  return tarjeta ? `Crédito sobre tarjeta ${tarjeta.nombre} — ${nombre}` : `Crédito recibido — ${nombre}`;
}

function includeBase() {
  return [
    { model: Cuenta,      as: 'cuenta', attributes: ['id', 'nombre', 'tipo'] },
    { model: Tarjeta,     as: 'tarjeta', attributes: ['id', 'nombre', 'banco', 'dia_corte', 'dia_pago'], required: false },
    { model: CuotaCredito, as: 'cuotas', order: [['numero_cuota', 'ASC']] },
  ];
}

function mapCredito(c) {
  const json   = c.toJSON ? c.toJSON() : c;
  const cuotas = json.cuotas || [];

  const total_interes   = parseFloat(cuotas.reduce((s, q) => s + parseFloat(q.interes_cuota), 0).toFixed(2));
  const total_deuda     = parseFloat((parseFloat(json.capital) + total_interes).toFixed(2));
  const total_pagado    = parseFloat(cuotas.filter(q => q.estado === 'pagada').reduce((s, q) => s + parseFloat(q.monto_total_cuota), 0).toFixed(2));
  const saldo_pendiente = parseFloat(cuotas.filter(q => q.estado === 'pendiente').reduce((s, q) => s + parseFloat(q.monto_total_cuota), 0).toFixed(2));
  const proxima_cuota   = cuotas.find(q => q.estado === 'pendiente') || null;
  const cuotas_pagadas  = cuotas.filter(q => q.estado === 'pagada').length;

  return { ...json, total_interes, total_deuda, total_pagado, saldo_pendiente, proxima_cuota, cuotas_pagadas };
}

// ─── CRUD ────────────────────────────────────────────────────────────────────

const index = async (req, res, next) => {
  try {
    const { estado } = req.query;
    const where = {};
    if (estado) where.estado = estado;

    const list = await CreditoRecibido.findAll({
      where,
      include: includeBase(),
      order: [['created_at', 'DESC']],
    });

    res.json({ data: list.map(mapCredito) });
  } catch (err) { next(err); }
};

const show = async (req, res, next) => {
  try {
    const credito = await CreditoRecibido.findByPk(req.params.id, { include: includeBase() });
    if (!credito) return res.status(404).json({ error: 'Crédito no encontrado' });
    res.json(mapCredito(credito));
  } catch (err) { next(err); }
};

// POST /api/creditos
const store = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const { nombre, capital, tipo_interes, tasa_mensual, num_cuotas, fecha_inicio, cuenta_id, proposito_tipo, proposito_id } = req.body;

    const cuenta = await Cuenta.findByPk(cuenta_id);
    if (!cuenta) { await t.rollback(); return res.status(404).json({ error: 'Cuenta no encontrada' }); }

    // Crédito sobre tarjeta: consume cupo por el capital y exige cuenta de pago configurada.
    const tarjetaId = req.body.tarjeta_id ? Number(req.body.tarjeta_id) : null;
    let tarjeta = null;
    if (tarjetaId) {
      const tarjetas = await bloquearRegistros(Tarjeta, [tarjetaId], t);
      tarjeta = tarjetas.get(tarjetaId);
      if (!tarjeta) { await t.rollback(); return res.status(404).json({ error: 'Tarjeta no encontrada' }); }
      if (!tarjeta.cuenta_pago_id) {
        await t.rollback();
        return res.status(422).json({ error: 'La tarjeta necesita una cuenta de pago configurada para tomar un crédito sobre ella.' });
      }
      const saldos = await calcularSaldosTarjeta(sequelize, tarjeta.id, t);
      const capitalNumero = Number(capital);
      if (!Number.isFinite(capitalNumero) || capitalNumero <= 0 || capitalNumero > saldos.saldo_disponible) {
        await t.rollback();
        return res.status(422).json({ error: `El capital no puede superar el disponible de la tarjeta ($${saldos.saldo_disponible.toFixed(2)}).` });
      }
    }

    const credito = await CreditoRecibido.create(
      { nombre, capital, tipo_interes, tasa_mensual, num_cuotas, fecha_inicio, cuenta_id, proposito_tipo: proposito_tipo || null, proposito_id: proposito_id || null, tarjeta_id: tarjeta ? tarjeta.id : null, estado: 'activo' },
      { transaction: t },
    );

    const cuotas = construirCuotas({ tipo_interes, capital, tasa_mensual, num_cuotas, fecha_inicio }, tarjeta);

    await CuotaCredito.bulkCreate(
      cuotas.map(q => ({ ...q, credito_id: credito.id })),
      { transaction: t },
    );

    await Transaccion.create({
      cuenta_id,
      tipo:            'ingreso',
      monto:           capital,
      descripcion:     descripcionIngreso(tarjeta, nombre),
      fecha:           fecha_inicio,
      referencia_tipo: 'credito_recibido',
      referencia_id:   credito.id,
      usuario_id:      req.usuario?.id || null,
    }, { transaction: t });

    await t.commit();

    const result = await CreditoRecibido.findByPk(credito.id, { include: includeBase() });
    res.status(201).json(mapCredito(result));
  } catch (err) { await t.rollback(); next(err); }
};

// PUT /api/creditos/:id — solo si está activo y sin cuotas pagadas (SPEC-028)
const update = async (req, res, next) => {
  const t = await sequelize.transaction();
  const fallo = async (status, error) => { await t.rollback(); return res.status(status).json({ error }); };
  try {
    const credito = await CreditoRecibido.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!credito) return await fallo(404, 'Crédito no encontrado');

    const cuotasActuales = await CuotaCredito.findAll({ where: { credito_id: credito.id }, transaction: t });
    if (credito.estado !== 'activo' || cuotasActuales.some(q => q.estado === 'pagada')) {
      return await fallo(422, 'No se puede editar un crédito con cuotas ya pagadas.');
    }

    const { nombre, capital, tipo_interes, tasa_mensual, num_cuotas, fecha_inicio, cuenta_id, proposito_tipo, proposito_id } = req.body;
    const tarjetaId = req.body.tarjeta_id ? Number(req.body.tarjeta_id) : null;
    const cuentaViejaId = Number(credito.cuenta_id);
    const cuentaNuevaId = Number(cuenta_id);
    const capitalViejo = parseFloat(credito.capital);
    const capitalNuevo = parseFloat(capital);

    const cuentas = await bloquearRegistros(Cuenta, [...new Set([cuentaViejaId, cuentaNuevaId])], t);
    if (!cuentas.get(cuentaNuevaId)) return await fallo(404, 'Cuenta no encontrada');

    let tarjeta = null;
    if (tarjetaId) {
      const tarjetas = await bloquearRegistros(Tarjeta, [tarjetaId], t);
      tarjeta = tarjetas.get(tarjetaId);
      if (!tarjeta) return await fallo(404, 'Tarjeta no encontrada');
      if (!tarjeta.cuenta_pago_id) return await fallo(422, 'La tarjeta necesita una cuenta de pago configurada para tomar un crédito sobre ella.');
      const saldos = await calcularSaldosTarjeta(sequelize, tarjeta.id, t);
      // El capital pendiente de este mismo crédito ya cuenta como gastado: se libera para validar.
      const propio = credito.tarjeta_id && Number(credito.tarjeta_id) === tarjeta.id ? capitalViejo : 0;
      const disponible = saldos.saldo_disponible + propio;
      if (!Number.isFinite(capitalNuevo) || capitalNuevo <= 0 || capitalNuevo > disponible + 1e-9) {
        return await fallo(422, `El capital no puede superar el disponible de la tarjeta ($${disponible.toFixed(2)}).`);
      }
    }

    // La cuenta que pierde capital debe conservarlo para revertir el ingreso anterior.
    const { saldo_actual } = await Cuenta.calcularSaldo(cuentaViejaId, sequelize, t);
    const reduccion = cuentaViejaId === cuentaNuevaId ? capitalViejo - capitalNuevo : capitalViejo;
    if (reduccion > 0 && reduccion > saldo_actual) {
      return await fallo(422, 'No se puede editar el crédito: la cuenta no conserva el capital recibido para revertirlo.');
    }

    await credito.update(
      { nombre, capital, tipo_interes, tasa_mensual, num_cuotas, fecha_inicio, cuenta_id, proposito_tipo: proposito_tipo || null, proposito_id: proposito_id || null, tarjeta_id: tarjeta ? tarjeta.id : null },
      { transaction: t },
    );

    const cuotas = construirCuotas({ tipo_interes, capital, tasa_mensual, num_cuotas, fecha_inicio }, tarjeta);
    await CuotaCredito.destroy({ where: { credito_id: credito.id }, transaction: t });
    await CuotaCredito.bulkCreate(cuotas.map(q => ({ ...q, credito_id: credito.id })), { transaction: t });

    await Transaccion.update(
      { cuenta_id, monto: capital, fecha: fecha_inicio, descripcion: descripcionIngreso(tarjeta, nombre) },
      { where: { referencia_tipo: 'credito_recibido', referencia_id: credito.id }, transaction: t },
    );

    await t.commit();
    const result = await CreditoRecibido.findByPk(credito.id, { include: includeBase() });
    res.json(mapCredito(result));
  } catch (err) { await t.rollback(); next(err); }
};

// DELETE /api/creditos/:id — solo si no hay cuotas pagadas
const destroy = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const credito = await CreditoRecibido.findByPk(req.params.id, {
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!credito) { await t.rollback(); return res.status(404).json({ error: 'Crédito no encontrado' }); }

    const cuotas = await CuotaCredito.findAll({ where: { credito_id: credito.id }, transaction: t });
    const tienePagadas = cuotas.some(q => q.estado === 'pagada');
    if (tienePagadas) {
      await t.rollback();
      return res.status(422).json({ error: 'No se puede eliminar un crédito con cuotas ya pagadas.' });
    }

    const cuentas = await bloquearRegistros(Cuenta, [credito.cuenta_id], t);
    const cuenta = cuentas.get(Number(credito.cuenta_id));
    const { saldo_actual } = await Cuenta.calcularSaldo(cuenta.id, sequelize, t);
    if (credito.capital > saldo_actual) {
      await t.rollback();
      return res.status(422).json({ error: 'No se puede eliminar el crédito: la cuenta no conserva el capital recibido para revertirlo.' });
    }

    await Transaccion.destroy({
      where: { referencia_tipo: 'credito_recibido', referencia_id: credito.id },
      transaction: t,
    });

    await credito.destroy({ transaction: t });
    await t.commit();
    res.status(204).send();
  } catch (err) { await t.rollback(); next(err); }
};

// ─── PAGAR CUOTA ─────────────────────────────────────────────────────────────

// POST /api/creditos/:id/cuotas/:cuotaId/pagar  { cuenta_pago_id, fecha_pago }
const pagarCuota = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const credito = await CreditoRecibido.findByPk(req.params.id, {
      transaction: t,
      lock: t.LOCK.UPDATE,
    });
    if (!credito)            { await t.rollback(); return res.status(404).json({ error: 'Crédito no encontrado' }); }
    if (credito.estado === 'pagado') { await t.rollback(); return res.status(422).json({ error: 'Este crédito ya está pagado.' }); }
    if (credito.tarjeta_id) {
      await t.rollback();
      return res.status(422).json({ error: 'Las cuotas de un crédito sobre tarjeta se pagan al confirmar el pago del corte de la tarjeta.' });
    }

    const cuotas = await CuotaCredito.findAll({
      where: { credito_id: credito.id },
      order: [['numero_cuota', 'ASC']],
      transaction: t,
    });
    const cuota = cuotas.find(q => q.id === parseInt(req.params.cuotaId));
    if (!cuota)               { await t.rollback(); return res.status(404).json({ error: 'Cuota no encontrada' }); }
    if (cuota.estado === 'pagada') { await t.rollback(); return res.status(422).json({ error: 'Esta cuota ya fue pagada.' }); }

    // A3: Solo se puede pagar la primera cuota pendiente en orden
    const primeraPendiente = cuotas
      .filter(q => q.estado === 'pendiente')
      .sort((a, b) => a.numero_cuota - b.numero_cuota)[0];
    if (!primeraPendiente || primeraPendiente.id !== cuota.id) {
      await t.rollback();
      return res.status(422).json({ error: `Debes pagar las cuotas en orden. La siguiente es la cuota ${primeraPendiente?.numero_cuota}.` });
    }

    const { cuenta_pago_id, fecha_pago } = req.body;
    if (!cuenta_pago_id || !fecha_pago) {
      await t.rollback();
      return res.status(422).json({ error: 'Se requiere cuenta_pago_id y fecha_pago.' });
    }

    const cuentas = await bloquearRegistros(Cuenta, [cuenta_pago_id], t);
    const cuentaPago = cuentas.get(Number(cuenta_pago_id));
    if (!cuentaPago) { await t.rollback(); return res.status(404).json({ error: 'Cuenta de pago no encontrada' }); }

    const { saldo_actual } = await Cuenta.calcularSaldo(cuentaPago.id, sequelize, t);
    const montoCuota = parseFloat(cuota.monto_total_cuota);
    if (montoCuota > saldo_actual) {
      await t.rollback();
      return res.status(422).json({ error: `Saldo insuficiente. Disponible: $${saldo_actual.toFixed(2)}, requerido: $${montoCuota.toFixed(2)}` });
    }

    await cuota.update({ estado: 'pagada', fecha_pago }, { transaction: t });

    await Transaccion.create({
      cuenta_id:       cuentaPago.id,
      tipo:            'egreso',
      monto:           cuota.monto_total_cuota,
      descripcion:     `Cuota ${cuota.numero_cuota}/${credito.num_cuotas} — ${credito.nombre}`,
      fecha:           fecha_pago,
      referencia_tipo: 'cuota_credito',
      referencia_id:   cuota.id,
      usuario_id:      req.usuario?.id || null,
    }, { transaction: t });

    // Si todas las cuotas están pagadas, marcar el crédito como pagado
    const todasPagadas = cuotas.every(q => q.id === cuota.id || q.estado === 'pagada');
    if (todasPagadas) {
      await credito.update({ estado: 'pagado' }, { transaction: t });
    }

    await t.commit();

    const result = await CreditoRecibido.findByPk(credito.id, { include: includeBase() });
    res.json(mapCredito(result));
  } catch (err) { await t.rollback(); next(err); }
};

module.exports = { index, show, store, update, destroy, pagarCuota };
