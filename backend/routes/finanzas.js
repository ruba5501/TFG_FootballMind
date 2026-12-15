const express = require('express');
const router = express.Router();
const partidasDAO = require('../daos/partidasDAO');
const finanzas = require('../service/finanzas');
const { requireLogin } = require('../middleware/autenticacion');

// GET /finanzas/auditoria?salarioExtra=500000
router.get('/finanzas/auditoria', requireLogin, async (req, res) => {
    try {
        const partida = await partidasDAO.obtenerPartidaPorId(req.session.partidaId);
        const informe = await finanzas.auditar(partida._id, partida.clubSeleccionado._id, partida.fechaActual,
            { salarioExtra: Math.max(0, Number(req.query.salarioExtra) || 0) });
        res.json({ success: true, informe });
    } catch (error) {
        console.error(error);
        res.status(500).json({ success: false, mensaje: 'Error interno del servidor' });
    }
});

module.exports = router;
