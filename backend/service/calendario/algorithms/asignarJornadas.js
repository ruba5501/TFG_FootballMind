'use strict';
/**
 * Asigna cada partido de un grafo regular a una jornada (1..J) de modo que
 * cada equipo juega EXACTAMENTE una vez por jornada, y optimiza la alternancia L/V.
 * Sustituye al modelo CP-SAT de sorteo_uefa.py.
 *
 *  1) Coloreado de aristas con J colores (voraz aleatorio + reparación por cadena de Kempe).
 *  2) Optimización de rachas L/V con movimientos de Kempe (preservan la validez del coloreado)
 *     y permutaciones de jornadas.
 */
const { crearPRNG } = require('../core/prng');

function _asignarUnaVez(partidos, numJornadas, { semilla, iteraciones, maxRunDuro, reinicios }) {
    const J = numJornadas;
    const idsEq = [...new Set(partidos.flatMap(p => [String(p.local), String(p.visitante)]))];
    const V = idsEq.length, E = partidos.length;
    const idx = new Map(idsEq.map((id, i) => [id, i]));
    const eu = Int32Array.from(partidos, p => idx.get(String(p.local)));
    const ev = Int32Array.from(partidos, p => idx.get(String(p.visitante)));
    const grado = new Int32Array(V);
    for (let e = 0; e < E; e++) { grado[eu[e]]++; grado[ev[e]]++; }
    for (let v = 0; v < V; v++) if (grado[v] !== J) throw Object.assign(new Error(`jornadas: ${idsEq[v]} juega ${grado[v]} partidos y hay ${J} jornadas`), { code: 'NO_REGULAR' });

    const prngBase = crearPRNG(semilla);
    const otro = (e, v) => (eu[e] === v ? ev[e] : eu[e]);

    let color, at, prng;
    const reset = () => { color = new Int32Array(E).fill(-1); at = new Int32Array(V * J).fill(-1); };
    const poner = (e, c) => { color[e] = c; at[eu[e] * J + c] = e; at[ev[e] * J + c] = e; };
    const quitar = (e) => { const c = color[e]; at[eu[e] * J + c] = -1; at[ev[e] * J + c] = -1; color[e] = -1; };

    const colorear = () => {
        reset();
        for (const e of prng.shuffle(Array.from({ length: E }, (_, i) => i))) {
            const u = eu[e], v = ev[e];
            const comunes = [];
            let libreU = -1, libreV = -1;
            for (let c = 0; c < J; c++) {
                const fu = at[u * J + c] < 0, fv = at[v * J + c] < 0;
                if (fu && fv) comunes.push(c);
                if (fu && libreU < 0) libreU = c;
                if (fv && libreV < 0) libreV = c;
            }
            if (comunes.length) { poner(e, comunes[prng.int(comunes.length)]); continue; }
            // Reparación: probar cadenas de Kempe (a libre en u, b libre en v) desde ambos extremos.
            const libresU = [], libresV = [];
            for (let c = 0; c < J; c++) { if (at[u * J + c] < 0) libresU.push(c); if (at[v * J + c] < 0) libresV.push(c); }
            let reparado = false;
            const pares = [];
            for (const a of libresU) for (const b of libresV) pares.push([a, b]);
            for (const [a, b] of prng.shuffle(pares)) {
                for (const [inicio, fin, ca, cb] of prng.shuffle([[v, u, a, b], [u, v, b, a]])) {
                    // cadena desde `inicio` con colores alternos (ca primero); `fin` es el otro extremo de e
                    const camino = []; let cur = inicio, col = ca;
                    for (;;) { const ed = at[cur * J + col]; if (ed < 0) break; camino.push(ed); cur = otro(ed, cur); col = col === ca ? cb : ca; }
                    if (cur === fin) continue;
                    const nuevos = camino.map(ed => (color[ed] === ca ? cb : ca));
                    camino.forEach(quitar);
                    camino.forEach((ed, i) => poner(ed, nuevos[i]));
                    poner(e, ca);                                   // ca queda libre en ambos extremos
                    reparado = true; break;
                }
                if (reparado) break;
            }
            if (!reparado) return false;
        }
        return true;
    };

    let ok = false;
    for (let r = 0; r < reinicios && !ok; r++) { prng = prngBase.fork(r); ok = colorear(); }
    if (!ok) throw Object.assign(new Error('jornadas: no se encontró un coloreado válido'), { code: 'SIN_COLOREADO' });

    // ---- Optimización de alternancia local/visitante ----
    const costeV = (v) => {
        let c = 0, ultimo = 0, run = 0;
        for (let j = 0; j < J; j++) {
            const ed = at[v * J + j], loc = eu[ed] === v ? 1 : -1;
            if (loc === ultimo) { run++; c += run === 2 ? 1 : run === 3 ? 8 : 100; if (run > maxRunDuro) c += 10000; }
            else { ultimo = loc; run = 1; }
        }
        return c;
    };
    const costes = new Float64Array(V); let total = 0;
    for (let v = 0; v < V; v++) { costes[v] = costeV(v); total += costes[v]; }

    const swapKempe = (aristas, a, b) => {
        const nuevos = aristas.map(ed => (color[ed] === a ? b : a));
        aristas.forEach(quitar); aristas.forEach((ed, i) => poner(ed, nuevos[i]));
    };
    const componente = (e0, a, b) => {
        const en = new Set([e0]), cola = [e0], verts = new Set();
        while (cola.length) {
            const e = cola.pop();
            for (const v of [eu[e], ev[e]]) {
                verts.add(v);
                for (const c of [a, b]) { const ed = at[v * J + c]; if (ed >= 0 && !en.has(ed)) { en.add(ed); cola.push(ed); } }
            }
        }
        return { aristas: [...en], verts: [...verts] };
    };

    let mejorTotal = total, mejorColor = color.slice();
    const T0 = 2.0, T1 = 0.05;
    for (let it = 0; it < iteraciones && mejorTotal > 0; it++) {
        const T = T0 * Math.pow(T1 / T0, it / iteraciones);
        const acepta = (delta) => delta <= 0 || prng.next() < Math.exp(-delta / T);
        if (prng.next() < 0.9) {
            const e = prng.int(E), a = color[e]; let b = prng.int(J - 1); if (b >= a) b++;
            const { aristas, verts } = componente(e, a, b);
            swapKempe(aristas, a, b);
            let delta = 0; const nuevos = verts.map(v => costeV(v));
            verts.forEach((v, i) => { delta += nuevos[i] - costes[v]; });
            if (acepta(delta)) { verts.forEach((v, i) => { costes[v] = nuevos[i]; }); total += delta; }
            else swapKempe(aristas, a, b);
        } else {
            const c1 = prng.int(J); let c2 = prng.int(J - 1); if (c2 >= c1) c2++;
            const todas = []; for (let e = 0; e < E; e++) if (color[e] === c1 || color[e] === c2) todas.push(e);
            swapKempe(todas, c1, c2);
            const nuevos = new Float64Array(V); let nt = 0;
            for (let v = 0; v < V; v++) { nuevos[v] = costeV(v); nt += nuevos[v]; }
            if (acepta(nt - total)) { costes.set(nuevos); total = nt; } else swapKempe(todas, c1, c2);
        }
        if (total < mejorTotal) { mejorTotal = total; mejorColor = color.slice(); }
    }
    color = mejorColor; total = mejorTotal;

    const resultado = partidos.map((p, e) => ({ ...p, jornada: color[e] + 1 }));
    return { partidos: resultado, costeRachas: total };
}

/**
 * Objetivo: racha L/V <= 2 para todos; si tras `intentos` semillas internas no se logra, relaja a <= 3.
 * La localía de cada partido la fija el sorteo, por eso queda un suelo de ~1,5 repeticiones por equipo.
 */
function asignarJornadas(partidos, numJornadas, { semilla = Date.now(), iteraciones = 120000, reinicios = 200, intentos = 4 } = {}) {
    const base = crearPRNG(semilla);
    let ultimo = null;
    for (const maxRunDuro of [2, 3]) {
        for (let k = 0; k < intentos; k++) {
            const r = _asignarUnaVez(partidos, numJornadas, { semilla: base.int(2 ** 31), iteraciones, maxRunDuro, reinicios });
            r.maxRunObjetivo = maxRunDuro;
            if (r.costeRachas < 10000) return r;
            ultimo = r;
        }
    }
    return ultimo;     // peor caso: devuelve el mejor intento (el auditor reportará la racha real)
}

/** Auditoría: cada equipo exactamente una vez por jornada; métricas L/V. */
function auditarJornadas(partidos, J) {
    const seq = new Map(); let maxRun = 0, repeticiones = 0;
    for (const p of partidos) {
        if (!(p.jornada >= 1 && p.jornada <= J)) throw new Error('jornada fuera de rango');
        for (const [t, loc] of [[String(p.local), 1], [String(p.visitante), 0]]) {
            if (!seq.has(t)) seq.set(t, new Array(J + 1).fill(null));
            if (seq.get(t)[p.jornada] !== null) throw new Error(`${t} juega dos veces en la jornada ${p.jornada}`);
            seq.get(t)[p.jornada] = loc;
        }
    }
    for (const [t, s] of seq) {
        let run = 1;
        for (let j = 1; j <= J; j++) {
            if (s[j] === null) throw new Error(`${t} no juega la jornada ${j}`);
            if (j > 1 && s[j] === s[j - 1]) { run++; repeticiones++; } else run = 1;
            maxRun = Math.max(maxRun, run);
        }
    }
    return { maxRun, repeticiones };
}

module.exports = { asignarJornadas, auditarJornadas };
