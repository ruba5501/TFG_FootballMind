'use strict';
/**
 * ADAPTADOR: es la única pieza de la progresión que depende de cómo guardas clasificaciones y campeones.
 *
 * Debe devolver, para el club del usuario y la temporada `anio` que acaba de cerrar:
 *   { posicion, posicionEsperada, totalEquipos, campeon, copa }   (o null si todavía no se puede saber)
 *
 * `posicionEsperada` = objetivo implícito: puesto que le corresponde por reputación dentro de su liga
 * (el club más prestigioso "debe" ser 1º, el 10º en reputación "debe" ser 10º...). Si más adelante tienes
 * objetivos explícitos de directiva, devuelve aquí ese puesto en su lugar.
 */

/** Puesto esperado por reputación. `clubesLiga`: [{_id, reputacion}] de la liga del usuario. */
function posicionEsperadaPorReputacion(clubesLiga, clubId) {
  const orden = [...clubesLiga].sort((a, b) => (b.reputacion || 0) - (a.reputacion || 0));
  const idx = orden.findIndex((c) => String(c._id) === String(clubId));
  return idx === -1 ? null : idx + 1;
}

async function obtenerResultadoTemporada({ models, partidaId, clubId, anio }) {
  // TODO: leer la clasificación final de la liga del club (models.Competicion / models.Partido) y devolver
  //   { posicion, posicionEsperada: posicionEsperadaPorReputacion(clubesDeLaLiga, clubId), totalEquipos, campeon, copa }
  return null; // mientras devuelva null no se conceden puntos (y no se rompe nada)
}

module.exports = { obtenerResultadoTemporada, posicionEsperadaPorReputacion };
