'use strict';
module.exports = {
  async up(q, S) {
    await q.addColumn('clientes_prestamo', 'activo', { type: S.BOOLEAN, allowNull: false, defaultValue: true });
  },
  async down(q) { await q.removeColumn('clientes_prestamo', 'activo'); },
};
