'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parsearCentavos, aCentavos, desdeCentavos } = require('../src/utils/montos');
const { calcularSaldoPrestamo } = require('../src/utils/saldosPrestamo');
const { clasificarPrestamo } = require('../src/utils/clasificacionPrestamo');
const { resumirSaldosTarjeta } = require('../src/utils/saldosTarjeta');
const { calcFechasCuotas } = require('../src/utils/fechasCuotas');
const { bloquearRegistros } = require('../src/utils/bloqueos');
const { archivarMovimientos } = require('../src/utils/archivarMovimientos');

test('parsearCentavos acepta valores de hasta dos decimales sin redondear', () => {
  assert.equal(parsearCentavos('12'), 1200);
  assert.equal(parsearCentavos('12.3'), 1230);
  assert.equal(parsearCentavos('12.34'), 1234);
  assert.equal(parsearCentavos(0.1), 10);
  assert.equal(parsearCentavos('99999999.99'), 9_999_999_999);
});

test('parsearCentavos rechaza precisión inválida y valores fuera de DECIMAL(10,2)', () => {
  for (const valor of ['-1.00', '1.001', '1e2', '', '100000000.00', NaN, null, {}]) {
    assert.equal(parsearCentavos(valor), null, `valor inválido: ${String(valor)}`);
  }
});

test('conversiones de centavos mantienen el importe a dos decimales', () => {
  assert.equal(aCentavos('123.45'), 12345);
  assert.equal(desdeCentavos(12345), 123.45);
  assert.equal(aCentavos('no es monto'), NaN);
});

test('el préstamo aplica el porcentaje de interés una sola vez sobre el capital', () => {
  const prestamo = {
    capital: '200.00',
    tasa_interes_mensual: '0.2000',
  };
  const saldo = calcularSaldoPrestamo(prestamo, [{ monto: '100.00' }]);
  assert.deepEqual(saldo, {
    interes_generado: 40,
    total_deuda: 240,
    total_pagado: 100,
    saldo_pendiente: 140,
    ganancia: -100,
  });
});

test('un centavo de saldo pendiente no clasifica el préstamo como liquidado', () => {
  const prestamo = { capital: '0.01', tasa_interes_mensual: '0.5000', fecha_inicio: '2026-11-16', dias_duracion: 30 };
  const pagos = [{ monto: '0.01', fecha_pago: '2026-11-16' }];

  assert.equal(calcularSaldoPrestamo(prestamo, pagos).saldo_pendiente, 0.01);
  assert.deepEqual(clasificarPrestamo(prestamo, pagos, new Date('2026-11-16T12:00:00Z')), {
    categoria_pago: 'pendiente', fecha_liquidacion: null,
  });
});

test('clasifica la liquidación exacta antes, en y después del vencimiento', () => {
  const prestamo = { capital: '100.00', tasa_interes_mensual: '0.0000', fecha_inicio: '2026-11-16', dias_duracion: 2 };
  const clasificarEnFecha = (fecha_pago) => clasificarPrestamo(prestamo, [{ monto: '100.00', fecha_pago }], new Date('2026-11-16T12:00:00Z')).categoria_pago;

  assert.equal(clasificarEnFecha('2026-11-16'), 'anticipado');
  assert.equal(clasificarEnFecha('2026-11-17'), 'puntual');
  assert.equal(clasificarEnFecha('2026-11-18'), 'tardio');
});

test('el cálculo de crédito de tarjeta descuenta cuotas pagadas del saldo usado', () => {
  assert.deepEqual(resumirSaldosTarjeta({
    limite_credito: '1000.00',
    sum_normales: '120.00',
    sum_tasa_cero: '300.00',
    sum_cuotas_pagadas: '50.00',
  }), {
    limite_credito: 1000,
    saldo_gastado: 370,
    saldo_disponible: 630,
  });
});

test('los bloqueos de registros se solicitan en orden estable y sin IDs duplicados', async () => {
  const solicitados = [];
  const transaction = { LOCK: { UPDATE: 'UPDATE' } };
  const Model = {
    async findByPk(id, options) {
      solicitados.push({ id, options });
      return { id };
    },
  };

  const bloqueados = await bloquearRegistros(Model, [3, 2, 3, 0, -1, '1'], transaction);

  assert.deepEqual(solicitados.map(({ id }) => id), [1, 2, 3]);
  assert.equal(solicitados[0].options.transaction, transaction);
  assert.equal(solicitados[0].options.lock, 'UPDATE');
  assert.deepEqual([...bloqueados.keys()], [1, 2, 3]);
});

test('archivar movimientos conserva monto y tipo, y elimina la referencia huérfana', async () => {
  const transaction = { id: 'tx' };
  const movimiento = {
    monto: '250.00',
    tipo: 'egreso',
    referencia_tipo: 'prestamo',
    referencia_id: 17,
    descripcion: 'Préstamo a Ana',
    async update(values, options) {
      assert.equal(options.transaction, transaction);
      Object.assign(this, values);
    },
  };

  await archivarMovimientos([movimiento], {
    tipo: 'prestamo_archivado',
    entidad: 'préstamo',
    entidadId: 17,
    transaction,
  });

  assert.equal(movimiento.monto, '250.00');
  assert.equal(movimiento.tipo, 'egreso');
  assert.equal(movimiento.referencia_tipo, 'prestamo_archivado');
  assert.equal(movimiento.referencia_id, null);
  assert.match(movimiento.descripcion, /Ficha de préstamo #17 archivada/);
});

test('la descripción archivada no excede el tamaño VARCHAR(255)', async () => {
  const movimiento = {
    descripcion: 'X'.repeat(300),
    async update(values) { Object.assign(this, values); },
  };

  await archivarMovimientos([movimiento], {
    tipo: 'inversion_archivada',
    entidad: 'inversión',
    entidadId: 4,
    transaction: {},
  });

  assert.equal(movimiento.descripcion.length, 255);
  assert.match(movimiento.descripcion, /Ficha de inversión #4 archivada/);
});

test('calcFechasCuotas usa el ciclo de corte y pago del calendario', () => {
  // Compra antes o en el corte: la primera cuota vence en el pago de ese corte.
  assert.deepEqual(calcFechasCuotas('2026-11-10', 24, 18, 3), ['2026-12-18', '2027-01-18', '2027-02-18']);
  assert.deepEqual(calcFechasCuotas('2026-11-24', 24, 18, 1), ['2026-12-18']);
  // Compra después del corte: entra al corte del mes siguiente.
  assert.deepEqual(calcFechasCuotas('2026-11-25', 24, 18, 2), ['2027-01-18', '2027-02-18']);
  // Pago posterior al corte dentro del mismo mes.
  assert.deepEqual(calcFechasCuotas('2026-12-03', 5, 20, 2), ['2026-12-20', '2027-01-20']);
  assert.deepEqual(calcFechasCuotas('2026-12-06', 5, 20, 2), ['2027-01-20', '2027-02-20']);
});

test('calcFechasCuotas limita días inexistentes al fin de mes', () => {
  assert.deepEqual(calcFechasCuotas('2026-12-20', 10, 31, 3), ['2027-01-31', '2027-02-28', '2027-03-31']);
  assert.deepEqual(calcFechasCuotas('2027-02-28', 31, 15, 1), ['2027-03-15']);
  assert.deepEqual(calcFechasCuotas('2026-12-31', 31, 31, 2), ['2027-01-31', '2027-02-28']);
});

test('resumirSaldosTarjeta opera en centavos y suma el capital pendiente de créditos', () => {
  // 500 - 300.10 debe dar exactamente 199.90 (en flotante daría 199.89999…).
  const exacto = resumirSaldosTarjeta({
    limite_credito: '500.00', sum_normales: '100.05', sum_tasa_cero: '200.05', sum_cuotas_pagadas: '0',
  });
  assert.equal(exacto.saldo_gastado, 300.1);
  assert.equal(exacto.saldo_disponible, 199.9);

  const conCredito = resumirSaldosTarjeta({
    limite_credito: '500.00', sum_normales: '0.10', sum_tasa_cero: '0.20', sum_cuotas_pagadas: '0',
    sum_creditos_capital: '199.70',
  });
  assert.equal(conCredito.saldo_gastado, 200);
  assert.equal(conCredito.saldo_disponible, 300);

  // Las cuotas pagadas liberan cupo y el gastado nunca es negativo.
  const sinDeuda = resumirSaldosTarjeta({
    limite_credito: '100.00', sum_normales: '0', sum_tasa_cero: '10.00', sum_cuotas_pagadas: '10.00',
  });
  assert.equal(sinDeuda.saldo_gastado, 0);
  assert.equal(sinDeuda.saldo_disponible, 100);
});
