'use strict';
const {Router}=require('express');const c=require('../controllers/clientesPrestamoController');const r=Router();
r.get('/',c.index);r.post('/',c.store);r.get('/:id',c.show);r.put('/:id',c.update);r.put('/:id/estado',c.setActivo);r.delete('/:id',c.destroy);module.exports=r;
