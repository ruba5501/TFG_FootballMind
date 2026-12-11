'use strict';
/**
 * Sustituye a `generarCalendario(partidaId)`. Carga documentos, genera la temporada en memoria
 * (función pura) y solo entonces escribe: si la generación falla, NO se borra nada.
 *
 *   const { generarCalendarioTemporada } = require('./persistence/mongoAdapter');
 *   await generarCalendarioTemporada(partidaId, { models: { Partida, Competicion, Club, Partido }, ligasJson });
 */
const { generarTemporada } = require('../orchestrator/seasonGenerator');
const { aPartidoDoc } = require('./mapeo');

async function generarCalendarioTemporada(partidaId, { models, ligasJson = null, semilla = null, opciones = {}, campeonesVigentes = {}, lote = 5000, generador = generarTemporada } = {}) {
    const { Partida, Competicion, Club, Partido } = models;
    const partida = await Partida.findById(partidaId).lean();
    if (!partida) throw Object.assign(new Error(`Partida ${partidaId} no existe`), { code: 'PARTIDA_NO_EXISTE' });
    const competiciones = await Competicion.find({ partidaId }).lean();           // filtrado por partida (el código antiguo hacía find({}))
    const clubes = await Club.find({ partidaId }, 'pais federacion reputacion division esFilial ligaId').lean();

    const semillaFinal = semilla !== null ? semilla : parseInt(String(partidaId).slice(-8), 16) >>> 0;
    const res = generador({ partidaId: String(partidaId), fechaActual: partida.fechaActual, competiciones, clubes, ligasJson, semilla: semillaFinal, campeonesVigentes, opciones });

    // Solo ahora se toca la base de datos
    await Partido.deleteMany({ partidaId });
    const docs = res.partidos.map(p => aPartidoDoc(p, partidaId));
    for (let i = 0; i < docs.length; i += lote) await Partido.insertMany(docs.slice(i, i + lote), { ordered: false });
    const ops = Object.entries(res.estados).map(([id, estado]) => ({ updateOne: { filter: { _id: id, partidaId }, update: { $set: { estadoFases: estado, faseActual: 'regular' } } } }));
    if (ops.length) await Competicion.bulkWrite(ops);
    return { informe: res.informe, partidos: docs.length, competicionesConEstado: ops.length };
}

module.exports = { generarCalendarioTemporada };
