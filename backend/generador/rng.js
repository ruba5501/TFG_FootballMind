/**
 * Azar DETERMINISTA por clave.
 * Mismo (semilla, clave) => mismo valor SIEMPRE. Así regenerar el universo con la misma
 * semilla da el mismo resultado, y añadir un club no cambia los valores de los demás.
 */
function xmur3(str) {
    let h = 1779033703 ^ str.length;
    for (let i = 0; i < str.length; i++) {
        h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
        h = (h << 13) | (h >>> 19);
    }
    return () => {
        h = Math.imul(h ^ (h >>> 16), 2246822507);
        h = Math.imul(h ^ (h >>> 13), 3266489909);
        return (h ^= h >>> 16) >>> 0;
    };
}
function mulberry32(a) {
    return () => {
        a |= 0; a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function crearAzar(semilla) {
    const u = (clave) => mulberry32(xmur3(`${semilla}|${clave}`)())();          // uniforme [0,1)
    const gauss = (clave) => {                                                   // ~N(0,1), acotada a ±2.5
        const s = u(clave + '#1') + u(clave + '#2') + u(clave + '#3') + u(clave + '#4');
        return Math.max(-2.5, Math.min(2.5, (s - 2) * 1.732));
    };
    const elegir = (clave, pesos) => {                                           // pesos = { opcion: peso }
        const entradas = Object.entries(pesos).filter(([, p]) => p > 0);
        const total = entradas.reduce((a, [, p]) => a + p, 0);
        let x = u(clave) * total;
        for (const [k, p] of entradas) { if ((x -= p) < 0) return k; }
        return entradas[entradas.length - 1][0];
    };
    return { u, gauss, elegir };
}

module.exports = { crearAzar };
