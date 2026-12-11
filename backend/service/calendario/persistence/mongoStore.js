'use strict';
/**
 * Almacén Mongoose con la interfaz que usa el motor dinámico.
 *   const store = new MongoStore({ partidaId, models: { Competicion, Club, Partido } });
 *   await avanzarCompeticiones({ store, fecha: partida.fechaActual, anio });
 * NOTA: escrito contra la API de Mongoose pero SIN probar contra una base real (ver informe de entrega).
 */
class MongoStore {
    constructor({ partidaId, models }) { this.partidaId = partidaId; this.m = models; }
    async competiciones() { return this.m.Competicion.find({ partidaId: this.partidaId }).lean(); }
    async clubes() { return this.m.Club.find({ partidaId: this.partidaId }, 'pais federacion reputacion division esFilial').lean(); }
    async partidosDesde(fecha) { return this.m.Partido.find({ partidaId: this.partidaId, fecha: { $gte: fecha } }).lean(); }
    async partidosDeCompeticion(id) { return this.m.Partido.find({ partidaId: this.partidaId, competicionId: id }).lean(); }
    async aplicar({ nuevos = [], actualizados = new Map(), estados = {}, campeones = {} }) {
        const { Partido, Competicion } = this.m, partidaId = this.partidaId;
        if (nuevos.length) await Partido.insertMany(nuevos, { ordered: true });          // el índice único (partidaId, clave) impide duplicados
        const ops = [...actualizados].map(([clave, set]) => ({ updateOne: { filter: { partidaId, clave }, update: { $set: set } } }));
        if (ops.length) await Partido.bulkWrite(ops);
        const cops = [];
        for (const [id, est] of Object.entries(estados)) cops.push({ updateOne: { filter: { _id: id, partidaId }, update: { $set: { estadoFases: est } } } });
        for (const [id, camp] of Object.entries(campeones)) cops.push({ updateOne: { filter: { _id: id, partidaId }, update: { $set: { actualCampeon: camp, faseActual: 'finalizada' } } } });
        if (cops.length) await Competicion.bulkWrite(cops);
    }
}
module.exports = { MongoStore };
