'use strict';
/**
 * Retiros de jugadores, jubilaciones de staff y reconversión de exjugadores a empleados.
 * LÓGICA PURA: sin BD y sin efectos secundarios (no muta lo que recibe). Quien orquesta (cicloTemporadaPlantillas) persiste.
 *
 * Todas las perillas viven en config/balance.js → RETIROS.
 * Las funciones aceptan documentos Mongoose o planos (.lean()/toObject()).
 *
 * Convención de fecha: `fechaActual` es la fecha de juego en la que se evalúa (p. ej. 30-jun al cierre de temporada).
 */
const { clamp } = require('../lib/rngSemillaJugEmp');
const B = require('../config/balance');
const ROLES = require('../config/roles');
const { normalizarPais } = require('../config/paises');
const { etiquetaPersonalidad, fechaNacimientoDesdeEdad } = require('../generador/persona');
const { generarEmpleado } = require('../generador/empleado');

const MS_MES = 30.44 * 86_400_000;

// ---------- Utilidades ----------
const plano = (doc) => (doc && typeof doc.toObject === 'function' ? doc.toObject() : doc);
const mesesEntre = (desde, hasta) => (new Date(hasta) - new Date(desde)) / MS_MES;

/** Edad cumplida en `fecha`. fechaNacimiento es la fuente de verdad; `edad` es solo caché. */
function edadA(entidad, fecha) {
  if (entidad.fechaNacimiento) {
    const n = new Date(entidad.fechaNacimiento), f = new Date(fecha);
    let e = f.getFullYear() - n.getFullYear();
    const m = f.getMonth() - n.getMonth();
    if (m < 0 || (m === 0 && f.getDate() < n.getDate())) e--;
    return e;
  }
  return entidad.edad;
}

/** Tabla [[desde, valor], ...] ascendente: última fila con x >= desde (0 si x está por debajo de la primera). */
function filaPor(tabla, x) {
  let v = 0;
  for (const [desde, val] of tabla) if (x >= desde) v = val;
  return v;
}

const picoValoracion = (j) => (j.mejorValoracion != null ? j.mejorValoracion : j.valoracion) || 0;

// ---------- Jugadores: retiro ----------
/**
 * @param opciones.fase  'cierre' (defecto) | 'anuncio' | 'inmediato'
 *   - 'cierre':    decisión de fin de temporada. Si `retiroAnunciado`, se retira seguro.
 *   - 'anuncio':   (opcional, a mitad de temporada) devuelve `anunciar` con prob. p * PROB_ANUNCIAR; no retira.
 *   - 'inmediato': solo la regla del agente libre veterano (meses sin club). Pensada para revisiones fuera del cierre.
 * @param opciones.anuncioEvaluado  true si esta temporada ya se corrió la fase 'anuncio' (corrige la prob. para no duplicar).
 * @returns {{retira:boolean, inmediato:boolean, anunciar:boolean, probabilidad:number, motivo:string, mods:string[]}}
 */
function evaluarRetiroJugador(rng, jugadorDoc, fechaActual, opciones = {}) {
  const R = B.RETIROS.JUGADOR;
  const j = plano(jugadorDoc);
  const fase = opciones.fase || 'cierre';
  const no = (motivo, probabilidad = 0, mods = []) => ({ retira: false, inmediato: false, anunciar: false, probabilidad, motivo, mods });

  if (j.estadoClub === 'retirado') return no('yaRetirado');
  const edad = edadA(j, fechaActual);
  const esPor = j.posicionPrincipal === 'POR';
  const edadEf = edad - (esPor ? R.PORTERO_DESPLAZAMIENTO : 0);
  const sinClub = j.estadoClub === 'libre' || (!j.clubActual && !j.clubPropietario);   // un cedido SÍ tiene club (clubPropietario)

  if (fase === 'inmediato') {
    const L = R.LIBRE_INMEDIATO;
    if (!sinClub || edad < L.EDAD_MIN || !j.agenteLibreDesde || mesesEntre(j.agenteLibreDesde, fechaActual) < L.MESES_SIN_CLUB) return no('noAplica');
    return rng.chance(L.PROB)
      ? { retira: true, inmediato: true, anunciar: false, probabilidad: L.PROB, motivo: 'agenteLibreVeterano', mods: ['sinClub'] }
      : no('agenteLibreVeterano', L.PROB, ['sinClub']);
  }

  if (fase === 'cierre' && j.retiroAnunciado) return { retira: true, inmediato: false, anunciar: false, probabilidad: 1, motivo: 'anunciado', mods: [] };
  if (fase === 'anuncio' && j.retiroAnunciado) return no('yaAnunciado');

  const base = edadEf < R.EDAD_MIN ? 0 : filaPor(R.PROB_POR_EDAD, edadEf);
  if (base <= 0) return no('joven');
  if (base >= 1 && fase === 'cierre') return { retira: true, inmediato: false, anunciar: false, probabilidad: 1, motivo: 'edadLimite', mods: [] };

  // Modificadores multiplicativos
  const M = R.MODS, mods = [];
  let mult = 1;
  if (sinClub) { mult *= M.SIN_CLUB; mods.push('sinClub'); }
  if (((j.estado && j.estado.diasBaja) || 0) >= M.LESION_GRAVE.DIAS_BAJA) { mult *= M.LESION_GRAVE.MULT; mods.push('lesionGrave'); }
  if (picoValoracion(j) - (j.valoracion || 0) >= M.CAIDA_VALORACION.PUNTOS) { mult *= M.CAIDA_VALORACION.MULT; mods.push('caidaValoracion'); }
  const amb = j.ambicion != null ? j.ambicion : 50;
  if (amb <= M.AMBICION.BAJA_MAX) { mult *= M.AMBICION.BAJA_MULT; mods.push('ambicionBaja'); }
  else if (amb >= M.AMBICION.ALTA_MIN) { mult *= M.AMBICION.ALTA_MULT; mods.push('ambicionAlta'); }
  mult *= M.ROL_EQUIPO[j.rolEquipo] || 1;

  const p = clamp(base * mult, 0, R.PROB_MAX);
  const motivo = mods.includes('lesionGrave') ? 'lesionGrave' : mods.includes('caidaValoracion') ? 'caidaValoracion' : mods.includes('sinClub') ? 'sinClub' : 'edad';

  if (fase === 'anuncio') {
    const q = p * R.PROB_ANUNCIAR;
    return { retira: false, inmediato: false, anunciar: rng.chance(q), probabilidad: q, motivo, mods };
  }
  // Si ya hubo fase de anuncio, la prob. condicional de retirarse sin haberlo anunciado es (p - q) / (1 - q): el total sigue siendo p.
  let pc = p;
  if (opciones.anuncioEvaluado) { const q = p * R.PROB_ANUNCIAR; pc = (p - q) / (1 - q); }
  return { retira: rng.chance(pc), inmediato: false, anunciar: false, probabilidad: pc, motivo, mods };
}

// ---------- Staff: jubilación ----------
/**
 * @param opciones.trasDescensoODestitucion  true si el club descendió o destituyó al empleado esta temporada
 * @returns {{jubila:boolean, probabilidad:number, motivo:string}}
 */
function evaluarJubilacionEmpleado(rng, empleadoDoc, fechaActual, opciones = {}) {
  const S = B.RETIROS.STAFF;
  const e = plano(empleadoDoc);
  if (e.estado === 'jubilado') return { jubila: false, probabilidad: 0, motivo: 'yaJubilado' };
  if (e.estado === 'enMision') return { jubila: false, probabilidad: 0, motivo: 'enMision' };   // se reevalúa la temporada siguiente

  const edad = edadA(e, fechaActual);
  const inicio = S.EDAD_INICIO_POR_ROL[e.tipo] ?? S.EDAD_INICIO_DEFAULT;
  const anios = edad - inicio;
  if (anios < 0) return { jubila: false, probabilidad: 0, motivo: 'joven' };

  const base = filaPor(S.PROB_POR_ANIOS, anios);
  if (base >= 1) return { jubila: true, probabilidad: 1, motivo: 'edadLimite' };

  const sinClub = !e.clubActual;
  let mult = 1;
  if (sinClub) mult *= S.MODS.SIN_CLUB;
  if (opciones.trasDescensoODestitucion) mult *= S.MODS.TRAS_DESCENSO_O_DESTITUCION;
  const p = clamp(base * mult, 0, S.PROB_MAX);
  const motivo = opciones.trasDescensoODestitucion ? 'destitucion' : sinClub ? 'sinClub' : 'edad';
  return { jubila: rng.chance(p), probabilidad: p, motivo };
}

// ---------- Reconversión jugador → empleado ----------
function nivelCarrera(pico) {
  const N = B.RETIROS.RECONVERSION.NIVEL_CARRERA;
  return pico >= N.elite ? 'elite' : pico >= N.profesional ? 'profesional' : 'semiprofesional';
}

function elegirRolReconversion(rng, jugadorDoc, nivel) {
  const R = B.RETIROS.RECONVERSION;
  const j = plano(jugadorDoc);
  const base = j.posicionPrincipal === 'POR' ? R.PESOS_ROL_PORTERO : R.PESOS_ROL;
  const pesos = {};
  for (const [tipo, w] of Object.entries(base)) {
    if (!ROLES[tipo]) continue;                                   // tolera roles retirados de config/roles.js
    pesos[tipo] = w * (nivel === 'elite' ? R.MULT_ELITE_ROL[tipo] ?? 1 : 1);
  }
  return rng.weighted(pesos);
}

/** ¿Un jugador YA retirado da el salto a los banquillos/despachos? Si sí, ya trae el `tipo` elegido. */
function evaluarReconversion(rng, jugadorDoc, fechaActual) {
  const R = B.RETIROS.RECONVERSION;
  const j = plano(jugadorDoc);
  if (j.estadoClub !== 'retirado') return { reconvierte: false, probabilidad: 0, motivo: 'noRetirado' };
  if (edadA(j, fechaActual) < R.EDAD_MIN) return { reconvierte: false, probabilidad: 0, motivo: 'joven' };

  const pico = picoValoracion(j);
  const lider = (j.atributos && j.atributos.mental && j.atributos.mental.liderazgo) || 0;
  const prof = (j.personalidad && j.personalidad.profesionalidad) || 0;
  let p = R.PROB_BASE + filaPor(R.BONUS_PICO, pico);
  if (lider >= R.BONUS_LIDERAZGO.MIN) p += R.BONUS_LIDERAZGO.BONUS;
  if (prof >= R.BONUS_PROFESIONALIDAD.MIN) p += R.BONUS_PROFESIONALIDAD.BONUS;
  p = clamp(p, 0, R.PROB_MAX);

  const nivel = nivelCarrera(pico);
  if (!rng.chance(p)) return { reconvierte: false, probabilidad: p, nivel, motivo: 'seQuedaFuera' };
  return { reconvierte: true, probabilidad: p, nivel, tipo: elegirRolReconversion(rng, j, nivel), motivo: 'reconvertido' };
}

/**
 * Construye (en memoria) el Empleado a partir de un Jugador retirado. Hereda la identidad real y delega la ficha en generarEmpleado.
 * El empleado nace libre (clubActual null, finContrato = fechaActual, como generarAgenteLibre).
 * No toca nombresUsados: el nombre ya está en uso por el jugador.
 * @param opciones.tipo / opciones.nivel  para forzar el rol / nivel (si no, se sortean con la config)
 */
function convertirJugadorAEmpleado(rng, jugadorDoc, fechaActual, opciones = {}) {
  const R = B.RETIROS.RECONVERSION;
  const j = plano(jugadorDoc);
  const pico = picoValoracion(j);
  const nivel = opciones.nivel || nivelCarrera(pico);
  const tipo = opciones.tipo || elegirRolReconversion(rng, j, nivel);
  if (!ROLES[tipo]) throw new Error(`convertirJugadorAEmpleado: rol desconocido "${tipo}"`);

  const ctx = { rng, fechaPartida: new Date(fechaActual), nombresUsados: new Set() };   // descartable: la identidad ya existe
  const edad = edadA(j, fechaActual);
  const fechaNacimiento = j.fechaNacimiento ? new Date(j.fechaNacimiento) : fechaNacimientoDesdeEdad(ctx, edad);

  const Rp = R.REPUTACION;
  const reputacion = Math.round(clamp(Rp.BASE + Rp.POR_VALORACION * pico + (nivel === 'elite' ? Rp.BONUS_ELITE : 0) + rng.gauss(0, Rp.SD), Rp.MIN, Rp.MAX));
  const licencia = rng.weighted(R.LICENCIA_POR_NIVEL[nivel]);

  const personalidad = { ...(j.personalidad || {}) };
  if (!personalidad.etiqueta) personalidad.etiqueta = etiquetaPersonalidad(personalidad, (j.atributos && j.atributos.mental && j.atributos.mental.liderazgo) || 0);

  const emp = generarEmpleado(ctx, {
    tipo,
    club: { pais: normalizarPais(j.nacionalidad), reputacion },       // solo usado para sueldo y, en ojeadores, la región
    libre: true,
    identidad: {
      nombre: j.nombre, edad, fechaNacimiento, nacionalidad: j.nacionalidad, bandera: j.bandera || null,
      idiomas: [...(j.idiomas || [])], personalidad, reputacion, licencia, carrera: { exJugador: true, nivel }
    }
  });

  return { ...emp, partidaId: j.partidaId, clubActual: null, jugadorOrigenId: j._id, fechaJubilacion: null };
}

module.exports = {
  evaluarRetiroJugador, evaluarJubilacionEmpleado, evaluarReconversion, convertirJugadorAEmpleado,
  // utilidades reutilizables por el orquestador / tests
  edadA, nivelCarrera, elegirRolReconversion
};
