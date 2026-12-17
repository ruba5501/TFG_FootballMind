// backend/routes/buzon.js — buzón de noticias del mundo y avisos/ofertas del staff del usuario
const express = require('express');
const router = express.Router();
const Partida = require('../models/partida');
const { OfertaStaff, NotificacionStaff } = require('../models/staffIA');
const { requireLogin } = require('../middleware/autenticacion');

/**
 * Middleware global: expone en TODAS las vistas el contador del buzón para el navbar.
 * Móntalo DESPUÉS de la sesión y ANTES de las rutas:  app.use(require('./routes/buzon').buzonLocals);
 *   res.locals.buzonUrgentes  -> avisos/ofertas del usuario sin atender
 *   res.locals.buzonNoLeidas  -> urgentes + noticias del mundo sin leer
 */
async function buzonLocals(req, res, next) {
    res.locals.buzonUrgentes = 0;
    res.locals.buzonNoLeidas = 0;
    try {
        const partidaId = req.session && req.session.partidaId;
        if (partidaId) {
            const [urgentes, mundo] = await Promise.all([
                NotificacionStaff.countDocuments({ partidaId, esDelUsuario: true, leida: false }),
                NotificacionStaff.countDocuments({ partidaId, esDelUsuario: false, leida: false })
            ]);
            res.locals.buzonUrgentes = urgentes;
            res.locals.buzonNoLeidas = urgentes + mundo;
        }
    } catch (e) { /* el buzón nunca debe romper una página */ }
    next();
}

router.get('/buzon', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        const partida = await Partida.findById(partidaId).populate('clubSeleccionado');
        if (!partida) return res.redirect('/listarPartidas');

        const [ofertas, avisos, noticias] = await Promise.all([
            OfertaStaff.find({ partidaId, estado: 'pendiente' }).sort({ fechaLimite: 1 })
                .populate('empleado', 'nombre tipo reputacion').populate('clubOfertante', 'nombre reputacion').lean(),
            NotificacionStaff.find({ partidaId, esDelUsuario: true, tipo: { $ne: 'oferta' } }).sort({ fecha: -1 }).limit(40).lean(),
            NotificacionStaff.find({ partidaId, esDelUsuario: false }).sort({ fecha: -1 }).limit(80).lean()
        ]);
        const nuevas = new Set([...avisos, ...noticias].filter(n => !n.leida).map(n => String(n._id)));

        // Se marcan como leídas al abrirlas (las ofertas pendientes se marcan al resolverse)
        await NotificacionStaff.updateMany({ partidaId, leida: false, $or: [{ esDelUsuario: false }, { esDelUsuario: true, tipo: { $ne: 'oferta' } }] }, { $set: { leida: true } });
        res.locals.buzonUrgentes = ofertas.length;
        res.locals.buzonNoLeidas = ofertas.length;

        res.render('buzon', {
            partida, clubUsuario: partida.clubSeleccionado,
            fechaActual: new Date(partida.fechaActual),
            ofertas, avisos, noticias, nuevas,
            pestana: req.query.tab === 'mundo' ? 'mundo' : 'club'
        });
    } catch (err) {
        console.error('Error al cargar el buzón:', err);
        res.status(500).send('Error al cargar el buzón');
    }
});

module.exports = router;
module.exports.buzonLocals = buzonLocals;