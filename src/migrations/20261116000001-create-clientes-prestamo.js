'use strict';
module.exports = {
  async up(q, S) {
    await q.createTable('clientes_prestamo', {
      id: { type: S.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      nombre: { type: S.STRING, allowNull: false }, contacto: { type: S.STRING, allowNull: true },
      created_at: { type: S.DATE, allowNull: false }, updated_at: { type: S.DATE, allowNull: false },
    });
    await q.addColumn('prestamos', 'cliente_id', { type: S.INTEGER, allowNull: true, references: { model: 'clientes_prestamo', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'SET NULL' });
    await q.addIndex('prestamos', ['cliente_id'], { name: 'idx_prestamos_cliente_id' });
    await q.sequelize.query(`
      INSERT INTO clientes_prestamo (nombre, contacto, created_at, updated_at)
      SELECT DISTINCT ON (LOWER(TRIM(deudor_nombre)), COALESCE(LOWER(TRIM(deudor_contacto)), ''))
        TRIM(deudor_nombre), NULLIF(TRIM(deudor_contacto), ''), NOW(), NOW()
      FROM prestamos
      WHERE cliente_id IS NULL AND TRIM(deudor_nombre) <> ''
      ORDER BY LOWER(TRIM(deudor_nombre)), COALESCE(LOWER(TRIM(deudor_contacto)), ''), id
    `);
    await q.sequelize.query(`
      UPDATE prestamos p SET cliente_id = c.id
      FROM clientes_prestamo c
      WHERE p.cliente_id IS NULL
        AND LOWER(TRIM(p.deudor_nombre)) = LOWER(TRIM(c.nombre))
        AND COALESCE(LOWER(TRIM(p.deudor_contacto)), '') = COALESCE(LOWER(TRIM(c.contacto)), '')
    `);
  },
  async down(q) { await q.removeIndex('prestamos', 'idx_prestamos_cliente_id'); await q.removeColumn('prestamos', 'cliente_id'); await q.dropTable('clientes_prestamo'); },
};
