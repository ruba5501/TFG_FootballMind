'use strict';
/** Almacén en memoria con la misma interfaz que mongoStore (pruebas y simulaciones sin base de datos). */
class MemoryStore {
    constructor({ partidaId, competiciones, clubes, docs }) {
        this.partidaId = partidaId; this.comps = competiciones.map(c => ({ ...c })); this._clubes = clubes;
        this.docs = new Map(); this.porComp = new Map();
        docs.forEach(d => this._alta(d));
    }
    _alta(d) {
        if (this.docs.has(d.clave)) throw Object.assign(new Error(`E11000 clave duplicada: ${d.clave}`), { code: 11000 });   // imita el índice único
        this.docs.set(d.clave, d);
        const k = String(d.competicionId); if (!this.porComp.has(k)) this.porComp.set(k, []); this.porComp.get(k).push(d);
    }
    async competiciones() { return this.comps; }
    async clubes() { return this._clubes; }
    async partidosDesde(fecha) { return [...this.docs.values()].filter(d => +d.fecha >= +fecha); }
    async partidosDeCompeticion(id) { return this.porComp.get(String(id)) || []; }
    async aplicar({ nuevos = [], actualizados = new Map(), estados = {}, campeones = {} }) {
        for (const d of nuevos) this._alta(d);
        for (const [clave, set] of actualizados) { const d = this.docs.get(clave); if (!d) throw new Error(`actualizar: ${clave} no existe`); Object.assign(d, set); }
        for (const [id, est] of Object.entries(estados)) { const c = this.comps.find(x => String(x._id) === id); c.estadoFases = est; }
        for (const [id, camp] of Object.entries(campeones)) { const c = this.comps.find(x => String(x._id) === id); c.actualCampeon = camp; c.faseActual = 'finalizada'; }
    }
}
module.exports = { MemoryStore };
