'use strict';
/**
 * Sorteo de fase de liga estilo suizo (Champions/Europa/Conference).
 * Sustituye a ejecutarSorteoRecursivo + equilibrarLocalias + el solver de Python para el emparejamiento.
 *
 *  - rivalesPorBombo = 2 : 2 rivales de CADA bombo, uno en casa y uno fuera (UCL/UEL: 8 partidos, 4L/4V exactos).
 *  - rivalesPorBombo = 1 : 1 rival de cada bombo (UECL: 6 partidos); orientación euleriana => 3L/3V exactos.
 *  Restricciones: nunca mismo país; máx. `maxMismoPais` rivales de un mismo país; sin repetir pareja.
 *
 * Método: CSP sobre "huecos" (equipo, bombo, rol) con MRV (variable más restringida),
 * comprobación hacia delante y reinicios aleatorios con presupuesto de nodos. Determinista por semilla.
 * Si no hay solución lanza un error con diagnóstico (nunca devuelve un sorteo vacío en silencio).
 */
const { crearPRNG } = require('../core/prng');
const { construirBombos } = require('./bombos');

function sortearSuizo(equipos, cfg = {}) {
    const { numBombos = 4, rivalesPorBombo = 2, maxMismoPais = 2, semilla = Date.now(),
            maxReinicios = 400, maxNodosPorIntento = 3000, forzadosBombo1 = [] } = cfg;
    if (![1, 2].includes(rivalesPorBombo)) throw Object.assign(new Error('swiss: rivalesPorBombo debe ser 1 o 2'), { code: 'CONFIG' });
    if (new Set(equipos.map(e => String(e.id))).size !== equipos.length) throw Object.assign(new Error('swiss: ids duplicados'), { code: 'CONFIG' });
    if (equipos.some(e => !e.pais)) throw Object.assign(new Error('swiss: todos los equipos necesitan país'), { code: 'CONFIG' });

    const bombos = construirBombos(equipos, numBombos, { forzadosBombo1 });
    const n = equipos.length, K = rivalesPorBombo, dirigido = K === 2;

    // Índices compactos
    const ids = [], pot = [], paisNom = [];
    bombos.forEach((b, q) => b.forEach(e => { ids.push(e.id); pot.push(q); paisNom.push(e.pais); }));
    const paises = [...new Set(paisNom)], P = paises.length;
    const pais = paisNom.map(p => paises.indexOf(p));
    const miembros = bombos.map((b, q) => b.map(e => ids.indexOf(e.id)));

    // Diagnóstico previo barato: ¿algún equipo no puede llenar un bombo por país?
    for (let t = 0; t < n; t++) for (let q = 0; q < numBombos; q++) {
        const posibles = miembros[q].filter(u => u !== t && pais[u] !== pais[t]).length;
        if (posibles < K) throw Object.assign(new Error(`swiss: ${ids[t]} (${paisNom[t]}) no tiene ${K} rivales válidos en el bombo ${q + 1}`), { code: 'INFACTIBLE_BOMBO' });
    }

    const prngBase = crearPRNG(semilla);
    let nodosTotales = 0;

    for (let intento = 0; intento < maxReinicios; intento++) {
        const prng = prngBase.fork(intento);
        const S = n * numBombos * K;
        const libre = new Uint8Array(S).fill(1);
        const pairUsed = new Uint8Array(n * n);
        const cnt = new Uint8Array(n * P);
        const pila = [];                    // [slot, slotPareja, t, u, k]
        let nodos = 0, abortado = false;
        const buf = new Int32Array(64);

        const candidatos = (s, out) => {
            const k = s % K, q = Math.floor(s / K) % numBombos, t = Math.floor(s / (K * numBombos));
            const comp = dirigido ? 1 - k : 0;
            let c = 0;
            for (const u of miembros[q]) {
                if (u === t || pais[u] === pais[t] || pairUsed[t * n + u]) continue;
                if (!libre[(u * numBombos + pot[t]) * K + comp]) continue;
                if (cnt[t * P + pais[u]] >= maxMismoPais || cnt[u * P + pais[t]] >= maxMismoPais) continue;
                out[c++] = u;
            }
            return c;
        };

        const dfs = () => {
            if (++nodos > maxNodosPorIntento) { abortado = true; return false; }
            let mejor = -1, mejorC = 1e9, empates = 0;
            for (let s = 0; s < S; s++) {
                if (!libre[s]) continue;
                const c = candidatos(s, buf);
                if (c === 0) return false;                       // comprobación hacia delante
                if (c < mejorC) { mejor = s; mejorC = c; empates = 1; }
                else if (c === mejorC && prng.next() < 1 / ++empates) mejor = s;
            }
            if (mejor === -1) return true;                       // todos emparejados
            const k = mejor % K, q = Math.floor(mejor / K) % numBombos, t = Math.floor(mejor / (K * numBombos));
            const comp = dirigido ? 1 - k : 0;
            const c = candidatos(mejor, buf);
            const cand = prng.shuffle(Array.from(buf.subarray(0, c)));
            for (const u of cand) {
                const ps = (u * numBombos + pot[t]) * K + comp;
                libre[mejor] = libre[ps] = 0; pairUsed[t * n + u] = pairUsed[u * n + t] = 1;
                cnt[t * P + pais[u]]++; cnt[u * P + pais[t]]++;
                pila.push([mejor, ps, t, u, k]);
                if (dfs()) return true;
                pila.pop();
                libre[mejor] = libre[ps] = 1; pairUsed[t * n + u] = pairUsed[u * n + t] = 0;
                cnt[t * P + pais[u]]--; cnt[u * P + pais[t]]--;
                if (abortado) return false;
            }
            return false;
        };

        const ok = dfs();
        nodosTotales += nodos;
        if (!ok && nodos === 1) {      // la comprobación hacia delante falla en la raíz: no depende del azar
            throw Object.assign(new Error('swiss: composición infactible (algún equipo no puede completar sus rivales por bombo/país). Revisa bombos y países.'), { code: 'INFACTIBLE_RAIZ' });
        }
        if (!ok) continue;

        let aristas;
        if (dirigido) {
            aristas = pila.map(([, , t, u, k]) => k === 0 ? { local: t, visitante: u } : { local: u, visitante: t });
        } else {
            aristas = orientarEuler(n, pila.map(([, , t, u]) => [t, u]));
        }
        const partidos = aristas.map(a => ({ local: ids[a.local], visitante: ids[a.visitante] }));
        return { partidos, bombos: bombos.map(b => b.map(e => e.id)), diag: { intentos: intento + 1, nodos: nodosTotales } };
    }
    throw Object.assign(new Error(`swiss: sin solución tras ${maxReinicios} reinicios (${nodosTotales} nodos). Revisa la composición por países.`),
        { code: 'SIN_SOLUCION', nodos: nodosTotales });
}

/** Orienta un grafo de grado par de modo que cada vértice tenga entradas == salidas. */
function orientarEuler(n, pares) {
    const adj = Array.from({ length: n }, () => []);
    pares.forEach(([a, b], i) => { adj[a].push(i); adj[b].push(i); });
    const usada = new Uint8Array(pares.length), ptr = new Int32Array(n), res = new Array(pares.length);
    for (let inicio = 0; inicio < n; inicio++) {
        let v = inicio;
        for (;;) {
            while (ptr[v] < adj[v].length && usada[adj[v][ptr[v]]]) ptr[v]++;
            if (ptr[v] >= adj[v].length) break;
            const e = adj[v][ptr[v]]; usada[e] = 1;
            const w = pares[e][0] === v ? pares[e][1] : pares[e][0];
            res[e] = { local: v, visitante: w };
            v = w;
        }
    }
    return res;
}

/** Auditoría independiente del sorteo. Lanza al primer incumplimiento. */
function validarSorteoSuizo(partidos, equipos, bombos, { rivalesPorBombo = 2, maxMismoPais = 2 } = {}) {
    const pais = new Map(equipos.map(e => [String(e.id), e.pais]));
    const potDe = new Map(); bombos.forEach((b, q) => b.forEach(id => potDe.set(String(id), q)));
    const por = new Map(equipos.map(e => [String(e.id), { L: 0, V: 0, bomb: {}, pais: {} }]));
    const pares = new Set();
    for (const { local, visitante } of partidos) {
        const l = String(local), v = String(visitante);
        const k = [l, v].sort().join('|');
        if (pares.has(k)) throw new Error(`pareja repetida ${k}`);
        pares.add(k);
        if (pais.get(l) === pais.get(v)) throw new Error(`mismo país ${l}-${v}`);
        por.get(l).L++; por.get(v).V++;
        for (const [a, b] of [[l, v], [v, l]]) {
            const r = por.get(a); r.bomb[potDe.get(b)] = (r.bomb[potDe.get(b)] || 0) + 1;
            r.pais[pais.get(b)] = (r.pais[pais.get(b)] || 0) + 1;
        }
    }
    const total = rivalesPorBombo * bombos.length;
    for (const [id, r] of por) {
        if (r.L + r.V !== total) throw new Error(`${id} juega ${r.L + r.V} != ${total}`);
        if (r.L !== total / 2) throw new Error(`${id} tiene ${r.L} locales (esperado ${total / 2})`);
        for (let q = 0; q < bombos.length; q++) if ((r.bomb[q] || 0) !== rivalesPorBombo) throw new Error(`${id}: ${r.bomb[q] || 0} rivales del bombo ${q + 1}`);
        for (const [p, c] of Object.entries(r.pais)) if (c > maxMismoPais) throw new Error(`${id}: ${c} rivales de ${p}`);
    }
    return true;
}

module.exports = { sortearSuizo, validarSorteoSuizo, orientarEuler };
