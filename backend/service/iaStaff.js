// backend/service/iaStaff.js
// Fase 4: el staff de los clubes controlados por la IA cobra vida.
//   1) resolverTacticaIA      -> identidad táctica del entrenador (principal o, en su defecto, segundo) para el simulador.
//   2) procesarStaffIA        -> baile de banquillos (despidos, interinos, fichajes) + fuga de cerebros del staff del usuario.
//
// Se engancha UNA vez por día de juego (como tus otros procesadores) y se autoregula con cadencias propias:
//   · diario  : resolver ofertas vencidas por el staff del usuario
//   · semanal : cubrir vacantes de entrenador + staff de los FILIALES (la IA de la matriz contrata/renueva/despide) + posible oferta por el staff del usuario
//   · mensual : revisión de rendimiento y destituciones (solo clubes con >= 8 jornadas jugadas)
// Las cadencias se reclaman con findOneAndUpdate atómico, así que avanzar varios días seguidos o repetir una fecha es seguro.

'use strict';

const { StaffIAEstado, NotificacionStaff, OfertaStaff } = require('../models/staffIA');
const ROLES = require('../config/roles');
const B = require('../config/balance');
const { repEfectivaFilial, indemnizacion } = require('./staffFilial');

const DIA = 86400000;
const JORNADAS_MIN = 8;
const ESTILOS_VALIDOS = ['TIKI-TAKA', 'CONTRAATAQUE', 'AUTOBÚS', 'BALÓN LARGO', 'PRESIÓN ALTA', 'JUEGO POR BANDAS', 'PONER CENTROS', 'ESTÁNDAR'];
const MENTALIDADES_VALIDAS = ['MUY_DEFENSIVA', 'DEFENSIVA', 'EQUILIBRADA', 'OFENSIVA', 'ULTRA_OFENSIVA'];
const ORDEN_LICENCIA = { sinLicencia: 0, C: 1, B: 2, A: 3, Pro: 4 };

const rnd = () => Math.random();
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const num = v => (Number.isFinite(v) ? v : null);
const idStr = x => String(x && x._id ? x._id : x);
const licRank = l => ORDEN_LICENCIA[l] ?? 0;
const addDias = (f, d) => new Date(+f + d * DIA);

// =====================================================================================
//  PURAS (testeables sin base de datos)
// =====================================================================================

/** Calidad 0-100 del empleado: usa `ficha.calidad` (modelo nuevo) y, si no existe, deriva de los niveles legacy. */
function calidadEmpleado(e) {
    const f = num(e && e.ficha && e.ficha.calidad);
    if (f !== null) return clamp(f, 0, 100);
    const a = (e && e.atributos) || {};
    const claves = ['nivelFisico', 'nivelTecnico', 'nivelTactico', 'nivelPortero', 'nivelPsicologico', 'nivelMedico', 'nivelRecuperacion',
        'nivelPrevencionLesiones', 'nivelDeteccion', 'nivelCantera', 'motivacion', 'desarrolloJovenes', 'experiencia'];
    const vals = claves.map(k => a[k]).filter(v => Number.isFinite(v) && v > 0);
    if (vals.length) return vals.reduce((s, v) => s + v, 0) / vals.length;
    return num(e && e.reputacion) ?? 50;
}

/**
 * Identidad táctica de un entrenador. Prioridad: ficha (modelo nuevo) -> atributos legacy.
 * ADAPTA los nombres de `ficha.*` a los de tu config/roles.js si difieren (estiloPreferido / mentalidad / filosofia).
 * Devuelve null en campos que el entrenador no define (para que el llamador caiga a la táctica del club).
 */
function leerIdentidadTactica(e) {
    if (!e) return { estiloJuego: null, mentalidad: null, adaptabilidad: 50 };
    const f = e.ficha || {}, a = e.atributos || {};
    let estilo = [f.estiloPreferido, f.estiloJuego, a.estiloJuego].find(s => ESTILOS_VALIDOS.includes(s)) || null;
    if (estilo === 'ESTÁNDAR' && !ESTILOS_VALIDOS.includes(f.estiloPreferido)) estilo = null; // el valor legacy por defecto no es una identidad
    let ment = [f.mentalidad, a.mentalidad].find(m => MENTALIDADES_VALIDAS.includes(m)) || null;
    if (ment === 'EQUILIBRADA' && !MENTALIDADES_VALIDAS.includes(f.mentalidad)) ment = null;
    if (!ment && typeof f.filosofia === 'string') {
        const s = f.filosofia.toLowerCase();
        ment = /ultra/.test(s) ? 'ULTRA_OFENSIVA' : /ofens|ataque|ataca/.test(s) ? 'OFENSIVA' : /defens|cerrojo|sólid|solid/.test(s) ? 'DEFENSIVA' : null;
    }
    const adap = num(e.personalidad && e.personalidad.adaptabilidad) ?? 50;
    return { estiloJuego: estilo, mentalidad: ment, adaptabilidad: adap };
}

/** Licencia mínima que exige la liga según la división del club. */
function licenciaRequerida(club) {
    const d = (club && club.division) || 1;
    return d <= 1 ? 'Pro' : d === 2 ? 'A' : d === 3 ? 'B' : 'C';
}

/** Posición esperada: dato curado del club o ranking por reputación dentro de su liga. */
function posicionEsperada(club, clubesLiga) {
    const p = club.expectativas && num(club.expectativas.posicionEsperada);
    if (p) return clamp(Math.round(p), 1, clubesLiga.length);
    const orden = [...clubesLiga].sort((a, b) => (b.reputacion || 0) - (a.reputacion || 0) || (a.rangoLiga || 99) - (b.rangoLiga || 99));
    return orden.findIndex(c => idStr(c) === idStr(club)) + 1;
}

/** Probabilidad de destitución en esta revisión mensual. deficit en [0,1] = puestos por debajo de lo esperado / (N-1). */
function probabilidadDespido({ N, posAct, posEsp, paciencia }) {
    if (N < 4) return { deficit: 0, umbral: 1, prob: 0 };
    const deficit = clamp((posAct - posEsp) / (N - 1), 0, 1);
    let umbral = 0.30 + 0.25 * (clamp(paciencia ?? 50, 0, 100) / 100);
    if (posAct > N - 3 && posEsp <= N - 6) umbral -= 0.08;                   // pánico por el descenso
    const prob = deficit > umbral ? clamp(0.2 + 0.6 * ((deficit - umbral) / 0.25), 0, 0.85) : 0;
    return { deficit, umbral, prob };
}

/** Puntuación de un candidato para un club (o -Infinity si no es aceptable). */
function puntuarCandidato(cand, club, opts = {}) {
    const rep = club.reputacion || 50, repC = num(cand.reputacion) ?? 50;
    if (licRank(cand.licencia) < licRank(opts.licenciaMin || 'C')) return -Infinity;
    if (repC > rep + 12) return -Infinity;                  // un técnico de élite no baja a un club modesto
    if (repC < rep - 28) return -Infinity;                  // y un club grande no ficha a un desconocido
    const presupuesto = club.presupuestoSalarios || 0;
    if (presupuesto > 0 && (cand.salario || 0) > presupuesto * 0.25) return -Infinity;
    return calidadEmpleado(cand) * 0.5 + repC * 0.3 - Math.abs(repC - (rep - 4)) * 0.4 + rnd() * 6;
}

/** Probabilidad semanal de que algún club grande intente llevarse a este empleado del usuario. */
function probabilidadFuga(e, fecha) {
    const lealtad = num(e.personalidad && e.personalidad.lealtad) ?? 50;
    const ambicion = num(e.personalidad && e.personalidad.ambicion) ?? 50;
    const calidad = calidadEmpleado(e), rep = num(e.reputacion) ?? 0;
    if (!(Math.max(calidad, rep) > 80)) return 0;
    if (!e.finContrato || (+new Date(e.finContrato) - +fecha) >= 365 * DIA) return 0;
    if (lealtad >= 75) return 0;
    const meses = Math.max(0, (+new Date(e.finContrato) - +fecha) / (30 * DIA));
    return clamp(0.08 * (1 + (75 - lealtad) / 75) * (0.6 + ambicion / 100) * (1.4 - meses / 14), 0, 0.5);
}

/** Salario mínimo con el que el empleado acepta renovar (los leales aceptan algo menos; los ambiciosos piden más). */
function salarioMinimoRenovacion(e, oferta) {
    const lealtad = num(e.personalidad && e.personalidad.lealtad) ?? 50;
    const ambicion = num(e.personalidad && e.personalidad.ambicion) ?? 50;
    return Math.round(oferta.salarioOfertado * (1 - 0.20 * lealtad / 100) * (ambicion > 80 ? 1.05 : 1));
}

// =====================================================================================
//  TÁCTICA PARA EL SIMULADOR
// =====================================================================================
async function obtenerTecnico(Empleado, clubId) {
    const staff = await Empleado.find({ clubActual: clubId, tipo: { $in: ['entrenadorPrincipal', 'segundoEntrenador'] } }).lean();
    const principal = staff.find(s => s.tipo === 'entrenadorPrincipal');
    if (principal) return { tecnico: principal, interino: false };
    const segundo = staff.find(s => s.tipo === 'segundoEntrenador');
    return segundo ? { tecnico: segundo, interino: true } : { tecnico: null, interino: false };
}

/**
 * Táctica con la que juega un club de la IA. Mezcla la identidad del técnico con la del club:
 *   · el técnico manda (estilo y mentalidad); si no define alguno, se usa el del club
 *   · tacticaFija: un técnico poco adaptable (adaptabilidad < 70) mantiene su plan; los adaptables dejan que el motor
 *     lea al rival antes del partido (sugerirTacticaIA) y ajusten durante el mismo
 *   · un interino (segundo entrenador) es más conservador y siempre adaptable
 */
async function resolverTacticaIA({ Empleado, club }) {
    const base = { estiloJuego: club.tactica?.estiloJuego || 'ESTÁNDAR', mentalidad: club.tactica?.mentalidad || 'EQUILIBRADA' };
    const { tecnico, interino } = await obtenerTecnico(Empleado, club._id);
    if (!tecnico) return { ...base, tacticaFija: false, tecnicoId: null, interino: false };
    const id = leerIdentidadTactica(tecnico);
    let mentalidad = id.mentalidad || base.mentalidad;
    if (interino && mentalidad === 'ULTRA_OFENSIVA') mentalidad = 'OFENSIVA';
    return {
        estiloJuego: id.estiloJuego || base.estiloJuego,
        mentalidad,
        tacticaFija: !interino && id.adaptabilidad < 70 && !!(id.estiloJuego || id.mentalidad),
        tecnicoId: tecnico._id, interino
    };
}

// =====================================================================================
//  UTILIDADES DE BD
// =====================================================================================
async function noticiar(partidaId, fecha, titulo, texto, extra = {}) {
    await NotificacionStaff.create({ partidaId, fecha, titulo, texto, tipo: extra.tipo || 'noticia', esDelUsuario: !!extra.esDelUsuario, ofertaId: extra.ofertaId || null });
}

async function construirTabla(Partido, partidaId, competicionId) {
    const partidos = await Partido.find({ partidaId, competicionId, tipo: 'LIGA', jugado: true }).select('equipoLocal equipoVisitante golesLocal golesVisitante').lean();
    const t = new Map();
    const fila = id => { const k = idStr(id); if (!t.has(k)) t.set(k, { id: k, pj: 0, pts: 0, gf: 0, gc: 0 }); return t.get(k); };
    partidos.forEach(p => {
        const L = fila(p.equipoLocal), V = fila(p.equipoVisitante);
        L.pj++; V.pj++; L.gf += p.golesLocal; L.gc += p.golesVisitante; V.gf += p.golesVisitante; V.gc += p.golesLocal;
        if (p.golesLocal > p.golesVisitante) L.pts += 3; else if (p.golesLocal < p.golesVisitante) V.pts += 3; else { L.pts++; V.pts++; }
    });
    return t;
}

const clubIA = (c, clubUsuarioId) => idStr(c) !== idStr(clubUsuarioId) && !c.esFilial && !c.esCanteraVirtual;

async function movimientoReciente(estado, clubId, fecha, dias) {
    const t = estado.ultimoCambioPorClub && estado.ultimoCambioPorClub[idStr(clubId)];
    return t && (+fecha - t) < dias * DIA;
}
async function marcarCambio(partidaId, clubId, fecha) {
    await StaffIAEstado.updateOne({ partidaId }, { $set: { ['ultimoCambioPorClub.' + idStr(clubId)]: +fecha } });
}

// =====================================================================================
//  2) BAILE DE BANQUILLOS
// =====================================================================================
async function despedirEntrenador({ models, partidaId, fecha, club, coach, motivo }) {
    const { Empleado, Club } = models;
    await Empleado.updateOne({ _id: coach._id }, { $set: { clubActual: null, estado: 'libre', reputacion: clamp((coach.reputacion ?? 50) - 3, 0, 100) } });
    await Club.updateOne({ _id: club._id }, { $pull: { empleados: coach._id } });
    // Indemnización: la mitad del salario restante (se asume salario anual, como el resto de presupuestos)
    const mesesRest = Math.max(0, (+new Date(coach.finContrato) - +fecha) / (30 * DIA));
    const coste = Math.round((coach.salario || 0) * Math.min(1, mesesRest / 12) * B.STAFF_FILIAL.INDEMNIZACION_PCT);
    if (coste > 0) {
        const pagable = Math.min(club.presupuestoTraspasos || 0, coste);
        await Club.updateOne({ _id: club._id }, { $inc: { presupuestoTraspasos: -pagable, deuda: coste - pagable } });
    }
    await marcarCambio(partidaId, club._id, fecha);
    await StaffIAEstado.updateOne({ partidaId }, { $set: { ['vacantes.' + idStr(club._id)]: { desde: +fecha, intentos: 0 } } });
    await noticiar(partidaId, fecha, `${club.nombre} destituye a ${coach.nombre}`, `${motivo} El segundo entrenador dirigirá al equipo de forma interina.`);
}

async function revisarBanquillos({ models, partidaId, fecha, clubUsuarioId, estado }) {
    const { Empleado, Club, Competicion, Partido } = models;
    const ligas = await Competicion.find({ partidaId, tipo: 'liga' }).select('_id nombre').lean();
    let ceses = 0;
    for (const liga of ligas) {
        const clubes = await Club.find({ partidaId, liga: liga._id }).select('nombre reputacion expectativas rangoLiga division esFilial esCanteraVirtual presupuestoTraspasos deuda').lean();
        const N = clubes.length;
        if (N < 8) continue;
        const tabla = await construirTabla(Partido, partidaId, liga._id);
        const orden = [...tabla.values()].sort((a, b) => b.pts - a.pts || (b.gf - b.gc) - (a.gf - a.gc) || b.gf - a.gf);
        const pos = new Map(orden.map((f, i) => [f.id, i + 1]));
        const candidatos = [];
        for (const c of clubes) {
            if (!clubIA(c, clubUsuarioId)) continue;
            const f = tabla.get(idStr(c));
            if (!f || f.pj < JORNADAS_MIN) continue;
            if (await movimientoReciente(estado, c._id, fecha, 120)) continue;
            const r = probabilidadDespido({ N, posAct: pos.get(idStr(c)) || N, posEsp: posicionEsperada(c, clubes), paciencia: c.expectativas && c.expectativas.paciencia });
            if (r.prob > 0) candidatos.push({ c, r, pos: pos.get(idStr(c)), esp: posicionEsperada(c, clubes) });
        }
        // Como mucho una destitución por liga y mes: el baile es constante pero no un caos
        candidatos.sort((a, b) => b.r.prob - a.r.prob);
        for (const k of candidatos) {
            if (rnd() >= k.r.prob) continue;
            const coach = await Empleado.findOne({ clubActual: k.c._id, tipo: 'entrenadorPrincipal' }).lean();
            if (!coach) continue;
            await despedirEntrenador({ models, partidaId, fecha, club: k.c, coach, motivo: `El equipo es ${k.pos}º y se esperaba el ${k.esp}º puesto.` });
            ceses++;
            break;
        }
    }
    return ceses;
}

/** Cubre las vacantes de entrenador principal: libres primero; si no convence ninguno, intenta quitárselo a un club menor. */
async function cubrirVacantes({ models, partidaId, fecha, clubUsuarioId, estado }) {
    const { Empleado, Club, Competicion } = models;
    const ligas = await Competicion.find({ partidaId, tipo: 'liga' }).select('_id').lean();
    const clubes = (await Club.find({ partidaId, liga: { $in: ligas.map(l => l._id) } })
        .select('nombre reputacion division esFilial esCanteraVirtual presupuestoTraspasos presupuestoSalarios deuda').lean()).filter(c => clubIA(c, clubUsuarioId));
    const conPrincipal = new Set((await Empleado.find({ partidaId, tipo: 'entrenadorPrincipal', clubActual: { $in: clubes.map(c => c._id) } }).select('clubActual').lean()).map(e => idStr(e.clubActual)));
    const vacantes = clubes.filter(c => !conPrincipal.has(idStr(c))).sort((a, b) => (b.reputacion || 0) - (a.reputacion || 0)); // los grandes eligen primero
    if (!vacantes.length) return { fichajes: 0 };

    let libres = await Empleado.find({ partidaId, tipo: 'entrenadorPrincipal', estado: 'libre', clubActual: null }).lean();
    const repClub = new Map(clubes.map(c => [idStr(c), c.reputacion || 0]));
    let fichajes = 0;

    for (const club of vacantes) {
        const lic = licenciaRequerida(club);
        const vac = (estado.vacantes && estado.vacantes[idStr(club)]) || { desde: +fecha, intentos: 0 };
        const intentos = vac.intentos + 1;
        // Con 4+ intentos fallidos se relaja la licencia exigida un nivel (el club tira de lo que hay)
        const licMin = intentos >= 4 ? Object.keys(ORDEN_LICENCIA).find(k => ORDEN_LICENCIA[k] === Math.max(0, licRank(lic) - 1)) : lic;
        let elegido = null, puntuacion = -Infinity, cuota = null;

        for (const c of libres) { const s = puntuarCandidato(c, club, { licenciaMin: licMin }); if (s > puntuacion) { puntuacion = s; elegido = c; } }

        // Pesca: si no hay libre convincente, a veces se ficha al técnico de un club claramente menor pagando su cláusula
        if ((!elegido || puntuacion < 55) && rnd() < 0.6) {
            const menores = clubes.filter(c => (c.reputacion || 0) <= (club.reputacion || 0) - 12).map(c => c._id);
            const ocupados = menores.length ? await Empleado.find({ partidaId, tipo: 'entrenadorPrincipal', clubActual: { $in: menores }, finContrato: { $gt: fecha } }).lean() : [];
            for (const c of ocupados) {
                if (idStr(c.clubActual) === idStr(clubUsuarioId)) continue;
                if ((c.reputacion ?? 0) < (club.reputacion || 0) - 10) continue;
                const s = puntuarCandidato(c, club, { licenciaMin: licMin });
                const meses = Math.max(0, (+new Date(c.finContrato) - +fecha) / (30 * DIA));
                const clausula = Math.round((c.salario || 0) * (meses / 12) * 1.5);
                if (s > puntuacion && clausula <= (club.presupuestoTraspasos || 0)) { puntuacion = s; elegido = c; cuota = { clausula, origen: c.clubActual }; }
            }
        }

        if (!elegido || puntuacion === -Infinity) {
            // Sin candidato: el interino sigue; tras 4 intentos (~1 mes) el segundo entrenador es ascendido a principal
            if (intentos >= 4) {
                const segundo = await Empleado.findOne({ clubActual: club._id, tipo: 'segundoEntrenador' });
                if (segundo) {
                    await Empleado.updateOne({ _id: segundo._id }, { $set: { tipo: 'entrenadorPrincipal' } });
                    await StaffIAEstado.updateOne({ partidaId }, { $unset: { ['vacantes.' + idStr(club._id)]: '' } });
                    await noticiar(partidaId, fecha, `${club.nombre} confirma a ${segundo.nombre}`, 'El técnico interino es ascendido a entrenador principal.');
                    continue;
                }
            }
            await StaffIAEstado.updateOne({ partidaId }, { $set: { ['vacantes.' + idStr(club._id)]: { desde: vac.desde, intentos } } });
            continue;
        }

        const anios = 1 + Math.floor(rnd() * 3);
        const origen = cuota ? cuota.origen : null;
        await Empleado.updateOne({ _id: elegido._id }, { $set: { clubActual: club._id, estado: 'libre', finContrato: addDias(fecha, 365 * anios) } });
        await Club.updateOne({ _id: club._id }, { $addToSet: { empleados: elegido._id } });
        if (origen) {
            await Club.updateOne({ _id: origen }, { $pull: { empleados: elegido._id }, $inc: { presupuestoTraspasos: cuota.clausula } });
            await Club.updateOne({ _id: club._id }, { $inc: { presupuestoTraspasos: -cuota.clausula } });
            await StaffIAEstado.updateOne({ partidaId }, { $set: { ['vacantes.' + idStr(origen)]: { desde: +fecha, intentos: 0 }, ['ultimoCambioPorClub.' + idStr(origen)]: +fecha } });
        }
        libres = libres.filter(l => idStr(l) !== idStr(elegido));
        await StaffIAEstado.updateOne({ partidaId }, { $unset: { ['vacantes.' + idStr(club._id)]: '' } });
        await marcarCambio(partidaId, club._id, fecha);
        await noticiar(partidaId, fecha, `${club.nombre} ficha a ${elegido.nombre}`,
            cuota ? `Paga ${cuota.clausula.toLocaleString('es-ES')} € de cláusula por llevárselo de otro club.` : 'Llega como entrenador libre.');
        fichajes++;
    }
    return { fichajes };
}

// =====================================================================================
//  2b) STAFF DE LOS FILIALES (lo gestiona la IA del club matriz)
// =====================================================================================
/**
 * Mantiene el cuerpo técnico de los filiales con los mismos roles que un club (ROLES[t].cantidad(rep, false, true)):
 *   · filiales cuya matriz dirige el USUARIO: no se toca (los gestiona él desde Empleados → Staff de la cantera)
 *   · filial que dirige el USUARIO: la IA gestiona todo su staff salvo el entrenadorPrincipal (ese puesto es el usuario; nunca se despide)
 *   · resto: la IA renueva a quien expira, despide sobrantes y cubre vacantes con agentes libres
 * Las indemnizaciones de despido las paga la caja de la matriz (el exceso, a deuda).
 */
async function gestionarStaffFilial({ models, partidaId, fecha, clubUsuarioId }) {
    const out = { fichajes: 0, renovaciones: 0, despidos: 0 };
    const { Empleado, Club } = models;
    const SF = B.STAFF_FILIAL;
    const filiales = await Club.find({ partidaId, esFilial: true }).select('nombre reputacion division clubMatriz').lean();
    if (!filiales.length) return out;

    const matrices = new Map((await Club.find({ _id: { $in: filiales.map(f => f.clubMatriz).filter(Boolean) } })
        .select('nombre reputacion presupuestoSalarios presupuestoTraspasos').lean()).map(m => [idStr(m), m]));
    const gestionados = filiales.filter(f => idStr(f.clubMatriz) !== idStr(clubUsuarioId));   // si la matriz es del usuario, lo gestiona él
    if (!gestionados.length) return out;

    const staffTodos = await Empleado.find({ partidaId, clubActual: { $in: gestionados.map(f => f._id) }, estado: { $ne: 'jubilado' } }).lean();
    const porClub = new Map();
    staffTodos.forEach(e => { const k = idStr(e.clubActual); (porClub.get(k) || porClub.set(k, []).get(k)).push(e); });
    let libres = await Empleado.find({ partidaId, clubActual: null, estado: 'libre', tipo: { $in: Object.keys(ROLES) } }).lean();

    for (const f of gestionados) {
        const matriz = matrices.get(idStr(f.clubMatriz)) || null;
        const rep = repEfectivaFilial(f, matriz);
        const esDelUsuario = idStr(f) === idStr(clubUsuarioId);
        const staff = porClub.get(idStr(f)) || [];
        const clubRef = { reputacion: rep, presupuestoSalarios: (matriz && matriz.presupuestoSalarios) || 0 };

        for (const tipo of Object.keys(ROLES)) {
            if (esDelUsuario && tipo === 'entrenadorPrincipal') continue;   // el usuario ocupa ese puesto: la IA nunca lo toca
            const objetivo = ROLES[tipo].cantidad(rep, false, true);
            let actuales = staff.filter(e => e.tipo === tipo);

            // 1) Renovar los contratos que están a punto de expirar
            for (const e of actuales) {
                if (!e.finContrato || (+new Date(e.finContrato) - +fecha) > SF.RENOVAR_ANTES_DIAS * DIA) continue;
                const anios = SF.ANIOS_CONTRATO[0] + Math.floor(rnd() * (SF.ANIOS_CONTRATO[1] - SF.ANIOS_CONTRATO[0] + 1));
                await Empleado.updateOne({ _id: e._id }, { $set: { finContrato: addDias(fecha, 365 * anios) } });
                out.renovaciones++;
            }

            // 2) Sobrantes (p. ej. tras un cambio de reputación): se despide a los de menor calidad
            if (actuales.length > objetivo) {
                const sobran = [...actuales].sort((a, b) => calidadEmpleado(a) - calidadEmpleado(b)).slice(0, actuales.length - objetivo);
                for (const e of sobran) {
                    await Empleado.updateOne({ _id: e._id }, { $set: { clubActual: null, estado: 'libre' } });
                    await Club.updateOne({ _id: f._id }, { $pull: { empleados: e._id } });
                    if (matriz) {
                        const coste = indemnizacion(e, fecha), pagable = Math.min(matriz.presupuestoTraspasos || 0, coste);
                        if (coste > 0) await Club.updateOne({ _id: matriz._id }, { $inc: { presupuestoTraspasos: -pagable, deuda: coste - pagable } });
                    }
                    out.despidos++;
                }
                actuales = actuales.filter(e => !sobran.includes(e));
            }

            // 3) Vacantes: el mejor agente libre aceptable (licencia exigida → relajada → cualquiera)
            for (let n = actuales.length; n < objetivo; n++) {
                const pool = libres.filter(l => l.tipo === tipo);
                if (!pool.length) break;
                const licLista = ROLES[tipo].licencia ? [licenciaRequerida(f), 'C', 'sinLicencia'] : ['sinLicencia'];
                let elegido = null, mejor = -Infinity;
                for (const lic of licLista) {
                    for (const c of pool) { const p = puntuarCandidato(c, clubRef, { licenciaMin: lic }); if (p > mejor) { mejor = p; elegido = c; } }
                    if (elegido) break;
                }
                if (!elegido) elegido = [...pool].sort((a, b) => calidadEmpleado(b) - calidadEmpleado(a))[0];   // el filial no puede quedarse sin staff
                const anios = SF.ANIOS_CONTRATO[0] + Math.floor(rnd() * (SF.ANIOS_CONTRATO[1] - SF.ANIOS_CONTRATO[0] + 1));
                await Empleado.updateOne({ _id: elegido._id }, { $set: { clubActual: f._id, estado: 'libre', finContrato: addDias(fecha, 365 * anios) } });
                await Club.updateOne({ _id: f._id }, { $addToSet: { empleados: elegido._id } });
                libres = libres.filter(l => idStr(l) !== idStr(elegido));
                actuales.push(elegido);
                out.fichajes++;
                if (tipo === 'entrenadorPrincipal') await noticiar(partidaId, fecha, `${f.nombre} ficha a ${elegido.nombre}`, 'Nuevo entrenador del filial.');
            }
        }
    }
    return out;
}

// =====================================================================================
//  3) FUGA DE CEREBROS (staff del usuario)
// =====================================================================================
async function generarOfertasFuga({ models, partidaId, fecha, clubUsuarioId }) {
    const { Empleado, Club } = models;
    const clubU = await Club.findById(clubUsuarioId).select('nombre reputacion').lean();
    if (!clubU) return 0;
    const staff = await Empleado.find({ partidaId, clubActual: clubUsuarioId, estado: { $ne: 'jubilado' } }).lean();
    const previas = await OfertaStaff.find({ partidaId, empleado: { $in: staff.map(s => s._id) }, fechaCreacion: { $gte: addDias(fecha, -90) } }).select('empleado').lean();
    const bloqueados = new Set(previas.map(o => idStr(o.empleado)));   // pendiente o reciente: enfriamiento de 90 días

    const elegibles = staff.filter(e => !bloqueados.has(idStr(e)))
        .map(e => ({ e, p: probabilidadFuga(e, fecha) })).filter(x => x.p > 0).sort((a, b) => b.p - a.p);
    for (const { e, p } of elegibles) {
        if (rnd() >= p) continue;
        const candidatos = await Club.find({
            partidaId, _id: { $ne: clubUsuarioId }, esFilial: { $ne: true }, esCanteraVirtual: { $ne: true },
            reputacion: { $gte: (clubU.reputacion || 0) + 5 }
        }).select('nombre reputacion').lean();
        const validos = [];
        for (const c of candidatos) {
            const actual = await Empleado.findOne({ clubActual: c._id, tipo: e.tipo }).select('reputacion').lean();
            if (!actual || (actual.reputacion ?? 0) + 4 <= (e.reputacion ?? 0)) validos.push(c);   // solo si supone una mejora
        }
        if (!validos.length) continue;
        let r = rnd() * validos.reduce((s, c) => s + c.reputacion, 0), club = validos[validos.length - 1];
        for (const c of validos) { r -= c.reputacion; if (r <= 0) { club = c; break; } }

        const factor = (1.3 + 0.4 * rnd()) * Math.sqrt(club.reputacion / Math.max(40, clubU.reputacion || 40));
        const oferta = await OfertaStaff.create({
            partidaId, empleado: e._id, clubOrigen: clubUsuarioId, clubOfertante: club._id,
            salarioActual: e.salario || 0, salarioOfertado: Math.round(Math.max(e.salario || 0, 30000) * factor),
            anios: 3, fechaCreacion: fecha, fechaLimite: addDias(fecha, 14)
        });
        await noticiar(partidaId, fecha, `${club.nombre} quiere a ${e.nombre}`,
            `El ${club.nombre} ofrece ${oferta.salarioOfertado.toLocaleString('es-ES')} € por temporada a tu ${e.tipo}. Tienes 14 días: renueva subiéndole el sueldo o déjalo marchar.`,
            { tipo: 'oferta', esDelUsuario: true, ofertaId: oferta._id });
        return 1;   // como mucho una oferta por semana
    }
    return 0;
}

/** El empleado se marcha al club ofertante. */
async function ejecutarSalida({ models, oferta, estadoFinal, fecha }) {
    const { Empleado, Club } = models;
    const e = await Empleado.findById(oferta.empleado).lean();
    if (!e || idStr(e.clubActual) !== idStr(oferta.clubOrigen)) { await OfertaStaff.updateOne({ _id: oferta._id }, { $set: { estado: estadoFinal } }); return; }
    // Si el club ofertante ya tenía a alguien en ese puesto, queda sustituido (libre)
    const desplazado = await Empleado.find({ clubActual: oferta.clubOfertante, tipo: e.tipo, _id: { $ne: e._id } }).select('_id').lean();
    if (desplazado.length) {
        await Empleado.updateMany({ _id: { $in: desplazado.map(d => d._id) } }, { $set: { clubActual: null, estado: 'libre' } });
        await Club.updateOne({ _id: oferta.clubOfertante }, { $pull: { empleados: { $in: desplazado.map(d => d._id) } } });
    }
    await Empleado.updateOne({ _id: e._id }, { $set: { clubActual: oferta.clubOfertante, salario: oferta.salarioOfertado, finContrato: addDias(fecha, 365 * oferta.anios) } });
    await Club.updateOne({ _id: oferta.clubOrigen }, { $pull: { empleados: e._id } });
    await Club.updateOne({ _id: oferta.clubOfertante }, { $addToSet: { empleados: e._id } });
    await OfertaStaff.updateOne({ _id: oferta._id }, { $set: { estado: estadoFinal } });
}

async function resolverOfertasVencidas({ models, partidaId, fecha }) {
    const vencidas = await OfertaStaff.find({ partidaId, estado: 'pendiente', fechaLimite: { $lte: fecha } });
    for (const o of vencidas) {
        await ejecutarSalida({ models, oferta: o, estadoFinal: 'vencida', fecha });
        const e = await models.Empleado.findById(o.empleado).select('nombre').lean();
        const c = await models.Club.findById(o.clubOfertante).select('nombre').lean();
        await noticiar(partidaId, fecha, `${e ? e.nombre : 'Un empleado'} se marcha al ${c ? c.nombre : 'otro club'}`, 'No se respondió a tiempo a su oferta.', { tipo: 'alerta', esDelUsuario: true, ofertaId: o._id });
    }
    return vencidas.length;
}

// =====================================================================================
//  PUNTO DE ENTRADA DIARIO
// =====================================================================================
async function procesarStaffIA({ models, partidaId, fecha, clubUsuarioId }) {
    const out = { ceses: 0, fichajes: 0, ofertas: 0, vencidas: 0, staffFilial: null };
    try {
        await StaffIAEstado.updateOne({ partidaId }, { $setOnInsert: { partidaId } }, { upsert: true });
        out.vencidas = await resolverOfertasVencidas({ models, partidaId, fecha });

        const reclamar = (campo, dias) => StaffIAEstado.findOneAndUpdate(
            { partidaId, $or: [{ [campo]: null }, { [campo]: { $lte: addDias(fecha, -dias) } }] },
            { $set: { [campo]: fecha } }, { new: true });

        const mensual = await reclamar('ultimaRevisionBanquillos', 30);
        if (mensual) out.ceses = await revisarBanquillos({ models, partidaId, fecha, clubUsuarioId, estado: mensual });

        const semanal = await reclamar('ultimaRevisionSemanal', 7);
        if (semanal) {
            const estado = await StaffIAEstado.findOne({ partidaId }).lean();   // incluye los ceses de hoy
            out.fichajes = (await cubrirVacantes({ models, partidaId, fecha, clubUsuarioId, estado })).fichajes;
            out.staffFilial = await gestionarStaffFilial({ models, partidaId, fecha, clubUsuarioId });
            out.ofertas = await generarOfertasFuga({ models, partidaId, fecha, clubUsuarioId });
        }
    } catch (err) {
        console.error('procesarStaffIA:', err);   // un fallo del staff IA nunca debe romper el avance del día
    }
    return out;
}

module.exports = {
    procesarStaffIA, resolverTacticaIA, ejecutarSalida, salarioMinimoRenovacion, gestionarStaffFilial,
    // puras (tests)
    calidadEmpleado, leerIdentidadTactica, licenciaRequerida, posicionEsperada, probabilidadDespido, puntuarCandidato, probabilidadFuga
};
