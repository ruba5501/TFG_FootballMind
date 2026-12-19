// backend/service/carreraManager.js
// Carrera del mánager: confianza de la directiva, despidos, ofertas entrantes, candidaturas a vacantes y rescate.
//
// Se engancha UNA vez por día de juego con procesarCarreraDia() (después de procesarStaffIA) y se autoregula con cadencias propias:
//   · diario  : caducar ofertas · comprobar si hay despido pendiente · cierre de temporada (mayo/junio, una sola vez por temporada)
//   · semanal : revisar la confianza (y despedir a mitad de temporada) · generar como mucho una oferta entrante
// Las cadencias se reclaman con findOneAndUpdate atómico: repetir una fecha o avanzar varios días seguidos es seguro.
//
// Inyección de modelos como en iaStaff: models = { Partida, Club, Empleado, Competicion, Partido }

'use strict';

const ligasJson = require('../../base_datos/ligas.json');
const { StaffIAEstado, NotificacionStaff } = require('../models/staffIA');
const iaStaff = require('./iaStaff');

const DIA = 86400000;

// ===== Ajustes de equilibrio (todo lo "tocable" está aquí) =====
const CFG = {
    CONFIANZA_INICIAL: 70,
    CONFIANZA_TRAS_FICHAR: 65,          // luna de miel al llegar a un club nuevo
    CONFIANZA_TRAS_RESCATE: 60,
    SUAVIZADO: 0.4,                     // cuánto se acerca la confianza a su "objetivo" en cada revisión semanal
    REVISION_DIAS: 7,
    // despido a mitad de temporada
    JORNADA_MIN_DESPIDO: 9,             // el equipo debe llevar al menos 9 jornadas de liga
    UMBRAL_DESPIDO_BASE: 12,            // umbral = 12 (paciente) .. 18 (impaciente)
    UMBRAL_DESPIDO_EXTRA: 6,
    GRACIA_DIAS: 35,                    // sin despidos en las primeras 5 semanas en un club
    // despido a final de temporada
    UMBRAL_FIN_TEMPORADA: 30,
    // copa y economía
    COPA_RONDAS_TEMPRANAS: 2,           // eliminado habiendo jugado como mucho 2 eliminatorias = "temprana"
    // ofertas entrantes
    OFERTAS_DIAS: 7,
    OFERTA_VALIDEZ_DIAS: 14,
    MAX_OFERTAS_PENDIENTES: 3,
    TITULO_RECIENTE_DIAS: 150,
    PROB_VACANTE_EN_CRISIS: 0.3,        // si no hay banquillos libres, un club en crisis puede destituir a su técnico para ficharte
    // candidaturas
    UMBRAL_ACEPTACION: 50,
    COOLDOWN_RECHAZO_DIAS: 60,          // tras un "no" de un club no se puede volver a postular a él
    COOLDOWN_CAMBIO_DIAS: 14,           // no se puede encadenar fichajes voluntarios (el rescate está exento)
    // rescate tras despido
    RESCATE_MIN: 3,
    RESCATE_MAX: 5
};

const ORDEN_LICENCIA = { sinLicencia: 0, C: 1, B: 2, A: 3, Pro: 4 };
const LICENCIAS = ['sinLicencia', 'C', 'B', 'A', 'Pro'];

const rnd = () => Math.random();
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const idStr = x => String(x && x._id ? x._id : x);
const addDias = (f, d) => new Date(+new Date(f) + d * DIA);
const licRank = l => ORDEN_LICENCIA[l] ?? 0;
const fmtEur = n => `${Math.round(n || 0).toLocaleString('es-ES')} €`;

// ===== Ligas jugables (ligas.json) =====
const LISTA_LIGAS = Array.isArray(ligasJson) ? ligasJson : (ligasJson.ligas || []);
const LIGAS = new Map(LISTA_LIGAS.map(l => [l.id, l]));
const esLigaJugable = l => !!l && l.jugable !== false && (l.estado || 'completa') === 'completa';
const IDS_JUGABLES = LISTA_LIGAS.filter(esLigaJugable).map(l => l.id);
const nombreLiga = ligaId => (LIGAS.get(ligaId) || {}).nombre || '';
const zonaDescenso = ligaId => {
    const b = (LIGAS.get(ligaId) || {}).baja;
    return (b && b.directos) || 3;
};

const CAMPOS_CLUB = 'nombre escudo reputacion division ligaId liga rangoLiga expectativas presupuestoTraspasos presupuestoSalarios deuda propiedad esFilial esCanteraVirtual finanzas.base';

// =====================================================================================
//  PURAS (testeables sin base de datos)
// =====================================================================================

/** Un escalón por debajo de lo que exige la IA: 'Pro' solo se le exige a los técnicos controlados por la IA. */
function licenciaMinimaUsuario(club) {
    const req = iaStaff.licenciaRequerida(club);
    return LICENCIAS[Math.max(0, licRank(req) - 1)];
}

/** Castigo (0..13) por una eliminación temprana en copa. Se diluye con el tiempo (hasta el 25%). */
function penalizacionCopa({ humillante, dias }) {
    const base = 6 + (humillante ? 7 : 0);
    return base * clamp(1 - dias / 120, 0.25, 1);
}

/** Castigo (0..25) por números rojos extremos. */
function penalizacionEconomia({ caja, deuda, ingresosAnuales, propiedad }) {
    const ing = Math.max(ingresosAnuales || 0, 0);
    if (!ing) return 0;
    let p = 0;
    if (caja < -0.05 * ing) p += clamp((-caja / ing) * 40, 0, 15);          // caja en negativo
    const ratio = (deuda || 0) / ing;
    if (ratio > 1) p += clamp((ratio - 1) * 8, 0, 10);                         // deuda mayor que un año de ingresos
    if (propiedad === 'club-estado') p *= 0.5;                                  // un club-estado tolera más
    return clamp(p, 0, 25);
}

/**
 * Confianza de la directiva (0-100).
 *   liga      : puestos por debajo/encima de lo esperado. La paciencia del club modula la dureza.
 *   forma     : puntos por partido en los últimos 5 (ppp 1.4 = neutro).
 *   copa      : eliminación temprana (ya diluida en el tiempo).
 *   economia  : números rojos extremos.
 * El resultado no salta al valor objetivo: se acerca a él un SUAVIZADO por revisión, así un mal fin de semana no hunde a nadie.
 */
function calcularConfianza({ N, pj, posAct, posEsp, paciencia = 50, zonaDesc = 3, forma = null, copaPenal = 0, economiaPenal = 0, previa = null }) {
    const sens = 1.6 - clamp(paciencia, 0, 100) / 100;                          // 1.6 (nada paciente) .. 0.6 (muy paciente)
    const d = N > 1 ? (posAct - posEsp) / (N - 1) : 0;                          // >0 = por debajo de lo esperado
    let liga = d > 0 ? 72 - sens * 170 * d : 72 + Math.min(28, -d * 150);
    if (posAct > N - zonaDesc && posEsp <= N - zonaDesc - 4) liga -= 10;        // en descenso siendo un club que no debía estarlo
    liga = 72 + (liga - 72) * clamp(pj / 12, 0, 1);                             // al inicio la tabla todavía no dice nada
    const f = forma ? (forma.ppp - 1.4) * 7 * (forma.partidos / 5) : 0;
    const objetivo = clamp(liga + f - copaPenal - economiaPenal, 0, 100);
    const confianza = previa == null ? objetivo : clamp(previa + (objetivo - previa) * CFG.SUAVIZADO, 0, 100);
    return {
        confianza: Math.round(confianza * 10) / 10,
        objetivo: Math.round(objetivo * 10) / 10,
        desglose: {
            liga: Math.round((liga - 72) * 10) / 10, forma: Math.round(f * 10) / 10,
            copa: -Math.round(copaPenal * 10) / 10, economia: -Math.round(economiaPenal * 10) / 10,
            posicion: posAct, posicionEsperada: posEsp, puestosDeficit: posAct - posEsp
        }
    };
}

/** Umbral crítico: 12 con directiva paciente, 18 con directiva impaciente. */
function umbralDespido(paciencia = 50) {
    return CFG.UMBRAL_DESPIDO_BASE + CFG.UMBRAL_DESPIDO_EXTRA * (1 - clamp(paciencia, 0, 100) / 100);
}

/** ¿Despido a mitad de temporada? */
function decidirDespidoMitad({ confianza, paciencia, pj, diasEnCargo }) {
    if (pj < CFG.JORNADA_MIN_DESPIDO) return false;
    if (diasEnCargo < CFG.GRACIA_DIAS) return false;
    return confianza < umbralDespido(paciencia);
}

/** ¿Despido (no renovación) al cerrar la temporada? */
function decidirDespidoFinal({ N, posFinal, posEsp, paciencia, confianzaFinal, zonaDesc, diasEnCargo }) {
    if (diasEnCargo < 45) return { despedir: false, motivo: null };            // llegó hace nada: se le da una temporada completa
    const d = N > 1 ? (posFinal - posEsp) / (N - 1) : 0;
    const descensoInesperado = posFinal > N - zonaDesc && posEsp <= N - zonaDesc - 3;
    if (descensoInesperado && (paciencia < 80 || confianzaFinal < 55)) {
        return { despedir: true, motivo: `El equipo ha descendido (${posFinal}º) cuando el objetivo era el ${posEsp}º puesto.` };
    }
    if (d >= 0.30 + 0.25 * (paciencia / 100) && paciencia < 45) {
        return { despedir: true, motivo: `Se terminó ${posFinal}º, muy lejos del ${posEsp}º que exigía una directiva poco paciente.` };
    }
    if (confianzaFinal < CFG.UMBRAL_FIN_TEMPORADA) {
        return { despedir: true, motivo: `La directiva ha perdido la confianza en el proyecto (${Math.round(confianzaFinal)}/100) tras acabar ${posFinal}º.` };
    }
    return { despedir: false, motivo: null };
}

/** Cambio de reputación personal del entrenador al cerrar la temporada. */
function deltaReputacionTemporada({ N, posFinal, posEsp }) {
    const d = N > 1 ? (posFinal - posEsp) / (N - 1) : 0;
    if (posFinal === 1) return 4;
    if (d <= -0.15) return 3;
    if (d <= -0.05) return 1;
    if (d <= 0.10) return 0;
    if (d <= 0.25) return -1;
    return -2;
}

/**
 * ¿Acepta el club al candidato? Compara reputación, licencia y trayectoria.
 * Con { ruido: false } es determinista (vista previa de probabilidad); al decidir de verdad se añade ±3.
 */
function evaluarCandidatura({ empleado, carrera, club, diasVacante = 0, ruido = true }) {
    const repU = empleado.reputacion ?? 50, repC = club.reputacion || 0;
    const razones = [];
    const gap = licRank(licenciaMinimaUsuario(club)) - licRank(empleado.licencia) - (diasVacante >= 30 ? 1 : 0);

    if (gap >= 2) return { aceptada: false, puntuacion: 0, probabilidad: 'Muy baja', razones: [`Tu licencia (${empleado.licencia || 'sinLicencia'}) está muy por debajo de la que exige esta liga.`] };
    if (repU < repC - 45) return { aceptada: false, puntuacion: 0, probabilidad: 'Muy baja', razones: ['Tu currículum no está a la altura de un club de este nivel.'] };

    let s = 50;
    const dRep = clamp((repU - (repC - 15)) * 1.2, -60, 20);
    s += dRep;
    razones.push(dRep >= 0 ? 'Tu reputación encaja con el club.' : 'Tu reputación se queda corta para este club.');

    if (gap <= 0) { s += 5 + Math.min(6, -gap * 3); razones.push('Cumples la licencia exigida.'); }
    else { s -= 15; razones.push('Te falta un escalón de licencia.'); }

    const nivelEx = { elite: 6, profesional: 4, semiprofesional: 2 }[empleado.carrera && empleado.carrera.nivel] || 0;
    const exp = Number(empleado.ficha && empleado.ficha.experiencia) || 0;
    const titulos = (empleado.historialMejoras || []).filter(h => h.campeon).length;
    const despidos = ((carrera && carrera.historial) || []).filter(h => h.tipo === 'despido').length;
    const tray = nivelEx + exp * 0.08 + Math.min(9, titulos * 3) - Math.min(9, despidos * 3);
    s += tray;
    if (tray >= 6) razones.push('Tu trayectoria suma puntos.');
    else if (tray <= -3) razones.push('Tus despidos anteriores pesan.');

    const bonusVac = Math.min(8, diasVacante * 0.25);
    if (bonusVac > 0) { s += bonusVac; razones.push('El banquillo lleva tiempo vacío y hay urgencia.'); }
    if ((club.presupuestoTraspasos || 0) < 0) { s += 5; razones.push('El club atraviesa problemas económicos y nadie quiere el puesto.'); }

    if (ruido) s += (rnd() - 0.5) * 6;
    const puntuacion = Math.round(s);
    const probabilidad = puntuacion >= 65 ? 'Alta' : puntuacion >= CFG.UMBRAL_ACEPTACION ? 'Media' : puntuacion >= 38 ? 'Baja' : 'Muy baja';
    return { aceptada: puntuacion >= CFG.UMBRAL_ACEPTACION, puntuacion, probabilidad, razones };
}

/**
 * Condiciones del contrato que ofrece un club. Devuelve null si el club no puede permitirse mejorar el sueldo actual
 * (solo se exige mejora en las ofertas entrantes).
 */
function calcularContrato({ club, empleado, modo = 'candidatura' }) {
    const rep = club.reputacion || 40, repE = empleado.reputacion ?? 50;
    let base = 150000 + Math.pow(rep / 100, 2.2) * 9000000;
    base *= clamp(0.85 + (repE - rep) / 200, 0.7, 1.2);                          // un técnico más prestigioso que el club cobra algo más
    if (modo === 'rescate') base *= 0.9;
    if (modo === 'oferta') base = Math.max(base, (empleado.salario || 0) * 1.08);
    const tope = club.presupuestoSalarios > 0 ? club.presupuestoSalarios * 0.12 : Infinity;
    const salario = Math.round(Math.min(base, tope) / 1000) * 1000;
    if (modo === 'oferta' && salario < (empleado.salario || 0) * 1.02) return null;
    const anios = modo === 'rescate' ? 1 + (rnd() < 0.5 ? 1 : 0) : (rep >= 70 || repE >= 70 ? 3 : 2);
    return { salario, anios };
}

function nivelConfianza(v) {
    if (v >= 65) return { clave: 'segura', texto: 'Respaldo total', color: 'success' };
    if (v >= 45) return { clave: 'estable', texto: 'Situación estable', color: 'primary' };
    if (v >= 30) return { clave: 'presion', texto: 'Bajo presión', color: 'warning' };
    return { clave: 'peligro', texto: 'En la cuerda floja', color: 'danger' };
}

// =====================================================================================
//  UTILIDADES DE BD
// =====================================================================================
async function noticiar(partidaId, fecha, titulo, texto, extra = {}) {
    try {
        await NotificacionStaff.create({ partidaId, fecha, titulo, texto, tipo: extra.tipo || 'noticia', esDelUsuario: !!extra.esDelUsuario, ofertaId: extra.ofertaId || null });
    } catch (err) { console.error('carreraManager.noticiar:', err.message); }
}

/** Clasificación de una liga (misma ordenación que iaStaff). Asume una competición/Partidos por temporada. */
async function tablaLiga(Partido, partidaId, competicionId) {
    const partidos = await Partido.find({ partidaId, competicionId, tipo: 'LIGA', jugado: true })
        .select('equipoLocal equipoVisitante golesLocal golesVisitante').lean();
    const t = new Map();
    const fila = id => { const k = idStr(id); if (!t.has(k)) t.set(k, { id: k, pj: 0, pts: 0, gf: 0, gc: 0 }); return t.get(k); };
    for (const p of partidos) {
        const L = fila(p.equipoLocal), V = fila(p.equipoVisitante);
        L.pj++; V.pj++; L.gf += p.golesLocal; L.gc += p.golesVisitante; V.gf += p.golesVisitante; V.gc += p.golesLocal;
        if (p.golesLocal > p.golesVisitante) L.pts += 3; else if (p.golesLocal < p.golesVisitante) V.pts += 3; else { L.pts++; V.pts++; }
    }
    const orden = [...t.values()].sort((a, b) => b.pts - a.pts || (b.gf - b.gc) - (a.gf - a.gc) || b.gf - a.gf);
    return { tabla: t, pos: new Map(orden.map((f, i) => [f.id, i + 1])) };
}

/** Todo lo que hace falta saber de un club para juzgar al entrenador: posición, forma, copa, economía, títulos. */
async function contextoClub({ models, partidaId, clubId, fecha }) {
    const { Club, Competicion, Partido } = models;
    const club = await Club.findById(clubId).lean();
    if (!club || !club.liga) return null;
    const clubes = await Club.find({ partidaId, liga: club.liga }).select('nombre reputacion expectativas rangoLiga division').lean();
    const N = clubes.length;
    if (N < 4) return null;
    const { tabla, pos } = await tablaLiga(Partido, partidaId, club.liga);
    const id = idStr(club);
    const fila = tabla.get(id);
    const posEsp = iaStaff.posicionEsperada(club, clubes);

    // forma: últimos 5 de liga
    const ult = await Partido.find({ partidaId, competicionId: club.liga, tipo: 'LIGA', jugado: true, $or: [{ equipoLocal: clubId }, { equipoVisitante: clubId }] })
        .sort({ fecha: -1 }).limit(5).select('equipoLocal equipoVisitante golesLocal golesVisitante').lean();
    let pts = 0;
    for (const p of ult) {
        const loc = idStr(p.equipoLocal) === id;
        const gf = loc ? p.golesLocal : p.golesVisitante, gc = loc ? p.golesVisitante : p.golesLocal;
        pts += gf > gc ? 3 : gf === gc ? 1 : 0;
    }
    const forma = ult.length ? { ppp: pts / ult.length, partidos: ult.length } : null;

    // copa: eliminación temprana (y humillante si fue ante un rival claramente inferior)
    let copaPenal = 0, copaDetalle = null;
    const copas = await Competicion.find({ partidaId, tipo: 'copa', _id: { $in: club.competiciones || [] } }).select('nombre').lean();
    for (const copa of copas) {
        const st = (club.statsTemporada || []).find(s => idStr(s.competicionId) === idStr(copa._id));
        if (!st || !st.eliminado) continue;
        const ps = await Partido.find({ partidaId, competicionId: copa._id, jugado: true, $or: [{ equipoLocal: clubId }, { equipoVisitante: clubId }] })
            .sort({ fecha: -1 }).select('equipoLocal equipoVisitante fecha').lean();
        if (!ps.length || ps.length > CFG.COPA_RONDAS_TEMPRANAS) continue;
        const rivalId = idStr(ps[0].equipoLocal) === id ? ps[0].equipoVisitante : ps[0].equipoLocal;
        const rival = await Club.findById(rivalId).select('nombre reputacion division').lean();
        const humillante = !!rival && ((rival.reputacion || 0) <= (club.reputacion || 0) - 15 || (rival.division || 1) > (club.division || 1));
        const p = penalizacionCopa({ humillante, dias: Math.max(0, (+new Date(fecha) - +new Date(ps[0].fecha)) / DIA) });
        if (p > copaPenal) { copaPenal = p; copaDetalle = { copa: copa.nombre, rival: rival && rival.nombre, humillante }; }
    }

    // economía
    const b = club.finanzas && club.finanzas.base;
    let ingresos = b ? (b.television || 0) + (b.patrocinio || 0) + (b.entradas || 0) + (b.merchandising || 0) : 0;
    if (!ingresos) ingresos = (club.presupuestoSalarios || 0) * 1.6;
    const economiaPenal = penalizacionEconomia({ caja: club.presupuestoTraspasos || 0, deuda: club.deuda || 0, ingresosAnuales: ingresos, propiedad: club.propiedad });

    return {
        club, clubes, N, pj: fila ? fila.pj : 0, posAct: pos.get(id) || N, posEsp,
        paciencia: (club.expectativas && club.expectativas.paciencia) ?? 50,
        zonaDesc: zonaDescenso(club.ligaId), forma, copaPenal, copaDetalle, economiaPenal,
        titulos: (club.historialTitulos || []).reduce((s, t) => s + (t.cantidad || 0), 0)
    };
}

function motivoMitad(ctx) {
    const partes = [`El equipo es ${ctx.posAct}º y la directiva esperaba el ${ctx.posEsp}º puesto.`];
    if (ctx.forma && ctx.forma.ppp < 0.8) partes.push('La racha de resultados ha agotado la paciencia del palco.');
    if (ctx.copaDetalle) partes.push(`La eliminación temprana en ${ctx.copaDetalle.copa}${ctx.copaDetalle.humillante ? ' ante un rival inferior' : ''} no se ha olvidado.`);
    if (ctx.economiaPenal >= 8) partes.push('La situación económica del club es crítica.');
    return partes.join(' ');
}

// ---------- vacantes y estado de la IA ----------
async function clubesJugables({ models, partidaId, excluir = [] }) {
    return models.Club.find({
        partidaId, ligaId: { $in: IDS_JUGABLES }, liga: { $ne: null },
        esFilial: { $ne: true }, esCanteraVirtual: { $ne: true }, _id: { $nin: excluir }
    }).select(CAMPOS_CLUB).lean();
}

/** Clubes de ligas jugables sin entrenadorPrincipal (el segundo entrenador lo dirige de forma interina) y los que sí lo tienen. */
async function vacantesJugables({ models, partidaId, excluir = [] }) {
    const clubes = await clubesJugables({ models, partidaId, excluir });
    const principales = await models.Empleado.find({ partidaId, tipo: 'entrenadorPrincipal', clubActual: { $in: clubes.map(c => c._id) } }).lean();
    const porClub = new Map(principales.map(e => [idStr(e.clubActual), e]));
    return {
        vacantes: clubes.filter(c => !porClub.has(idStr(c))),
        ocupados: clubes.filter(c => porClub.has(idStr(c))).map(c => ({ club: c, coach: porClub.get(idStr(c)) }))
    };
}

async function clubSinPrincipal(models, partidaId, clubId) {
    return !(await models.Empleado.exists({ partidaId, tipo: 'entrenadorPrincipal', clubActual: clubId }));
}

/** Marca la vacante como reservada para el usuario (ver parche opcional de iaStaff.cubrirVacantes). */
async function reservarVacante(partidaId, clubId, hastaTs, fecha) {
    const estado = await StaffIAEstado.findOne({ partidaId }).lean();
    const vac = (estado && estado.vacantes && estado.vacantes[idStr(clubId)]) || {};
    await StaffIAEstado.updateOne({ partidaId }, {
        $set: { ['vacantes.' + idStr(clubId)]: { desde: vac.desde || +new Date(fecha), intentos: vac.intentos || 0, reservadoHasta: hastaTs } }
    }, { upsert: true });
}

async function marcarVacanteIA(partidaId, clubId, fecha) {
    await StaffIAEstado.updateOne({ partidaId }, {
        $set: { ['vacantes.' + idStr(clubId)]: { desde: +new Date(fecha), intentos: 0 }, ['ultimoCambioPorClub.' + idStr(clubId)]: +new Date(fecha) }
    }, { upsert: true });
}

async function liberarVacanteIA(partidaId, clubId) {
    await StaffIAEstado.updateOne({ partidaId }, { $unset: { ['vacantes.' + idStr(clubId)]: '' } });
}

/** Destituye al técnico de un club de la IA (misma mecánica que iaStaff.despedirEntrenador: indemnización del 50% del contrato restante). */
async function destituirEntrenadorIA({ models, partidaId, fecha, club, coach, motivo }) {
    const { Empleado, Club } = models;
    await Empleado.updateOne({ _id: coach._id }, { $set: { clubActual: null, estado: 'libre', reputacion: clamp((coach.reputacion ?? 50) - 3, 0, 100) } });
    await Club.updateOne({ _id: club._id }, { $pull: { empleados: coach._id } });
    const mesesRest = Math.max(0, (+new Date(coach.finContrato) - +new Date(fecha)) / (30 * DIA));
    const coste = Math.round((coach.salario || 0) * Math.min(1, mesesRest / 12) * 0.5);
    if (coste > 0) {
        const pagable = Math.min(Math.max(club.presupuestoTraspasos || 0, 0), coste);
        await Club.updateOne({ _id: club._id }, { $inc: { presupuestoTraspasos: -pagable, deuda: coste - pagable } });
    }
    await marcarVacanteIA(partidaId, club._id, fecha);
    await noticiar(partidaId, fecha, `${club.nombre} destituye a ${coach.nombre}`, `${motivo} El segundo entrenador dirigirá al equipo de forma interina.`);
}

async function cargarUsuario(models, partidaId) {
    const partida = await models.Partida.findById(partidaId).lean();
    if (!partida) return {};
    const empleado = await models.Empleado.findById(partida.entrenadorId).lean();
    return { partida, empleado };
}

const diasEnCargoDe = (partida, fecha) => {
    const d = partida.carrera && partida.carrera.contratadoDesde;
    return d ? (+new Date(fecha) - +new Date(d)) / DIA : 9999;
};

// =====================================================================================
//  CAMBIO DE CLUB (transición limpia)
// =====================================================================================
async function descartarOfertasPendientes(Partida, partidaId, fecha, exceptoId = null) {
    await Partida.updateOne(
        { _id: partidaId, 'carrera.ofertas': { $elemMatch: { estado: 'pendiente' } } },
        { $set: { 'carrera.ofertas.$[o].estado': 'descartada', 'carrera.ofertas.$[o].fechaResolucion': new Date(fecha) } },
        { arrayFilters: [{ 'o.estado': 'pendiente', ...(exceptoId ? { 'o._id': { $ne: exceptoId } } : {}) }] }
    );
}

/**
 * El entrenador del usuario pasa a dirigir otro club.
 *   · club anterior: pierde al entrenadorPrincipal -> vacante para la IA (su segundo entrenador queda de interino)
 *   · club nuevo   : si había algún otro "principal" (interino ascendido) vuelve a segundoEntrenador, o sale si ya hay uno
 *   · Empleado     : clubActual, salario y finContrato
 *   · Partida      : clubSeleccionado, confianza, ofertas descartadas, despido pendiente limpio
 * El llamador (la ruta) debe actualizar req.session.clubId.
 */
async function transferirUsuario({ models, partidaId, clubNuevoId, salario, anios, fecha, tipoHistorial, detalle, confianza, ofertaIdAceptada = null }) {
    const { Partida, Club, Empleado } = models;
    const { partida, empleado } = await cargarUsuario(models, partidaId);
    const clubAnteriorId = partida.clubSeleccionado;
    const [clubAnterior, clubNuevo] = await Promise.all([
        Club.findById(clubAnteriorId).select('nombre').lean(),
        Club.findById(clubNuevoId).select('nombre').lean()
    ]);
    if (!clubNuevo) throw new Error('Club de destino inexistente');
    const f = new Date(fecha);

    // 1) club anterior
    if (idStr(clubAnteriorId) !== idStr(clubNuevoId)) {
        await Club.updateOne({ _id: clubAnteriorId }, { $pull: { empleados: empleado._id } });
        await marcarVacanteIA(partidaId, clubAnteriorId, f);
        await noticiar(partidaId, f, `${clubAnterior ? clubAnterior.nombre : 'Tu anterior club'} busca entrenador`, 'El segundo entrenador dirige al equipo mientras la directiva decide.');
    }

    // 2) club nuevo: ocupantes previos del cargo
    const otros = await Empleado.find({ partidaId, clubActual: clubNuevoId, tipo: 'entrenadorPrincipal', _id: { $ne: empleado._id } }).lean();
    if (otros.length) {
        const haySegundo = await Empleado.exists({ partidaId, clubActual: clubNuevoId, tipo: 'segundoEntrenador' });
        for (const [i, o] of otros.entries()) {
            if (i === 0 && !haySegundo) await Empleado.updateOne({ _id: o._id }, { $set: { tipo: 'segundoEntrenador' } });   // el interino vuelve a su rol
            else {
                await Empleado.updateOne({ _id: o._id }, { $set: { clubActual: null, estado: 'libre' } });
                await Club.updateOne({ _id: clubNuevoId }, { $pull: { empleados: o._id } });
            }
        }
    }
    await liberarVacanteIA(partidaId, clubNuevoId);

    // 3) el empleado del usuario
    await Empleado.updateOne({ _id: empleado._id }, {
        $set: { clubActual: clubNuevoId, salario, finContrato: addDias(f, 365 * anios), estado: 'libre', tipo: 'entrenadorPrincipal', paisDestino: null, fechaRegreso: null }
    });
    await Club.updateOne({ _id: clubNuevoId }, { $addToSet: { empleados: empleado._id } });

    // 4) la partida
    await Partida.updateOne({ _id: partidaId }, {
        $set: {
            clubSeleccionado: clubNuevoId,
            confianzaDirectiva: confianza,
            'carrera.ultimoCambioClub': f, 'carrera.contratadoDesde': f,
            'carrera.ultimaRevisionConfianza': f, 'carrera.desglose': null,
            'carrera.despidoPendiente': { activo: false, tipo: null, fecha: null, motivo: '', clubAnterior: null, clubAnteriorNombre: '', opciones: [] }
        },
        $push: { 'carrera.historial': { fecha: f, tipo: tipoHistorial, club: clubNuevoId, clubNombre: clubNuevo.nombre, detalle } }
    });
    await descartarOfertasPendientes(Partida, partidaId, f, ofertaIdAceptada);
    await noticiar(partidaId, f, `Nuevo destino: ${clubNuevo.nombre}`, detalle, { esDelUsuario: true });
    return { clubNuevoId, clubNuevoNombre: clubNuevo.nombre };
}

// =====================================================================================
//  DESPIDO + RESCATE
// =====================================================================================
async function generarOpcionesRescate({ models, partidaId, fecha, clubAnteriorId, empleado }) {
    const repU = empleado.reputacion ?? 50;
    const { vacantes, ocupados } = await vacantesJugables({ models, partidaId, excluir: [clubAnteriorId] });
    // preferimos clubes algo por debajo de su nivel; nunca muy por encima
    const fit = c => { const r = c.reputacion || 0; return -Math.abs(r - (repU - 8)) - (r > repU + 3 ? (r - repU - 3) * 3 : 0); };

    const disponibles = vacantes.filter(c => (c.reputacion || 0) <= repU + 5).sort((a, b) => fit(b) - fit(a));
    const forzadas = [];

    if (disponibles.length < CFG.RESCATE_MIN) {
        // Garantía: se destituye al técnico IA de 2-3 clubes de reputación baja/media para crear vacantes reales al instante
        const aForzar = clamp(CFG.RESCATE_MIN - disponibles.length, 2, 3);
        const bandas = [
            r => r <= 70 && r >= repU - 30 && r <= repU + 3,
            r => r <= 75 && r >= repU - 45 && r <= repU + 8,
            () => true
        ];
        const elegidos = new Set(), ligasUsadas = new Set();
        for (const banda of bandas) {
            if (forzadas.length >= aForzar) break;
            const pool = ocupados
                .filter(o => banda(o.club.reputacion || 0) && !elegidos.has(idStr(o.club)))
                .map(o => ({ o, s: fit(o.club) + rnd() * 10 }))
                .sort((a, b) => b.s - a.s).map(x => x.o);
            for (const pasada of [true, false]) {                                   // 1ª pasada: una por liga
                for (const o of pool) {
                    if (forzadas.length >= aForzar) break;
                    if (elegidos.has(idStr(o.club))) continue;
                    if (pasada && ligasUsadas.has(o.club.ligaId)) continue;
                    await destituirEntrenadorIA({ models, partidaId, fecha, club: o.club, coach: o.coach, motivo: 'La directiva decide dar un golpe de timón.' });
                    elegidos.add(idStr(o.club)); ligasUsadas.add(o.club.ligaId);
                    forzadas.push(o.club);
                }
            }
        }
    }

    const forzadasIds = new Set(forzadas.map(idStr));
    const objetivo = CFG.RESCATE_MIN + Math.floor(rnd() * (CFG.RESCATE_MAX - CFG.RESCATE_MIN + 1));   // 3..5
    const todas = [...disponibles, ...forzadas].sort((a, b) => fit(b) - fit(a));
    const elegidas = todas.slice(0, Math.min(CFG.RESCATE_MAX, Math.max(objetivo, forzadas.length ? todas.length : 0)));

    return elegidas.map(c => {
        const k = calcularContrato({ club: c, empleado, modo: 'rescate' });
        return {
            club: c._id, clubNombre: c.nombre, reputacion: c.reputacion || 0, division: c.division || 1, ligaNombre: nombreLiga(c.ligaId),
            salario: k.salario, anios: k.anios, presupuestoTraspasos: c.presupuestoTraspasos || 0, presupuestoSalarios: c.presupuestoSalarios || 0,
            forzada: forzadasIds.has(idStr(c))
        };
    });
}

/** Despide al usuario: queda pendiente de elegir destino (pantalla obligatoria de rescate). */
async function despedirUsuario({ models, partidaId, fecha, tipo, motivo }) {
    const { Partida, Empleado, Club } = models;
    const { partida, empleado } = await cargarUsuario(models, partidaId);
    const club = await Club.findById(partida.clubSeleccionado).select('nombre presupuestoTraspasos').lean();
    const f = new Date(fecha);

    // el club paga la mitad del contrato restante
    const mesesRest = Math.max(0, (+new Date(empleado.finContrato) - +f) / (30 * DIA));
    const coste = Math.round((empleado.salario || 0) * Math.min(1, mesesRest / 12) * 0.5);
    if (coste > 0) {
        const pagable = Math.min(Math.max(club.presupuestoTraspasos || 0, 0), coste);
        await Club.updateOne({ _id: club._id }, { $inc: { presupuestoTraspasos: -pagable, deuda: coste - pagable } });
    }

    const nuevaRep = clamp((empleado.reputacion ?? 50) - 3, 0, 100);
    await Empleado.updateOne({ _id: empleado._id }, { $set: { reputacion: nuevaRep } });
    const opciones = await generarOpcionesRescate({ models, partidaId, fecha: f, clubAnteriorId: club._id, empleado: { ...empleado, reputacion: nuevaRep } });

    await Partida.updateOne({ _id: partidaId }, {
        $set: { 'carrera.despidoPendiente': { activo: true, tipo, fecha: f, motivo, clubAnterior: club._id, clubAnteriorNombre: club.nombre, opciones } },
        $push: { 'carrera.historial': { fecha: f, tipo: 'despido', club: club._id, clubNombre: club.nombre, detalle: motivo } }
    });
    await descartarOfertasPendientes(Partida, partidaId, f);
    await noticiar(partidaId, f, `${club.nombre} te destituye`, motivo, { tipo: 'alerta', esDelUsuario: true });
}

// =====================================================================================
//  REVISIONES (llamadas desde procesarCarreraDia)
// =====================================================================================
/** Semanal: recalcula la confianza y, si cae por debajo del umbral crítico, despide a mitad de temporada. */
async function revisarConfianza({ models, partidaId, fecha, clubUsuarioId }) {
    const { Partida } = models;
    const claim = await Partida.findOneAndUpdate({
        _id: partidaId, 'carrera.despidoPendiente.activo': { $ne: true },
        $or: [{ 'carrera.ultimaRevisionConfianza': null }, { 'carrera.ultimaRevisionConfianza': { $lte: addDias(fecha, -CFG.REVISION_DIAS) } }]
    }, { $set: { 'carrera.ultimaRevisionConfianza': new Date(fecha) } }, { new: true }).lean();
    if (!claim) return null;

    const ctx = await contextoClub({ models, partidaId, clubId: clubUsuarioId, fecha });
    if (!ctx) return null;
    const r = calcularConfianza({ ...ctx, previa: claim.confianzaDirectiva ?? CFG.CONFIANZA_INICIAL });
    await Partida.updateOne({ _id: partidaId }, { $set: { confianzaDirectiva: r.confianza, 'carrera.desglose': { ...r.desglose, objetivo: r.objetivo, pj: ctx.pj, actualizado: new Date(fecha) } } });

    if (decidirDespidoMitad({ confianza: r.confianza, paciencia: ctx.paciencia, pj: ctx.pj, diasEnCargo: diasEnCargoDe(claim, fecha) })) {
        await despedirUsuario({ models, partidaId, fecha, tipo: 'mitad', motivo: motivoMitad(ctx) });
        return { despido: true, tipo: 'mitad', confianza: r.confianza };
    }
    return { despido: false, confianza: r.confianza };
}

const temporadaDe = (fecha, deps) => deps && deps.anioTemporada
    ? deps.anioTemporada(fecha)
    : (new Date(fecha).getMonth() >= 6 ? new Date(fecha).getFullYear() : new Date(fecha).getFullYear() - 1);

/**
 * Cierre de temporada (mayo-junio, una sola vez por temporada): decide si se despide / no se renueva al usuario.
 * Se evalúa cuando la liga del usuario no tiene partidos pendientes o, como red de seguridad, a partir del 20 de junio.
 */
async function evaluarFinTemporada({ models, partidaId, fecha, clubUsuarioId, deps = {} }) {
    const { Partida, Empleado, Partido } = models;
    const f = new Date(fecha), mes = f.getMonth();
    if (mes !== 4 && mes !== 5) return null;
    const anio = temporadaDe(f, deps);
    const partida = await Partida.findById(partidaId).lean();
    if (!partida || (partida.carrera && (partida.carrera.temporadaEvaluada === anio || (partida.carrera.despidoPendiente && partida.carrera.despidoPendiente.activo)))) return null;

    const ctx = await contextoClub({ models, partidaId, clubId: clubUsuarioId, fecha: f });
    if (!ctx) return null;
    const pendientes = await Partido.countDocuments({ partidaId, competicionId: ctx.club.liga, tipo: 'LIGA', jugado: false });
    if (!((pendientes === 0 && ctx.pj > 0) || (mes === 5 && f.getDate() >= 20))) return null;

    const claim = await Partida.findOneAndUpdate({ _id: partidaId, 'carrera.temporadaEvaluada': { $ne: anio } }, { $set: { 'carrera.temporadaEvaluada': anio } }, { new: true }).lean();
    if (!claim) return null;

    try {
        const empleado = await Empleado.findById(partida.entrenadorId).lean();
        const r = calcularConfianza({ ...ctx, pj: Math.max(ctx.pj, 12), previa: null });   // al cerrar se juzga el objetivo completo, sin suavizar
        const dec = decidirDespidoFinal({
            N: ctx.N, posFinal: ctx.posAct, posEsp: ctx.posEsp, paciencia: ctx.paciencia, confianzaFinal: r.confianza,
            zonaDesc: ctx.zonaDesc, diasEnCargo: diasEnCargoDe(partida, f)
        });

        // la reputación personal del entrenador sigue al resultado, se le despida o no
        const delta = deltaReputacionTemporada({ N: ctx.N, posFinal: ctx.posAct, posEsp: ctx.posEsp });
        await Empleado.updateOne({ _id: empleado._id }, { $set: { reputacion: clamp((empleado.reputacion ?? 50) + delta, 0, 100) } });
        if (ctx.posAct === 1 && ctx.N >= 8) await Partida.updateOne({ _id: partidaId }, { $set: { 'carrera.ultimoTituloFecha': f } });

        if (dec.despedir) {
            await Partida.updateOne({ _id: partidaId }, { $set: { confianzaDirectiva: r.confianza, 'carrera.desglose': { ...r.desglose, objetivo: r.objetivo, pj: ctx.pj, actualizado: f } } });
            await despedirUsuario({ models, partidaId, fecha: f, tipo: 'final', motivo: dec.motivo });
            return { despido: true, tipo: 'final' };
        }

        // se queda: confianza parcialmente reiniciada para la nueva temporada + renovación si el contrato vence pronto
        const nueva = clamp(0.5 * r.confianza + 0.5 * CFG.CONFIANZA_INICIAL, 0, 100);
        await Partida.updateOne({ _id: partidaId }, { $set: { confianzaDirectiva: nueva, 'carrera.desglose': { ...r.desglose, objetivo: r.objetivo, pj: ctx.pj, actualizado: f } } });
        if (empleado.finContrato && +new Date(empleado.finContrato) - +f <= 60 * DIA) {
            const anios = r.confianza >= 50 ? 2 : 1;
            const base = +new Date(empleado.finContrato) > +f ? new Date(empleado.finContrato) : f;
            await Empleado.updateOne({ _id: empleado._id }, { $set: { finContrato: addDias(base, 365 * anios) } });
            await Partida.updateOne({ _id: partidaId }, { $push: { 'carrera.historial': { fecha: f, tipo: 'renovacion', club: ctx.club._id, clubNombre: ctx.club.nombre, detalle: `Renovación por ${anios} ${anios === 1 ? 'año' : 'años'} tras acabar ${ctx.posAct}º.` } } });
            await noticiar(partidaId, f, `${ctx.club.nombre} renueva tu contrato`, `Tras acabar ${ctx.posAct}º, la directiva te renueva por ${anios} ${anios === 1 ? 'año' : 'años'}.`, { esDelUsuario: true });
        }
        return { despido: false };
    } catch (err) {
        await Partida.updateOne({ _id: partidaId }, { $set: { 'carrera.temporadaEvaluada': null } });   // que se reintente mañana
        throw err;
    }
}

// =====================================================================================
//  OFERTAS ENTRANTES
// =====================================================================================
async function limpiarOfertas({ models, partidaId, fecha }) {
    await models.Partida.updateOne(
        { _id: partidaId, 'carrera.ofertas': { $elemMatch: { estado: 'pendiente', fechaLimite: { $lte: new Date(fecha) } } } },
        { $set: { 'carrera.ofertas.$[o].estado': 'caducada', 'carrera.ofertas.$[o].fechaResolucion': new Date(fecha) } },
        { arrayFilters: [{ 'o.estado': 'pendiente', 'o.fechaLimite': { $lte: new Date(fecha) } }] }
    );
}

function elegirPonderado(lista, peso) {
    let r = rnd() * lista.reduce((s, x) => s + peso(x), 0);
    for (const x of lista) { r -= peso(x); if (r <= 0) return x; }
    return lista[lista.length - 1];
}

/** Club con entrenador IA que va claramente por debajo de lo esperado (candidato a destituir para ficharte). */
async function buscarClubEnCrisis({ models, partidaId, clubUsuarioId, clubUsuario, empleado, carrera, fecha }) {
    const { Club, Partido } = models;
    const repE = empleado.reputacion ?? 50;
    const { ocupados } = await vacantesJugables({ models, partidaId, excluir: [clubUsuarioId] });
    const enBanda = ocupados.filter(o => {
        const r = o.club.reputacion || 0;
        return r >= repE - 15 && r <= repE + 14 && r >= (clubUsuario.reputacion || 0) - 8
            && evaluarCandidatura({ empleado, carrera, club: o.club, ruido: false }).aceptada;
    });
    const porLiga = new Map();
    for (const o of enBanda) { const k = idStr(o.club.liga); if (!porLiga.has(k)) porLiga.set(k, []); porLiga.get(k).push(o); }
    const crisis = [];
    for (const [ligaId, lista] of porLiga) {
        const clubesLiga = await Club.find({ partidaId, liga: ligaId }).select('nombre reputacion expectativas rangoLiga').lean();
        const N = clubesLiga.length;
        if (N < 8) continue;
        const { tabla, pos } = await tablaLiga(Partido, partidaId, ligaId);
        for (const o of lista) {
            const fila = tabla.get(idStr(o.club));
            if (!fila || fila.pj < CFG.JORNADA_MIN_DESPIDO) continue;
            const posEsp = iaStaff.posicionEsperada(o.club, clubesLiga), posAct = pos.get(idStr(o.club)) || N;
            const d = (posAct - posEsp) / (N - 1);
            if (d >= 0.15) crisis.push({ ...o, d, posAct, posEsp });
        }
    }
    return crisis.sort((a, b) => b.d - a.d)[0] || null;
}

async function crearOferta({ models, partidaId, fecha, club, contrato, tipo, motivo }) {
    const f = new Date(fecha), limite = addDias(f, CFG.OFERTA_VALIDEZ_DIAS);
    await models.Partida.updateOne({ _id: partidaId }, {
        $push: { 'carrera.ofertas': {
            club: club._id, clubNombre: club.nombre, tipo, salario: contrato.salario, anios: contrato.anios,
            presupuestoTraspasos: club.presupuestoTraspasos || 0, presupuestoSalarios: club.presupuestoSalarios || 0,
            motivo, estado: 'pendiente', fechaCreacion: f, fechaLimite: limite
        } }
    });
    if (tipo === 'oferta') await reservarVacante(partidaId, club._id, +limite, f);
    await noticiar(partidaId, f, `${club.nombre} te ofrece el banquillo`,
        `${motivo} Contrato de ${contrato.anios} ${contrato.anios === 1 ? 'año' : 'años'} por ${fmtEur(contrato.salario)} anuales. Tienes ${CFG.OFERTA_VALIDEZ_DIAS} días para responder.`,
        { tipo: 'oferta', esDelUsuario: true });
}

/** Semanal: si el usuario hace una buena temporada, un club con el banquillo libre le manda una oferta formal (como mucho una por semana). */
async function generarOfertasEntrantes({ models, partidaId, fecha, clubUsuarioId }) {
    const { Partida } = models;
    const claim = await Partida.findOneAndUpdate({
        _id: partidaId, 'carrera.despidoPendiente.activo': { $ne: true },
        $or: [{ 'carrera.ultimaGeneracionOfertas': null }, { 'carrera.ultimaGeneracionOfertas': { $lte: addDias(fecha, -CFG.OFERTAS_DIAS) } }]
    }, { $set: { 'carrera.ultimaGeneracionOfertas': new Date(fecha) } }, { new: true }).lean();
    if (!claim) return 0;
    const carrera = claim.carrera || {};
    if ((carrera.ofertas || []).filter(o => o.estado === 'pendiente').length >= CFG.MAX_OFERTAS_PENDIENTES) return 0;
    if (carrera.ultimoCambioClub && (+new Date(fecha) - +new Date(carrera.ultimoCambioClub)) < CFG.COOLDOWN_CAMBIO_DIAS * DIA) return 0;

    const ctx = await contextoClub({ models, partidaId, clubId: clubUsuarioId, fecha });
    if (!ctx) return 0;
    const empleado = await models.Empleado.findById(claim.entrenadorId).lean();

    // títulos nuevos desde la última comprobación
    let ultimoTitulo = carrera.ultimoTituloFecha;
    if (Number.isFinite(carrera.titulosTotales) && ctx.titulos > carrera.titulosTotales) {
        ultimoTitulo = new Date(fecha);
        await Partida.updateOne({ _id: partidaId }, { $set: { 'carrera.ultimoTituloFecha': ultimoTitulo } });
    }
    if (carrera.titulosTotales !== ctx.titulos) await Partida.updateOne({ _id: partidaId }, { $set: { 'carrera.titulosTotales': ctx.titulos } });

    const rendimiento = (ctx.posEsp - ctx.posAct) / (ctx.N - 1);               // >0 = por encima de lo esperado
    const tituloReciente = !!ultimoTitulo && (+new Date(fecha) - +new Date(ultimoTitulo)) < CFG.TITULO_RECIENTE_DIAS * DIA;
    const buenMomento = (ctx.pj >= 8 && rendimiento >= 0.08) || tituloReciente;
    if (!buenMomento) return 0;
    const repE = empleado.reputacion ?? 50;
    const prob = clamp(0.25 + rendimiento * 2 + (tituloReciente ? 0.25 : 0) + (repE - 50) / 200, 0.1, 0.8);
    if (rnd() >= prob) return 0;

    // descartamos clubes que ya te hicieron una oferta (o que dijeron "no") hace poco
    const recientes = new Set((carrera.ofertas || []).filter(o => (+new Date(fecha) - +new Date(o.fechaCreacion)) < CFG.COOLDOWN_RECHAZO_DIAS * DIA).map(o => idStr(o.club)));
    const { vacantes } = await vacantesJugables({ models, partidaId, excluir: [clubUsuarioId] });
    const estado = await StaffIAEstado.findOne({ partidaId }).lean();
    const candidatos = vacantes.filter(c => {
        const r = c.reputacion || 0;
        if (recientes.has(idStr(c))) return false;
        if (r < repE - 15 || r > repE + 14 || r < (ctx.club.reputacion || 0) - 8) return false;     // reputación acorde o ligeramente superior
        const vac = estado && estado.vacantes && estado.vacantes[idStr(c)];
        const dias = vac && vac.desde ? (+new Date(fecha) - vac.desde) / DIA : 0;
        return evaluarCandidatura({ empleado, carrera, club: c, diasVacante: dias, ruido: false }).aceptada;
    });

    while (candidatos.length) {
        const club = elegirPonderado(candidatos, c => 1 + (c.reputacion || 0));
        candidatos.splice(candidatos.indexOf(club), 1);
        const contrato = calcularContrato({ club, empleado, modo: 'oferta' });
        if (!contrato) continue;
        const motivo = tituloReciente ? 'Tu último título no ha pasado desapercibido.' : `Han seguido de cerca tu trabajo: tu equipo es ${ctx.posAct}º y se esperaba el ${ctx.posEsp}º.`;
        await crearOferta({ models, partidaId, fecha, club, contrato, tipo: 'oferta', motivo });
        return 1;
    }

    // Sin banquillos libres adecuados: a veces un club en crisis destituye a su técnico para ficharte
    if (rnd() < CFG.PROB_VACANTE_EN_CRISIS) {
        const k = await buscarClubEnCrisis({ models, partidaId, clubUsuarioId, clubUsuario: ctx.club, empleado, carrera, fecha });
        if (k && !recientes.has(idStr(k.club))) {
            const contrato = calcularContrato({ club: k.club, empleado, modo: 'oferta' });
            if (contrato) {
                await destituirEntrenadorIA({ models, partidaId, fecha, club: k.club, coach: k.coach, motivo: `El equipo es ${k.posAct}º y se esperaba el ${k.posEsp}º puesto.` });
                await crearOferta({ models, partidaId, fecha, club: k.club, contrato, tipo: 'crisis', motivo: `${k.club.nombre} está en crisis, ha destituido a su técnico y te quiere a ti.` });
                return 1;
            }
        }
    }
    return 0;
}

// =====================================================================================
//  ACCIONES DEL USUARIO (rutas)
// =====================================================================================
const enfriamientoCambio = (carrera, fecha) => {
    const t = carrera && carrera.ultimoCambioClub;
    if (!t) return 0;
    return Math.max(0, Math.ceil(CFG.COOLDOWN_CAMBIO_DIAS - (+new Date(fecha) - +new Date(t)) / DIA));
};

async function aceptarOferta({ models, partidaId, ofertaId, fecha }) {
    const { partida } = await cargarUsuario(models, partidaId);
    if (!partida) return { ok: false, error: 'Partida no encontrada.' };
    if (partida.carrera && partida.carrera.despidoPendiente && partida.carrera.despidoPendiente.activo) return { ok: false, error: 'Primero debes elegir destino tras tu despido.' };
    const oferta = ((partida.carrera && partida.carrera.ofertas) || []).find(o => idStr(o._id) === String(ofertaId));
    if (!oferta || oferta.estado !== 'pendiente') return { ok: false, error: 'Esa oferta ya no está disponible.' };
    if (+new Date(oferta.fechaLimite) <= +new Date(fecha)) return { ok: false, error: 'La oferta ha caducado.' };

    if (!(await clubSinPrincipal(models, partidaId, oferta.club))) {
        await models.Partida.updateOne({ _id: partidaId, 'carrera.ofertas._id': oferta._id }, { $set: { 'carrera.ofertas.$.estado': 'cubierta', 'carrera.ofertas.$.fechaResolucion': new Date(fecha) } });
        return { ok: false, error: `${oferta.clubNombre} ya ha contratado a otro entrenador.` };
    }
    await models.Partida.updateOne({ _id: partidaId, 'carrera.ofertas._id': oferta._id }, { $set: { 'carrera.ofertas.$.estado': 'aceptada', 'carrera.ofertas.$.fechaResolucion': new Date(fecha) } });
    const r = await transferirUsuario({
        models, partidaId, clubNuevoId: oferta.club, salario: oferta.salario, anios: oferta.anios, fecha,
        tipoHistorial: 'oferta', detalle: `Aceptas la oferta de ${oferta.clubNombre}: ${oferta.anios} ${oferta.anios === 1 ? 'año' : 'años'} por ${fmtEur(oferta.salario)}.`,
        confianza: CFG.CONFIANZA_TRAS_FICHAR, ofertaIdAceptada: oferta._id
    });
    return { ok: true, cambioClub: true, clubNuevoId: r.clubNuevoId, mensaje: `Ya eres el entrenador del ${r.clubNuevoNombre}.` };
}

async function rechazarOferta({ models, partidaId, ofertaId, fecha }) {
    const r = await models.Partida.updateOne(
        { _id: partidaId, carrera: { $exists: true }, 'carrera.ofertas': { $elemMatch: { _id: ofertaId, estado: 'pendiente' } } },
        { $set: { 'carrera.ofertas.$.estado': 'rechazada', 'carrera.ofertas.$.fechaResolucion': new Date(fecha) } }
    );
    return r.modifiedCount ? { ok: true, mensaje: 'Oferta rechazada.' } : { ok: false, error: 'Esa oferta ya no está disponible.' };
}

async function postularVacante({ models, partidaId, clubId, fecha }) {
    const { Partida, Club } = models;
    const { partida, empleado } = await cargarUsuario(models, partidaId);
    if (!partida) return { ok: false, error: 'Partida no encontrada.' };
    const carrera = partida.carrera || {};
    if (carrera.despidoPendiente && carrera.despidoPendiente.activo) return { ok: false, error: 'Primero debes elegir destino tras tu despido.' };
    const espera = enfriamientoCambio(carrera, fecha);
    if (espera > 0) return { ok: false, error: `Acabas de llegar a tu club: podrás postularte de nuevo en ${espera} días.` };
    if (idStr(clubId) === idStr(partida.clubSeleccionado)) return { ok: false, error: 'Ya entrenas a ese club.' };

    const club = await Club.findOne({ _id: clubId, partidaId, ligaId: { $in: IDS_JUGABLES }, liga: { $ne: null }, esFilial: { $ne: true }, esCanteraVirtual: { $ne: true } }).select(CAMPOS_CLUB).lean();
    if (!club) return { ok: false, error: 'Ese club no está disponible.' };
    if (!(await clubSinPrincipal(models, partidaId, club._id))) return { ok: false, error: `${club.nombre} ya tiene entrenador.` };

    const rechazo = (carrera.candidaturas || []).find(c => idStr(c.club) === idStr(club._id) && !c.aceptada && (+new Date(fecha) - +new Date(c.fecha)) < CFG.COOLDOWN_RECHAZO_DIAS * DIA);
    if (rechazo) return { ok: false, error: `${club.nombre} ya te rechazó hace poco. Inténtalo de nuevo más adelante.` };

    const estado = await StaffIAEstado.findOne({ partidaId }).lean();
    const vac = estado && estado.vacantes && estado.vacantes[idStr(club._id)];
    const diasVacante = vac && vac.desde ? Math.max(0, (+new Date(fecha) - vac.desde) / DIA) : 0;
    const ev = evaluarCandidatura({ empleado, carrera, club, diasVacante });
    await Partida.updateOne({ _id: partidaId }, { $push: { 'carrera.candidaturas': { club: club._id, clubNombre: club.nombre, fecha: new Date(fecha), aceptada: ev.aceptada, puntuacion: ev.puntuacion } } });

    if (!ev.aceptada) return { ok: true, aceptada: false, mensaje: `${club.nombre} ha rechazado tu candidatura.`, razones: ev.razones };

    const contrato = calcularContrato({ club, empleado, modo: 'candidatura' });
    const r = await transferirUsuario({
        models, partidaId, clubNuevoId: club._id, salario: contrato.salario, anios: contrato.anios, fecha,
        tipoHistorial: 'candidatura', detalle: `Ganas la candidatura de ${club.nombre}: ${contrato.anios} ${contrato.anios === 1 ? 'año' : 'años'} por ${fmtEur(contrato.salario)}.`,
        confianza: CFG.CONFIANZA_TRAS_FICHAR
    });
    return { ok: true, aceptada: true, cambioClub: true, clubNuevoId: r.clubNuevoId, mensaje: `${r.clubNuevoNombre} te contrata como entrenador.`, razones: ev.razones };
}

async function elegirDestinoRescate({ models, partidaId, clubId, fecha }) {
    const { partida, empleado } = await cargarUsuario(models, partidaId);
    const dp = partida && partida.carrera && partida.carrera.despidoPendiente;
    if (!dp || !dp.activo) return { ok: false, error: 'No tienes ningún despido pendiente.' };
    const op = (dp.opciones || []).find(o => idStr(o.club) === String(clubId));
    if (!op) return { ok: false, error: 'Ese club no está entre tus opciones.' };

    if (!(await clubSinPrincipal(models, partidaId, op.club))) {
        const opciones = await generarOpcionesRescate({ models, partidaId, fecha, clubAnteriorId: dp.clubAnterior, empleado });
        await models.Partida.updateOne({ _id: partidaId }, { $set: { 'carrera.despidoPendiente.opciones': opciones } });
        return { ok: false, error: `${op.clubNombre} ya no está libre. Hemos actualizado tus opciones.` };
    }
    const r = await transferirUsuario({
        models, partidaId, clubNuevoId: op.club, salario: op.salario, anios: op.anios, fecha,
        tipoHistorial: 'rescate', detalle: `Tras tu salida de ${dp.clubAnteriorNombre}, fichas por ${op.clubNombre} (${op.anios} ${op.anios === 1 ? 'año' : 'años'}, ${fmtEur(op.salario)}).`,
        confianza: CFG.CONFIANZA_TRAS_RESCATE
    });
    return { ok: true, cambioClub: true, clubNuevoId: r.clubNuevoId, mensaje: `Nuevo reto: ${r.clubNuevoNombre}.` };
}

// =====================================================================================
//  DATOS PARA LA VISTA
// =====================================================================================
async function listarVacantes({ models, partidaId, fecha, clubUsuarioId, empleado, carrera }) {
    const { vacantes } = await vacantesJugables({ models, partidaId, excluir: [clubUsuarioId] });
    const estado = await StaffIAEstado.findOne({ partidaId }).lean();
    const segundos = await models.Empleado.find({ partidaId, tipo: 'segundoEntrenador', clubActual: { $in: vacantes.map(c => c._id) } }).select('nombre clubActual').lean();
    const segPor = new Map(segundos.map(s => [idStr(s.clubActual), s]));
    return vacantes.map(c => {
        const vac = estado && estado.vacantes && estado.vacantes[idStr(c)];
        const dias = vac && vac.desde ? Math.max(0, Math.floor((+new Date(fecha) - vac.desde) / DIA)) : 0;
        const ev = evaluarCandidatura({ empleado, carrera, club: c, diasVacante: dias, ruido: false });
        const rechazo = ((carrera && carrera.candidaturas) || []).find(x => idStr(x.club) === idStr(c) && !x.aceptada && (+new Date(fecha) - +new Date(x.fecha)) < CFG.COOLDOWN_RECHAZO_DIAS * DIA);
        const k = calcularContrato({ club: c, empleado, modo: 'candidatura' });
        return {
            id: idStr(c), nombre: c.nombre, escudo: c.escudo || null, ligaId: c.ligaId, ligaNombre: nombreLiga(c.ligaId), division: c.division || 1,
            reputacion: c.reputacion || 0, presupuestoTraspasos: c.presupuestoTraspasos || 0, presupuestoSalarios: c.presupuestoSalarios || 0,
            interino: (segPor.get(idStr(c)) || {}).nombre || null, diasVacante: dias,
            probabilidad: ev.probabilidad, razones: ev.razones, salarioEstimado: k.salario, aniosEstimados: k.anios,
            bloqueadoHasta: rechazo ? addDias(rechazo.fecha, CFG.COOLDOWN_RECHAZO_DIAS) : null
        };
    }).sort((a, b) => b.reputacion - a.reputacion);
}

async function obtenerPanel({ models, partidaId, fecha }) {
    const { partida, empleado } = await cargarUsuario(models, partidaId);
    if (!partida) return null;
    const carrera = partida.carrera || {};
    const club = await models.Club.findById(partida.clubSeleccionado).select(CAMPOS_CLUB).lean();
    const valor = partida.confianzaDirectiva ?? CFG.CONFIANZA_INICIAL;
    const pendiente = !!(carrera.despidoPendiente && carrera.despidoPendiente.activo);
    const ofertas = (carrera.ofertas || []).slice().sort((a, b) => +new Date(b.fechaCreacion) - +new Date(a.fechaCreacion));
    return {
        fecha, club, empleado,
        confianza: {
            valor, desglose: carrera.desglose || null, nivel: nivelConfianza(valor),
            umbral: Math.round(umbralDespido((club && club.expectativas && club.expectativas.paciencia) ?? 50) * 10) / 10
        },
        ofertasPendientes: ofertas.filter(o => o.estado === 'pendiente'),
        ofertasPasadas: ofertas.filter(o => o.estado !== 'pendiente').slice(0, 8),
        vacantes: pendiente ? [] : await listarVacantes({ models, partidaId, fecha, clubUsuarioId: club._id, empleado, carrera }),
        despidoPendiente: pendiente ? carrera.despidoPendiente : null,
        esperaCambio: enfriamientoCambio(carrera, fecha),
        historial: (carrera.historial || []).slice().reverse().slice(0, 10)
    };
}

async function hayDespidoPendiente(Partida, partidaId) {
    const p = await Partida.findById(partidaId).select('carrera.despidoPendiente.activo').lean();
    return !!(p && p.carrera && p.carrera.despidoPendiente && p.carrera.despidoPendiente.activo);
}

// =====================================================================================
//  PUNTO DE ENTRADA DIARIO
// =====================================================================================
/**
 * Llamar una vez por día simulado, DESPUÉS de procesarStaffIA y de gestionarSalidas.
 * Devuelve { despido, tipo, nuevasOfertas }: si despido === true el llamador debe parar y redirigir a /empleo/rescate.
 */
async function procesarCarreraDia({ models, partidaId, fecha, clubUsuarioId, deps = {} }) {
    const out = { despido: false, tipo: null, nuevasOfertas: 0 };
    try {
        if (await hayDespidoPendiente(models.Partida, partidaId)) return { ...out, despido: true };
        await limpiarOfertas({ models, partidaId, fecha });

        const fin = await evaluarFinTemporada({ models, partidaId, fecha, clubUsuarioId, deps });
        if (fin && fin.despido) return { ...out, despido: true, tipo: fin.tipo };

        const rev = await revisarConfianza({ models, partidaId, fecha, clubUsuarioId });
        if (rev && rev.despido) return { ...out, despido: true, tipo: rev.tipo };

        out.nuevasOfertas = await generarOfertasEntrantes({ models, partidaId, fecha, clubUsuarioId });
    } catch (err) {
        console.error('procesarCarreraDia:', err);     // un fallo de la carrera nunca debe romper el avance del día
    }
    return out;
}

module.exports = {
    CFG,
    procesarCarreraDia, obtenerPanel, hayDespidoPendiente,
    aceptarOferta, rechazarOferta, postularVacante, elegirDestinoRescate,
    // puras (tests)
    calcularConfianza, umbralDespido, decidirDespidoMitad, decidirDespidoFinal, deltaReputacionTemporada,
    evaluarCandidatura, calcularContrato, penalizacionCopa, penalizacionEconomia, licenciaMinimaUsuario, nivelConfianza
};
