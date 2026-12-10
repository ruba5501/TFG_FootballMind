'use strict';
/**
 * RNG con semilla (mulberry32) + utilidades estadísticas.
 * Misma semilla => misma generación (reproducible, testeable, balanceable).
 * rng.fork('club:123') crea un sub-generador independiente y estable por entidad,
 * de modo que añadir un club no altera la generación de los demás.
 */
function xmur3(str) {
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  return function () {
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^= h >>> 16) >>> 0;
  };
}
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp = (x, min, max) => Math.min(max, Math.max(min, x));
const lerp = (a, b, t) => a + (b - a) * t;
/** Interpolación lineal sobre tabla ordenada [[x,y],...] (saturada en los extremos). */
function interp(x, tabla) {
  if (x <= tabla[0][0]) return tabla[0][1];
  for (let i = 1; i < tabla.length; i++) {
    if (x <= tabla[i][0]) {
      const [x0, y0] = tabla[i - 1], [x1, y1] = tabla[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
  }
  return tabla[tabla.length - 1][1];
}

function crearRng(semilla) {
  const base = String(semilla ?? Math.random().toString(36).slice(2));
  const rand = mulberry32(xmur3(base)());
  let spare = null;
  const rng = {
    semilla: base,
    float: () => rand(),
    range: (a, b) => a + (b - a) * rand(),
    int: (a, b) => Math.floor(a + (b - a + 1) * rand()),
    chance: (p) => rand() < p,
    gauss(media = 0, sd = 1) {
      if (spare !== null) { const v = spare; spare = null; return media + sd * v; }
      let u = 0, v = 0;
      while (u === 0) u = rand();
      while (v === 0) v = rand();
      const m = Math.sqrt(-2 * Math.log(u));
      spare = m * Math.sin(2 * Math.PI * v);
      return media + sd * m * Math.cos(2 * Math.PI * v);
    },
    /** Multiplicador log-normal con media 1 (cola derecha: casos excepcionales). */
    lognormal: (sigma) => Math.exp(rng.gauss(-(sigma * sigma) / 2, sigma)),
    pick: (arr) => arr[Math.floor(rand() * arr.length)],
    /** weighted(array, fnPeso) -> item | weighted({clave:peso}) -> clave */
    weighted(entradas, peso) {
      const items = Array.isArray(entradas) ? entradas : Object.keys(entradas);
      const pesos = items.map((it) => Math.max(0, Array.isArray(entradas) ? peso(it) : entradas[it]));
      const total = pesos.reduce((a, b) => a + b, 0);
      if (total <= 0) return items[Math.floor(rand() * items.length)];
      let r = rand() * total;
      for (let i = 0; i < items.length; i++) { r -= pesos[i]; if (r <= 0) return items[i]; }
      return items[items.length - 1];
    },
    shuffle(arr) {
      const a = arr.slice();
      for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
      return a;
    },
    /** Redondeo estocástico: 2.3 -> 2 (70%) o 3 (30%). Evita que cambios pequeños desaparezcan al redondear. */
    redondeoEstocastico(x) { const f = Math.floor(x); return f + (rand() < x - f ? 1 : 0); },
    fork: (etiqueta) => crearRng(base + '|' + etiqueta)
  };
  return rng;
}
module.exports = { crearRng, clamp, lerp, interp };
