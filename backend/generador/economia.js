'use strict';
/**
 * Economía unificada: UNA sola fuente para valor de mercado, salarios y contratos de jugadores y staff.
 * Todo son curvas suaves (sin escalones) parametrizadas en config/balance.js.
 */
const { clamp, interp } = require('../lib/rngSemillaJugEmp');
const { ECONOMIA: E, CONTRATO: C } = require('../config/balance');
const { PAISES, normalizarPais } = require('../config/paises');
const ROLES = require('../config/roles');

const redondear = (x) => (x < 1e6 ? Math.round(x / 10_000) * 10_000 : x < 1e7 ? Math.round(x / 100_000) * 100_000 : Math.round(x / 500_000) * 500_000);
const factorLiga = (pais) => Math.sqrt((PAISES[normalizarPais(pais)] || { economia: 1 }).economia);

/** CA "efectivo" para precios: los jóvenes con mucho margen se pagan por su potencial. */
function caEfectivo(ca, pa, edad, peso = 0.6) {
  const juventud = clamp((25 - edad) / 8, 0, 1);
  return ca + peso * (pa - ca) * juventud;
}

function valorMercado({ ca, pa, edad, pos, anosContrato, pais }) {
  const efectivo = caEfectivo(ca, pa, edad, 0.6);
  let v = E.VALOR_V0 * Math.exp(E.VALOR_K * (efectivo - 60));
  v *= interp(edad, E.EDAD_VALOR) * (E.POSICION_VALOR[pos] || 1);
  v *= anosContrato >= 3 ? 1 : anosContrato >= 2 ? 0.9 : anosContrato >= 1 ? 0.7 : 0.5;
  v *= factorLiga(pais);
  return Math.max(10_000, redondear(Math.min(E.VALOR_MAX, v)));
}

function salarioJugador({ ca, pa, edad, repClub, ambicion = 50, esFilial = false, pais }) {
  const efectivo = caEfectivo(ca, pa, edad, 0.4);
  let s = E.SALARIO_W0 * Math.exp(E.SALARIO_K * (efectivo - 60));
  s *= interp(edad, E.SALARIO_EDAD) * interp(repClub, E.SALARIO_CLUB) * (1 + (ambicion - 50) / 400) * factorLiga(pais);
  if (esFilial) return Math.max(E.SALARIO_MIN_FILIAL, Math.round((s * E.FILIAL_FACTOR) / 1000) * 1000);
  return Math.max(E.SALARIO_MIN, Math.round(s / 1000) * 1000);
}

function clausulaRescision(rng, valor, claveRol) {
  const m = rng.range(...E.CLAUSULA_MULT) * (claveRol ? E.CLAUSULA_ROL_CLAVE : 1);
  return Math.round((valor * m) / 100_000) * 100_000;
}

function aniosContratoJugador(rng, { edad, esFilial, ca, repClub }) {
  if (esFilial) return Number(rng.weighted(C.FILIAL));
  const tramo = C.JUGADOR.find(([max]) => edad <= max)[1];
  let a = Number(rng.weighted(tramo));
  if (ca >= repClub + 2 && edad <= 31) a = Math.min(5, a + C.BONUS_ESTRELLA_ANIOS); // la estrella del club suele estar atada más tiempo
  return a;
}
/** Fin de contrato: 30 de junio, `anios` años después del inicio de temporada. */
function finContrato(fechaPartida, anios) {
  return new Date(fechaPartida.getFullYear() + anios, 5, 30);
}

// ----- Staff -----
function salarioEmpleado({ tipo, calidad, reputacionPersonal, licencia, repClub, pais }) {
  const r = ROLES[tipo];
  if (!r) return 20_000;
  const licMult = { Pro: 1.15, A: 1.0, B: 0.9, C: 0.8, sinLicencia: 0.75 }[licencia] || 1;
  const repP = 0.6 + reputacionPersonal / 150;                 // 0.6 .. 1.27
  const club = 0.7 + 0.6 * (repClub / 100);                    // 0.7 .. 1.3
  let s = r.salario.w0 * Math.exp(r.salario.k * (calidad - 60)) * repP * club * licMult * factorLiga(pais);
  return Math.max(r.salario.min || 20_000, Math.round(s / 1000) * 1000);
}
function aniosContratoStaff(rng) { return Number(rng.weighted(C.STAFF)); }

module.exports = { valorMercado, salarioJugador, clausulaRescision, aniosContratoJugador, finContrato, salarioEmpleado, aniosContratoStaff, caEfectivo };
