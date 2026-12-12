#!/usr/bin/env node
'use strict';
/**
 * Validación por simulación del generador de jugadores (semilla fija).
 *
 *   node tools/validarJugadores.js [--n 2000] [--seed 20261212] [--detalle] [--raiz <otroProyecto>] [--json salida.json]
 *
 *  --detalle  imprime la tabla completa posición × CA × edad (además de los resúmenes).
 *  --raiz     genera con el código de OTRA copia del proyecto (p. ej. la anterior, para comparar ANTES/DESPUÉS).
 *             Las listas de "firma" se toman siempre de este proyecto, así la medida es la misma en ambos.
 */
const path = require('path');
const fs = require('fs');

const arg = (k, def) => { const i = process.argv.indexOf(`--${k}`); return i < 0 ? def : process.argv[i + 1]; };
const flag = (k) => process.argv.includes(`--${k}`);
const AQUI = path.resolve(__dirname, '..');
const RAIZ = path.resolve(arg('raiz', AQUI));
const N = Number(arg('n', 2000));
const SEED = Number(arg('seed', 20261212));

const J = require(path.join(RAIZ, 'gen/jugador'));
const P = require(path.join(RAIZ, 'config/posiciones'));
const ARQ_GEN = require(path.join(RAIZ, 'config/arquetipos')).ARQUETIPOS;   // los que usa el generador medido
const ARQ_REF = require(path.join(AQUI, 'config/arquetipos')).ARQUETIPOS;   // definición de "firma"
const PREF = require(path.join(AQUI, 'config/posiciones'));

// RNG propio y determinista (misma interfaz que usa el generador), para no depender del de la partida.
function crearRng(seed) {
  let s = seed >>> 0;
  const next = () => { s = (s + 0x6D2B79F5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const r = {
    next,
    range: (a, b) => a + (b - a) * next(),
    int: (a, b) => a + Math.floor(next() * (b - a + 1)),
    chance: (p) => next() < p,
    gauss: (m = 0, sd = 1) => m + sd * Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next()),
    lognormal: (sg) => Math.exp(r.gauss(0, sg)),
    weighted(x, fn) {
      const items = Array.isArray(x) ? x : Object.keys(x);
      const w = items.map((it) => (Array.isArray(x) ? fn(it) : x[it]));
      let u = next() * w.reduce((a, b) => a + b, 0);
      for (let i = 0; i < items.length; i++) if ((u -= w[i]) <= 0) return items[i];
      return items[items.length - 1];
    },
    shuffle(a) { const c = a.slice(); for (let i = c.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [c[i], c[j]] = [c[j], c[i]]; } return c; }
  };
  return r;
}
let semillaCaso = SEED;
const ctxNuevo = () => ({ rng: crearRng((semillaCaso = (semillaCaso * 48271) % 2147483647)), fechaPartida: new Date(2026, 6, 1), nombresUsados: new Set() });

const POS = ['DC', 'MC', 'DFC', 'LD', 'LI', 'ED', 'MCD', 'POR'];
const CAS = [60, 72, 85, 91];
const EDADES = [19, 26, 34];
const TEC = P.ATRIBUTOS.filter((a) => ['habilidad', 'tiro', 'pase', 'defensa'].includes(a.g));
const FIS = P.ATRIBUTOS.filter((a) => a.g === 'fisico');
const attrsDe = (pos) => P.ATRIBUTOS.filter((a) => (pos === 'POR' ? true : a.g !== 'portero'));
const v = (j, a) => j.atributos[a.g][a.n];
const media = (x) => (x.length ? x.reduce((a, b) => a + b, 0) / x.length : 0);
const pct = (x, t) => (t ? +(100 * x / t).toFixed(1) : null);
const f1 = (x) => +x.toFixed(1);

function generar(pos, ca, edad, n) {
  const ctx = ctxNuevo(), out = [];
  for (let k = 0; k < n; k++) out.push(J.generarJugador(ctx, { pos, ca, edad, rolEquipo: 'importante', club: { pais: 'España', reputacion: 75 } }));
  return out;
}
/** Fuerza un perfil concreto poniendo a 0 el peso de los demás durante la generación. */
function conPerfil(pos, id, fn) {
  const lista = ARQ_GEN[pos], antes = lista.map((a) => a.peso);
  lista.forEach((a) => { a.peso = a.id === id ? 1 : 0; });
  try { return fn(); } finally { lista.forEach((a, k) => { a.peso = antes[k]; }); }
}
function referencia(muestra, pos) {
  return attrsDe(pos).map((a) => {
    const x = muestra.map((j) => v(j, a));
    const m = media(x);
    return { a, m, sd: Math.max(2, Math.sqrt(media(x.map((y) => (y - m) ** 2)))) };
  });
}
/** ≥2 de los 3 atributos con mayor z-score (respecto a la media de su posición, CA y edad) son de la firma. */
function reconocible(j, ref, firma, estricto) {
  // Los mentales salen de la personalidad, no del perfil: fuera del ranking salvo que sean firma (o en modo estricto).
  const top = ref.filter((r) => estricto || r.a.g !== 'mental' || firma.has(r.a.key)).map((r) => ({ k: r.a.key, z: (v(j, r.a) - r.m) / r.sd })).sort((x, y) => y.z - x.z).slice(0, 3);
  return top.filter((t) => firma.has(t.k)).length >= 2;
}
const corr = (x, y) => {
  const mx = media(x), my = media(y);
  return media(x.map((a, i) => (a - mx) * (y[i] - my))) / Math.sqrt(media(x.map((a) => (a - mx) ** 2)) * media(y.map((b) => (b - my) ** 2)));
};

function metricas(js, pos, ca) {
  const r = { n: js.length };
  const err = js.map((j) => j.valoracion - ca);
  r.errAbs = +media(err.map(Math.abs)).toFixed(2);
  r.errSigno = +media(err).toFixed(2);
  r.completos = pct(js.filter((j) => j.completo).length, js.length);
  r.maxTec = Math.max(...js.map((j) => Math.max(...TEC.map((a) => v(j, a)))));
  r.maxFis = Math.max(...js.map((j) => Math.max(...FIS.map((a) => v(j, a)))));
  r.p95 = pct(js.filter((j) => TEC.some((a) => v(j, a) >= 95)).length, js.length);
  if (pos !== 'POR') {
    const elite = js.map((j) => TEC.filter((a) => v(j, a) >= ca + 2).length);
    const debiles = js.map((j) => TEC.filter((a) => v(j, a) <= 0.65 * ca).length);
    r.elite = f1(media(elite));
    r.p3a7 = pct(elite.filter((x) => x >= 3 && x <= 7).length, js.length);
    r.deb = f1(media(debiles));
    r.p6deb = pct(debiles.filter((x) => x >= 6).length, js.length);
    r.sd = f1(media(js.map((j) => { const x = TEC.map((a) => v(j, a)), m = media(x); return Math.sqrt(media(x.map((y) => (y - m) ** 2))); })));
    r.bajo40 = f1(media(js.map((j) => TEC.filter((a) => v(j, a) < 40).length)));
  }
  return r;
}

const resultado = { raiz: RAIZ, n: N, seed: SEED, casos: {}, perfiles: {}, defensas: {}, delanteros: {}, llegador: {}, extra: {} };

// ───── 1. Posición × CA × edad (mezcla natural de perfiles) ─────
const refs = {};
const acumulado = {};
for (const pos of POS) for (const ca of CAS) for (const edad of EDADES) {
  const js = generar(pos, ca, edad, N);
  refs[`${pos}|${ca}|${edad}`] = referencia(js, pos);
  resultado.casos[`${pos}|${ca}|${edad}`] = metricas(js, pos, ca);
  (acumulado[`${pos}|${ca}`] = acumulado[`${pos}|${ca}`] || []).push(...js);
}
console.log(`\nProyecto medido: ${RAIZ}   N=${N} por caso   semilla=${SEED}`);
if (flag('detalle')) { console.log('\n== Detalle posición | CA | edad =='); console.table(resultado.casos); }
const resumen = {};
for (const [k, js] of Object.entries(acumulado)) { const [pos, ca] = k.split('|'); resumen[k] = metricas(js, pos, Number(ca)); }
resultado.resumen = resumen;
console.log('\n== Resumen posición | CA (edades 19/26/34 juntas) ==');
console.log('elite=#téc≥CA+2 · p3a7=% con 3..7 · deb=#téc≤0.65CA · p6deb=% con ≥6 · p95=% con algún téc≥95 · bajo40=#téc<40');
console.table(resumen);

const peor = Object.entries(resultado.casos).filter(([k]) => Number(k.split('|')[2]) < 35).sort((a, b) => b[1].errAbs - a[1].errAbs).slice(0, 5);
console.log('Peores errores |valoracion−CA|:', peor.map(([k, m]) => `${k}: ${m.errAbs}`).join(' · '));

// ───── 2. Reconocibilidad por perfil (CA 72/85/91, edades mezcladas) ─────
for (const pos of POS) {
  if (pos === 'LI') continue;                                    // mismos perfiles que LD
  for (const arq of ARQ_REF[pos]) {
    const firma = new Set(arq.firma);
    const fila = {};
    for (const ca of [72, 85, 91]) {
      let ok = 0, okEstricto = 0, tot = 0;
      conPerfil(pos, arq.id, () => {
        for (const edad of EDADES) {
          const js = generar(pos, ca, edad, Math.ceil(N / 3));
          for (const j of js) { const ref = refs[`${pos}|${ca}|${edad}`]; if (reconocible(j, ref, firma)) ok++; if (reconocible(j, ref, firma, true)) okEstricto++; tot++; }
        }
      });
      fila[`CA${ca}`] = pct(ok, tot);
      fila[`CA${ca} estricto`] = pct(okEstricto, tot);
    }
    resultado.perfiles[`${pos}|${arq.id}`] = fila;
  }
}
console.log('\n== Reconocibilidad: % con ≥2 de su firma en el top-3 de z-score (objetivo ≥80) ==');
console.table(resultado.perfiles);
for (const [nombre, suf] of [['sin mentales de personalidad', ''], ['estricto, todos los atributos', ' estricto']]) {
  const todas = Object.entries(resultado.perfiles).flatMap(([k, f]) => [72, 85, 91].map((ca) => [k, f[`CA${ca}${suf}`]]));
  const esp = todas.filter(([k]) => !/ESTANDAR|_COMPLETO/.test(k));
  console.log(`[${nombre}] celdas ≥80%: ${todas.filter((x) => x[1] >= 80).length}/${todas.length} (media ${media(todas.map((x) => x[1])).toFixed(1)}%) · ` +
    `solo perfiles especialistas: ${esp.filter((x) => x[1] >= 80).length}/${esp.length} (media ${media(esp.map((x) => x[1])).toFixed(1)}%)`);
}

// ───── 3. Criterios específicos ─────
const A = (key) => P.ATRIBUTOS.find((a) => a.key === key);
const tabla = (pos, keys) => {
  const js = acumulado[`${pos}|85`], fila = {};
  for (const k of keys) {
    const x = js.map((j) => v(j, A(k)));
    fila[`${k.split('.')[1]} ≤55`] = pct(x.filter((y) => y <= 55).length, x.length);
    fila[`${k.split('.')[1]} <40`] = pct(x.filter((y) => y < 40).length, x.length);
  }
  return fila;
};
for (const pos of ['DFC', 'LD', 'LI']) resultado.defensas[pos] = tabla(pos, ['tiro.definicion', 'tiro.tiroLejano', 'tiro.lanzamientoFaltas']);
const delanteros = acumulado['DC|85'].filter((j) => !/PRESIONANTE/.test(j.perfil));
resultado.delanteros.DC = {};
for (const k of ['defensa.marcaje', 'defensa.entradas', 'defensa.intercepciones']) {
  resultado.delanteros.DC[`${k.split('.')[1]} ≤55`] = pct(delanteros.filter((j) => v(j, A(k)) <= 55).length, delanteros.length);
}
console.log('\n== Defensas CA 85 (%) ==');
console.table(resultado.defensas);
console.log('== Delanteros CA 85 sin perfil presionante (%) ==');
console.table(resultado.delanteros);

const lleg = conPerfil('MC', 'MC_LLEGADOR', () => generar('MC', 91, 26, N));
const prom = (keys) => f1(media(lleg.map((j) => media(keys.map((k) => v(j, A(k)))))));
resultado.llegador = {
  'firma (desm, defin, potencia, lejano, resist)': prom(['habilidad.desmarques', 'tiro.definicion', 'tiro.potenciaTiro', 'tiro.tiroLejano', 'fisico.resistencia']),
  'pase/creación (corto, largo, visión)': prom(['pase.paseCorto', 'pase.paseLargo', 'pase.vision']),
  '% faltas <60': pct(lleg.filter((j) => v(j, A('tiro.lanzamientoFaltas')) < 60).length, N),
  '% remate cabeza <60': pct(lleg.filter((j) => v(j, A('tiro.remateCabeza')) < 60).length, N),
  '% marcaje <60': pct(lleg.filter((j) => v(j, A('defensa.marcaje')) < 60).length, N),
  '% duelos aéreos <60': pct(lleg.filter((j) => v(j, A('defensa.duelosAereos')) < 60).length, N)
};
console.log('\n== MC_LLEGADOR CA 91, 26 años ==');
console.table(resultado.llegador);
console.log('Ejemplo:', JSON.stringify(Object.assign({}, lleg[0].atributos.habilidad, lleg[0].atributos.tiro, lleg[0].atributos.pase, lleg[0].atributos.defensa, lleg[0].atributos.fisico, lleg[0].atributos.mental)));

// ───── 4. Cola superior (CA ≤ 90), físico, edad, secundarias, economía ─────
const borde = [];
for (const pos of POS) borde.push(...generar(pos, 90, 26, N));
resultado.extra['CA 90: % con algún téc ≥95'] = pct(borde.filter((j) => TEC.some((a) => v(j, a) >= 95)).length, borde.length);
const campo = ['DC', 'MC', 'DFC', 'LD', 'ED', 'MCD'].flatMap((p) => acumulado[`${p}|72`]);
const col = (js, k) => js.map((j) => v(j, A(k)));
resultado.extra['corr velocidad-aceleración (CA72)'] = +corr(col(campo, 'fisico.velocidad'), col(campo, 'fisico.aceleracion')).toFixed(2);
resultado.extra['corr altura-fuerza (CA72)'] = +corr(campo.map((j) => j.altura), col(campo, 'fisico.fuerza')).toFixed(2);
resultado.extra['% físicos ≥97 (todos los CA)'] = pct(Object.values(acumulado).flat().reduce((s, j) => s + FIS.filter((a) => v(j, a) >= 97).length, 0), Object.values(acumulado).flat().length * FIS.length);
for (const edad of EDADES) {
  const js = acumulado['ED|85'].filter((j) => j.edad === edad);
  resultado.extra[`ED85 ${edad}a: velocidad / fuerza / visión`] = `${f1(media(col(js, 'fisico.velocidad')))} / ${f1(media(col(js, 'fisico.fuerza')))} / ${f1(media(col(js, 'pase.vision')))}`;
}
const todos = Object.values(acumulado).flat();
resultado.extra['posiciones secundarias (media, sin POR)'] = +media(todos.filter((j) => j.posicionPrincipal !== 'POR').map((j) => j.posicionesSecundarias.length)).toFixed(2);
resultado.extra['valor de mercado medio (M)'] = f1(media(todos.map((j) => j.valorMercado)) / 1e6);
resultado.extra['salario medio (M)'] = +(media(todos.map((j) => j.salario)) / 1e6).toFixed(2);
resultado.extra['valoracion − OVR solo-posición (media)'] = f1(media(todos.map((j) => j.valoracion - PREF.calcularOverall(j.posicionPrincipal, j.atributos))));
console.log('\n== Extra ==');
console.table(resultado.extra);

if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(resultado, null, 1));
