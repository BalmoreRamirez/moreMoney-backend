'use strict';

// Datos de prueba para verificar tarjetas, cortes, vencidos, tasa cero y créditos sobre tarjeta.
// Todo lleva el prefijo "DEMO QA -" y el seeder es idempotente y reversible. Ver SPEC-021.

const P = 'DEMO QA - ';
const CUENTAS = { pago: `${P}Cuenta de pago`, destino: `${P}Cuenta destino`, sinFondos: `${P}Cuenta sin fondos` };
const TARJETAS = {
  A: `${P}Tarjeta A (pago próximo)`,
  B: `${P}Tarjeta B (pago ya pasó)`,
  C: `${P}Tarjeta C (corte 31, pago 15)`,
  D: `${P}Tarjeta D (casi llena)`,
  E: `${P}Tarjeta E (sin cuenta de pago)`,
};

const pad = (n) => String(n).padStart(2, '0');
function fecha(year, monthIndex, day) {
  const base = new Date(Date.UTC(year, monthIndex, 1));
  const y = base.getUTCFullYear();
  const m = base.getUTCMonth();
  const ultimo = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return `${y}-${pad(m + 1)}-${pad(Math.min(day, ultimo))}`;
}
const hoy = new Date();
const Y = hoy.getUTCFullYear();
const M = hoy.getUTCMonth();
const D = hoy.getUTCDate();
const mes = (offset, day) => fecha(Y, M + offset, day);

// Fechas relativas a hoy en días y meses, para que los escenarios valgan el día que se ejecute.
const hoyUTC = new Date(Date.UTC(Y, M, D));
function enDias(base, n) { return new Date(base.getTime() + n * 86_400_000); }
const iso = (d) => d.toISOString().slice(0, 10);
const diaDe = (d) => d.getUTCDate();
function enMeses(base, n) { return fecha(base.getUTCFullYear(), base.getUTCMonth() + n, base.getUTCDate()); }

// Tarjeta A: último corte hace 8 días y su pago dentro de 16 (pago = corte + 24 días).
const corteA = enDias(hoyUTC, -8);
const pagoA = enDias(corteA, 24);
// Tarjeta B: último corte hace 20 días y su pago ya pasó (hace 10 días; pago = corte + 10 días).
const corteB = enDias(hoyUTC, -20);

async function one(qi, table, where, transaction) {
  const rows = await qi.select(null, table, { where, transaction });
  return rows[0] || null;
}

async function insertar(qi, table, row, where, transaction) {
  await qi.bulkInsert(table, [row], { transaction });
  return one(qi, table, where, transaction);
}

module.exports = {
  async up(qi) {
    await qi.sequelize.transaction(async (transaction) => {
      if (await one(qi, 'cuentas', { nombre: CUENTAS.pago }, transaction)) return;
      const now = new Date();
      const t = (extra) => ({ ...extra, created_at: now, updated_at: now });
      const usuario = await one(qi, 'usuarios', { usuario: 'balmore' }, transaction);

      // ── Cuentas ──────────────────────────────────────────────
      const cuentaPago = await insertar(qi, 'cuentas', t({ nombre: CUENTAS.pago, tipo: 'banco', saldo_inicial: 3000 }), { nombre: CUENTAS.pago }, transaction);
      const cuentaDestino = await insertar(qi, 'cuentas', t({ nombre: CUENTAS.destino, tipo: 'banco', saldo_inicial: 0 }), { nombre: CUENTAS.destino }, transaction);
      const cuentaSinFondos = await insertar(qi, 'cuentas', t({ nombre: CUENTAS.sinFondos, tipo: 'efectivo', saldo_inicial: 5 }), { nombre: CUENTAS.sinFondos }, transaction);

      // ── Tarjetas ─────────────────────────────────────────────
      const tarjeta = async (clave, extra) => insertar(qi, 'tarjetas', t({ nombre: TARJETAS[clave], banco: 'Banco QA', ...extra }), { nombre: TARJETAS[clave] }, transaction);
      const A = await tarjeta('A', { limite_credito: 2000, dia_corte: diaDe(corteA), dia_pago: diaDe(pagoA), cuenta_pago_id: cuentaPago.id });
      const B = await tarjeta('B', { limite_credito: 1000, dia_corte: diaDe(corteB), dia_pago: diaDe(enDias(corteB, 10)), cuenta_pago_id: cuentaPago.id });
      const C = await tarjeta('C', { limite_credito: 1000, dia_corte: 31, dia_pago: 15, cuenta_pago_id: cuentaPago.id });
      const Dt = await tarjeta('D', { limite_credito: 100, dia_corte: 10, dia_pago: 25, cuenta_pago_id: cuentaSinFondos.id });
      await tarjeta('E', { limite_credito: 500, dia_corte: 12, dia_pago: 28, cuenta_pago_id: null });

      // ── Compras normales ─────────────────────────────────────
      const compra = (tarjetaRow, nombre, monto, fechaCompra, estado = 'pendiente') => ({
        tarjeta_id: tarjetaRow.id, nombre: `${P}${nombre}`, monto, fecha_compra: fechaCompra, estado, created_at: now, updated_at: now,
      });
      await qi.bulkInsert('compras_normales', [
        // Tarjeta A: dos compras del ciclo vencido, dos del ciclo a pagar, dos en proceso y una pagada.
        compra(A, 'A vencida 1', 120.5, iso(enDias(corteA, -45))),
        compra(A, 'A vencida 2', 80, iso(enDias(corteA, -32))),
        compra(A, 'A a pagar 1', 45.25, iso(enDias(corteA, -20))),
        compra(A, 'A a pagar 2', 60, iso(enDias(corteA, -5))),
        compra(A, 'A en proceso 1', 30, iso(enDias(hoyUTC, -3))),
        compra(A, 'A en proceso 2', 12.75, iso(hoyUTC)),
        compra(A, 'A ya pagada', 99, iso(enDias(corteA, -90)), 'pagada'),
        // Tarjeta B: el pago del último corte ya pasó; el próximo pago es el del corte en proceso.
        compra(B, 'B vencida', 70, iso(enDias(corteB, -10))),
        compra(B, 'B en proceso', 25, iso(enDias(hoyUTC, -5))),
        // Tarjeta C: día de corte 31.
        compra(C, 'C fin de mes', 55.55, mes(-1, 30)),
        compra(C, 'C reciente', 15, mes(0, 1)),
        // Tarjeta D: casi llena (95 de 100).
        compra(Dt, 'D consumo', 95, mes(0, 1)),
      ], { transaction });

      // ── Tasa cero en la tarjeta A (cuota 1 pagada, 2 vencida, 3 del mes, 4-6 futuras) ──
      const tasaCero = await insertar(qi, 'compras_tasa_cero', t({
        tarjeta_id: A.id, nombre: `${P}Tasa cero A`, monto_total: 600, total_cuotas: 6, fecha_compra: iso(enDias(corteA, -90)), estado: 'activa',
      }), { nombre: `${P}Tasa cero A` }, transaction);
      // Cuota 1 pagada, 2 vencida, 3 con el próximo pago y 4-6 en los meses siguientes.
      const fechasTasa = [enMeses(pagoA, -2), enMeses(pagoA, -1), iso(pagoA), enMeses(pagoA, 1), enMeses(pagoA, 2), enMeses(pagoA, 3)];
      await qi.bulkInsert('cuotas_mensuales', fechasTasa.map((f, i) => ({
        tasa_cero_id: tasaCero.id, numero_cuota: i + 1, monto_cuota: 100, fecha_estimada_pago: f,
        estado: i === 0 ? 'pagada' : 'pendiente', fecha_pago: i === 0 ? f : null, created_at: now, updated_at: now,
      })), { transaction });

      // ── Crédito sobre tarjeta A: 3 cuotas (capital 100 + interés 9): 1 vencida, 2 próximo pago, 3 futura ──
      const creditoTarjeta = await insertar(qi, 'creditos_recibidos', t({
        nombre: `${P}Crédito sobre tarjeta A`, capital: 300, tipo_interes: 'simple', tasa_mensual: 0.03, num_cuotas: 3,
        fecha_inicio: iso(enDias(corteA, -45)), cuenta_id: cuentaDestino.id, tarjeta_id: A.id, proposito_tipo: null, proposito_id: null, estado: 'activo',
      }), { nombre: `${P}Crédito sobre tarjeta A` }, transaction);
      await qi.bulkInsert('cuotas_credito', [enMeses(pagoA, -1), iso(pagoA), enMeses(pagoA, 1)].map((f, i) => ({
        credito_id: creditoTarjeta.id, numero_cuota: i + 1, capital_cuota: 100, interes_cuota: 9, monto_total_cuota: 109,
        fecha_estimada: f, estado: 'pendiente', fecha_pago: null, created_at: now, updated_at: now,
      })), { transaction });
      await qi.bulkInsert('transacciones', [{
        cuenta_id: cuentaDestino.id, tipo: 'ingreso', monto: 300, descripcion: `${P}Crédito sobre tarjeta A`, fecha: iso(enDias(corteA, -45)),
        referencia_tipo: 'credito_recibido', referencia_id: creditoTarjeta.id, usuario_id: usuario ? usuario.id : null,
        created_at: now, updated_at: now,
      }], { transaction });

      // ── Crédito directo del banco (4 cuotas, 1 pagada, 2 vence hoy) ──
      const creditoBanco = await insertar(qi, 'creditos_recibidos', t({
        nombre: `${P}Crédito banco directo`, capital: 400, tipo_interes: 'simple', tasa_mensual: 0.02, num_cuotas: 4,
        fecha_inicio: mes(-2, D), cuenta_id: cuentaPago.id, tarjeta_id: null, proposito_tipo: null, proposito_id: null, estado: 'activo',
      }), { nombre: `${P}Crédito banco directo` }, transaction);
      const fechasBanco = [mes(-1, D), mes(0, D), mes(1, D), mes(2, D)];
      await qi.bulkInsert('cuotas_credito', fechasBanco.map((f, i) => ({
        credito_id: creditoBanco.id, numero_cuota: i + 1, capital_cuota: 100, interes_cuota: 8, monto_total_cuota: 108,
        fecha_estimada: f, estado: i === 0 ? 'pagada' : 'pendiente', fecha_pago: i === 0 ? f : null, created_at: now, updated_at: now,
      })), { transaction });
      await qi.bulkInsert('transacciones', [
        { cuenta_id: cuentaPago.id, tipo: 'ingreso', monto: 400, descripcion: `${P}Crédito banco directo`, fecha: mes(-2, D), referencia_tipo: 'credito_recibido', referencia_id: creditoBanco.id },
        { cuenta_id: cuentaPago.id, tipo: 'egreso', monto: 108, descripcion: `${P}Cuota 1/4 crédito banco directo`, fecha: mes(-1, D), referencia_tipo: 'cuota_credito', referencia_id: null },
      ].map((row) => ({ ...row, usuario_id: usuario ? usuario.id : null, created_at: now, updated_at: now })), { transaction });
    });
  },

  async down(qi) {
    await qi.sequelize.transaction(async (transaction) => {
      const like = `${P}%`;
      const ids = async (table, column = 'nombre') => {
        const [rows] = await qi.sequelize.query(`SELECT id FROM ${table} WHERE ${column} LIKE :like`, { replacements: { like }, transaction });
        return rows.map((r) => r.id);
      };
      const tarjetas = await ids('tarjetas');
      const cuentas = await ids('cuentas');
      const creditos = await ids('creditos_recibidos');
      const tasaCero = await ids('compras_tasa_cero');
      const del = (table, where) => qi.bulkDelete(table, where, { transaction });

      // Movimientos creados al pagar el corte o al operar con estas cuentas/tarjetas.
      if (cuentas.length) await del('transacciones', { cuenta_id: cuentas });
      if (creditos.length) await del('cuotas_credito', { credito_id: creditos });
      if (creditos.length) await del('creditos_recibidos', { id: creditos });
      if (tasaCero.length) await del('cuotas_mensuales', { tasa_cero_id: tasaCero });
      if (tarjetas.length) {
        // Compras o créditos que se hayan agregado a mano sobre tarjetas DEMO QA.
        const [extra] = await qi.sequelize.query('SELECT id FROM compras_tasa_cero WHERE tarjeta_id IN (:t)', { replacements: { t: tarjetas }, transaction });
        const extraIds = extra.map((r) => r.id).filter((id) => !tasaCero.includes(id));
        if (extraIds.length) await del('cuotas_mensuales', { tasa_cero_id: extraIds });
        await del('compras_tasa_cero', { tarjeta_id: tarjetas });
        await del('compras_normales', { tarjeta_id: tarjetas });
        const [creditosExtra] = await qi.sequelize.query('SELECT id FROM creditos_recibidos WHERE tarjeta_id IN (:t)', { replacements: { t: tarjetas }, transaction });
        if (creditosExtra.length) {
          const cids = creditosExtra.map((r) => r.id);
          await del('cuotas_credito', { credito_id: cids });
          await del('creditos_recibidos', { id: cids });
        }
        await del('tarjetas', { id: tarjetas });
      }
      if (cuentas.length) await del('cuentas', { id: cuentas });
    });
  },
};
