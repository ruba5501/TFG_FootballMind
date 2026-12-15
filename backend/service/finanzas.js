// Economía del club. CAJA = club.presupuestoTraspasos (la misma cifra que ya gasta tu mercado),
// así no hay dos saldos que se desincronicen. Puede quedar en negativo: números rojos.
const Club = require('../models/club');
const Jugador = require('../models/jugador');
const Empleado = require('../models/empleado');
const Partido = require('../models/partido');
const Competicion = require('../models/competicion');
const { efectosFinanciero, calidad, clamp } = require('./staff');

const REPARTO = { television: 0.35, patrocinio: 0.25, entradas: 0.25, merchandising: 0.15 };
// Coste anual de cada nivel (1-5) como fracción de los ingresos base del club
const MANTENIMIENTO = { entrenamiento: 0.012, cantera: 0.010, estadio: 0.015 };
const INTERES_DEUDA = 0.08;
// Premios como fracción de los ingresos base anuales
const PREMIOS = { liga: 0.15, subcampeonLiga: 0.08, copa: 0.06, continental: 0.30, continentalMenor: 0.12, ascenso: 0.20 };

const suma = obj => Object.values(obj).reduce((a, b) => a + (b || 0), 0);
const claveMes = f => new Date(f).toISOString().slice(0, 7);
/** Año en que empezó la temporada (julio a junio). */
const temporadaDe = f => new Date(f).getUTCFullYear() - (new Date(f).getUTCMonth() < 6 ? 1 : 0);

/** Sueldo anual que paga `clubId` por un jugador, teniendo en cuenta las cesiones. */
function sueldoAsumido(j, clubId) {
    const salario = j.salario || 0;
    const id = String(clubId);
    const cedido = j.clubPropietario && String(j.clubPropietario) !== String(j.clubActual);
    if (!cedido) return String(j.clubActual) === id ? salario : 0;
    const parte = (j.cesion?.porcentajeSueldo ?? 100) / 100; // lo que paga el cesionario
    if (String(j.clubActual) === id) return salario * parte;
    return String(j.clubPropietario) === id ? salario * (1 - parte) : 0;
}

/**
 * Ingresos base anuales. Si el club ya trae cifras en `ingresos`, se usan (se entienden anuales).
 * Si no, se calibran a partir de sus costes: así funciona con cualquier escala de dinero.
 */
function calibrarBase(club, sueldos) {
    if (suma(club.finanzas?.base || {}) > 0) return club.finanzas.base;
    const i = club.ingresos || {};
    const curados = { television: i.television, patrocinio: i.patrocinio, entradas: i.entradas, merchandising: i.merchandising };
    if (suma(curados) > 0) return curados;

    const infra = club.infraestructuras || {};
    const pesoInfra = Object.entries(MANTENIMIENTO).reduce((t, [k, v]) => t + v * (infra[k] || 1), 0);
    const margen = 1.02 + 0.08 * (club.reputacion || 0) / 100;
    const total = sueldos / (1 - Math.min(pesoInfra, 0.5)) * margen;
    return Object.fromEntries(Object.entries(REPARTO).map(([k, v]) => [k, Math.round(total * v)]));
}

/** Cuenta de resultados de UN mes. Función pura. */
function balanceMensual(club, base, sueldos, ef) {
    const totalBase = suma(base);
    const comercial = 1 + ef.bonusComercial;
    const infra = club.infraestructuras || {};
    const mantenimiento = Object.entries(MANTENIMIENTO)
        .reduce((t, [k, v]) => t + v * (infra[k] || 1), 0) * totalBase * (1 - ef.ahorroMantenimiento);
    const mes = v => Math.round((v || 0) / 12);
    return {
        ingresos: {
            television: mes(base.television),
            entradas: mes(base.entradas),
            patrocinio: mes(base.patrocinio * comercial),
            merchandising: mes(base.merchandising * comercial)
        },
        gastos: {
            sueldos: mes(sueldos),
            mantenimiento: mes(mantenimiento),
            deuda: mes((club.deuda || 0) * INTERES_DEUDA)
        }
    };
}

/** Plantilla, cuerpo técnico y director financiero de cada club, con solo 3 consultas. */
async function cargarPartida(partidaId) {
    const [clubes, jugadores, empleados] = await Promise.all([
        Club.find({ partidaId }).lean(),
        Jugador.find({ partidaId, estadoClub: { $ne: 'retirado' } })
            .select('salario clubActual clubPropietario cesion').lean(),
        Empleado.find({ partidaId, clubActual: { $ne: null }, estado: { $ne: 'jubilado' } }).lean()
    ]);
    // Las canteras virtuales no tienen economía propia: la paga el club matriz
    const titular = new Map(clubes.map(c => [String(c._id), String(c.esCanteraVirtual && c.clubMatriz || c._id)]));
    const sueldos = new Map(), financieros = new Map();
    const anotar = (clubId, v) => {
        const id = titular.get(String(clubId));
        if (id) sueldos.set(id, (sueldos.get(id) || 0) + v);
    };
    for (const j of jugadores) {
        for (const c of new Set([j.clubActual, j.clubPropietario].filter(Boolean).map(String))) anotar(c, sueldoAsumido(j, c));
    }
    for (const e of empleados) {
        anotar(e.clubActual, e.salario || 0);
        const actual = financieros.get(String(e.clubActual));
        if (e.tipo === 'directorFinanciero' && (!actual || calidad(e) > calidad(actual))) financieros.set(String(e.clubActual), e);
    }
    return { clubes: clubes.filter(c => !c.esCanteraVirtual), sueldos, financieros };
}

/** Llamar cada día de juego: liquida el mes una sola vez por club. */
async function procesarMes(partidaId, fecha) {
    const mes = claveMes(fecha), temporada = temporadaDe(fecha);
    if (!await Club.exists({ partidaId, esCanteraVirtual: { $ne: true }, 'finanzas.ultimoMes': { $ne: mes } })) return;
    const { clubes, sueldos, financieros } = await cargarPartida(partidaId);

    const ops = clubes.filter(c => c.finanzas?.ultimoMes !== mes).map(c => {
        const id = String(c._id);
        const base = calibrarBase(c, sueldos.get(id) || 0);
        const b = balanceMensual(c, base, sueldos.get(id) || 0, efectosFinanciero(financieros.get(id)));
        const $set = { 'finanzas.base': base, 'finanzas.ultimoMes': mes, 'finanzas.temporada': temporada };
        const $inc = { presupuestoTraspasos: suma(b.ingresos) - suma(b.gastos) };
        const nueva = c.finanzas?.temporada !== temporada;
        for (const grupo of ['ingresos', 'gastos']) {
            const campo = `finanzas.${grupo}`;
            if (nueva) $set[campo] = b[grupo];
            else for (const [k, v] of Object.entries(b[grupo])) $inc[`${campo}.${k}`] = v;
        }
        return { updateOne: { filter: { _id: c._id, 'finanzas.ultimoMes': { $ne: mes } }, update: { $set, $inc } } };
    });
    if (ops.length) await Club.bulkWrite(ops);
}

/** Llamar al cerrar una competición. `tipo`: liga, subcampeonLiga, copa, continental, ascenso. */
async function ingresarPremio(clubId, tipo) {
    if (!PREMIOS[tipo]) throw new Error(`Premio desconocido: ${tipo}`);
    const club = await Club.findById(clubId).lean();
    const importe = Math.round(suma(club?.finanzas?.base || {}) * PREMIOS[tipo]);
    if (importe) await Club.updateOne({ _id: clubId }, { $inc: { presupuestoTraspasos: importe, 'finanzas.ingresos.premios': importe } });
    return importe;
}

/** Para el callback `alCoronar` del motor de competiciones. */
async function premiarCampeon(competicion, clubId) {
    if (competicion.tipo === 'copa') return ingresarPremio(clubId, 'copa');
    const nombre = `${competicion.estadoFases?.formato} ${competicion.nombre}`;
    const menor = /sudamericana|europa[ _]?league|conference|conferencia/i.test(nombre);
    return ingresarPremio(clubId, menor ? 'continentalMenor' : 'continental');
}

/**
 * Llamar cada día: cuando una liga ya no tiene partidos pendientes, paga a campeón y subcampeón una sola vez.
 * Desempata por diferencia de goles y goles a favor. En divisiones inferiores el campeón cobra el premio de ascenso.
 */
async function premiarLigas(partidaId) {
    const ligas = await Competicion.find({ partidaId, tipo: 'liga' }).select('_id').lean();
    const pendientes = new Set((await Partido.distinct('competicionId', { partidaId, jugado: false })).map(String));

    for (const { _id } of ligas) {
        if (pendientes.has(String(_id))) continue;
        const ultimo = await Partido.findOne({ partidaId, competicionId: _id, jugado: true }).sort({ fecha: -1 }).select('fecha').lean();
        if (!ultimo) continue; // todavía sin calendario
        const clave = `${_id}:${new Date(ultimo.fecha).toISOString().slice(0, 10)}`;
        if (await Club.exists({ partidaId, 'finanzas.premioLiga': clave })) continue;

        const clubes = await Club.find({ partidaId, 'statsTemporada.competicionId': _id })
            .select('division statsTemporada finanzas.base').lean();
        const tabla = clubes
            .map(c => ({ c, s: c.statsTemporada.find(x => String(x.competicionId) === String(_id)) }))
            .filter(x => x.s.pj > 0)
            .sort((a, b) => b.s.puntos - a.s.puntos || (b.s.gf - b.s.gc) - (a.s.gf - a.s.gc) || b.s.gf - a.s.gf);
        if (tabla.length < 2) continue;

        const inferior = (tabla[0].c.division || 1) > 1;
        const premiados = inferior ? [['ascenso', tabla[0].c]] : [['liga', tabla[0].c], ['subcampeonLiga', tabla[1].c]];
        for (const [tipo, club] of premiados) {
            const importe = Math.round(suma(club.finanzas?.base || {}) * PREMIOS[tipo]);
            if (!importe) continue;
            await Club.updateOne({ _id: club._id, 'finanzas.premioLiga': { $ne: clave } }, {
                $set: { 'finanzas.premioLiga': clave },
                $inc: { presupuestoTraspasos: importe, 'finanzas.ingresos.premios': importe }
            });
        }
    }
}

/** Proyección de caja a 30 de junio. `salarioExtra` simula un fichaje antes de hacerlo. No cuenta premios. */
async function auditar(partidaId, clubId, fecha, { salarioExtra = 0 } = {}) {
    const { clubes, sueldos, financieros } = await cargarPartida(partidaId);
    const club = clubes.find(c => String(c._id) === String(clubId));
    if (!club) return null;
    const id = String(club._id);
    const actual = sueldos.get(id) || 0;
    const base = calibrarBase(club, actual);
    const b = balanceMensual(club, base, actual + salarioExtra, efectosFinanciero(financieros.get(id)));

    const hoy = new Date(fecha);
    const fin = new Date(Date.UTC(temporadaDe(fecha) + 1, 5, 30, 23, 59));
    const meses = (fin.getUTCFullYear() - hoy.getUTCFullYear()) * 12 + fin.getUTCMonth() - hoy.getUTCMonth()
        + (club.finanzas?.ultimoMes === claveMes(fecha) ? 0 : 1);
    const vence = f => f && new Date(f) <= fin;
    const comprometido = (club.pagosPendientes || []).filter(p => vence(p.fecha)).reduce((t, p) => t + (p.importe || 0), 0)
        + (club.variablesPendientes || []).filter(v => vence(v.fechaRevision)).reduce((t, v) => t + (v.importe || 0) * 0.5, 0);

    const resultadoMensual = suma(b.ingresos) - suma(b.gastos);
    const cajaFinal = Math.round(club.presupuestoTraspasos + resultadoMensual * meses - comprometido);
    const ratioSalarial = clamp(suma(b.ingresos) ? b.gastos.sueldos / suma(b.ingresos) : 1, 0, 9);
    const nivel = cajaFinal < 0 ? 'critico' : ratioSalarial > 0.8 || cajaFinal < suma(b.gastos) * 2 ? 'riesgo' : 'ok';
    const mensajes = {
        critico: 'El club acabará la temporada en números rojos. Vende o reduce la masa salarial.',
        riesgo: 'Margen muy ajustado: cuidado con nuevos contratos.',
        ok: 'Las cuentas son viables.'
    };
    return { nivel, mensaje: mensajes[nivel], cajaActual: club.presupuestoTraspasos, cajaFinal, resultadoMensual,
        ratioSalarial: Math.round(ratioSalarial * 100), mesesRestantes: meses, detalleMensual: b };
}

module.exports = { procesarMes, ingresarPremio, premiarCampeon, premiarLigas, auditar, balanceMensual, calibrarBase, sueldoAsumido, temporadaDe, PREMIOS };
