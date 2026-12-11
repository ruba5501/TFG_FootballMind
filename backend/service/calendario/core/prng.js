'use strict';
/**
 * PRNG determinista (mulberry32) + utilidades.
 * Sustituye a `sort(() => Math.random() - 0.5)`, que produce barajados sesgados
 * y no es reproducible. Misma semilla => mismo calendario (depurable).
 */
function crearPRNG(semilla = Date.now()) {
    let a = (typeof semilla === 'string' ? hashString(semilla) : semilla) >>> 0;
    const next = () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    return {
        next,
        int: (n) => Math.floor(next() * n),                 // [0, n)
        pick: (arr) => arr[Math.floor(next() * arr.length)],
        /** Fisher-Yates (uniforme). Devuelve copia. */
        shuffle(arr) {
            const r = arr.slice();
            for (let i = r.length - 1; i > 0; i--) {
                const j = Math.floor(next() * (i + 1));
                [r[i], r[j]] = [r[j], r[i]];
            }
            return r;
        },
        /** Sub-PRNG independiente y estable (p.ej. uno por competición). */
        fork(etiqueta) { return crearPRNG(hashString(String(etiqueta)) ^ Math.floor(next() * 4294967296)); }
    };
}

function hashString(s) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
}

module.exports = { crearPRNG, hashString };
