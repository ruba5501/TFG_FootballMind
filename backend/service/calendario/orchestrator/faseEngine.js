'use strict';
/**
 * Máquina de estados de una competición eliminatoria (copas nacionales y fases KO).
 *  - Estado 100 % serializable (JSON) => se guarda en Competicion y se reanuda tras cualquier reinicio.
 *  - Idempotente: generarRonda / cerrarRonda llamados dos veces no duplican nada; los ids de partido son
 *    deterministas (`${comp}:${ronda}:${cruce}:${leg}`) y respaldan un índice único en Mongo.
 *  - Nunca decide un empate "por defecto": sin penaltis registrados devuelve pendientes (o los simula
 *    con semilla si autoPenaltis, dejando marca penaltisSimulados).
 */
const { estructuraRondas, asignarByes, sortearRonda, resolverLazo } = require('../algorithms/copaBracket');
const { crearPRNG } = require('../core/prng');

const err = (code, msg) => Object.assign(new Error(msg), { code });

/**
 * @param spec { legsPorClave, legsPorTamano, cabezas:boolean, cabezasDesde:16, localia, finalNeutral }
 * @param equipos [{ id, fuerza, division }]
 * @param ventanas { [claveRonda]: [{lunes, dia}] }  (de planificarVentanasCopa) — una por partido de la eliminatoria
 */
function crearCopa({ id, nombre, pais = null, spec = {}, equipos, semilla = 1, ventanas = {} }) {
    const { rondas, byes } = estructuraRondas(equipos.length, spec);
    const info = Object.fromEntries(equipos.map(e => [String(e.id), { fuerza: e.fuerza ?? 0, division: e.division ?? 1 }]));
    const estado = {
        id, nombre, pais, semilla,
        spec: { cabezas: false, cabezasDesde: 16, localia: 'menor_categoria', finalNeutral: false, ...spec },
        equipos: info, exentos: [], campeon: null, rondaIdx: 0,
        rondas: rondas.map(r => ({ ...r, ventana: ventanas[r.clave] || null, generada: false, cerrada: false, participantes: [], lazos: [] })),
        partidos: {}
    };
    if (byes > 0) {
        const { exentos, juegan } = asignarByes(equipos, byes);
        estado.exentos = exentos.map(e => String(e.id));
        estado.rondas[0].participantes = juegan.map(e => String(e.id));
    } else estado.rondas[0].participantes = equipos.map(e => String(e.id));
    for (const r of estado.rondas) if (r.ventana && r.ventana.length !== r.legs) throw err('CONFIG', `copa ${id}: la ronda ${r.clave} necesita ${r.legs} ventanas`);
    return estado;
}

/**
 * Eliminatoria con cuadro fijo (plantillas de ronda). rondas: [{ clave, nombre, legs, esFinal?, neutral?, ventana, lazos:[{ llave, a, b, local1 }] }]
 * a/b: { equipo } | { ganadorDe:'ronda:llave' }.  local1: 'a' | 'b' | 'peor_ranking'.
 * fechaFinal (Date|ISO|ms, opcional): instante EXACTO de la final (finales continentales de mayo, ver formatos.fechaFinalDe).
 *   La ronda esFinal pierde su `ventana` y recibe `fechaFija` (ms, serializable); generarRonda se la pasa a `programar`
 *   como { fecha }, que copaScheduler.programarPartidos coloca con programarFechaFija. Debe ser a ida única.
 */
function crearEliminatoria({ id, competicionId = id, nombre, pais = null, rondas, equipos, ranking = {}, semilla = 1, jornadaBase = 0, fechaFinal = null }) {
    const tFinal = fechaFinal == null ? null : +new Date(fechaFinal);
    if (tFinal !== null) {
        if (Number.isNaN(tFinal)) throw err('CONFIG', `eliminatoria ${id}: fechaFinal inválida`);
        const fin = rondas.filter(r => r.esFinal);
        if (fin.length !== 1) throw err('CONFIG', `eliminatoria ${id}: fechaFinal exige exactamente una ronda esFinal`);
        if (fin[0].legs !== 1) throw err('CONFIG', `eliminatoria ${id}: la final con fecha fija debe ser a partido único`);
    }
    const info = Object.fromEntries(equipos.map(e => [String(e.id), { fuerza: e.fuerza ?? 0, division: e.division ?? 1 }]));
    const estado = {
        id, competicionId, nombre, pais, semilla, jornadaBase, fechaFinal: tFinal, spec: { cabezas: false, cabezasDesde: 16, localia: 'menor_categoria', finalNeutral: false },
        equipos: info, ranking, exentos: [], campeon: null, rondaIdx: 0, partidos: {},
        rondas: rondas.map(r => ({ clave: r.clave, nombre: r.nombre, tamano: r.lazos.length * 2, legs: r.legs, esFinal: !!r.esFinal, esPrevia: false, neutral: !!r.neutral,
            ventana: (tFinal !== null && r.esFinal) ? null : (r.ventana || null), fechaFija: (tFinal !== null && r.esFinal) ? tFinal : null,
            plantilla: r.lazos, generada: false, cerrada: false, participantes: [], lazos: [] }))
    };
    for (const r of estado.rondas) if (r.ventana && r.ventana.length !== r.legs) throw err('CONFIG', `eliminatoria ${id}: la ronda ${r.clave} necesita ${r.legs} ventanas`);
    return estado;
}

function resolverPlantilla(estado, r) {
    const ganadorDe = (ref) => {
        const [clave, llave] = ref.split(':'), rr = estado.rondas.find(x => x.clave === clave);
        const l = rr && rr.cerrada ? rr.lazos.find(x => x.llave === llave) : null;
        if (!l || !l.resultado) throw err('RONDA_PREVIA_ABIERTA', `eliminatoria ${estado.id}: ${ref} aún no tiene ganador`);
        return l.resultado.ganador;
    };
    const val = (x) => (x.equipo !== undefined ? String(x.equipo) : ganadorDe(x.ganadorDe));
    const rk = (t) => (estado.ranking[t] ?? 1e9);
    return r.plantilla.map(t => {
        const a = val(t.a), b = val(t.b);
        const local1 = t.local1 === 'a' ? a : t.local1 === 'b' ? b : (rk(a) > rk(b) ? a : b);     // peor clasificado recibe primero
        return { llave: t.llave, a, b, local1, visitante1: local1 === a ? b : a };
    });
}

const ganadoresDe = (r) => r.lazos.map(l => l.resultado.ganador);
const jugadosDe = (estado, lazo) => lazo.partidos.map(pid => estado.partidos[pid]);

/** Crea los cruces y los partidos (todas las vueltas) de la ronda actual. Idempotente. */
function generarRonda(estado, { programar = null } = {}) {
    const r = estado.rondas[estado.rondaIdx];
    if (!r) throw err('SIN_RONDA', `copa ${estado.id}: no quedan rondas`);
    if (r.generada) return { yaGenerada: true, informes: [] };

    let lazos, neutral;
    if (r.plantilla) {
        lazos = resolverPlantilla(estado, r);
        r.participantes = lazos.flatMap(l => [l.a, l.b]);
        neutral = !!r.neutral && r.legs === 1;
    } else {
        if (estado.rondaIdx > 0) {
            const prev = estado.rondas[estado.rondaIdx - 1];
            if (!prev.cerrada) throw err('RONDA_PREVIA_ABIERTA', `copa ${estado.id}: la ronda ${prev.clave} no está cerrada`);
            r.participantes = [...ganadoresDe(prev), ...(prev.esPrevia ? estado.exentos : [])];
        }
        if (r.participantes.length !== r.tamano) throw err('ESTADO_INCONSISTENTE', `copa ${estado.id}: ${r.clave} espera ${r.tamano} equipos y hay ${r.participantes.length}`);
        const modo = estado.spec.cabezas && r.tamano >= estado.spec.cabezasDesde ? 'cabezas' : 'abierto';
        lazos = sortearRonda(r.participantes.map(pid => ({ id: pid, ...estado.equipos[pid] })),
            { modo, localia: estado.spec.localia, legs: r.legs, semilla: `${estado.semilla}:${estado.id}:${r.clave}` });
        neutral = r.esFinal && estado.spec.finalNeutral && r.legs === 1;
    }
    if (new Set(r.participantes).size !== r.participantes.length) throw err('EQUIPO_DUPLICADO', `copa ${estado.id}: equipo duplicado en ${r.clave}`);

    const porLeg = Array.from({ length: r.legs }, () => []);
    lazos.forEach((l, n) => {
        l.partidos = []; l.neutral = neutral; l.resultado = null;
        for (let leg = 1; leg <= r.legs; leg++) {
            const local = leg === 1 ? l.local1 : l.visitante1, visitante = leg === 1 ? l.visitante1 : l.local1;
            const p = { id: `${estado.id}:${r.clave}:${l.llave}:${leg}`, competicionId: estado.competicionId || estado.id, tipo: r.esFinal ? 'FINAL' : 'ELIMINATORIA',
                jornada: (estado.jornadaBase || 0) + estado.rondaIdx + 1, fase: r.clave, llave: `${r.clave}_${l.llave}`, leg, neutral,
                local, visitante, fecha: null, estado: 'programado', jugado: false, golesLocal: 0, golesVisitante: 0,
                ganadorPenaltis: null, fijo: true };
            estado.partidos[p.id] = p; l.partidos.push(p.id); porLeg[leg - 1].push(p);
        }
    });
    r.lazos = lazos;

    const informes = [];
    if (programar) porLeg.forEach((ps, i) => informes.push(programar(ps, r, i, r.fechaFija != null ? { fecha: r.fechaFija } : (r.ventana ? r.ventana[i] : null))));
    r.generada = true;
    return { yaGenerada: false, informes };
}

function registrarResultado(estado, partidoId, { golesLocal, golesVisitante, ganadorPenaltis = null }) {
    const p = estado.partidos[partidoId];
    if (!p) throw err('PARTIDO_DESCONOCIDO', `copa ${estado.id}: partido ${partidoId} no existe`);
    if (p.jugado) throw err('YA_JUGADO', `copa ${estado.id}: ${partidoId} ya tiene resultado`);
    if (!Number.isInteger(golesLocal) || !Number.isInteger(golesVisitante) || golesLocal < 0 || golesVisitante < 0) throw err('RESULTADO_INVALIDO', 'goles inválidos');
    p.golesLocal = golesLocal; p.golesVisitante = golesVisitante; p.ganadorPenaltis = ganadorPenaltis; p.jugado = true; p.estado = 'jugado';
    return p;
}

function rondaCompleta(estado) {
    const r = estado.rondas[estado.rondaIdx];
    return !!r && r.generada && r.lazos.every(l => jugadosDe(estado, l).every(p => p.jugado));
}

/** Resuelve cruces. Devuelve { cerrada, pendientes:[llave] }. No avanza si falta algún desempate. */
function cerrarRonda(estado, { autoPenaltis = false } = {}) {
    const r = estado.rondas[estado.rondaIdx];
    if (!r || r.cerrada) return { cerrada: !!r && r.cerrada, pendientes: [] };
    if (!rondaCompleta(estado)) throw err('RONDA_INCOMPLETA', `copa ${estado.id}: faltan partidos por jugar en ${r.clave}`);
    const pendientes = [];
    for (const l of r.lazos) {
        const ps = jugadosDe(estado, l);
        let res = resolverLazo(l, ps);
        if (res.estado === 'necesitaPenaltis' && autoPenaltis) {
            const prng = crearPRNG(`${estado.semilla}:${estado.id}:${r.clave}:${l.llave}:pen`);
            const fa = estado.equipos[l.a].fuerza, fb = estado.equipos[l.b].fuerza;
            const pa = 0.5 + 0.1 * Math.tanh((fa - fb) / 50);               // ligera ventaja al más fuerte
            const ultimo = ps.slice().sort((x, y) => y.leg - x.leg)[0];
            ultimo.ganadorPenaltis = prng.next() < pa ? l.a : l.b; ultimo.penaltisSimulados = true;
            res = resolverLazo(l, ps);
        }
        if (res.estado === 'necesitaPenaltis') pendientes.push(l.llave); else l.resultado = res;
    }
    if (pendientes.length) return { cerrada: false, pendientes };
    r.cerrada = true;
    if (r.esFinal) estado.campeon = r.lazos[0].resultado.ganador; else estado.rondaIdx++;
    return { cerrada: true, pendientes: [] };
}

/** Un paso del motor: genera, o cierra y genera la siguiente. */
function avanzar(estado, { programar = null, autoPenaltis = false } = {}) {
    if (estado.campeon) return { accion: 'finalizada', campeon: estado.campeon };
    const r = estado.rondas[estado.rondaIdx];
    if (!r.generada) { const g = generarRonda(estado, { programar }); return { accion: 'generada', ronda: r.clave, ...g }; }
    if (!rondaCompleta(estado)) return { accion: 'esperando_resultados', ronda: r.clave };
    const c = cerrarRonda(estado, { autoPenaltis });
    if (!c.cerrada) return { accion: 'esperando_penaltis', ronda: r.clave, pendientes: c.pendientes };
    if (estado.campeon) return { accion: 'finalizada', campeon: estado.campeon };
    const sig = estado.rondas[estado.rondaIdx];
    const g = generarRonda(estado, { programar });
    return { accion: 'cerrada_y_generada', cerrada: r.clave, ronda: sig.clave, ...g };
}

module.exports = { crearCopa, crearEliminatoria, generarRonda, registrarResultado, rondaCompleta, cerrarRonda, avanzar };