'use strict';
/**
 * Round-robin asimétrico con alternancia local/visitante equilibrada.
 *
 * 1ª vuelta : método del círculo (Berger) + orientación de Schreuder/de Werra
 *             => N-2 breaks (mínimo teórico), ninguna racha > 2.
 * 2ª vuelta : mismos cruces por jornada con localía invertida, pero las JORNADAS se
 *             reordenan (rotación/barajado + búsqueda local) minimizando rachas L/V.
 *             El orden de rivales NO es un espejo de la 1ª.
 *
 * Funciones puras: sin BD, sin fechas. Entrada: ids opacos. Salida: rondas.
 */
const { crearPRNG } = require('../core/prng');

const BYE = Symbol('BYE');

/** Factorización canónica de K_m (m par). Devuelve rondas de {l, v} sobre índices 0..m-1. */
function circuloCanonico(m) {
    const rondas = [];
    for (let r = 0; r < m - 1; r++) {
        const ronda = [r % 2 === 0 ? { l: m - 1, v: r } : { l: r, v: m - 1 }];
        for (let k = 1; k < m / 2; k++) {
            const a = (r + k) % (m - 1);
            const b = (((r - k) % (m - 1)) + (m - 1)) % (m - 1);
            ronda.push(k % 2 === 1 ? { l: a, v: b } : { l: b, v: a });
        }
        rondas.push(ronda);
    }
    return rondas;
}

/**
 * Representación compacta: dir[r][t] = +1 local, -1 visitante, 0 descansa (BYE).
 */
function matrizDirecciones(rondas, m) {
    return rondas.map(ronda => {
        const d = new Int8Array(m);
        for (const p of ronda) { d[p.l] = 1; d[p.v] = -1; }
        return d;
    });
}

/**
 * Coste incremental de una secuencia de rondas a continuación de un estado previo.
 * Rachas: 2 seguidos = 1 (un break), 3 = +8, >3 = +100/extra, > maxRunDuro = +10000.
 */
function costeOrden(dirs, orden, estado0, maxRunDuro, signo) {
    const m = estado0.last.length;
    const last = estado0.last.slice(), run = estado0.run.slice();
    let coste = 0;
    for (let i = 0; i < orden.length; i++) {
        const d = dirs[orden[i]];
        for (let t = 0; t < m; t++) {
            const x = d[t] * signo;
            if (x === 0) continue;
            if (x === last[t]) {
                run[t]++;
                const rl = run[t];
                coste += rl === 2 ? 1 : rl === 3 ? 8 : 100;
                if (rl > maxRunDuro) coste += 10000;
            } else { last[t] = x; run[t] = 1; }
        }
    }
    return coste;
}

function estadoTrasRondas(dirs, m) {
    const last = new Int8Array(m), run = new Int16Array(m);
    for (const d of dirs) for (let t = 0; t < m; t++) {
        const x = d[t]; if (x === 0) continue;
        if (x === last[t]) run[t]++; else { last[t] = x; run[t] = 1; }
    }
    return { last, run };
}

function costeGapOrden(orden, R, gapMin) {
    let c = 0;
    for (let pos = 0; pos < orden.length; pos++) {
        const gap = R + pos - orden[pos];           // ida en ronda orden[pos]; vuelta en R+pos
        if (gap < gapMin) c += 500 * (gapMin - gap);
    }
    return c;
}

/**
 * 2ª vuelta: mismos cruces por ronda con localía invertida; se reordenan las jornadas
 * (NO es espejo) minimizando rachas L/V a lo largo de toda la temporada.
 */
function generarVueltaAsimetrica(rondas1, m, prng, opts) {
    const { maxRunDuro, gapMin, restarts, iteraciones } = opts;
    const R = rondas1.length;
    const dirs = matrizDirecciones(rondas1, m);
    const estado0 = estadoTrasRondas(dirs, m);
    const evaluar = (o) => costeOrden(dirs, o, estado0, maxRunDuro, -1) + costeGapOrden(o, R, gapMin);
    const identidad = Array.from({ length: R }, (_, i) => i);

    let mejor = null;
    const considerar = (orden, coste) => { if (!mejor || coste < mejor.coste) mejor = { coste, orden: orden.slice() }; };

    // Candidatos estructurados: rotaciones y rotaciones invertidas (excluye identidad = espejo exacto)
    const candidatos = [];
    for (let s = 1; s < R; s++) {
        const rot = identidad.map((_, i) => (i + s) % R);
        candidatos.push(rot, rot.slice().reverse());
    }
    for (let k = 0; k < restarts; k++) candidatos.push(prng.shuffle(identidad));
    candidatos.sort((a, b) => evaluar(a) - evaluar(b));

    for (const inicio of candidatos.slice(0, Math.max(6, restarts >> 2))) {
        const orden = inicio.slice();
        let c = evaluar(orden);
        for (let it = 0; it < iteraciones && c > 0; it++) {
            const i = prng.int(R), j = prng.int(R);
            if (i === j) continue;
            [orden[i], orden[j]] = [orden[j], orden[i]];
            const cn = evaluar(orden);
            if (cn <= c) c = cn; else [orden[i], orden[j]] = [orden[j], orden[i]];
        }
        considerar(orden, c);
        if (mejor.coste <= 2) break;
    }
    // Garantía anti-espejo: si el óptimo es la identidad, rompe con un swap de menor coste.
    if (mejor.orden.every((v, i) => v === i)) {
        let alt = null;
        for (let i = 0; i < R - 1; i++) {
            const o = mejor.orden.slice(); [o[i], o[i + 1]] = [o[i + 1], o[i]];
            const c = evaluar(o); if (!alt || c < alt.coste) alt = { coste: c, orden: o };
        }
        mejor = alt;
    }
    // Reconstruir rondas de vuelta con localía invertida
    const rondas = mejor.orden.map(r => rondas1[r].map(p => ({ l: p.v, v: p.l })));
    return { coste: mejor.coste, rondas, orden: mejor.orden };
}

/**
 * @param {Array} equipos  ids opacos (strings/ObjectId). N cualquiera >= 2.
 * @param {object} [o]
 * @param {number} [o.vueltas=2]      1 | 2
 * @param {number|string} [o.semilla]
 * @param {number} [o.maxRunDuro=3]   racha máxima admitida (L o V) en toda la temporada
 * @param {number} [o.gapMin=5]       rondas mínimas entre un partido y su revancha
 */
function generarRoundRobin(equipos, o = {}) {
    const { vueltas = 2, semilla = Date.now(), maxRunDuro = 3, gapMin = 5, restarts = 40, iteraciones = 4000 } = o;
    if (!Array.isArray(equipos) || equipos.length < 2) throw new Error('roundRobin: se necesitan al menos 2 equipos');
    if (new Set(equipos.map(String)).size !== equipos.length) throw new Error('roundRobin: equipos duplicados');
    if (![1, 2].includes(vueltas)) throw new Error('roundRobin: vueltas debe ser 1 o 2');

    const prng = crearPRNG(semilla);
    // Barajar quién ocupa cada posición: ninguna posición (pivote) queda siempre igual.
    const barajados = prng.shuffle(equipos);
    const impar = barajados.length % 2 === 1;
    const slots = impar ? [...barajados, BYE] : barajados;
    const m = slots.length;

    const ida = circuloCanonico(m);
    let rondas = ida;
    let diag = { costeVuelta: 0 };
    if (vueltas === 2) {
        const v = generarVueltaAsimetrica(ida, m, prng, { maxRunDuro, gapMin: Math.min(gapMin, m - 2), restarts, iteraciones });
        rondas = [...ida, ...v.rondas];
        diag.costeVuelta = v.coste; diag.ordenVuelta = v.orden;
    }

    const salida = rondas.map((ronda, idx) => {
        const partidos = [];
        let descansa = null;
        for (const p of ronda) {
            const L = slots[p.l], V = slots[p.v];
            if (L === BYE) descansa = V; else if (V === BYE) descansa = L;
            else partidos.push({ local: L, visitante: V });
        }
        return { jornada: idx + 1, vuelta: idx < m - 1 ? 1 : 2, partidos, descansa };
    });

    return { jornadas: salida, metricas: calcularMetricas(salida, equipos), diag };
}

/** Auditoría independiente: se usa en tests y como guarda en producción. */
function calcularMetricas(jornadas, equipos) {
    const seq = new Map(equipos.map(e => [String(e), []]));
    for (const j of jornadas) for (const p of j.partidos) {
        seq.get(String(p.local)).push('L'); seq.get(String(p.visitante)).push('V');
    }
    let maxRun = 0, breaks = 0, rachas3 = 0;
    for (const s of seq.values()) {
        let run = 1;
        for (let i = 1; i <= s.length; i++) {
            if (i < s.length && s[i] === s[i - 1]) { run++; breaks++; continue; }
            if (run >= 3) rachas3++;
            maxRun = Math.max(maxRun, run); run = 1;
        }
    }
    return { maxRun, breaks, rachas3 };
}

/** Lanza si el calendario viola una invariante dura. */
function validarRoundRobin(jornadas, equipos, vueltas) {
    const N = equipos.length, m = N + (N % 2);
    const vistas = new Map();
    for (const j of jornadas) {
        const enJornada = new Set();
        for (const p of j.partidos) {
            for (const t of [String(p.local), String(p.visitante)]) {
                if (enJornada.has(t)) throw new Error(`J${j.jornada}: ${t} juega dos veces`);
                enJornada.add(t);
            }
            const k = `${p.local}>${p.visitante}`;
            if (vistas.has(k)) throw new Error(`Partido repetido ${k}`);
            vistas.set(k, j.jornada);
        }
    }
    const esperados = N * (N - 1) * (vueltas === 2 ? 1 : 0.5);
    if (vistas.size !== esperados) throw new Error(`Partidos ${vistas.size} != ${esperados}`);
    if (vueltas === 1) {
        for (const k of vistas.keys()) { const [a, b] = k.split('>'); if (vistas.has(`${b}>${a}`)) throw new Error(`Par ${a}-${b} dos veces en vuelta única`); }
    }
    if (jornadas.length !== (m - 1) * vueltas) throw new Error('Nº de jornadas incorrecto');
    return true;
}

module.exports = { generarRoundRobin, validarRoundRobin, calcularMetricas, circuloCanonico };
