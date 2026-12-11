'use strict';
/**
 * Línea temporal por equipo en memoria: sustituye a las consultas a Mongo por candidato.
 * Inserción/borrado O(log n + n_equipo); consulta de descanso O(log n).
 */
const { H } = require('./reglas');

class LineaTemporal {
    constructor() {
        this.eventos = new Map();     // equipoId -> [{t, id}] ordenado por t
        this.partidos = new Map();    // id -> partido {id, fecha:Date, local, visitante, fijo, ...}
        this.porInstante = new Map(); // t -> nº partidos (capacidad de slot)
        this.bloqueos = [];           // [{tipo, desde:Date, hasta:Date}]
    }

    _arr(e) { const k = String(e); let a = this.eventos.get(k); if (!a) { a = []; this.eventos.set(k, a); } return a; }
    static _lb(arr, t) { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m].t < t) lo = m + 1; else hi = m; } return lo; }

    agregar(p) {
        if (this.partidos.has(p.id)) throw new Error(`Partido duplicado en línea temporal: ${p.id}`);
        this.partidos.set(p.id, p);
        const t = +p.fecha;
        for (const e of [p.local, p.visitante]) { const a = this._arr(e); a.splice(LineaTemporal._lb(a, t), 0, { t, id: p.id }); }
        this.porInstante.set(t, (this.porInstante.get(t) || 0) + 1);
        return p;
    }

    quitar(id) {
        const p = this.partidos.get(id); if (!p) return null;
        const t = +p.fecha;
        for (const e of [p.local, p.visitante]) {
            const a = this._arr(e); let i = LineaTemporal._lb(a, t);
            while (a[i] && a[i].id !== id) i++;
            if (a[i]) a.splice(i, 1);
        }
        const c = (this.porInstante.get(t) || 1) - 1;
        if (c <= 0) this.porInstante.delete(t); else this.porInstante.set(t, c);
        this.partidos.delete(id);
        return p;
    }

    agregarBloqueo(b) { this.bloqueos.push(b); }
    enBloqueo(t) { return this.bloqueos.some(b => t >= +b.desde && t <= +b.hasta); }
    ocupacion(t) { return this.porInstante.get(t) || 0; }

    /** Ids de partidos del equipo a menos de `horas` de `t` (excluye ignorarId). */
    vecinosEnVentana(equipo, t, horas, ignorarId = null) {
        const a = this._arr(equipo), lim = horas * H, res = [];
        const i = LineaTemporal._lb(a, t);
        for (let k = i - 1; k >= 0 && t - a[k].t < lim; k--) if (a[k].id !== ignorarId) res.push(a[k].id);
        for (let k = i; k < a.length && a[k].t - t < lim; k++) if (a[k].id !== ignorarId) res.push(a[k].id);
        return res;
    }

    descansoOk(equipos, t, horas, ignorarId = null) {
        for (const e of equipos) if (this.vecinosEnVentana(e, t, horas, ignorarId).length) return false;
        return true;
    }

    partidosEnRango(desde, hasta) {
        const r = []; for (const p of this.partidos.values()) { const t = +p.fecha; if (t >= +desde && t <= +hasta) r.push(p); }
        return r;
    }
}

module.exports = { LineaTemporal };
