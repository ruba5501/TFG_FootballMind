'use strict';
/**
 * Round-robin asimétrico con alternancia local/visitante equilibrada.
 *
 * 1ª vuelta : método del círculo (Berger) + orientación de Schreuder/de Werra
 *             => N-2 breaks (mínimo teórico), ninguna racha > 2.
 * 2ª vuelta : mismos cruces que la ida con la localía INVERTIDA (A-B en casa de A
 *             en la ida => B-A en casa de B en la vuelta), pero las JORNADAS se
 *             reordenan de forma desordenada mediante recocido simulado que minimiza:
 *               - rachas L/V a lo largo de toda la temporada (ida + vuelta),
 *               - revanchas demasiado próximas (gapMin; nunca jornadas consecutivas),
 *               - "parecido" con la ida: se penaliza que dos jornadas consecutivas de la
 *                 vuelta sean consecutivas en la ida (cubre desplazamientos cíclicos,
 *                 espejos e inversiones).
 *
 * Funciones puras: sin BD, sin fechas. Entrada: ids opacos. Salida: rondas.
 */
const { crearPRNG } = require('../core/prng');

const BYE = Symbol('BYE');

/** Pesos de la función de coste (el orden de magnitud define las prioridades). */
const PESO = {
    break: 1,          // 2 seguidos en la misma condición
    racha3: 40,        // 3 seguidos (se evita casi siempre)
    rachaMas: 400,     // 4 o más seguidos
    rachaDura: 10000,  // supera maxRunDuro
    gap: 500,          // por cada jornada que falta para llegar a gapMin
    adyacencia: 6      // por cada par de jornadas de vuelta que repite adyacencia de la ida
};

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

/** Representación compacta: dir[r][t] = +1 local, -1 visitante, 0 descansa (BYE). */
function matrizDirecciones(rondas, m) {
    return rondas.map(ronda => {
        const d = new Int8Array(m);
        for (const p of ronda) { d[p.l] = 1; d[p.v] = -1; }
        return d;
    });
}

/** Estado (última condición y longitud de racha) de cada equipo tras jugar `dirs`. */
function estadoTrasRondas(dirs, m) {
    const last = new Int8Array(m), run = new Int16Array(m);
    for (const d of dirs) for (let t = 0; t < m; t++) {
        const x = d[t]; if (x === 0) continue;
        if (x === last[t]) run[t]++; else { last[t] = x; run[t] = 1; }
    }
    return { last, run };
}

/**
 * Evaluador del coste de un orden de jornadas de la vuelta (localía invertida),
 * encadenado al estado final de la ida. Reutiliza buffers: sin alocaciones por llamada.
 */
function crearEvaluador(dirs, m, estado0, R, { maxRunDuro, gapMin }) {
    const last = new Int8Array(m), run = new Int16Array(m);
    const penalizaAdyacencia = R >= 5;   // en ligas diminutas no hay margen para "desordenar"
    return function evaluar(orden) {
        last.set(estado0.last); run.set(estado0.run);
        let coste = 0;
        for (let i = 0; i < R; i++) {
            const d = dirs[orden[i]];
            for (let t = 0; t < m; t++) {
                const x = -d[t];                       // localía invertida respecto a la ida
                if (x === 0) continue;
                if (x === last[t]) {
                    const rl = ++run[t];
                    coste += rl === 2 ? PESO.break : rl === 3 ? PESO.racha3 : PESO.rachaMas;
                    if (rl > maxRunDuro) coste += PESO.rachaDura;
                } else { last[t] = x; run[t] = 1; }
            }
            // Revancha: ida en jornada orden[i]; vuelta en jornada R+i.
            const gap = R + i - orden[i];
            if (gap < gapMin) coste += PESO.gap * (gapMin - gap);
            // Parecido con la ida: jornadas contiguas de la vuelta que ya eran contiguas en la ida.
            if (penalizaAdyacencia && i > 0) {
                const dl = Math.abs(orden[i] - orden[i - 1]);
                if (dl === 1 || dl === R - 1) coste += PESO.adyacencia;
            }
        }
        return coste;
    };
}

/** Recocido simulado sobre permutaciones de jornadas (movimiento: intercambio de 2). */
function recocido(evaluar, R, prng, iteraciones, inicial) {
    const orden = inicial.slice();
    let c = evaluar(orden);
    let mejor = orden.slice(), cm = c;
    const T0 = 6, T1 = 0.05;
    for (let it = 0; it < iteraciones; it++) {
        const i = prng.int(R), j = prng.int(R);
        if (i === j) continue;
        const T = T0 * Math.pow(T1 / T0, it / iteraciones);
        [orden[i], orden[j]] = [orden[j], orden[i]];
        const cn = evaluar(orden);
        const delta = cn - c;
        if (delta <= 0 || prng.next() < Math.exp(-delta / T)) {
            c = cn;
            if (c < cm) { cm = c; mejor = orden.slice(); }
        } else {
            [orden[i], orden[j]] = [orden[j], orden[i]];
        }
    }
    return { coste: cm, orden: mejor };
}

/**
 * 2ª vuelta: mismos cruces por ronda con localía invertida; se reordenan las jornadas
 * (NO es espejo ni rotación) minimizando rachas L/V a lo largo de toda la temporada.
 */
function generarVueltaAsimetrica(rondas1, m, prng, opts) {
    const { maxRunDuro, gapMin, restarts, iteraciones } = opts;
    const R = rondas1.length;
    const dirs = matrizDirecciones(rondas1, m);
    const estado0 = estadoTrasRondas(dirs, m);
    const evaluar = crearEvaluador(dirs, m, estado0, R, { maxRunDuro, gapMin });
    const identidad = Array.from({ length: R }, (_, i) => i);

    let mejor;
    if (R === 1) {
        // N=2: un único cruce; no existe otro orden posible.
        mejor = { coste: evaluar(identidad), orden: identidad.slice() };
    } else {
        for (let k = 0; k < restarts; k++) {
            const r = recocido(evaluar, R, prng, iteraciones, prng.shuffle(identidad));
            if (!mejor || r.coste < mejor.coste) mejor = r;
        }
        // Garantía anti-espejo: si el óptimo fuese la identidad, rompe con el swap de menor coste.
        if (mejor.orden.every((v, i) => v === i)) {
            let alt = null;
            for (let i = 0; i < R - 1; i++) for (let j = i + 1; j < R; j++) {
                const o = mejor.orden.slice(); [o[i], o[j]] = [o[j], o[i]];
                const c = evaluar(o);
                if (!alt || c < alt.coste) alt = { coste: c, orden: o };
            }
            mejor = alt;
        }
    }
    // Reconstruir rondas de vuelta con localía invertida
    const rondas = mejor.orden.map(r => rondas1[r].map(p => ({ l: p.v, v: p.l })));
    return { coste: mejor.coste, rondas, orden: mejor.orden };
}

/**
 * @param {Array} equipos  ids opacos (strings/ObjectId). N cualquiera >= 2.
 * @param {object} [o]
 * @param {number} [o.vueltas=2]       1 | 2
 * @param {number|string} [o.semilla]
 * @param {number} [o.maxRunDuro=3]    racha máxima admitida (L o V) en toda la temporada
 * @param {number} [o.gapMin=5]        jornadas mínimas entre un partido y su revancha (>=2 evita consecutivas)
 * @param {number} [o.restarts=8]      reinicios del recocido
 * @param {number} [o.iteraciones=15000] iteraciones por reinicio
 */
function generarRoundRobin(equipos, o = {}) {
    const { vueltas = 2, semilla = Date.now(), maxRunDuro = 3, gapMin = 5, restarts = 8, iteraciones = 15000 } = o;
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
        const v = generarVueltaAsimetrica(ida, m, prng, {
            maxRunDuro, gapMin: Math.min(gapMin, m - 2), restarts, iteraciones
        });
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