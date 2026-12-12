'use strict';
/**
 * Planificador de liga: coloca las jornadas de una liga ALREDEDOR de lo ya fijado
 * (parones FIFA, partidos europeos/supercopas ya presentes en la línea temporal).
 *
 *  1. Periodos candidatos: FDS (vie-lun) y MID (mar-jue) dentro de la ventana de temporada.
 *  2. Evalúa cada periodo (¿puede jugar TODO equipo con 72 h respecto a los fijos?) y su carga.
 *  3. Decide vueltas (auto: doble si cabe con <= maxIntersemanales), elige los periodos:
 *       - sobran fines de semana => se liberan los más cargados (+ parón navideño)
 *       - faltan => se añaden intersemanales de menor carga, espaciados
 *  4. Round-robin asimétrico (jornada k -> k-ésimo periodo, siempre en orden cronológico).
 *  5. Fines de semana: SIEMPRE un partido el viernes; y uno el lunes solo si la liga tiene >= lunesDesdeEquipos (def. 20)
 *     equipos (en caso contrario el lunes ni existe como franja). La última jornada simultánea (domingo) queda exenta.
 *     Se rotan entre equipos: juega el viernes/lunes el partido cuyos equipos menos lo han jugado.
 *  6. Por jornada: asigna cada partido a una franja con emparejamiento máximo (Kuhn):
 *       descanso >= 72 h (48 h marcado) para AMBOS equipos frente a todo lo ya presente,
 *       con anticipación de la jornada siguiente, prioridad de TV y rotación de franjas "prime".
 *  Nunca devuelve silencio: todo lo no resuelto queda con estado 'conflicto_sin_resolver'.
 */
const { H, DIA, REGLAS, ventanaTemporada, inicioDia } = require('../core/reglas');
const { generarRoundRobin } = require('../algorithms/roundRobin');
const { crearPRNG } = require('../core/prng');

// off = días desde el lunes de la semana. Horas UTC de referencia. valor: atractivo TV (>=4 = prime).
const PLANTILLA_FDS = [
    { off: 4, h: 18, valor: 3 },                                                                                     // vie
    { off: 5, h: 12, valor: 2 }, { off: 5, h: 14, valor: 3 }, { off: 5, h: 16, valor: 4 }, { off: 5, h: 18, valor: 5 }, // sáb
    { off: 6, h: 11, valor: 2 }, { off: 6, h: 13, valor: 3 }, { off: 6, h: 15, valor: 4 }, { off: 6, h: 17, valor: 5 }, { off: 6, h: 19, valor: 4 }, // dom
    { off: 7, h: 18, valor: 1 }                                                                                      // lun
];
// Cadena de descanso: dom 17h -> mié 18h = 73h; dom 19h -> mié 19h = 72h; sáb 18h -> mar 18h = 72h; mié 18h -> sáb 18h = 72h
// El jueves existe pero vale menos: solo se usa si mar/mié no bastan. Tras un jueves el siguiente fin de semana
// solo admite dom 19h (72-73 h) o lun 18h para esos equipos.
// Una semana con jornada MID debe estar libre de copas y de jornadas continentales (lo exige el llamador con semanasSinMid).
const PLANTILLA_MID = [
    { off: 1, h: 18, valor: 2 }, { off: 1, h: 19, valor: 3 },
    { off: 2, h: 18, valor: 2 }, { off: 2, h: 19, valor: 3 },
    { off: 3, h: 18, valor: 1 }, { off: 3, h: 19, valor: 2 }
];
const VALOR_PRIME = 4;
const err = (code, msg, extra = {}) => Object.assign(new Error(msg), { code, ...extra });

// ---------------------------------------------------------------- periodos
function construirPeriodos(ventana, tFDS, tMID) {
    const ini = +ventana.inicio, fin = +ventana.fin;
    const retro = (new Date(ini).getUTCDay() + 6) % 7;
    let lunes = inicioDia(ini) - retro * DIA;
    const periodos = [];
    for (let semana = 0; lunes <= fin; lunes += 7 * DIA, semana++) {
        for (const [tipo, plantilla] of [['MID', tMID], ['FDS', tFDS]]) {
            const slots = plantilla.map(s => ({ t: lunes + s.off * DIA + s.h * H, valor: s.valor })).filter(s => s.t >= ini && s.t <= fin);
            if (slots.length) periodos.push({ tipo, semana, lunes, slots });
        }
    }
    return periodos.sort((a, b) => a.slots[0].t - b.slots[0].t);
}

function evaluarPeriodos(periodos, ids, tl, horas) {
    for (const p of periodos) {
        const libres = p.slots.filter(s => !tl.enBloqueo(s.t));
        let bloqueados = 0, carga = 0;
        for (const e of ids) {
            const n = libres.filter(s => tl.vecinosEnVentana(e, s.t, horas).length === 0).length;
            if (n === 0) bloqueados++;
            carga += 1 - n / p.slots.length;
        }
        p.libres = libres; p.bloqueados = bloqueados; p.carga = carga;
        p.usable = libres.length > 0 && bloqueados === 0;
    }
}

function enRangos(p, rangos) {
    return rangos.some(r => p.slots.some(s => s.t >= +r.desde && s.t <= +r.hasta));
}

function esNavidad(p) {   // 24-dic .. 2-ene
    return p.slots.some(s => { const d = new Date(s.t); const m = d.getUTCMonth(), dd = d.getUTCDate(); return (m === 11 && dd >= 24) || (m === 0 && dd <= 2); });
}

function seleccionarPeriodos(periodos, R, { maxInter, sinMid, prng }) {
    const fds = periodos.filter(p => p.tipo === 'FDS' && p.usable);
    const mids = periodos.filter(p => p.tipo === 'MID' && p.usable && !enRangos(p, sinMid));
    if (fds.length < 2) throw err('CAPACIDAD_INSUFICIENTE', 'liga: menos de 2 fines de semana utilizables en la ventana');

    const semanasFDS = new Set(fds.map(p => p.semana));
    let elegidos;
    if (fds.length >= R) {
        const drop = fds.length - R, descartadas = new Set();
        const vecinoLibre = (w, extra) => [w - 1, w + 1].filter(x => !semanasFDS.has(x) || extra.has(x)).length;
        for (let k = 0; k < drop; k++) {
            let mejor = null;
            for (const p of fds.slice(1, -1)) {                          // nunca primera ni última
                if (descartadas.has(p.semana)) continue;
                const score = p.carga + (esNavidad(p) ? 8 : 0) - 6 * vecinoLibre(p.semana, descartadas) + prng.next() * 0.01;
                if (!mejor || score > mejor.score) mejor = { p, score };
            }
            descartadas.add(mejor.p.semana);
        }
        elegidos = fds.filter(p => !descartadas.has(p.semana));
    } else {
        const need = R - fds.length;
        const primera = fds[0].semana, ultima = fds[fds.length - 1].semana;
        const candidatas = mids.filter(p => p.semana >= primera + 2 && p.semana <= ultima);
        if (need > Math.min(candidatas.length, maxInter))
            throw err('CAPACIDAD_INSUFICIENTE', `liga: faltan ${need} intersemanales y solo caben ${Math.min(candidatas.length, maxInter)}`, { need });
        const sel = [];
        for (let k = 0; k < need; k++) {
            let mejor = null;
            for (const p of candidatas) {
                if (sel.includes(p)) continue;
                let score = p.carga;
                for (const c of sel) { const d = Math.abs(c.semana - p.semana); if (d <= 2) score += 10 * (3 - d); }
                score += prng.next() * 0.01;
                if (!mejor || score < mejor.score) mejor = { p, score };
            }
            sel.push(mejor.p);
        }
        elegidos = [...fds, ...sel];
    }
    return elegidos.sort((a, b) => a.slots[0].t - b.slots[0].t);
}

// ------------------------------------------------- asignación de partidos a franjas
/** Asignación de coste mínimo (algoritmo húngaro, filas <= columnas). Devuelve columna por fila. */
function hungaro(cost, n, m) {
    const u = new Float64Array(n + 1), v = new Float64Array(m + 1), p = new Int32Array(m + 1), way = new Int32Array(m + 1);
    for (let i = 1; i <= n; i++) {
        p[0] = i; let j0 = 0;
        const minv = new Float64Array(m + 1).fill(Infinity), used = new Uint8Array(m + 1);
        do {
            used[j0] = 1; const i0 = p[j0]; let delta = Infinity, j1 = 0;
            for (let j = 1; j <= m; j++) if (!used[j]) {
                const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
                if (cur < minv[j]) { minv[j] = cur; way[j] = j0; }
                if (minv[j] < delta) { delta = minv[j]; j1 = j; }
            }
            for (let j = 0; j <= m; j++) { if (used[j]) { u[p[j]] += delta; v[j] -= delta; } else minv[j] -= delta; }
            j0 = j1;
        } while (p[j0] !== 0);
        do { const j1 = way[j0]; p[j0] = p[j1]; j0 = j1; } while (j0);
    }
    const col = new Int32Array(n).fill(-1);
    for (let j = 1; j <= m; j++) if (p[j]) col[p[j] - 1] = j - 1;
    return col;
}

const COSTE_REDUCIDO = 1e6, COSTE_INVALIDO = 1e9;
const BONUS_OBLIGATORIA = 1e5;   // franja de viernes/lunes obligatoria: se rellena siempre que haya un partido válido (sin pasar de 72 h)

/**
 * Cada partido a una instancia de franja. Prioridad lexicográfica:
 *   1) minimizar asignaciones inválidas, 2) minimizar descansos de 48 h,
 *   3) maximizar sum(prioridad x valor de franja)  -> los partidos/equipos prioritarios, a franjas prime.
 */
function asignarOptimo(M, inst, adj72, adj48, prio, prng, fv) {
    const mn = Math.min(...prio), prioPos = prio.map(x => x - mn + 1);
    const ok72 = adj72.map(a => new Set(a)), ok48 = adj48.map(a => new Set(a));
    const cost = Array.from({ length: M }, (_, i) => inst.map((s, j) => {
        // viernes/lunes obligatorios: juega el partido cuyos equipos acumulan menos de ese día; a igualdad, el de menor prioridad TV
        const base = s.obl
            ? -BONUS_OBLIGATORIA + 1000 * (s.obl === 'vie' ? fv[i].vie : fv[i].lun) + 0.5 * prioPos[i] + s.jit * 0.001
            : -prioPos[i] * s.valor + s.jit * 0.001;
        return ok72[i].has(j) ? base : ok48[i].has(j) ? COSTE_REDUCIDO + base : COSTE_INVALIDO + base;
    }));
    const col = hungaro(cost, M, inst.length);
    const instDe = Int32Array.from(col, (j, i) => (j >= 0 && (ok72[i].has(j) || ok48[i].has(j)) ? j : -1));
    const reducido = Uint8Array.from(col, (j, i) => (j >= 0 && !ok72[i].has(j) && ok48[i].has(j) ? 1 : 0));
    return { instDe, reducido, forzadas: col };
}

function planificarUnaVez(cfg, semilla) {
    const { ids, rep, tl, vueltas, elegidos, horas, horasExt, ultimaSimultanea, idPrefijo, competicionId, ventana, debug, usaViernes, usaLunes } = cfg;
    const prng = crearPRNG(semilla);
    const rr = generarRoundRobin(ids, { vueltas, semilla });
    const prime = new Map(ids.map(e => [String(e), 0])), viernes = new Map(ids.map(e => [String(e), 0])), lunes = new Map(ids.map(e => [String(e), 0]));
    const partidos = [], informe = { reducidos: 0, sinResolver: 0, jornadas: rr.jornadas.length, fds: 0, mid: 0 };

    rr.jornadas.forEach((jor, k) => {
        const per = elegidos[k], sig = elegidos[k + 1] || null, esUltima = k === rr.jornadas.length - 1;
        per.tipo === 'FDS' ? informe.fds++ : informe.mid++;
        const slots = per.libres.map(s => ({ ...s, cap: 0 }));
        if (per.tipo === 'FDS' && !(esUltima && ultimaSimultanea)) {          // exactamente 1 partido en la franja de viernes (y de lunes si existe)
            for (const s of slots) {
                const d = new Date(s.t).getUTCDay();
                if (d === 5 && usaViernes) { s.obl = 'vie'; s.cap = 1; }
                else if (d === 1 && usaLunes) { s.obl = 'lun'; s.cap = 1; }
            }
        }
        if (esUltima && ultimaSimultanea) {
            const t = per.lunes + 6 * DIA + 17 * H;
            if (t <= +ventana.fin && !tl.enBloqueo(t)) slots.push({ t, valor: 99, cap: jor.partidos.length });
        }
        const capBase = Math.max(2, Math.ceil(jor.partidos.length / Math.max(1, per.libres.length)) + 1);
        const inst = [];
        for (const s of slots) {
            const cap = s.cap || capBase;
            for (let c = 0; c < cap; c++) inst.push({ t: s.t, valor: s.valor, jit: prng.next(), obl: s.obl });
            if (!s.cap) for (let c = 0; c < Math.min(jor.partidos.length, 6); c++) inst.push({ t: s.t, valor: s.valor * 0.3, jit: prng.next(), desborde: true });
        }
        inst.sort((a, b) => b.valor - a.valor || a.jit - b.jit);
        const limiteSig = sig ? Math.max(...sig.libres.map(s => s.t)) : Infinity;

        const mediaPrime = [...prime.values()].reduce((a, b) => a + b, 0) / ids.length;
        const M = jor.partidos.length;
        const prio = jor.partidos.map(p => 0.35 * (rep.get(String(p.local)) + rep.get(String(p.visitante))) +
            45 * ((mediaPrime - prime.get(String(p.local))) + (mediaPrime - prime.get(String(p.visitante)))) + prng.next());
        const orden = Array.from({ length: M }, (_, i) => i).sort((a, b) => prio[b] - prio[a]);

        const factible = (p, t, h) => !tl.enBloqueo(t) && tl.descansoOk([p.local, p.visitante], t, h) && t + h * H <= limiteSig;
        const adj72 = [], adj48 = [];
        jor.partidos.forEach(p => {
            const a = [], b = [];
            inst.forEach((s, i) => { if (factible(p, s.t, horas)) a.push(i); if (factible(p, s.t, horasExt)) b.push(i); });
            adj72.push(a); adj48.push(b);
        });
        const fv = jor.partidos.map(p => ({ vie: viernes.get(String(p.local)) + viernes.get(String(p.visitante)), lun: lunes.get(String(p.local)) + lunes.get(String(p.visitante)) }));
        const { instDe, reducido } = asignarOptimo(M, inst, adj72, adj48, prio, prng, fv);
        if (debug) debug({ jornada: jor.jornada, partidos: jor.partidos, prio, adj72, inst, instDe, orden, prime });

        const ocupadas = new Set(Array.from(instDe).filter(i => i >= 0));
        jor.partidos.forEach((p, i) => {
            let estado = 'programado', desc = false, t;
            if (instDe[i] >= 0) {
                t = inst[instDe[i]].t;
                if (reducido[i]) { desc = true; informe.reducidos++; }
            } else {                                            // peor caso: mejor franja aunque viole descanso
                let mejor = null;
                for (let j = 0; j < inst.length; j++) {
                    if (inst[j].obl && ocupadas.has(j)) continue;                // nunca un 2º partido en la franja única de viernes/lunes
                    const hh = Math.min(...[p.local, p.visitante].map(e => tl.vecinosEnVentana(e, inst[j].t, horas).length ? 0 : 99));
                    const libre = ocupadas.has(j) ? 0 : 1;
                    const sc = hh * 10 + libre;
                    if (!mejor || sc > mejor.sc) mejor = { j, sc };
                }
                t = inst[mejor.j].t; estado = 'conflicto_sin_resolver'; desc = true; informe.sinResolver++;
            }
            const part = { id: `${idPrefijo}-${jor.jornada}-${i}`, competicionId, tipo: 'LIGA', jornada: jor.jornada, vuelta: jor.vuelta,
                local: p.local, visitante: p.visitante, fecha: new Date(t), fijo: false, estado, descansoReducido: desc };
            tl.agregar(part); partidos.push(part);
            const val = inst[instDe[i] >= 0 ? instDe[i] : 0].valor;
            if (instDe[i] >= 0 && val >= VALOR_PRIME) { prime.set(String(p.local), prime.get(String(p.local)) + 1); prime.set(String(p.visitante), prime.get(String(p.visitante)) + 1); }
            const dsem = new Date(t).getUTCDay();
            if (dsem === 5) { viernes.set(String(p.local), viernes.get(String(p.local)) + 1); viernes.set(String(p.visitante), viernes.get(String(p.visitante)) + 1); }
            if (dsem === 1 && per.tipo === 'FDS') { lunes.set(String(p.local), lunes.get(String(p.local)) + 1); lunes.set(String(p.visitante), lunes.get(String(p.visitante)) + 1); }
        });
    });
    const pv = [...prime.values()], vv = [...viernes.values()], lv = [...lunes.values()];
    informe.primePorEquipo = { min: Math.min(...pv), max: Math.max(...pv) };
    informe.viernesPorEquipo = { min: Math.min(...vv), max: Math.max(...vv) };
    informe.lunesPorEquipo = { min: Math.min(...lv), max: Math.max(...lv) };
    informe.metricasLV = rr.metricas;
    return { partidos, informe };
}

/**
 * @param {object} cfg
 * @param {Array}  cfg.equipos   ids o {id, reputacion}
 * @param {number} cfg.anioInicio
 * @param {LineaTemporal} cfg.timeline   ya con fijos y bloqueos cargados
 * @param {1|2|'auto'} [cfg.vueltas='auto']
 */
function planificarLiga(cfg) {
    const { equipos, anioInicio, timeline: tl, vueltas = 'auto', semilla = Date.now(), idPrefijo = 'liga', competicionId = null,
            maxIntersemanales = 12, semanasSinMid = [], ultimaSimultanea = true, intentos = 8,
            horas = REGLAS.descansoHoras, horasExt = REGLAS.descansoExtremoHoras,
            plantillaFDS = PLANTILLA_FDS, plantillaMID = PLANTILLA_MID,
            partidoViernes = true, lunesDesdeEquipos = 20 } = cfg;
    const ids = equipos.map(e => (typeof e === 'object' ? e.id : e));
    const rep = new Map(equipos.map(e => [String(typeof e === 'object' ? e.id : e), (typeof e === 'object' && e.reputacion) || 50]));
    const ventana = cfg.ventana || ventanaTemporada(anioInicio);
    const N = ids.length, m = N + (N % 2), porVuelta = m - 1;

    const usaLunes = N >= lunesDesdeEquipos;                       // ligas pequeñas: sin franja de lunes
    const periodos = construirPeriodos(ventana, usaLunes ? plantillaFDS : plantillaFDS.filter(s => s.off < 7), plantillaMID);
    evaluarPeriodos(periodos, ids, tl, horas);
    const nFDS = periodos.filter(p => p.tipo === 'FDS' && p.usable).length;
    const nMID = periodos.filter(p => p.tipo === 'MID' && p.usable && !enRangos(p, semanasSinMid)).length;
    const capacidad = nFDS + Math.min(nMID, maxIntersemanales);

    let v;
    if (vueltas === 'auto') v = porVuelta * 2 <= capacidad ? 2 : porVuelta <= capacidad ? 1 : null;
    else v = porVuelta * vueltas <= capacidad ? vueltas : null;
    if (v === null) throw err('CAPACIDAD_INSUFICIENTE', `liga: ${N} equipos necesitan ${porVuelta * (vueltas === 'auto' ? 1 : vueltas)} jornadas y la ventana admite ${capacidad}`, { capacidad });

    const prngSel = crearPRNG(semilla);
    const elegidos = seleccionarPeriodos(periodos, porVuelta * v, { maxInter: maxIntersemanales, sinMid: semanasSinMid, prng: prngSel });
    const base = { ids, rep, tl, vueltas: v, elegidos, horas, horasExt, ultimaSimultanea, idPrefijo, competicionId, ventana, debug: cfg.debug,
                   usaViernes: partidoViernes, usaLunes };

    // Varias semillas del round-robin/asignación; se conserva la de menor coste (transaccional sobre la línea temporal)
    const coste = r => r.informe.sinResolver * 1000 + r.informe.reducidos * 10 +
        2 * (r.informe.primePorEquipo.max - r.informe.primePorEquipo.min) + r.informe.viernesPorEquipo.max + r.informe.lunesPorEquipo.max;
    let mejor = null;
    const semillas = Array.from({ length: intentos }, (_, k) => prngSel.int(2 ** 31) + k);
    for (const s of semillas) {
        const r = planificarUnaVez(base, s);
        r.semilla = s;
        if (!mejor || coste(r) < coste(mejor)) { if (mejor) {/* descartado abajo */} mejor = { ...r, semilla: s }; }
        r.partidos.forEach(p => tl.quitar(p.id));
    }
    const final = planificarUnaVez(base, mejor.semilla);
    return finalizar(final, v, capacidad, nFDS, nMID, elegidos);
}

function finalizar(r, vueltas, capacidad, nFDS, nMID, elegidos) {
    r.informe.vueltas = vueltas; r.informe.capacidad = capacidad; r.informe.fdsUsables = nFDS; r.informe.midUsables = nMID;
    r.informe.semanasLibres = nFDS - r.informe.fds;
    r.informe.primera = new Date(Math.min(...r.partidos.map(p => +p.fecha)));
    r.informe.ultima = new Date(Math.max(...r.partidos.map(p => +p.fecha)));
    return r;
}

module.exports = { planificarLiga, hungaro, PLANTILLA_FDS, PLANTILLA_MID };