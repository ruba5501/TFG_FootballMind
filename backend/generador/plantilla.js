'use strict';
/**
 * Planifica y genera la plantilla de UN club.
 *  1. Define los huecos (posiciones) a partir de la formación.
 *  2. Muestrea N calidades de una distribución centrada en la reputación del club (sin escalones).
 *  3. Reparte esas calidades entre los huecos (la estrella puede ser cualquier posición).
 *  4. Asigna edad según el ranking de calidad y el rol según ese mismo ranking (roles coherentes).
 *  5. Delega la creación individual en generarJugador.
 */
const { clamp, interp } = require('../lib/rngSemillaJugEmp');
const B = require('../config/balance');
const { MAPA_FLEXIBLE } = require('../config/tacticas');
const { generarJugador } = require('./jugador');

const LINEA = { POR: 'POR', DFC: 'DEF', LD: 'DEF', LI: 'DEF', CAD: 'DEF', CAI: 'DEF', MCD: 'MED', MC: 'MED', MCO: 'MED', MD: 'MED', MI: 'MED', ED: 'ATA', EI: 'ATA', SD: 'ATA', DC: 'ATA' };
const POR_DEFECTO = { DEF: 'DFC', MED: 'MC', ATA: 'DC' };

/** infraestructuras.cantera (1..5 en tu schema) -> 0..1 */
const normalizarCantera = (v) => {
  if (!Number.isFinite(v)) return 0.5;
  if (v <= 5) return clamp((v - 1) / 4, 0, 1);   // escala real de tu schema: 1..5
  return clamp(v > 10 ? v / 100 : v / 10, 0, 1); // por si algún día cambia a 0-10 / 0-100
};

function planificarSlots(rng, posicionesFormacion, tam = null) {
  const P = B.PLANTILLA;
  const titulares = posicionesFormacion.map((pos) => (rng.chance(P.PROB_POSICION_FLEXIBLE) && MAPA_FLEXIBLE[pos] ? rng.pick(MAPA_FLEXIBLE[pos]) : pos));
  const slots = titulares.map((pos) => ({ pos, titular: true }));
  const pool = (linea) => { const a = titulares.filter((p) => LINEA[p] === linea); return a.length ? a : [POR_DEFECTO[linea]]; };
  const add = (pos) => slots.push({ pos, titular: false });
  add('POR'); if (rng.chance(P.PROB_TERCER_PORTERO)) add('POR');
  for (let i = 0; i < 3; i++) add(rng.pick(pool('DEF')));
  for (let i = 0; i < 3; i++) add(rng.pick(pool('MED')));
  for (let i = 0; i < 2; i++) add(rng.pick(pool('ATA')));
  const objetivo = tam ? rng.int(tam[0], tam[1]) : rng.int(P.TAM_MIN, P.TAM_MAX);
  while (slots.length < objetivo) add(rng.pick(pool(rng.weighted({ DEF: 0.35, MED: 0.4, ATA: 0.25 }))));
  return slots;
}

const softCap = (q) => {
  const L = B.LIMITES;
  if (q > L.SOFT_CAP_DESDE) q = L.SOFT_CAP_DESDE + (q - L.SOFT_CAP_DESDE) * L.SOFT_CAP_FACTOR;
  return clamp(q, L.CA_MIN, L.CA_MAX);
};

function muestrearCalidades(rng, rep, n, estrellaBonusExtra = 0) {
  const C = B.CLUB;
  const mu = rep - C.OFFSET_MEDIA + rng.gauss(0, C.VARIACION_CLUB);
  const sigma = interp(rep, C.SIGMA);
  const qs = Array.from({ length: n }, () => mu + rng.gauss(0, sigma)).sort((a, b) => b - a);
  if (rep >= 60 && rng.chance(C.PROB_ESTRELLA_EXTRA)) qs[0] += rng.range(...C.ESTRELLA_BONUS);
  if (rep >= 50) qs[0] += estrellaBonusExtra;
  return qs.map(softCap);
}

function repartirCalidades(rng, slots, calidades) {
  const tit = slots.filter((s) => s.titular), ban = slots.filter((s) => !s.titular);
  const repartir = (lista, qs, peso) => {
    const libres = lista.slice();
    for (const q of qs) {
      const s = rng.weighted(libres, peso);
      s.ca = q; libres.splice(libres.indexOf(s), 1);
    }
  };
  repartir(tit, calidades.slice(0, tit.length), (s) => B.CLUB.PESO_ESTRELLA_POS[s.pos] || 1);
  repartir(ban, calidades.slice(tit.length), (s) => (s.pos === 'POR' ? 0.5 : 1));
}

/** La edad depende de lo bueno que sea el jugador DENTRO de su plantilla: las estrellas rondan el pico; los reservas son chavales o veteranos. */
function edadPrimerEquipo(rng, rank, pos, shift = 0) {
  const E = B.EDAD;
  let e;
  if (rank < 4) e = rng.chance(E.TOP_PROB_JOVEN_CRACK) ? rng.int(18, 22) : rng.gauss(...E.TOP);
  else if (rank < 11) e = rng.gauss(...E.TITULAR);
  else if (rank < 20) e = rng.gauss(...E.BANQUILLO);
  else e = rng.chance(E.RESERVA_PROB_JOVEN) ? rng.gauss(...E.RESERVA_JOVEN) : rng.gauss(...E.RESERVA_VETERANO);
  e += shift;
  if (pos === 'POR') e += E.PORTERO_OFFSET;
  return Math.round(clamp(e, E.MIN, E.MAX + (pos === 'POR' ? 1 : 0)));
}

function rolPorRank(rank, esFilial) {
  const R = esFilial ? B.PLANTILLA.ROLES_FILIAL : B.PLANTILLA.ROLES_PRIMER_EQUIPO;
  if (rank < R.clave) return 'clave';
  if (rank < R.importante) return 'importante';
  if (rank < R.suplente) return 'suplente';
  return esFilial ? 'promesa' : 'reserva';
}

function prepararSlots(rng, club, posicionesFormacion, repMatriz, esFilial, F) {
  // Las canteras virtuales (no compiten) son más pequeñas que un filial que juega una liga
  const slots = planificarSlots(rng, posicionesFormacion, club.esCanteraVirtual ? B.PLANTILLA.TAM_CANTERA : null);
  if (!esFilial) {
    repartirCalidades(rng, slots, muestrearCalidades(rng, club.reputacion, slots.length, F.estrellaBonus));
    slots.sort((a, b) => b.ca - a.ca);
    slots.forEach((s, rank) => { s.rank = rank; s.edad = edadPrimerEquipo(rng, rank, s.pos, F.edadShift); });
  } else {
    const F = B.FILIAL;
    const mu = club.reputacion * F.MEDIA_A_REP + F.MEDIA_BASE;
    for (const s of slots) {
      s.edad = Math.round(clamp(rng.gauss(F.EDAD_MEDIA, F.EDAD_SD), 14, 21));
      let q = mu + F.BONUS_POR_ANIO * (s.edad - F.EDAD_MEDIA) + rng.gauss(0, F.SIGMA);
      if (rng.chance(F.PROB_JOYA)) q = Math.min(q + rng.range(...F.JOYA_BONUS), repMatriz - 6);
      s.ca = clamp(q, B.LIMITES.CA_MIN, B.LIMITES.CA_MAX);
    }
    slots.sort((a, b) => b.ca - a.ca);
    slots.forEach((s, rank) => { s.rank = rank; });
  }
  return slots;
}

/** Reescala salarios para que la masa salarial encaje con club.presupuestoSalarios (si existe). Devuelve el factor aplicado. */
function ajustarMasaSalarial(rng, jugadores, presupuesto) {
  const M = B.MASA_SALARIAL;
  if (!(presupuesto > 0) || !jugadores.length) return null;
  const actual = jugadores.reduce((s, j) => s + j.salario, 0);
  const k = clamp((presupuesto * M.FRACCION_JUGADORES * rng.range(...M.VARIACION)) / actual, M.ESCALA_MIN, M.ESCALA_MAX);
  for (const j of jugadores) j.salario = Math.max(B.ECONOMIA.SALARIO_MIN, Math.round((j.salario * k) / 1000) * 1000);
  return k;
}

/**
 * @param club {pais, federacion, reputacion, infraestructuras, filosofiaFichajes, presupuestoSalarios, esCanteraVirtual}
 * @returns Jugadores (sin _id/partidaId/clubActual) ordenados de mejor a peor por CA. La propiedad `escalaSalarial` indica el reescalado aplicado.
 */
function generarPlantillaClub(ctx, { club, posicionesFormacion, repMatriz = club.reputacion, esFilial = false }) {
  const { rng } = ctx;
  const F = B.FILOSOFIA[club.filosofiaFichajes] || B.FILOSOFIA.equilibrada;
  const normCantera = normalizarCantera(club.infraestructuras && club.infraestructuras.cantera);
  const slots = prepararSlots(rng, club, posicionesFormacion, repMatriz, esFilial, F);
  const jugadores = slots.map((s) =>
    generarJugador(ctx, { pos: s.pos, ca: s.ca, edad: s.edad, rolEquipo: rolPorRank(s.rank, esFilial), club, esFilial, normCantera, potencialMult: esFilial ? 1 : F.potencialMult })
  );
  jugadores.escalaSalarial = esFilial ? null : ajustarMasaSalarial(rng, jugadores, club.presupuestoSalarios);
  return jugadores;
}

module.exports = { generarPlantillaClub, planificarSlots, muestrearCalidades, normalizarCantera, ajustarMasaSalarial, LINEA };
