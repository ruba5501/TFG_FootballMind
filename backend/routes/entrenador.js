const express = require('express');
const entrenadorRouter = express.Router();

const { requireLogin } = require('../middleware/autenticacion');
const partidaDAO = require('../daos/partidasDAO');
const Empleado = require('../models/empleado');
const { armarVista, mejorarAtributo } = require('../service/mejoraEntrenador');

// Entrenador del usuario en la partida activa (el club del usuario no genera otro entrenador principal)
async function cargarContexto(req) {
  const partidaId = req.session.partidaId;
  if (!partidaId) return null;
  const partida = await partidaDAO.obtenerPartidaPorId(partidaId);
  if (!partida) return null;
  const clubId = partida.clubSeleccionado._id;
  const entrenador = await Empleado.findOne({ partidaId, clubActual: clubId, tipo: 'entrenadorPrincipal' }).lean();
  return { partidaId, partida, clubId, entrenador };
}

entrenadorRouter.get('/entrenador', requireLogin, async (req, res) => {
  try {
    const ctx = await cargarContexto(req);
    if (!ctx) return res.redirect('/listarPartidas');
    if (!ctx.entrenador) return res.status(404).send('No se encontró el entrenador de esta partida.');

    res.render('entrenadorPerfil', {
      partida: ctx.partida,
      user: req.session.user,
      entrenador: ctx.entrenador,
      vista: armarVista(ctx.entrenador),
      ok: req.query.ok || null,
      error: req.query.error || null
    });
  } catch (err) {
    console.error('Error al cargar el perfil del entrenador:', err);
    res.status(500).send('Error interno.');
  }
});

entrenadorRouter.post('/entrenador/mejorar', requireLogin, async (req, res) => {
  try {
    const ctx = await cargarContexto(req);
    if (!ctx) return res.redirect('/listarPartidas');

    const r = await mejorarAtributo({
      models: { Empleado }, partidaId: ctx.partidaId, clubId: ctx.clubId, atributo: String(req.body.atributo || '')
    });
    if (r.error) return res.redirect('/entrenador?error=' + encodeURIComponent(r.error));
    res.redirect('/entrenador?ok=' + encodeURIComponent(`Mejora aplicada: ahora tienes ${r.nuevoValor} (-${r.coste} pt)`));
  } catch (err) {
    console.error('Error al mejorar atributo:', err);
    res.status(500).send('Error interno.');
  }
});

module.exports = entrenadorRouter;