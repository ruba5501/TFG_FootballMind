'use strict';
/** Elige XI inicial, banquillo y reservas, dorsales y especialistas (capitán, penaltis, faltas, córners). Funciones puras. */
const { AFINIDADES, LADO } = require('../config/posiciones');
const { DORSALES_POR_JERARQUIA, GRUPO_DORSAL } = require('../config/tacticas');
const { LINEA } = require('../generador/plantilla');

/** Penalización de rating por jugar en `pos` (0 = posición natural). Usa la familiaridad generada. */
function penalizacion(j, pos) {
  if (j.posicionPrincipal === pos) return 0;
  if (j.posicionPrincipal === 'POR' || pos === 'POR') return 60;
  const fam = j.familiaridadPosiciones && j.familiaridadPosiciones[pos];
  if (fam) return (20 - fam) * 0.9 + 1;
  if ((j.posicionesSecundarias || []).includes(pos)) return 5;
  if (AFINIDADES[j.posicionPrincipal].includes(pos)) return 10;
  return 25;
}
const ratingEn = (j, pos) => j.valoracion - penalizacion(j, pos);

function ordenarPlantilla(jugadores, posicionesFormacion) {
  const pool = jugadores.slice();
  const xi = new Array(posicionesFormacion.length).fill(null);
  // Primero los huecos con menos candidatos naturales (más escasos), luego el resto
  const orden = posicionesFormacion.map((pos, i) => ({ pos, i, n: pool.filter((j) => j.posicionPrincipal === pos || (j.posicionesSecundarias || []).includes(pos)).length })).sort((a, b) => a.n - b.n);
  for (const { pos, i } of orden) {
    let mejor = null, mejorR = -Infinity;
    for (const j of pool) { const r = ratingEn(j, pos); if (r > mejorR) { mejorR = r; mejor = j; } }
    if (mejor) { xi[i] = mejor; pool.splice(pool.indexOf(mejor), 1); }
  }
  const banquillo = [];
  const iPor = pool.findIndex((j) => j.posicionPrincipal === 'POR');
  if (iPor !== -1) banquillo.push(pool.splice(iPor, 1)[0]);
  pool.sort((a, b) => b.valoracion - a.valoracion);
  const lineas = ['DEF', 'MED', 'ATA']; let k = 0;
  while (banquillo.length < 13 && pool.length) {
    let idx = pool.findIndex((j) => LINEA[j.posicionPrincipal] === lineas[k % 3]);
    if (idx === -1) idx = 0;
    banquillo.push(pool.splice(idx, 1)[0]); k++;
  }
  return { titulares: xi.filter(Boolean), suplentes: banquillo, reservas: pool };
}

function asignarDorsal(rng, pos, jerarquia, ocupados) {
  const tabla = DORSALES_POR_JERARQUIA[GRUPO_DORSAL[pos]];
  const orden = jerarquia === 'titular' ? ['titular', 'suplente'] : ['suplente', 'titular'];
  for (const n of orden) {
    const libres = tabla[n].filter((d) => !ocupados.has(d));
    if (libres.length) return rng.pick(libres);
  }
  const libres = []; for (let d = 2; d <= 99; d++) if (!ocupados.has(d)) libres.push(d);
  return libres.length ? rng.pick(libres) : 99;
}

/** Especialistas. Cada puntuación combina atributos y, en faltas/córners, la pierna buena. */
function elegirEspecialistas(titulares) {
  const campo = titulares.filter((j) => j.posicionPrincipal !== 'POR');
  const mejor = (lista, f, excluirId = null) => [...lista].filter((j) => String(j._id) !== String(excluirId)).sort((a, b) => f(b) - f(a))[0] || lista[0];
  const a = (j) => j.atributos;
  const capitan = mejor(titulares, (j) => a(j).mental.liderazgo * 0.5 + j.personalidad.profesionalidad * 0.2 + Math.min(j.edad, 32) + j.valoracion * 0.3);
  const penaltis = mejor(campo, (j) => a(j).tiro.lanzamientoPenaltis * 0.6 + a(j).mental.composturaBajoPresion * 0.4);
  const faltaZ = mejor(campo, (j) => a(j).tiro.lanzamientoFaltas + (j.piernaBuena === 'izquierda' ? 6 : 0));
  const faltaD = mejor(campo, (j) => a(j).tiro.lanzamientoFaltas + (j.piernaBuena === 'derecha' ? 6 : 0), faltaZ && faltaZ._id);
  const lejanas = mejor(campo, (j) => a(j).tiro.tiroLejano * 0.6 + a(j).tiro.potenciaTiro * 0.4);
  const cornerZ = mejor(campo, (j) => a(j).pase.centros + (j.piernaBuena === 'izquierda' ? 5 : 0));
  const cornerD = mejor(campo, (j) => a(j).pase.centros + (j.piernaBuena === 'derecha' ? 5 : 0), cornerZ && cornerZ._id);
  const id = (j, alt) => (j ? j._id : alt);
  const t0 = titulares[0] && titulares[0]._id;
  return {
    capitan: id(capitan, t0), penaltis: id(penaltis, t0), faltasIzquierda: id(faltaZ, t0), faltasDerecha: id(faltaD, t0),
    faltasLejanas: id(lejanas, t0), cornersIzquierda: id(cornerZ, t0), cornersDerecha: id(cornerD, t0)
  };
}

module.exports = { ordenarPlantilla, asignarDorsal, elegirEspecialistas, ratingEn };
