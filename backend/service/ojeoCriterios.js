'use strict';
/**
 * Criterios PUROS de las misiones de ojeo (sin BD; sirven igual al ojeador de un club matriz y al de un filial): nivel del ojeador, bonus por idioma/región, visibilidad de los jugadores,
 * ajuste de un fichaje al club (nivel, necesidad, presupuesto) y selección ponderada por criterio.
 * Todas las perillas están en config/balance.js → MISIONES.
 */
const { clamp } = require('../lib/rngSemillaJugEmp');
const B = require('../config/balance');
const { infoPais, normalizarPais } = require('../config/paises');

const M = B.MISIONES;
const MS_MES = 30.44 * 86_400_000;
const num = (x, d = 0) => (typeof x === 'number' && !Number.isNaN(x) ? x : d);
const media = (...xs) => { const v = xs.filter((x) => typeof x === 'number'); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
const ficha = (e) => (e && e.ficha) || {};

// ---------- Nivel del ojeador ----------
/** Capacidad de encontrar jugadores poco visibles (0-100). */
function nivelDeteccion(e) {
  const f = ficha(e);
  const v = e.tipo === 'jefeOjeadores' ? media(f.redContactos, f.intuicionTalento) : f.deteccion;
  return clamp(num(v, num(e.atributos && e.atributos.nivelDeteccion, 40)), 0, 100);
}
/** Acierto al elegir lo que encaja con el club (0-100). */
function precisionOjeador(e) {
  const f = ficha(e);
  const v = e.tipo === 'jefeOjeadores' ? media(f.precisionInformes, f.coordinacion) : f.precision;
  return clamp(num(v, num(e.atributos && e.atributos.nivelDeteccion, 40)), 0, 100);
}
const calidadEmpleado = (e) => num(ficha(e).calidad, num(e.atributos && e.atributos.nivelDeteccion, 40));

// ---------- Bonus por conocer el destino ----------
function bonusMision(e, pais) {
  const info = infoPais(pais);
  const f = ficha(e);
  const idioma = (e.idiomas || []).some((i) => info.idiomas.includes(i));
  const region = !!f.regionEspecialidad && f.regionEspecialidad === info.region;
  const paisConocido = Array.isArray(f.paisesConocidos) && f.paisesConocidos.includes(normalizarPais(pais));
  const total = Math.min(M.BONUS.MAX, (idioma ? M.BONUS.IDIOMA : 0) + (region ? M.BONUS.REGION : 0) + (paisConocido ? M.BONUS.PAIS_CONOCIDO : 0));
  return { idioma, region, paisConocido, total };
}

/** Nº de hallazgos: el mejor de 1 sorteo, o de 2 con algún bonus, o de 3 con bonus alto. */
function numeroInforme(rng, [min, max], bonus) {
  const sorteos = 1 + (bonus.total > 0 ? 1 : 0) + (bonus.total >= M.BONUS.EXTRA_SORTEO_UMBRAL ? 1 : 0);
  let n = min;
  for (let i = 0; i < sorteos; i++) n = Math.max(n, rng.int(min, max));
  return n;
}

function criterio(e, bonus, meses = 0) {
  const C = M.CRITERIO;
  return clamp((precisionOjeador(e) / 100) * C.PRECISION_PESO + bonus.total + Math.min(C.MAX_MES, Math.max(0, meses) * C.POR_MES), 0, 1);
}

// ---------- Perfil del club ----------
/** @param jugadores primer equipo del club [{posicionPrincipal, valoracion}] */
function perfilClub(jugadores, club, fecha) {
  const orden = jugadores.map((j) => num(j.valoracion)).sort((a, b) => b - a).slice(0, M.NIVEL_CLUB.TOP_N);
  const porPos = {};
  for (const j of jugadores) (porPos[j.posicionPrincipal] = porPos[j.posicionPrincipal] || []).push(num(j.valoracion));
  for (const k of Object.keys(porPos)) porPos[k].sort((a, b) => b - a);
  return { nivel: orden.length ? orden.reduce((s, x) => s + x, 0) / orden.length : 50, porPos, presupuesto: num(club.presupuestoTraspasos), fecha: new Date(fecha) };
}

// ---------- Visibilidad y puntuación ----------
/** Probabilidad de que este ojeador llegue a ver al jugador. clubRep = reputación de su club (null = libre). */
function visibilidad(j, clubRep, deteccion) {
  const V = M.VISIBILIDAD;
  const rep = clubRep == null ? V.REP_LIBRE : clubRep;
  const n = clamp(V.PESO_REP_CLUB * (rep / 100) + V.PESO_VALORACION * (num(j.valoracion) / 100), 0, 1);
  return n + (1 - n) * (deteccion / 100);
}

/** Ajuste de un jugador ADULTO al club: nivel, necesidad de plantilla y presupuesto. → { score 0-100, motivos[] } */
function puntuarCandidato(j, perfil) {
  const W = M.PESOS, N = M.NIVEL_CLUB, P = M.PRECIO, D = M.NECESIDAD;
  const motivos = [];

  let nivel = clamp(1 - Math.abs(num(j.valoracion) - (perfil.nivel + N.MARGEN)) / N.TOLERANCIA, 0, 1);
  if (num(j.edad, 99) <= 21) {
    const pot = clamp((num(j.potencial) - perfil.nivel) / N.POT_RANGO + 0.5, 0, 1);
    nivel = 0.4 * nivel + 0.6 * pot;
  }
  if (nivel >= 0.7) motivos.push('nivelAdecuado');
  if (num(j.edad, 99) <= 23 && num(j.potencial) - num(j.valoracion) >= 10) motivos.push('prometedor');

  const lista = perfil.porPos[j.posicionPrincipal] || [];
  const prof = D.PROFUNDIDAD[j.posicionPrincipal] || 2;
  const deficit = clamp((prof - lista.length) / prof, 0, 1);
  const ref = lista.length ? lista[0] : perfil.nivel;
  const upgrade = clamp((num(j.valoracion) - (ref - D.UPGRADE_TOLERANCIA)) / D.UPGRADE_RANGO, 0, 1);
  const necesidad = clamp(D.PESO_DEFICIT * deficit + (1 - D.PESO_DEFICIT) * upgrade, 0, 1);
  if (deficit > 0) motivos.push('necesidad');
  else if (upgrade >= 0.8) motivos.push('refuerzo');

  const libre = !j.clubActual;
  const mesesContrato = j.finContrato ? (new Date(j.finContrato) - perfil.fecha) / MS_MES : Infinity;
  const corto = mesesContrato >= 0 && mesesContrato <= M.JEFE.CONTRATO_MESES;
  const transferible = !!(j.mercado && j.mercado.transferible);
  let precio = libre ? 1 : clamp((P.MAX - num(j.valorMercado) / Math.max(perfil.presupuesto, 1)) / (P.MAX - P.OK), 0, 1);
  if (corto) precio = Math.max(precio, 0.8);
  if (precio >= 0.8) motivos.push('presupuesto');
  if (libre) motivos.push('libre'); else if (corto) motivos.push('contratoCorto');
  if (transferible) motivos.push('transferible');

  return { score: 100 * (W.nivel * nivel + W.necesidad * necesidad + W.precio * precio), motivos };
}

/** Ajuste de una PROMESA (15-17): sobre todo su potencial. */
function puntuarPromesa(j) {
  const P = M.PROMESA;
  const pot = clamp((num(j.potencial) - P.POT_MIN) / P.POT_RANGO, 0, 1);
  return { score: 100 * pot, motivos: pot >= 0.6 ? ['prometedor'] : [] };
}

// ---------- Selección ----------
/**
 * @param candidatos [{ j, score, motivos, vis }]
 * Primero se filtra por visibilidad (lo que el ojeador logra ver); después se eligen n sin repetir con peso
 * (1 - c) + c * (score/100)^3: criterio 0 = al azar entre lo visible, criterio 1 = casi siempre los más acordes.
 */
function seleccionar(rng, candidatos, n, criterioOjeador) {
  const pool = candidatos.filter((c) => rng.chance(c.vis));
  const out = [];
  while (out.length < n && pool.length) {
    const pick = rng.weighted(pool, (c) => (1 - criterioOjeador) + criterioOjeador * Math.pow(c.score / 100, 3));
    out.push(pick);
    pool.splice(pool.indexOf(pick), 1);
  }
  return out;
}

// ---------- Calendario ----------
const pad = (n) => String(n).padStart(2, '0');
const periodo = (f) => `${f.getFullYear()}-${pad(f.getMonth() + 1)}`;
const claveDia = (f) => `${f.getFullYear()}-${pad(f.getMonth() + 1)}-${pad(f.getDate())}`;
/** Año en que empezó la temporada que contiene `f` (la temporada empieza el día B.CICLO). */
const anioTemporada = (f) => (f.getMonth() + 1 >= B.CICLO.MES ? f.getFullYear() : f.getFullYear() - 1);
const esDiaInformeMensual = (f) => f.getDate() === M.JEFE.DIA_MES;
/** Día semanal de entrenamiento juvenil del entrenador principal del filial. */
const esDiaCantera = (f) => f.getDay() === M.ENTRENADOR_FILIAL.DIA_SEMANA;
/** Día semanal en que la matriz IA revisa a los jugadores del filial del usuario (convocar/ascender). */
const esDiaMatrizFilial = (f) => f.getDay() === M.FILIAL.DIA_SEMANA;
const sumarMeses = (f, n) => { const d = new Date(f); d.setMonth(d.getMonth() + n); return d; };
const mesesEntre = (a, b) => Math.max(1, Math.round((new Date(b) - new Date(a)) / MS_MES));

module.exports = {
  nivelDeteccion, precisionOjeador, calidadEmpleado, bonusMision, numeroInforme, criterio,
  perfilClub, visibilidad, puntuarCandidato, puntuarPromesa, seleccionar,
  periodo, claveDia, anioTemporada, esDiaInformeMensual, esDiaCantera, esDiaMatrizFilial, sumarMeses, mesesEntre
};
