'use strict';
const { ClientePrestamo, Prestamo, PagoPrestamo, sequelize } = require('../models');
const { clasificarPrestamo } = require('../utils/clasificacionPrestamo');
function resumen(cliente) {
  const ps = cliente.prestamos || [];
  const clasificados = ps.map(p => ({ ...p.toJSON(), ...clasificarPrestamo(p, p.pagos || []) }));
  const completados = clasificados.filter(p => ['anticipado','puntual','tardio'].includes(p.categoria_pago)).sort((a,b)=>String(b.fecha_liquidacion).localeCompare(String(a.fecha_liquidacion)));
  const counts = Object.fromEntries(['anticipado','puntual','tardio','pendiente','vencido'].map(k=>[k,clasificados.filter(p=>p.categoria_pago===k).length]));
  return { ...cliente.toJSON(), resumen:counts, categoria_general:completados[0]?.categoria_pago || (counts.vencido ? 'vencido' : 'sin_historial'), prestamos:clasificados };
}
const include = [{ model: Prestamo, as:'prestamos', include:[{model:PagoPrestamo,as:'pagos'}], order:[['fecha_inicio','DESC']] }];
exports.index = async (req,res,next)=>{try {const where = req.query.activo === 'true' ? {activo:true} : {};const rows=await ClientePrestamo.findAll({where,include,order:[['nombre','ASC']]});res.json({data:rows.map(resumen)});}catch(e){next(e)}};
exports.show = async (req,res,next)=>{try{const c=await ClientePrestamo.findByPk(req.params.id,{include});if(!c)return res.status(404).json({error:'Cliente no encontrado'});res.json(resumen(c));}catch(e){next(e)}};
exports.store = async (req,res,next)=>{try{const nombre=String(req.body.nombre||'').trim();if(!nombre)return res.status(422).json({error:'El nombre es obligatorio'});const c=await ClientePrestamo.create({nombre,contacto:req.body.contacto||null});res.status(201).json(c);}catch(e){next(e)}};
exports.update = async (req,res,next)=>{try{const c=await ClientePrestamo.findByPk(req.params.id);if(!c)return res.status(404).json({error:'Cliente no encontrado'});const nombre=String(req.body.nombre||'').trim();if(!nombre)return res.status(422).json({error:'El nombre es obligatorio'});await c.update({nombre,contacto:req.body.contacto||null});await Prestamo.update({deudor_nombre:nombre,deudor_contacto:req.body.contacto||null},{where:{cliente_id:c.id}});res.json(c);}catch(e){next(e)}};
exports.destroy = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const c = await ClientePrestamo.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!c) { await t.rollback(); return res.status(404).json({ error: 'Cliente no encontrado' }); }
    if (await Prestamo.count({ where: { cliente_id: c.id }, transaction: t })) {
      await t.rollback(); return res.status(409).json({ error: 'No se puede eliminar un cliente con préstamos asociados.' });
    }
    await c.destroy({ transaction: t }); await t.commit(); res.status(204).end();
  } catch (e) { await t.rollback(); next(e); }
};
exports.setActivo = async (req, res, next) => {
  const t = await sequelize.transaction();
  try {
    const c = await ClientePrestamo.findByPk(req.params.id, { transaction: t, lock: t.LOCK.UPDATE });
    if (!c) { await t.rollback(); return res.status(404).json({ error: 'Cliente no encontrado' }); }
    if (typeof req.body.activo !== 'boolean') { await t.rollback(); return res.status(422).json({ error: 'El estado activo debe ser verdadero o falso.' }); }
    if (!(await Prestamo.count({ where: { cliente_id: c.id }, transaction: t }))) {
      await t.rollback(); return res.status(422).json({ error: 'Solo se cambia el estado de clientes con préstamos asociados.' });
    }
    await c.update({ activo: req.body.activo }, { transaction: t }); await t.commit(); res.json(c);
  } catch (e) { await t.rollback(); next(e); }
};
