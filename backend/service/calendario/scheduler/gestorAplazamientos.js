'use strict';
/**
 * Detección de conflictos + cola de aplazamientos.
 *
 * Política de prioridad: los partidos `fijo:true` (parones, internacionales, copas con ventana
 * rígida) NUNCA se mueven; los `fijo:false` (liga) se reubican en el primer hueco válido.
 *
 * Niveles de descanso (nunca silenciosos):
 *   A) >= 72 h  -> estado 'aplazado'
 *   B) >= 48 h  -> estado 'aplazado' + descansoReducido:true
 *   C) sin hueco antes del límite -> vuelve a su fecha original con
 *      estado 'conflicto_sin_resolver' (el orquestador debe tratarlo / avisar).
 */
const { H, DIA, REGLAS, inicioDia, diaSemana } = require('../core/reglas');

// Slots de reserva para aplazados (dow 0=dom). Hora de juego UTC de referencia.
const SLOTS_DEFECTO = [
    { dow: 2, h: 19 }, { dow: 2, h: 21 }, { dow: 3, h: 19 }, { dow: 3, h: 21 },
    { dow: 6, h: 15 }, { dow: 6, h: 19 }, { dow: 0, h: 15 }, { dow: 0, h: 19 }
];

class GestorAplazamientos {
    constructor(timeline, { slots = SLOTS_DEFECTO, maxPorSlot = Infinity, ventanaFin = null,
                            descansoHoras = REGLAS.descansoHoras, descansoExtremoHoras = REGLAS.descansoExtremoHoras,
                            limitePorCompeticion = new Map() } = {}) {
        this.tl = timeline;
        this.slots = slots.slice().sort((a, b) => a.h - b.h);
        this.maxPorSlot = maxPorSlot;
        this.ventanaFin = ventanaFin ? +ventanaFin : Infinity;
        this.horasA = descansoHoras;
        this.horasB = descansoExtremoHoras;
        this.limitePorCompeticion = limitePorCompeticion;   // competicionId -> ms: fin de su ventana propia (p. ej. ligas <= 20 equipos)
    }

    *slotsDesde(desdeMs, limiteMs) {
        for (let d = inicioDia(desdeMs); d <= limiteMs; d += DIA) {
            for (const s of this.slots) {
                if (s.dow !== diaSemana(d)) continue;
                const t = d + s.h * H;
                if (t > desdeMs && t <= limiteMs) yield t;
            }
        }
    }

    buscarHueco(p, desdeMs, limiteMs, horas) {
        const eq = [p.local, p.visitante];
        for (const t of this.slotsDesde(desdeMs, limiteMs)) {
            if (this.tl.enBloqueo(t)) continue;
            if (this.tl.ocupacion(t) >= this.maxPorSlot) continue;
            if (this.tl.descansoOk(eq, t, horas, p.id)) return t;
        }
        return null;
    }

    /** Reubica un partido ya extraído de la línea temporal. Devuelve su resultado. */
    _reubicar(p, motivo, limiteMs) {
        const original = +p.fecha;
        for (const [horas, reducido] of [[this.horasA, false], [this.horasB, true]]) {
            const t = this.buscarHueco(p, original, limiteMs, horas);
            if (t !== null) {
                p.fechaOriginal = p.fechaOriginal || new Date(original);
                p.fecha = new Date(t);
                p.estado = 'aplazado';
                p.motivoAplazamiento = motivo;
                p.descansoReducido = reducido;
                this.tl.agregar(p);
                return reducido ? 'reducido' : 'ok';
            }
        }
        p.estado = 'conflicto_sin_resolver';
        p.motivoAplazamiento = motivo;
        this.tl.agregar(p);
        return 'sin_hueco';
    }

    /**
     * Inserta partidos fijos y reubica los partidos móviles que violan descanso con ellos.
     * @param {Array} nuevosFijos partidos {id, fecha, local, visitante, fijo:true, ...}
     * @param {object} o.limiteDe  (partido)=>Date|ms límite de reubicación (def. fin de ventana)
     * @param {string} o.motivo
     */
    reconciliar(nuevosFijos, { limiteDe = null, motivo = 'solape_con_fijo' } = {}) {
        const informe = { insertados: 0, movidos: 0, reducidos: 0, sinHueco: [], conflictosFijos: [], movidosIds: [] };
        const afectados = new Map();
        for (const f of nuevosFijos) { f.fijo = true; this.tl.agregar(f); informe.insertados++; }
        for (const f of nuevosFijos) {
            for (const e of [f.local, f.visitante]) {
                for (const id of this.tl.vecinosEnVentana(e, +f.fecha, this.horasA, f.id)) {
                    const v = this.tl.partidos.get(id);
                    if (v.fijo) informe.conflictosFijos.push([f.id, v.id]);
                    else afectados.set(v.id, v);
                }
            }
        }
        this._procesar(afectados, motivo, limiteDe, informe);
        return informe;
    }

    /** Parón/bloqueo (FIFA…): reubica los partidos móviles que caen dentro. */
    aplicarBloqueo(bloqueo, { limiteDe = null } = {}) {
        this.tl.agregarBloqueo(bloqueo);
        const informe = { insertados: 0, movidos: 0, reducidos: 0, sinHueco: [], conflictosFijos: [], movidosIds: [] };
        const afectados = new Map();
        for (const p of this.tl.partidosEnRango(bloqueo.desde, bloqueo.hasta)) {
            if (!p.fijo) afectados.set(p.id, p);
        }
        this._procesar(afectados, `bloqueo_${bloqueo.tipo}`, limiteDe, informe);
        return informe;
    }

    _procesar(afectados, motivo, limiteDe, informe) {
        const lista = [...afectados.values()].sort((a, b) => +a.fecha - +b.fecha || String(a.id).localeCompare(String(b.id)));
        for (const p of lista) this.tl.quitar(p.id);
        for (const p of lista) {
            const lc = this.limitePorCompeticion.get(String(p.competicionId));
            const limite = Math.min(limiteDe ? +limiteDe(p) : Infinity, lc === undefined ? Infinity : +lc, this.ventanaFin);
            const r = this._reubicar(p, motivo, limite);
            if (r === 'sin_hueco') informe.sinHueco.push(p.id);
            else { informe.movidos++; informe.movidosIds.push(p.id); if (r === 'reducido') informe.reducidos++; }
        }
    }
}

module.exports = { GestorAplazamientos, SLOTS_DEFECTO };