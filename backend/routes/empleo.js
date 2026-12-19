// backend/routes/empleo.js
// Mercado de banquillos: ofertas recibidas, vacantes, confianza de la directiva y pantalla obligatoria de rescate.
//
// Montaje en app.js (después de la sesión y ANTES del resto de routers):
//   const empleoRouter = require('./routes/empleo');
//   app.use(empleoRouter.contextoEmpleo);   // insignia del navbar + bloqueo mientras haya un despido sin resolver
//   app.use('/', empleoRouter);

const express = require('express');
const router = express.Router();

const Partida = require('../models/partida');
const Club = require('../models/club');
const Empleado = require('../models/empleado');
const Competicion = require('../models/competicion');
const Partido = require('../models/partido');

const carrera = require('../service/carreraManager');
const { requireLogin } = require('../middleware/autenticacion');

const models = { Partida, Club, Empleado, Competicion, Partido };

// Rutas que siguen accesibles con un despido pendiente (salir, elegir otra partida, estáticos...)
const PERMITIDAS = [/^\/empleo(\/|$)/, /^\/(css|js|img|images|fonts|static|public)\//, /^\/favicon/, /^\/(login|logout|registro|perfil)/,
    /^\/(listarPartidas|opcionPartida|guardar-y-salir)/, /^\/inicioJuego\/[^/]+$/];

const ESTATICOS = /^\/(css|js|img|images|fonts|static|public)\/|^\/favicon/;

/**
 * 1) Deja en res.locals.empleoOfertas el nº de ofertas pendientes (insignia de la opción "Empleo" del navbar).
 * 2) Mientras el usuario esté despedido y sin destino, cualquier otra pantalla lo redirige al rescate.
 */
async function contextoEmpleo(req, res, next) {
    try {
        if (!req.session || !req.session.partidaId || ESTATICOS.test(req.path)) return next();
        const p = await Partida.findById(req.session.partidaId).select('carrera.despidoPendiente.activo carrera.ofertas.estado').lean();
        const c = (p && p.carrera) || {};
        res.locals.empleoOfertas = (c.ofertas || []).filter(o => o.estado === 'pendiente').length;
        if (c.despidoPendiente && c.despidoPendiente.activo && !PERMITIDAS.some(re => re.test(req.path))) return res.redirect('/empleo/rescate');
    } catch (err) {
        console.error('contextoEmpleo:', err);
    }
    next();
}

function flash(req, tipo, texto) { req.session.flash = { tipo, texto }; }
function tomarFlash(req) { const f = req.session.flash || null; req.session.flash = null; return f; }

async function fechaActual(req) {
    const p = await Partida.findById(req.session.partidaId).select('fechaActual').lean();
    return p ? new Date(p.fechaActual) : null;
}

/** Tras cambiar de club: sesión al día y vuelta al juego. */
function terminarCambioClub(req, res, resultado) {
    req.session.clubId = String(resultado.clubNuevoId);
    req.session.partidoEnVivo = null;
    flash(req, 'success', resultado.mensaje);
    req.session.save(() => res.redirect('/inicioJuego'));
}

async function pintar(req, res, modoRescate) {
    const partidaId = req.session.partidaId;
    if (!partidaId) return res.redirect('/listarPartidas');
    const fecha = await fechaActual(req);
    if (!fecha) return res.redirect('/listarPartidas');
    const panel = await carrera.obtenerPanel({ models, partidaId, fecha });
    if (!panel) return res.redirect('/listarPartidas');

    if (modoRescate && !panel.despidoPendiente) return res.redirect('/empleo');
    if (!modoRescate && panel.despidoPendiente) return res.redirect('/empleo/rescate');

    // El navbar muestra el menú de juego si recibe `partida`. En el rescate no se pasa, para que solo ofrezca Inicio / Perfil / Cerrar sesión.
    const partida = modoRescate ? null : await Partida.findById(partidaId).populate('clubSeleccionado').lean();
    res.render('mercadoBanquillos', {
        title: 'Mercado de banquillos', user: req.session.user, partida, panel, modoRescate,
        flash: tomarFlash(req), pestana: req.query.tab === 'vacantes' ? 'vacantes' : 'ofertas'
    });
}

// ----- Pantallas -----
router.get('/empleo', requireLogin, async (req, res) => {
    try { await pintar(req, res, false); }
    catch (err) { console.error('GET /empleo:', err); res.status(500).send('Error al cargar el mercado de banquillos.'); }
});

router.get('/empleo/rescate', requireLogin, async (req, res) => {
    try { await pintar(req, res, true); }
    catch (err) { console.error('GET /empleo/rescate:', err); res.status(500).send('Error al cargar tus nuevos destinos.'); }
});

// ----- Ofertas recibidas -----
router.post('/empleo/ofertas/:ofertaId/aceptar', requireLogin, async (req, res) => {
    try {
        const fecha = await fechaActual(req);
        const r = await carrera.aceptarOferta({ models, partidaId: req.session.partidaId, ofertaId: req.params.ofertaId, fecha });
        if (!r.ok) { flash(req, 'danger', r.error); return res.redirect('/empleo'); }
        terminarCambioClub(req, res, r);
    } catch (err) { console.error('aceptar oferta:', err); res.status(500).send('Error al aceptar la oferta.'); }
});

router.post('/empleo/ofertas/:ofertaId/rechazar', requireLogin, async (req, res) => {
    try {
        const fecha = await fechaActual(req);
        const r = await carrera.rechazarOferta({ models, partidaId: req.session.partidaId, ofertaId: req.params.ofertaId, fecha });
        flash(req, r.ok ? 'secondary' : 'danger', r.ok ? r.mensaje : r.error);
        res.redirect('/empleo');
    } catch (err) { console.error('rechazar oferta:', err); res.status(500).send('Error al rechazar la oferta.'); }
});

// ----- Candidatura a una vacante -----
router.post('/empleo/vacantes/:clubId/postular', requireLogin, async (req, res) => {
    try {
        const fecha = await fechaActual(req);
        const r = await carrera.postularVacante({ models, partidaId: req.session.partidaId, clubId: req.params.clubId, fecha });
        if (r.ok && r.cambioClub) return terminarCambioClub(req, res, r);
        const razones = r.razones && r.razones.length ? ` Motivos: ${r.razones.join(' ')}` : '';
        flash(req, r.ok ? 'warning' : 'danger', (r.ok ? r.mensaje : r.error) + (r.ok ? razones : ''));
        res.redirect('/empleo?tab=vacantes');
    } catch (err) { console.error('postular:', err); res.status(500).send('Error al enviar la candidatura.'); }
});

// ----- Rescate tras un despido -----
router.post('/empleo/rescate/elegir', requireLogin, async (req, res) => {
    try {
        const fecha = await fechaActual(req);
        const r = await carrera.elegirDestinoRescate({ models, partidaId: req.session.partidaId, clubId: req.body.clubId, fecha });
        if (!r.ok) { flash(req, 'danger', r.error); return res.redirect('/empleo/rescate'); }
        terminarCambioClub(req, res, r);
    } catch (err) { console.error('elegir destino:', err); res.status(500).send('Error al firmar con el nuevo club.'); }
});

module.exports = router;
module.exports.contextoEmpleo = contextoEmpleo;
module.exports.bloquearSiDespedido = contextoEmpleo;   // alias del nombre anterior
