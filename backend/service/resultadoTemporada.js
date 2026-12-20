'use strict';
/**
 * Resultado de la temporada del club del usuario, leído con las mismas reglas que service/finanzas.js:
 *  - La liga está CERRADA cuando su competición no tiene partidos pendientes (igual que premiarLigas).
 *  - La clasificación sale de Club.statsTemporada (puntos, diferencia de goles, goles a favor), NO de Competicion.tabla.
 *  - El objetivo es Club.expectativas.posicionEsperada; si no existe, el puesto que le corresponde por reputación
 *    dentro de su liga (mismo criterio que calcularEntornos en finanzas).
 *  - La temporada se identifica con temporadaDe(fecha del último partido de liga), como en finanzas.
 *
 * Devuelve { anio, posicion, posicionEsperada, totalEquipos, campeon, copa } o null si todavía no se puede valorar.
 * No depende del ciclo de plantillas ni de la fecha del año: sirve también para ligas de calendario distinto (Argentina, Brasil...).
 *
 * @param yaValorada  (anio) => Promise<boolean>  evita recalcular cada día una temporada ya valorada (opcional)
 * @param temporadaDe por defecto la de service/finanzas (inyectable para tests)
 */
async function obtenerResultadoTemporada({
  models: { Club, Competicion, Partido }, partidaId, clubId, yaValorada = null,
  temporadaDe = require('./finanzas').temporadaDe
}) {
  const club = await Club.findById(clubId).select('liga competiciones expectativas reputacion').lean();
  if (!club || !club.liga) return null;
  const ligaId = club.liga;

  // 1) ¿Liga terminada?
  if (await Partido.exists({ partidaId, competicionId: ligaId, jugado: false })) return null;
  const ultimo = await Partido.findOne({ partidaId, competicionId: ligaId, jugado: true }).sort({ fecha: -1 }).select('fecha').lean();
  if (!ultimo) return null; // todavía sin calendario
  const anio = temporadaDe(ultimo.fecha);
  if (yaValorada && await yaValorada(anio)) return null;

  // 2) Clasificación final (mismo orden y desempates que premiarLigas)
  const clubes = await Club.find({ partidaId, 'statsTemporada.competicionId': ligaId }).select('reputacion statsTemporada').lean();
  const fila = (c) => c.statsTemporada.find((x) => String(x.competicionId) === String(ligaId)) || {};
  const tabla = clubes
    .filter((c) => (fila(c).pj || 0) > 0)
    .sort((a, b) => (fila(b).puntos || 0) - (fila(a).puntos || 0)
      || ((fila(b).gf || 0) - (fila(b).gc || 0)) - ((fila(a).gf || 0) - (fila(a).gc || 0))
      || (fila(b).gf || 0) - (fila(a).gf || 0));
  const idx = tabla.findIndex((c) => String(c._id) === String(clubId));
  if (idx < 0 || tabla.length < 2) return null;

  // 3) Objetivo del club
  const porRep = [...tabla].sort((a, b) => (b.reputacion || 0) - (a.reputacion || 0));
  const posicionEsperada = club.expectativas?.posicionEsperada ?? (porRep.findIndex((c) => String(c._id) === String(clubId)) + 1);

  // 4) Copa ganada ESTA temporada (se exige que su último partido sea de la misma temporada para no contar copas antiguas)
  let copa = false;
  const copas = await Competicion.find({ _id: { $in: club.competiciones || [] }, tipo: 'copa', actualCampeon: clubId }).select('_id').lean();
  for (const c of copas) {
    const u = await Partido.findOne({ partidaId, competicionId: c._id, jugado: true }).sort({ fecha: -1 }).select('fecha').lean();
    if (u && temporadaDe(u.fecha) === anio) { copa = true; break; }
  }

  return { anio, posicion: idx + 1, posicionEsperada, totalEquipos: tabla.length, campeon: idx === 0, copa };
}

module.exports = { obtenerResultadoTemporada };