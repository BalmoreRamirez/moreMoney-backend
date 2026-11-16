'use strict';

const { Model } = require('sequelize');
module.exports = (sequelize, DataTypes) => {
  class ClientePrestamo extends Model {
    static associate(models) { ClientePrestamo.hasMany(models.Prestamo, { foreignKey: 'cliente_id', as: 'prestamos' }); }
  }
  ClientePrestamo.init({
    id: { type: DataTypes.INTEGER, primaryKey: true, autoIncrement: true },
    nombre: { type: DataTypes.STRING, allowNull: false, validate: { notEmpty: true } },
    contacto: { type: DataTypes.STRING, allowNull: true },
    activo: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
  }, { sequelize, modelName: 'ClientePrestamo', tableName: 'clientes_prestamo', underscored: true });
  return ClientePrestamo;
};
