// Misma API HTTP que ya usa tu interfaz; las reglas viven en el motor de mercado.
const express = require('express');
const negociacionRouter = express.Router();
const partidasDAO = require('../daos/partidasDAO');
const clubesDAO = require('../daos/clubesDAO');
const Partida = require('../models/partida');
const Club = require('../models/club');
const Jugador = require('../models/jugador');
const Empleado = require('../models/empleado');
const Negociacion = require('../models/negociacion');
const { filialDe } = require('../service/staffFilial');
const IAFichajesCPU = require('../service/IAFichajesCPU');
const finanzas = require('../service/finanzas');
const { deportivoDe, calidad: calidadDe } = require('../service/staff');
const { requireLogin } = require('../middleware/autenticacion');

const mercado = IAFichajesCPU.usuario;

const regla = mensaje => { const e = new Error(mensaje); e.esReglaDeMercado = true; return e; };

/** Envuelve cada ruta: errores de reglas -> 400 con mensaje; el resto -> 500 y log. */
const ruta = manejador => async (req, res) => {
    try {
        await manejador(req, res);
    } catch (error) {
        if (error.esReglaDeMercado) return res.status(400).json({ success: false, mensaje: error.message });
        console.error(`Error en ${req.originalUrl}:`, error);
        res.status(500).json({ success: false, mensaje: 'Error interno del servidor' });
    }
};

/** La partida sale de la sesión: nadie puede operar sobre partidas ajenas cambiando un id. */
async function partidaActual(req, partidaIdDelDocumento) {
    if (!req.session.partidaId || String(partidaIdDelDocumento) !== String(req.session.partidaId)) {
        throw regla('Ese elemento no pertenece a tu partida');
    }
    const partida = await partidasDAO.obtenerPartidaPorId(req.session.partidaId);
    return { partida, miClubId: partida.clubSeleccionado._id, fecha: partida.fechaActual, redirect: `/negociaciones/${partida._id}` };
}

async function buscar(Modelo, id) {
    const doc = await Modelo.findById(id);
    if (!doc) throw regla('No encontrado');
    return doc;
}

const numero = v => (v === undefined || v === null || v === '' ? undefined : Number(v));
const positivo = v => numero(v) || undefined; // 0 = "no se incluye"

// ---------------- Fichar: club contra club ----------------
negociacionRouter.post('/fichajes/ofertaTraspaso/:jugadorId', requireLogin, ruta(async (req, res) => {
    const jugador = await buscar(Jugador, req.params.jugadorId);
    const { partida, miClubId, fecha, redirect } = await partidaActual(req, jugador.partidaId);
    const o = req.body.oferta || {};
    const cesion = o.tipo === 'cesion';

    const r = await mercado.negociarOferta(partida._id, miClubId, jugador._id, cesion
        ? { tipoOferta: 'cesion', porcentajeSueldo: Number(o.porcentajeSueldo) || 0, clausulaCompra: positivo(o.clausulaCompra) }
        : {
            tipoOferta: 'traspaso', ofertaTraspaso: Number(o.precio) || 0,
            porcentajeFuturaVenta: positivo(o.futuraVenta), precioRecompra: positivo(o.precioRecompra)
        }, fecha);

    res.json({ success: true, estado: r.estado, mensaje: r.mensaje, contraoferta: r.contraoferta ?? null, redirect });
}));

// ---------------- Contrato: jugador o empleado ----------------
negociacionRouter.post('/objetivo/confirmarContrato/:id', requireLogin, ruta(async (req, res) => {
    if (req.body.tipo !== 'jugador') return contratoEmpleado(req, res);

    const jugador = await buscar(Jugador, req.params.id);
    const { partida, miClubId, fecha, redirect } = await partidaActual(req, jugador.partidaId);
    const contrato = {
        ofertaSueldo: numero(req.body.sueldo), ofertaAnios: numero(req.body.anios),
        PrimaContrato: numero(req.body.prima) || 0, clausulaRescision: numero(req.body.clausula) || 0,
        rolPrometido: req.body.rol || undefined
    };

    let r;
    if (String(req.body.esRenovacion) === 'true') {
        r = await mercado.renovar(partida._id, miClubId, jugador._id, contrato, fecha);
    } else {
        let neg = await Negociacion.findOne({ objetivoId: jugador._id, clubEmisor: miClubId, finalizada: false });
        // Agentes libres y precontratos: se puede ir directo al contrato
        if (!neg) {
            const { modalidad } = await mercado.consultar(partida._id, miClubId, jugador._id, fecha);
            if (!['libre', 'precontrato'].includes(modalidad)) throw regla('Primero hay que llegar a un acuerdo con su club');
            neg = await mercado.enviarOferta(partida._id, miClubId, jugador._id, {}, fecha);
        }
        r = await mercado.firmarContrato(partida._id, miClubId, neg._id, contrato, fecha);
    }

    res.json({
        success: true, estado: r.estado, mensaje: r.mensaje,
        alerta: await alertaFinanciera(partida._id, miClubId, fecha),
        contraofertaS: r.contraofertaSueldo ?? null,
        contraofertaA: r['contraofertaAños'] ?? null,
        contraofertaR: r.contraofertaRol || '',
        contraofertaP: r.contraofertaPrima ?? null,
        redirect
    });
}));

/** Aviso tras negociar un contrato. Un fallo aquí no debe tumbar un fichaje ya hecho. */
async function alertaFinanciera(partidaId, clubId, fecha) {
    try {
        const informe = await finanzas.auditar(partidaId, clubId, fecha);
        return informe && informe.nivel !== 'ok' ? informe.mensaje : null;
    } catch (error) {
        console.error('Auditoría fallida:', error);
        return null;
    }
}

// Empleados: tus mismas reglas, con validación de importes y de presupuesto
function pretensionesEmpleado(empleado, miClub, prima) {
    const experiencia = empleado.ficha?.experiencia ?? empleado.atributos?.experiencia ?? 50;
    const calidad = (calidadDe(empleado) + experiencia) / 2;
    let factor = 1 + Math.max(0, (miClub.reputacion - 50) / 250);
    factor += calidad > 85 ? 0.3 : calidad > 75 ? 0.2 : calidad > 60 ? 0.1 : 0;
    if (prima > 0) factor -= 0.1;
    return { sueldo: Math.round(empleado.salario * Math.min(factor, 2)), anios: calidad > 80 ? 3 : 5, puesto: empleado.tipo };
}

async function contratoEmpleado(req, res) {
    const empleado = await buscar(Empleado, req.params.id);
    const { partida, miClubId, fecha, redirect } = await partidaActual(req, empleado.partidaId);
    const miClub = await clubesDAO.buscarClubPorId(miClubId);
    // Si diriges un FILIAL no contratas ni renuevas staff: lo gestiona la IA del club matriz
    if (miClub.esFilial) throw regla('El staff del filial lo gestiona la IA del club matriz');
    const [sueldo, anios, prima, clausula] = ['sueldo', 'anios', 'prima', 'clausula'].map(k => Number(req.body[k]) || 0);
    const rol = req.body.rol;
    // Lo decide el servidor, no el formulario
    // Una renovación puede ser de alguien de tu club o de tu FILIAL/cantera (se queda donde está, pero paga la matriz).
    // Los fichajes NUEVOS para el filial no pasan por aquí: usan POST /empleados/filial/contratar/:id.
    const filial = await filialDe(Club, partida._id, miClubId);
    const enMiFilial = !!filial && String(empleado.clubActual) === String(filial._id);
    const renovacion = enMiFilial || String(empleado.clubActual) === String(miClubId);
    const destinoId = enMiFilial ? filial._id : miClubId;   // club donde trabaja (y donde queda) el empleado
    if (empleado.estado === 'jubilado') throw regla('Ese empleado está jubilado');
    if (!(sueldo > 0 && anios > 0 && anios <= 5 && prima >= 0 && clausula >= 0)) throw regla('Importes no válidos');

    const previa = await Negociacion.findOne({ objetivoId: empleado._id, clubEmisor: miClubId, finalizada: false });
    const rondas = (previa?.rondasContrato || 0) + 1;
    const pide = pretensionesEmpleado(empleado, miClub, prima);
    const okSueldo = sueldo >= pide.sueldo * 0.8, okAnios = anios <= pide.anios, okRol = rol === pide.puesto;
    const okPrima = !prima || prima >= sueldo * 0.05;
    const aceptado = okSueldo && okAnios && okRol && okPrima;
    const rechazado = !aceptado && (rondas >= 5 || sueldo < pide.sueldo * 0.3);
    const estado = aceptado ? 'aceptado' : rechazado ? 'rechazado' : 'negociando';
    const contra = {
        S: !okSueldo && !rechazado ? Math.floor(pide.sueldo * (1.05 - rondas * 0.02)) : null,
        A: !okAnios && !rechazado ? pide.anios : null,
        R: !okRol && !rechazado ? pide.puesto : '',
        P: !okPrima && !rechazado ? Math.ceil(sueldo * 0.05) : null
    };

    if (aceptado) {
        const subida = sueldo - (renovacion ? empleado.salario || 0 : 0);
        if ((prima > 0 && prima > miClub.presupuestoTraspasos) || (subida > 0 && subida > miClub.presupuestoSalarios)) throw regla('No hay presupuesto suficiente');
        const anioBase = new Date(renovacion && empleado.finContrato ? empleado.finContrato : fecha).getFullYear();
        const anterior = empleado.clubActual;

        await Empleado.findByIdAndUpdate(empleado._id, {
            clubActual: destinoId, salario: sueldo, tipo: rol,
            finContrato: new Date(Date.UTC(anioBase + anios, 5, 30, 12)), clausulaRescision: clausula
        });
        if (!renovacion && anterior) {
            await Club.findByIdAndUpdate(anterior, { $pull: { empleados: empleado._id }, $inc: { presupuestoSalarios: empleado.salario || 0 } });
        }
        await Club.findByIdAndUpdate(destinoId, { $addToSet: { empleados: empleado._id } });
        // El dinero (prima y margen salarial) siempre sale de la matriz, también en renovaciones del filial
        await Club.findByIdAndUpdate(miClubId, {
            $pull: { listaObjetivosEmpleados: empleado._id },
            $inc: { presupuestoTraspasos: -prima, presupuestoSalarios: -subida }
        });
    }

    await Negociacion.findOneAndUpdate(
        { objetivoId: empleado._id, clubEmisor: miClubId, finalizada: false },
        {
            partidaId: partida._id, tipoObjetivo: 'Empleado', objetivoId: empleado._id, clubEmisor: miClubId,
            clubReceptor: empleado.clubActual || undefined, tipoOferta: renovacion ? 'renovacion' : 'traspaso',
            estadoTraspaso: 'aceptado', estadoContrato: estado, rondasContrato: rondas,
            ofertaSueldo: sueldo, ofertaAnios: anios, rolPrometido: rol, PrimaContrato: prima, clausulaRescision: clausula,
            contraofertaSueldo: contra.S, contraofertaAños: contra.A, contraofertaRol: contra.R, contraofertaPrima: contra.P,
            finalizada: aceptado || rechazado, ultimaModificacion: new Date(fecha)
        },
        { upsert: true }
    );

    const mensaje = aceptado ? '¡Trato hecho!' : rechazado ? 'No habrá acuerdo.' : 'Las condiciones todavía no son suficientes.';
    const alerta = aceptado ? await alertaFinanciera(partida._id, miClubId, fecha) : null;
    res.json({ success: true, estado, mensaje, alerta, contraofertaS: contra.S, contraofertaA: contra.A, contraofertaR: contra.R, contraofertaP: contra.P, redirect });
}

// ---------------- Vender: ofertas recibidas ----------------
negociacionRouter.post('/fichajes/responderOfertaRecibida/:negociacionId', requireLogin, ruta(async (req, res) => {
    const previa = await buscar(Negociacion, req.params.negociacionId);
    const { partida, miClubId, fecha, redirect } = await partidaActual(req, previa.partidaId);
    const { accion, oferta = {} } = req.body;
    const args = [partida._id, miClubId, previa._id];

    let r;
    if (accion === 'rechazar') {
        await mercado.abandonar(...args, fecha);
        r = { estado: 'rechazado', mensaje: 'Oferta rechazada.' };
    } else if (accion === 'aceptar') {
        await mercado.responderOferta(...args, 'aceptar', fecha);
        r = { estado: 'esperando_jugador', mensaje: 'Acuerdo con el club. El jugador decidirá en unos días.' };
    } else {
        r = await mercado.contraofertarVenta(...args, {
            importe: Number(oferta.contraofertaTraspaso),
            porcentajeFuturaVenta: positivo(oferta.porcentajeFuturaVenta),
            precioRecompra: positivo(oferta.tuContraofertaRecompra),
            clausulaCompra: positivo(oferta.tuContraofertaClausulaCompra)
        }, fecha);
    }
    res.json({ success: true, estado: r.estado, mensaje: r.mensaje, redirect });
}));

negociacionRouter.post('/negociaciones/aceptar-recibida/:id', requireLogin, ruta(async (req, res) => {
    const previa = await buscar(Negociacion, req.params.id);
    const { partida, miClubId, fecha, redirect } = await partidaActual(req, previa.partidaId);
    // Se acepta SIEMPRE la oferta del comprador (ofertaTraspaso), nunca lo que tú pediste
    await mercado.responderOferta(partida._id, miClubId, previa._id, 'aceptar', fecha);
    res.json({ success: true, mensaje: 'Acuerdo con el club alcanzado. Esperando respuesta del jugador.', redirect });
}));

// ---------------- Operación salida ----------------
// body: { modo: 'traspaso' | 'cesion' | 'cualquiera' | null }
negociacionRouter.post('/fichajes/descarte/:jugadorId', requireLogin, ruta(async (req, res) => {
    const jugador = await buscar(Jugador, req.params.jugadorId);
    const { partida, miClubId } = await partidaActual(req, jugador.partidaId);
    const modo = req.body.modo || null;
    if (![null, 'traspaso', 'cesion', 'cualquiera'].includes(modo)) throw regla('Modo no válido');
    if (String(jugador.clubActual) !== String(miClubId) || jugador.clubPropietario) throw regla('Solo puedes descartar jugadores de tu propiedad');
    if (modo && !(await deportivoDe(partida._id, miClubId)).hayDirector) throw regla('Necesitas un Director Deportivo');

    await Jugador.updateOne({ _id: jugador._id }, {
        'mercado.descarteDelegado': modo, 'mercado.ultimaGestion': null,
        'mercado.transferible': modo === 'traspaso' || modo === 'cualquiera',
        'mercado.cedible': modo === 'cesion' || modo === 'cualquiera'
    });
    res.json({ success: true, mensaje: modo ? 'El Director Deportivo le buscará destino.' : 'Gestión cancelada.' });
}));

// ---------------- Historial y limpieza ----------------
negociacionRouter.get('/historialFichajes', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        const partida = await Partida.findById(partidaId).populate('clubSeleccionado');
        const miClubId = partida.clubSeleccionado._id;
        // Solo lo tuyo: la IA genera cientos de operaciones entre otros clubes
        const filtro = { partidaId, $or: [{ clubEmisor: miClubId }, { clubReceptor: miClubId }] };
        const listar = finalizada => Negociacion.find({ ...filtro, finalizada })
            .populate('objetivoId clubEmisor clubReceptor').sort({ ultimaModificacion: -1 });
        const [enCurso, historial] = await Promise.all([listar(false), listar(true)]);

        res.render('fichajes', { partida, user: req.user, enCurso, historial });
    } catch (error) {
        console.error(error);
        res.redirect('/inicioJuego/' + req.session.partidaId);
    }
});

// Se mantienen como GET para no romper tu interfaz (lo correcto sería POST/DELETE)
async function cerrarDesdeInterfaz(req, borrar) {
    const previa = await buscar(Negociacion, req.params.id);
    const { partida, miClubId, fecha } = await partidaActual(req, previa.partidaId);
    if (![previa.clubEmisor, previa.clubReceptor].some(c => String(c) === String(miClubId))) throw regla('No participas en esa operación');
    if (!previa.finalizada) {
        if (previa.tipoObjetivo === 'Jugador' && previa.tipoOferta !== 'renovacion') {
            await mercado.abandonar(partida._id, miClubId, previa._id, fecha);
        } else {
            await Negociacion.findByIdAndUpdate(previa._id, { finalizada: true, estadoContrato: 'rechazado', ultimaModificacion: new Date(fecha) });
        }
    }
    if (borrar) await Negociacion.findByIdAndDelete(previa._id);
}

negociacionRouter.get('/negociaciones/borrar/:id', requireLogin, ruta(async (req, res) => {
    await cerrarDesdeInterfaz(req, true);
    res.json({ success: true });
}));

negociacionRouter.get('/negociaciones/finalizar/:id', requireLogin, ruta(async (req, res) => {
    await cerrarDesdeInterfaz(req, false);
    res.json({ success: true });
}));

module.exports = negociacionRouter;
