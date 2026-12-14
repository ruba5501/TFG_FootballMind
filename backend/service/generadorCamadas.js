'use strict';
/**
 * Generación de regens (cantera), lotes de agentes libres, jugadores/juveniles descubiertos por ojeadores (Fase 2)
 * y reposición de empleados. LÓGICA PURA: sin BD. Todo se fabrica con los generadores existentes
 * (generarJugador / generarJugadorAgenteLibre / generarEmpleado); aquí solo se decide CUÁNTOS, DE QUÉ CALIDAD y se marca el origen.
 *
 * ctx = { rng, fechaPartida: Date, nombresUsados: Set<string> }
 *   - A mitad de partida `fechaPartida` es la FECHA DE JUEGO ACTUAL (se usa para fechas de nacimiento y fin de contrato).
 *   - `nombresUsados` debe venir precargado con los nombres activos de la partida (Jugador + Empleado).
 *   - Usa ctxDerivado(ctx, 'regen:2027:<clubId>') para tener un RNG reproducible e independiente por club/tarea.
 *
 * Lo que estas funciones NO hacen (lo hace el orquestador): partidaId, clubActual, dorsal, persistir, nombres del Set inicial.
 * Los jugadores salen con clubActual = null y dorsal = null.
 */
const { clamp, lerp } = require('../lib/rngSemillaJugEmp');
const B = require('../config/balance');
const ROLES = require('../config/roles');
const { PAISES, infoPais } = require('../config/paises');
const { generarJugador, generarJugadorAgenteLibre } = require('../generador/jugador');
const { generarEmpleado } = require('../generador/empleado');

const R = B.REGENS;

// ---------- Utilidades ----------
function exigirCtx(ctx) {
  if (!ctx || !ctx.rng || !(ctx.fechaPartida instanceof Date) || !(ctx.nombresUsados instanceof Set)) {
    throw new Error('ctx inválido: se requiere { rng, fechaPartida: Date, nombresUsados: Set }');
  }
}
const ctxDerivado = (ctx, etiqueta) => ({ ...ctx, rng: ctx.rng.fork(etiqueta) });

/** Bonus/malus de CA por el talento del país (Brasil sube, China baja). talento 2.5 = neutro. */
const bonusTalento = (pais, federacion, k) => k * Math.log2(Math.max(0.1, infoPais(pais, federacion).talento) / 2.5);
const elegirPosicion = (rng, probPortero) => (rng.chance(probPortero) ? 'POR' : rng.weighted(R.PESOS_POS));

function marcar(j, { origen, estadoClub, fecha, libre }) {
  j.origenGeneracion = origen;
  j.estadoClub = estadoClub;
  j.mejorValoracion = j.valoracion;
  j.retiroAnunciado = false;
  j.clubActual = null;
  j.dorsal = null;
  j.agenteLibreDesde = libre ? new Date(fecha) : null;
  return j;
}

/** Nº de juveniles de la camada según la cantera del club (normCantera 0..1). */
function tamanoCamada(rng, normCantera) {
  const n = clamp(normCantera ?? 0.5, 0, 1);
  const tabla = R.CAMADA.TAMANO;
  const fila = tabla.find(([max]) => n <= max) || tabla[tabla.length - 1];
  return rng.int(fila[1][0], fila[1][1]);
}

// ---------- Camada anual de cantera ----------
/**
 * @param club      datos del club MATRIZ: { pais, federacion?, reputacion }
 * @param opciones  { normCantera: 0..1 (infraestructuras.cantera normalizada), tamano?: entero fijo }
 * @returns jugadores en memoria: estadoClub 'cantera', origenGeneracion 'cantera', 15-17 años, esFilial (contrato/sueldo de filial)
 */
function generarCamadaClub(ctx, club, opciones = {}) {
  exigirCtx(ctx);
  const { rng } = ctx;
  const C = R.CAMADA, Q = C.CALIDAD;
  const norm = clamp(opciones.normCantera ?? 0.5, 0, 1);
  const n = Number.isInteger(opciones.tamano) ? opciones.tamano : tamanoCamada(rng, norm);
  const talento = bonusTalento(club.pais, club.federacion, Q.TALENTO_LOG_K);   // se aplica al país del club (la nacionalidad se decide dentro de generarJugador)
  const out = [];

  for (let i = 0; i < n; i++) {
    const edad = Number(rng.weighted(C.EDAD_PESOS));
    const pos = elegirPosicion(rng, C.PROB_PORTERO);
    let ca = Q.A_REP * club.reputacion + Q.BASE + Q.A_CANTERA * (norm - 0.5) + talento - (Q.EDAD_REF - edad) * Q.POR_ANIO + rng.gauss(0, Q.SIGMA);
    if (rng.chance(Q.PROB_JOYA)) ca += rng.range(...Q.JOYA_BONUS);
    ca = Math.round(clamp(ca, B.LIMITES.CA_MIN, B.LIMITES.CA_MAX));
    // Extra de wonderkid por buena cantera: se aplica como multiplicador de margen (puede sumarse al sorteo interno, es raro)
    const potencialMult = rng.chance(C.POTENCIAL.WONDERKID_EXTRA_POR_CANTERA * norm) ? rng.range(...B.POTENCIAL.WONDERKID_MULT) : 1;

    const j = generarJugador(ctx, {
      pos, ca, edad, rolEquipo: 'promesa',
      club: { pais: club.pais, federacion: club.federacion, reputacion: club.reputacion },
      esFilial: true, normCantera: norm, potencialMult
    });
    out.push(marcar(j, { origen: 'cantera', estadoClub: 'cantera', fecha: ctx.fechaPartida, libre: false }));
  }
  return out;
}

// ---------- Lote inicial de agentes libres ----------
/** @param opciones { total?: entero fijo } */
function generarLoteAgentesLibresInicio(ctx, opciones = {}) {
  exigirCtx(ctx);
  const { rng } = ctx;
  const L = R.LOTE_LIBRES;
  const total = Number.isInteger(opciones.total) ? opciones.total : rng.int(...L.TOTAL);
  const out = [];

  for (let i = 0; i < total; i++) {
    const edad = rng.chance(L.PROP_JOVENES) ? rng.int(...L.EDAD_JOVEN) : rng.int(...L.EDAD_FORMADO);
    const pos = elegirPosicion(rng, L.PROB_PORTERO);
    const ca = Math.round(clamp(
      rng.gauss(L.CA_MEDIA, L.CA_SIGMA) - Math.max(0, L.EDAD_REF_JOVEN - edad) * L.CA_JOVEN_PENALIZA_POR_ANIO,
      B.LIMITES.CA_MIN, L.CA_MAX));
    // País: lo elige generarJugadorAgenteLibre ponderado por talento (PESO_PAIS: 'talento')
    const j = generarJugadorAgenteLibre(ctx, { pos, edad, ca, reputacion: Math.round(clamp(ca + 6, 35, 65)) });
    out.push(marcar(j, { origen: 'libreInicio', estadoClub: 'libre', fecha: ctx.fechaPartida, libre: true }));
  }
  return out;
}

// ---------- Fase 2: misiones de ojeo ----------
/** Prob. de que una misión genere un hallazgo nuevo (formado para 'ojeador', juvenil para 'ojeadorCantera'), según el nivel 0..100 del ojeador. */
function probabilidadHallazgoOjeo(tipoOjeador, nivelOjeador) {
  const [a, b] = tipoOjeador === 'ojeadorCantera' ? R.OJEO.PROB_JUVENIL_GENERADO : R.OJEO.PROB_FORMADO;
  return lerp(a, b, clamp(nivelOjeador, 0, 100) / 100);
}
/** Tope global por temporada: `generadosEstaTemporada` = jugadores con origenGeneracion 'ojeo' creados en la temporada en curso. */
const cupoOjeoDisponible = (generadosEstaTemporada) => generadosEstaTemporada < R.OJEO.MAX_GENERADOS_OJEO_TEMPORADA;

/** Futbolista formado (19-30) de `pais`, agente libre. Calidad y potencial escalan con el nivel del ojeador y el talento del país. */
function generarJugadorOjeado(ctx, pais, nivelOjeador) {
  exigirCtx(ctx);
  const { rng } = ctx;
  const O = R.OJEO, Q = O.CA_FORMADO;
  const nivel = clamp(nivelOjeador, 0, 100);
  const edad = rng.int(...O.EDAD_FORMADO);
  const pos = elegirPosicion(rng, R.LOTE_LIBRES.PROB_PORTERO);
  const ca = Math.round(clamp(Q.BASE + Q.POR_NIVEL * nivel + bonusTalento(pais, null, Q.TALENTO_LOG_K) + rng.gauss(0, Q.SIGMA), B.LIMITES.CA_MIN, B.LIMITES.CA_MAX));
  const potencialMult = O.POTENCIAL_MULT_POR_NIVEL[0] + O.POTENCIAL_MULT_POR_NIVEL[1] * (nivel / 100);
  const j = generarJugadorAgenteLibre(ctx, { pais, nacionalidad: pais, pos, edad, ca, reputacion: Math.round(clamp(ca + 6, 35, 75)), potencialMult });
  return marcar(j, { origen: 'ojeo', estadoClub: 'libre', fecha: ctx.fechaPartida, libre: true });
}

/** Juvenil (15-17) de `pais`, libre / a prueba. Su potencial escala con el nivel de detección del ojeador de cantera. */
function generarJuvenilOjeado(ctx, pais, nivelOjeador) {
  exigirCtx(ctx);
  const { rng } = ctx;
  const O = R.OJEO, Q = O.CA_JUVENIL;
  const nivel = clamp(nivelOjeador, 0, 100);
  const edad = rng.int(...O.EDAD_JUVENIL);
  const pos = elegirPosicion(rng, R.CAMADA.PROB_PORTERO);
  const ca = Math.round(clamp(Q.BASE + Q.POR_NIVEL * nivel + bonusTalento(pais, null, Q.TALENTO_LOG_K) + rng.gauss(0, Q.SIGMA), B.LIMITES.CA_MIN, B.LIMITES.CA_MAX));
  const potencialMult = O.POTENCIAL_MULT_POR_NIVEL[0] + O.POTENCIAL_MULT_POR_NIVEL[1] * (nivel / 100);
  const j = generarJugadorAgenteLibre(ctx, {
    pais, nacionalidad: pais, pos, edad, ca, reputacion: Math.round(clamp(ca + 20, 35, 70)), potencialMult,
    esFilial: true, normCantera: 0.5                   // contrato/atributos de juvenil; margen de cantera neutro (el nivel ya va en potencialMult)
  });
  return marcar(j, { origen: 'ojeo', estadoClub: 'libre', fecha: ctx.fechaPartida, libre: true });
}

// ---------- Reposición de staff ----------
/**
 * Calcula cuántos empleados nuevos generar por rol: reponer RATIO * jubilados (redondeo estocástico) y garantizar MIN_LIBRES_POR_ROL en la bolsa.
 * @param jubiladosPorRol { tipo: n }   @param libresPorRol { tipo: n } (agentes libres actuales)
 */
function calcularDeficitStaff(rng, jubiladosPorRol = {}, libresPorRol = {}) {
  const S = B.RETIROS.STAFF.REPOSICION;
  const out = {};
  for (const tipo of Object.keys(ROLES)) {
    const reponer = rng.redondeoEstocastico((jubiladosPorRol[tipo] || 0) * S.RATIO_JUBILADOS);
    const hueco = Math.max(0, S.MIN_LIBRES_POR_ROL - (libresPorRol[tipo] || 0));
    const n = Math.max(reponer, hueco);
    if (n > 0) out[tipo] = n;
  }
  return out;
}

/** Empleados jóvenes y libres (clubActual null, estado 'libre', finContrato = fecha de juego). @param deficitPorRol { tipo: n } */
function generarNuevosEmpleadosMercado(ctx, deficitPorRol) {
  exigirCtx(ctx);
  const { rng } = ctx;
  const [eMin, eMax] = B.RETIROS.STAFF.REPOSICION.EDAD_RANGO;
  const paises = Object.keys(PAISES);
  const out = [];
  for (const [tipo, n] of Object.entries(deficitPorRol || {})) {
    if (!ROLES[tipo]) throw new Error(`generarNuevosEmpleadosMercado: rol desconocido "${tipo}"`);
    const [, , rolMin, rolMax] = ROLES[tipo].edad;
    for (let i = 0; i < n; i++) {
      const pais = rng.weighted(paises, (p) => PAISES[p].talento);
      const reputacion = Math.round(clamp(rng.gauss(48, 16), 20, 85));        // misma distribución que generarAgenteLibre
      const edad = Math.round(clamp(rng.int(eMin, eMax), rolMin, rolMax));
      const e = generarEmpleado(ctx, { tipo, club: { pais, reputacion }, libre: true, identidad: { edad } });
      e.clubActual = null;
      out.push(e);
    }
  }
  return out;
}

module.exports = {
  generarCamadaClub, generarLoteAgentesLibresInicio, generarJugadorOjeado, generarJuvenilOjeado,
  generarNuevosEmpleadosMercado, calcularDeficitStaff,
  // utilidades (orquestador, Fase 2, tests)
  ctxDerivado, tamanoCamada, probabilidadHallazgoOjeo, cupoOjeoDisponible
};
