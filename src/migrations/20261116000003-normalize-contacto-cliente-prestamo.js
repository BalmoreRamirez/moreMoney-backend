'use strict';

module.exports = {
  async up(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      const [contactosAmbiguos] = await queryInterface.sequelize.query(`
        SELECT c.id, c.nombre
        FROM clientes_prestamo c
        JOIN prestamos p ON p.cliente_id = c.id
        WHERE NULLIF(BTRIM(c.contacto), '') IS NULL
          AND NULLIF(BTRIM(p.deudor_contacto), '') IS NOT NULL
        GROUP BY c.id, c.nombre
        HAVING COUNT(DISTINCT LOWER(BTRIM(p.deudor_contacto))) > 1
      `, { transaction });

      if (contactosAmbiguos.length) {
        const ids = contactosAmbiguos.map(({ id }) => id).join(', ');
        throw new Error(`No se puede normalizar el contacto: clientes con valores legados distintos: ${ids}`);
      }

      await queryInterface.sequelize.query(`
        UPDATE clientes_prestamo c
        SET contacto = legado.contacto,
            updated_at = NOW()
        FROM (
          SELECT DISTINCT ON (cliente_id)
            cliente_id,
            NULLIF(BTRIM(deudor_contacto), '') AS contacto
          FROM prestamos
          WHERE cliente_id IS NOT NULL
            AND NULLIF(BTRIM(deudor_contacto), '') IS NOT NULL
          ORDER BY cliente_id, id
        ) legado
        WHERE c.id = legado.cliente_id
          AND NULLIF(BTRIM(c.contacto), '') IS NULL
      `, { transaction });

      await queryInterface.sequelize.query(`
        INSERT INTO clientes_prestamo (nombre, contacto, activo, created_at, updated_at)
        SELECT DISTINCT ON (LOWER(BTRIM(p.deudor_nombre)), LOWER(BTRIM(p.deudor_contacto)))
          BTRIM(p.deudor_nombre), NULLIF(BTRIM(p.deudor_contacto), ''), TRUE, NOW(), NOW()
        FROM prestamos p
        WHERE p.cliente_id IS NULL
          AND NULLIF(BTRIM(p.deudor_contacto), '') IS NOT NULL
          AND NOT EXISTS (
            SELECT 1
            FROM clientes_prestamo c
            WHERE LOWER(BTRIM(c.nombre)) = LOWER(BTRIM(p.deudor_nombre))
              AND LOWER(BTRIM(COALESCE(c.contacto, ''))) = LOWER(BTRIM(p.deudor_contacto))
          )
        ORDER BY LOWER(BTRIM(p.deudor_nombre)), LOWER(BTRIM(p.deudor_contacto)), p.id
      `, { transaction });

      await queryInterface.sequelize.query(`
        UPDATE prestamos p
        SET cliente_id = c.id
        FROM clientes_prestamo c
        WHERE p.cliente_id IS NULL
          AND NULLIF(BTRIM(p.deudor_contacto), '') IS NOT NULL
          AND LOWER(BTRIM(c.nombre)) = LOWER(BTRIM(p.deudor_nombre))
          AND LOWER(BTRIM(COALESCE(c.contacto, ''))) = LOWER(BTRIM(p.deudor_contacto))
      `, { transaction });

      const [sinCliente] = await queryInterface.sequelize.query(`
        SELECT COUNT(*)::INTEGER AS total
        FROM prestamos
        WHERE cliente_id IS NULL
          AND NULLIF(BTRIM(deudor_contacto), '') IS NOT NULL
      `, { transaction });

      if (Number(sinCliente[0].total) > 0) {
        throw new Error(`No se pudieron asociar ${sinCliente[0].total} contactos legados a un cliente.`);
      }

      await queryInterface.removeColumn('prestamos', 'deudor_contacto', { transaction });
    });
  },

  async down(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.addColumn('prestamos', 'deudor_contacto', {
        type: Sequelize.STRING,
        allowNull: true,
      }, { transaction });

      await queryInterface.sequelize.query(`
        UPDATE prestamos p
        SET deudor_contacto = c.contacto
        FROM clientes_prestamo c
        WHERE p.cliente_id = c.id
      `, { transaction });
    });
  },
};
