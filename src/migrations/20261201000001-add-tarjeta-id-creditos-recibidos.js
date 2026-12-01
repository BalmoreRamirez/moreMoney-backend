'use strict';

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('creditos_recibidos', 'tarjeta_id', {
      type: Sequelize.INTEGER,
      allowNull: true,
      references: { model: 'tarjetas', key: 'id' },
      onUpdate: 'CASCADE',
      onDelete: 'RESTRICT',
    });
    await queryInterface.addIndex('creditos_recibidos', ['tarjeta_id'], { name: 'creditos_recibidos_tarjeta_id_idx' });
  },

  async down(queryInterface) {
    await queryInterface.removeIndex('creditos_recibidos', 'creditos_recibidos_tarjeta_id_idx');
    await queryInterface.removeColumn('creditos_recibidos', 'tarjeta_id');
  },
};
