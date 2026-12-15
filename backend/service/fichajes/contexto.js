// Foto en memoria de la partida: una sola carga por turno, sin consultas en bucle.
const mongoose = require('mongoose');
const Jugador = require('../../models/jugador');
const Club = require('../../models/club');
const Negociacion = require('../../models/negociacion');
const Competicion = require('../../models/competicion');
const Empleado = require('../../models/empleado');
const { efectosDeportivo, calidad } = require('../staff');
const { lineaDe } = require('./plantilla');
const { str, idDe } = require('./utils');

const CAMPOS = '-atributos -nacionalidad -altura -peso -createdAt -updatedAt';
const TIPOS_MERCADO = ['traspaso', 'cesion', 'libre', 'precontrato'];

/** Clubes que juegan torneo continental: Europa pesa 1, América 0,6. */
async function clubesContinentales(partidaId) {
    const torneos = await Competicion.find({ partidaId, tipo: { $in: ['internacional_europa', 'internacional_america'] } })
        .select('tipo clubes').lean();
    const mapa = new Map();
    for (const t of torneos) {
        const peso = t.tipo === 'internacional_europa' ? 1 : 0.6;
        for (const c of t.clubes || []) mapa.set(String(c), Math.max(peso, mapa.get(String(c)) || 0));
    }
    return mapa;
}

/** Efectos del mejor Director Deportivo de cada club, cargados una sola vez. */
async function directoresDeportivos(partidaId) {
    const lista = await Empleado.find({ partidaId, tipo: 'directorDeportivo', clubActual: { $ne: null }, estado: { $ne: 'jubilado' } }).lean();
    lista.sort((a, b) => calidad(a) - calidad(b)); // el mejor queda el último y gana en el Map
    return new Map(lista.map(e => [String(e.clubActual), efectosDeportivo(e)]));
}

async function crearContexto(partidaId, fecha, clubUsuarioId) {
    const [clubes, jugadores, negs, continentales, directores] = await Promise.all([
        Club.find({ partidaId }).lean(),
        Jugador.find({ partidaId }).select(CAMPOS).lean(),
        Negociacion.find({ partidaId, finalizada: false, tipoObjetivo: 'Jugador' }).lean(),
        clubesContinentales(partidaId),
        directoresDeportivos(partidaId)
    ]);

    const ctx = {
        partidaId, fecha,
        idUsuario: str(clubUsuarioId),
        clubes: new Map(clubes.map(c => [String(c._id), c])),
        jugadores: new Map(jugadores.map(j => [String(j._id), j])),
        negs: negs.filter(n => TIPOS_MERCADO.includes(n.tipoOferta)),
        porClub: new Map(), repLigas: new Map()
    };

    const meter = (mapa, k, v) => { if (!mapa.has(k)) mapa.set(k, []); mapa.get(k).push(v); };
    for (const j of jugadores) {
        if (j.clubActual) meter(ctx.porClub, String(j.clubActual), j);
    }

    const ligas = new Map();
    for (const c of clubes) if (c.ligaId && !c.esFilial) meter(ligas, c.ligaId, c.reputacion || 45);
    for (const [liga, reps] of ligas) ctx.repLigas.set(liga, reps.reduce((a, b) => a + b, 0) / reps.length);

    ctx.plantilla = id => ctx.porClub.get(str(id)) || [];
    ctx.repLiga = id => {
        const c = ctx.clubes.get(str(id));
        return c ? (ctx.repLigas.get(c.ligaId) ?? c.reputacion ?? 45) : 45;
    };
    ctx.nivelContinental = club => continentales.get(String(club._id)) || 0;
    const sinDirector = efectosDeportivo(null);
    ctx.direccion = id => directores.get(str(id)) || sinDirector;
    ctx.propietario = j => j.clubPropietario || j.clubActual;

    ctx.rivalidad = (a, b) => {
        const ca = ctx.clubes.get(str(a)), cb = ctx.clubes.get(str(b));
        const de = (x, y) => x?.rivalidades?.find(r => str(r.club) === str(y))?.intensidad || 0;
        return Math.max(de(ca, b), de(cb, a));
    };

    /** Dinero y sueldos ya comprometidos en acuerdos todavía sin inscribir. */
    ctx.comprometido = (clubId, excluirNegId) => ctx.negs
        .filter(n => !n.finalizada && str(n.clubEmisor) === str(clubId) && str(n._id) !== str(excluirNegId) &&
            ['esperando_jugador', 'acordado', 'aceptado'].includes(n.estadoTraspaso))
        .reduce((s, n) => {
            if (n.tipoOferta === 'traspaso') s.dinero += (n.ofertaTraspaso || 0) + (n.variables || []).reduce((t, v) => t + v.importe, 0);
            s.dinero += n.PrimaContrato || 0;
            s.sueldos += (n.ofertaSueldo || 0) * (n.tipoOferta === 'cesion' ? (n.porcentajeSueldo ?? 100) / 100 : 1);
            s.fichas += 1;
            return s;
        }, { dinero: 0, sueldos: 0, fichas: 0 });

    ctx.finanzas = (clubId, excluirNegId) => {
        const club = ctx.clubes.get(str(clubId));
        const comp = ctx.comprometido(clubId, excluirNegId);
        // Plazos y variables firmados ya están gastados: sin esto se encadenan compras a crédito
        const deudaPlazos = [...(club.pagosPendientes || []), ...(club.variablesPendientes || [])].reduce((s, p) => s + p.importe, 0);
        return {
            caja: Math.max(0, (club.presupuestoTraspasos || 0) - comp.dinero - deudaPlazos),
            // presupuestoSalarios es el margen que QUEDA: se descuenta al fichar y se recupera al salir
            margenSalarial: Math.max(0, (club.presupuestoSalarios || 0) - comp.sueldos),
            fichas: ctx.plantilla(clubId).length + comp.fichas
        };
    };

    ctx.mover = (jugador, destinoId) => {
        const origen = ctx.porClub.get(str(jugador.clubActual));
        if (origen) origen.splice(origen.indexOf(jugador), 1);
        jugador.clubActual = destinoId ? idDe(destinoId) : null;
        if (destinoId) meter(ctx.porClub, str(destinoId), jugador);
    };

    ctx.cubreLinea = (clubId, linea) => ctx.plantilla(clubId).filter(j => lineaDe(j) === linea).length;
    return ctx;
}

module.exports = { crearContexto, TIPOS_MERCADO };
