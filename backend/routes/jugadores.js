const express = require('express');
const jugadoresRouter = express.Router();
const jugadoresDAO = require('../daos/jugadoresDAO');
const clubesDAO = require('../daos/clubesDAO');
const partidasDAO = require('../daos/partidasDAO');
const Jugador = require('../models/jugador');
const Negociacion = require('../models/negociacion');
const { requireLogin } = require('../middleware/autenticacion');
const { prepararJugador } = require('../utils/vistaJugador');

// El jugador debe ser de la partida en sesión y, con soloMiClub, de tu club
const comprobarJugador = (soloMiClub = false) => async (req, res, next) => {
    try {
        const { partidaId } = req.session;
        const filtro = { _id: req.params.id || req.params.jugadorId, partidaId };
        if (partidaId && soloMiClub) {
            const partida = await partidasDAO.obtenerPartidaPorId(partidaId);
            filtro.clubActual = partida.clubSeleccionado;
        }
        if (!partidaId || !(await Jugador.exists(filtro))) {
            return res.status(404).json({ success: false, error: 'Jugador no encontrado' });
        }
        next();
    } catch (err) {
        res.status(500).json({ success: false, error: 'No se pudo comprobar el jugador' });
    }
};

jugadoresRouter.post('/jugadores', requireLogin, async (req, res) => {
  try {
    const jugador = await jugadoresDAO.crearJugador({ ...req.body, partidaId: req.session.partidaId });
    res.json(jugador);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

jugadoresRouter.get('/buscarJugador/:id', requireLogin, comprobarJugador(), async (req, res) => {
  const jugador = await jugadoresDAO.buscarJugadorPorId(req.params.id);
  res.json(jugador);
});

jugadoresRouter.get('/jugador/detalle/:jugadorId', requireLogin, comprobarJugador(), async (req, res) => {
    try {
        const jugador = await Jugador.findById(req.params.jugadorId).populate('statsTemporada.competicionId');
        if (!jugador) return res.status(404).send('Jugador no encontrado');
        const partida = await partidasDAO.obtenerPartidaPorId(jugador.partidaId);
        const [club, clubSeleccionado] = await Promise.all([
            jugador.clubActual ? clubesDAO.buscarClubPorId(jugador.clubActual) : null,
            clubesDAO.buscarClubPorId(partida.clubSeleccionado)
        ]);
        const negociacionActiva = await Negociacion.findOne({
            objetivoId: jugador._id,
            clubEmisor: partida.clubSeleccionado,
            finalizada: false
        }).lean();

        const jugadorConEstado = jugador.toObject();
        jugadorConEstado.negociacionActiva = negociacionActiva;
        const estaEnListaObjetivos = clubSeleccionado.listaObjetivos.some(objId => 
            objId.equals(jugador._id)
        );        
        const esPropio = String(jugador.clubActual) === String(clubSeleccionado._id);
        const esCanterano = Boolean(club?.esFilial);
        const v = prepararJugador(jugador, partida.fechaActual, { propio: esPropio || esCanterano });

        res.render(esCanterano ? 'partials/detalleCanterano' : 'partials/detalleJugador', {
            jugador: jugadorConEstado, v, club, clubSeleccionado,
            esPropio, estaEnListaObjetivos, layout: false
        });
    } catch (err) {
        res.status(500).send("Error al obtener detalles");
    }
});

jugadoresRouter.get('/jugador/atributos/:id', requireLogin, comprobarJugador(), async (req, res) => {
    try {
        const jugador = await Jugador.findById(req.params.id);
        res.render('partials/atributosJugador', { jugador: jugador });
    } catch (error) {
        res.status(500).send("Error");
    }
})

// Cambiar estado (Transferible / Cedible)
jugadoresRouter.post('/jugador/cambiar-estado/:id', requireLogin, comprobarJugador(true), async (req, res) => {
    try {
        const { tipo } = req.body; 
        const jugador = await Jugador.findById(req.params.id);

        if (!jugador) return res.status(404).json({ success: false, error: 'Jugador no encontrado' });

        if (tipo === 'transferible') {
            jugador.mercado.transferible = !jugador.mercado.transferible;
            if (jugador.mercado.transferible) jugador.mercado.cedible = false;
        }
        
        else if (tipo === 'cedible') {
            jugador.mercado.cedible = !jugador.mercado.cedible;
            if (jugador.mercado.cedible) jugador.mercado.transferible = false;
        }
        await jugador.save();
        res.json({ success: true, transferible: jugador.mercado.transferible, cedible: jugador.mercado.cedible });
    } catch (err) {
        res.status(500).json({ success: false, error: err.message });
    }
});

// Cambiar Dorsal
jugadoresRouter.post('/jugador/cambiar-dorsal/:id', requireLogin, comprobarJugador(true), async (req, res) => {
    try {
        const { dorsal } = req.body;
        const nuevoDorsal = parseInt(dorsal);
        if (!Number.isInteger(nuevoDorsal) || nuevoDorsal < 1 || nuevoDorsal > 99) {
            return res.status(400).json({ success: false, error: 'El dorsal debe estar entre 1 y 99' });
        }
        const jugadorEditado = await Jugador.findById(req.params.id);

        if (!jugadorEditado) return res.status(404).json({ error: "Jugador no encontrado" });

        const isOcupado = await Jugador.findOne({
            clubActual: jugadorEditado.clubActual,
            dorsal: nuevoDorsal,
            _id: { $ne: jugadorEditado._id } 
        });

        if (isOcupado) {
            const dorsalesOcupados = await Jugador.find({ clubActual: jugadorEditado.clubActual }).distinct('dorsal');
            let dorsalLibre = 1;
            while (dorsalesOcupados.includes(dorsalLibre) || dorsalLibre === nuevoDorsal) {
                dorsalLibre++;
            }
            isOcupado.dorsal = dorsalLibre;
            await isOcupado.save();
        }
        jugadorEditado.dorsal = nuevoDorsal;
        await jugadorEditado.save();

        res.json({ success: true, mensaje: isOcupado ? "Dorsales intercambiados" : "Dorsal asignado" });
    } catch (err) {                                                                                                                                               
        res.status(500).json({ success: false, error: err.message });
    }
});
module.exports = jugadoresRouter;