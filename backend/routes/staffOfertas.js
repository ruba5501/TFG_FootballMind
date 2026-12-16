// backend/routes/staffOfertas.js — decisiones del usuario ante las ofertas por su staff
const express = require('express');
const router = express.Router();
const Partida = require('../models/partida');
const Empleado = require('../models/empleado');
const Club = require('../models/club');
const { OfertaStaff, NotificacionStaff } = require('../models/staffIA');
const { requireLogin } = require('../middleware/autenticacion');
const { ejecutarSalida, salarioMinimoRenovacion } = require('../service/iaStaff');

async function cargar(req, res) {
    const partida = await Partida.findById(req.session.partidaId);
    const oferta = await OfertaStaff.findOne({ _id: req.params.id, partidaId: req.session.partidaId, estado: 'pendiente' });
    if (!partida || !oferta) { res.status(404).json({ ok: false, error: 'Oferta no encontrada o ya resuelta.' }); return null; }
    return { partida, oferta };
}

// Ofertas pendientes + avisos del usuario (para el panel de notificaciones)
router.get('/staff/ofertas', requireLogin, async (req, res) => {
    const partidaId = req.session.partidaId;
    const ofertas = await OfertaStaff.find({ partidaId, estado: 'pendiente' }).populate('empleado clubOfertante', 'nombre tipo reputacion personalidad').lean();
    const avisos = await NotificacionStaff.find({ partidaId, esDelUsuario: true }).sort({ fecha: -1 }).limit(30).lean();
    res.json({ ofertas, avisos });
});

// El usuario retiene al empleado subiéndole el sueldo
router.post('/staff/ofertas/:id/renovar', requireLogin, async (req, res) => {
    try {
        const ctx = await cargar(req, res); if (!ctx) return;
        const { partida, oferta } = ctx;
        const e = await Empleado.findById(oferta.empleado);
        const salario = Math.round(Number(req.body.salario)), anios = Math.min(5, Math.max(1, parseInt(req.body.anios, 10) || 3));
        const minimo = salarioMinimoRenovacion(e, oferta);
        if (!Number.isFinite(salario) || salario < minimo) {
            return res.status(409).json({ ok: false, error: `${e.nombre} pide al menos ${minimo.toLocaleString('es-ES')} € para quedarse.`, minimo });
        }
        e.salario = salario;
        e.finContrato = new Date(+new Date(partida.fechaActual) + 365 * 86400000 * anios);
        await e.save();
        oferta.estado = 'renovada';
        await oferta.save();
        res.json({ ok: true, mensaje: `${e.nombre} renueva hasta ${e.finContrato.getFullYear()} con ${salario.toLocaleString('es-ES')} € por temporada.` });
    } catch (err) { console.error(err); res.status(500).json({ ok: false, error: 'Error al renovar.' }); }
});

// El usuario deja marchar al empleado
router.post('/staff/ofertas/:id/dejar-marchar', requireLogin, async (req, res) => {
    try {
        const ctx = await cargar(req, res); if (!ctx) return;
        await ejecutarSalida({ models: { Empleado, Club }, oferta: ctx.oferta, estadoFinal: 'aceptada', fecha: new Date(ctx.partida.fechaActual) });
        res.json({ ok: true, mensaje: 'El empleado abandona el club.' });
    } catch (err) { console.error(err); res.status(500).json({ ok: false, error: 'Error al procesar la salida.' }); }
});

module.exports = router;
