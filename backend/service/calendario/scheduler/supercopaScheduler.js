'use strict';
/**
 * Supercopas: resuelve fechas exactas (candidatas validadas contra la línea temporal real) y construye el cuadro
 * como una eliminatoria de faseEngine (partido único = FINAL; semifinales = ELIMINATORIA + FINAL).
 * No programa nada por sí mismo: devuelve el estado y las fechas; el orquestador llama a generarRonda/programarPartidos.
 * Nada se calla: si ninguna candidata es válida lanza SUPERCOPA_SIN_FECHA con el motivo de cada descarte.
 */
const { ventanaLigaCorta, inicioDia, DIA, H } = require('../core/reglas');
const { crearEliminatoria } = require('../orchestrator/faseEngine');

const err = (code, msg) => Object.assign(new Error(msg), { code });
const lunesDe = (ms) => inicioDia(ms) - ((new Date(ms).getUTCDay() + 6) % 7) * DIA;
const offDow = (dow) => (dow + 6) % 7;                          // 1=lun..7=dom -> 0..6
const anioNatural = (anio, mes) => (mes >= 7 ? anio : anio + 1);

function resolverRegla(r, anio) {
    const h = (r.h ?? 20) * H;
    if (r.tipo === 'inicio_liga') return lunesDe(+ventanaLigaCorta(anio).inicio) + ((r.semanas || 0) * 7 + offDow(r.dow)) * DIA + h;
    if (r.tipo === 'dow_desde' || r.tipo === 'dow_hasta') {
        const base = Date.UTC(anioNatural(anio, r.mes), r.mes - 1, r.dia), dowBase = new Date(base).getUTCDay() || 7;
        return r.tipo === 'dow_desde' ? base + ((r.dow - dowBase + 7) % 7) * DIA + h : base - ((dowBase - r.dow + 7) % 7) * DIA + h;
    }
    throw err('SUPERCOPA_REGLA', `regla de fecha desconocida: ${JSON.stringify(r)}`);
}

/** Mismas condiciones que programarFechaFija (+ separación respecto a las semifinales ya elegidas). null = válida. */
function motivoInvalida(t, equipos, { tl, ventana, previas = [] }) {
    if (t < +ventana.inicio || t > +ventana.fin) return 'fuera de la ventana de temporada';
    const bl = tl.bloqueos.find(b => b.tipo !== 'FINAL_INTL' && t >= +b.desde && t <= +b.hasta);
    if (bl) return `cae en el bloqueo ${bl.tipo}`;
    if (previas.some(p => Math.abs(t - p) < 72 * H)) return 'a menos de 72 h de una semifinal';
    for (const e of equipos) for (const id of tl.vecinosEnVentana(e, t, 72)) if (tl.partidos.get(id).fijo) return `el club ${e} tiene el fijo ${id} a menos de 72 h`;
    return null;
}

/** Todas las candidatas válidas (en orden de preferencia) y el motivo de cada descartada. */
function validas(candidatas, equipos, anio, ctx) {
    const ok = [], descartes = [];
    for (const r of [].concat(candidatas || [])) {
        const t = resolverRegla(r, anio), m = motivoInvalida(t, equipos, ctx);
        if (m) descartes.push(`${new Date(t).toISOString()}: ${m}`); else if (!ok.includes(t)) ok.push(t);
    }
    return { ok, descartes };
}

function elegirFecha(candidatas, equipos, anio, ctx, etiqueta) {
    const { ok, descartes } = validas(candidatas, equipos, anio, ctx);
    if (ok.length) return ok[0];
    throw err('SUPERCOPA_SIN_FECHA', `${etiqueta}: ninguna fecha candidata válida (${descartes.join('; ') || 'sin candidatas'})`);
}

/** Las supercopas de agosto caen ANTES de la J1: ventana propia; ventanaTemporada no se toca (semanasDe indexa desde su lunes inicial). */
function ventanaSupercopas(anio, ventana) {
    const lunes = lunesDe(+ventanaLigaCorta(anio).inicio);
    return { inicio: new Date(Math.min(+ventana.inicio, lunes - 7 * DIA)), fin: ventana.fin };
}

/**
 * @param eq [{ id, fuerza }]   @param spec  salida de config/supercopas.especDe
 * @returns { ko, formato, fechas:{ semis:[ms,ms]|null, final:ms } }  ko = estado de faseEngine (ronda 0 aún sin generar)
 */
function crearSupercopa({ id, nombre, pais = null, eq, spec, anio, tl, ventana, semilla = 1 }) {
    const orden = [...eq].map(e => ({ id: String(e.id), fuerza: e.fuerza || 0 })).sort((a, b) => (b.fuerza - a.fuerza) || a.id.localeCompare(b.id));
    const formato = spec.formato === 'auto' ? (orden.length === 4 ? 'semis_final' : 'final') : spec.formato;
    if (formato !== 'final' && formato !== 'semis_final') throw err('SUPERCOPA_CONFIG', `${nombre}: formato "${spec.formato}" no soportado`);
    const esperados = formato === 'final' ? 2 : 4;
    if (orden.length !== esperados) throw err('SUPERCOPA_EQUIPOS', `${nombre}: el formato ${formato} necesita ${esperados} clubes y hay ${orden.length}`);

    const neutral = spec.neutral !== false, ctx = { tl, ventana }, todos = orden.map(e => e.id);
    const ranking = Object.fromEntries(orden.map((e, i) => [e.id, i + 1]));
    const lazo = (llave, a, b) => ({ llave, a, b, local1: 'peor_ranking' });
    let rondas, semis = null, final;

    if (formato === 'final') {
        final = elegirFecha(spec.fecha, todos, anio, ctx, nombre);
        rondas = [{ clave: 'F', nombre: 'Final', legs: 1, esFinal: true, neutral, lazos: [lazo('F', { equipo: orden[0].id }, { equipo: orden[1].id })] }];
    } else {
        if (!Array.isArray(spec.semis) || spec.semis.length !== 2) throw err('SUPERCOPA_CONFIG', `${nombre}: semis_final necesita spec.semis con 2 fechas`);
        const cruces = [[orden[0], orden[3]], [orden[1], orden[2]]];
        const v1 = validas(spec.semis[0], cruces[0].map(e => e.id), anio, ctx);
        const v2 = validas(spec.semis[1], cruces[1].map(e => e.id), anio, ctx);
        const vf = validas(spec.fecha, todos, anio, ctx);                 // la final debe valer para cualquier finalista
        const sel = (() => {                                               // primero semis en instantes distintos; si no hay, se permite coincidir
            for (const distintas of [true, false]) for (const f of vf.ok) for (const a of v1.ok) for (const b of v2.ok)
                if ((!distintas || a !== b) && f - Math.max(a, b) >= 72 * H) return { semis: [a, b], final: f };
            return null;
        })();
        if (!sel) throw err('SUPERCOPA_SIN_FECHA', `${nombre}: ninguna combinación semis+final válida (≥72 h entre semis y final). ` +
            `SF1 válidas=${v1.ok.length} [${v1.descartes.join('; ')}] · SF2 válidas=${v2.ok.length} [${v2.descartes.join('; ')}] · final válidas=${vf.ok.length} [${vf.descartes.join('; ')}]`);
        semis = sel.semis; final = sel.final;
        rondas = [
            { clave: 'SF', nombre: 'Semifinales', legs: 1, neutral, ventana: [{ fechas: semis }],       // un instante exacto por semifinal
              lazos: cruces.map((cr, i) => lazo(`S${i + 1}`, { equipo: cr[0].id }, { equipo: cr[1].id })) },
            { clave: 'F', nombre: 'Final', legs: 1, esFinal: true, neutral, lazos: [lazo('F', { ganadorDe: 'SF:S1' }, { ganadorDe: 'SF:S2' })] }
        ];
    }
    const ko = crearEliminatoria({ id, competicionId: id, nombre, pais, rondas, equipos: orden, ranking, semilla, fechaFinal: final });
    return { ko, formato, fechas: { semis, final } };
}

module.exports = { crearSupercopa, ventanaSupercopas, resolverRegla, elegirFecha, validas, motivoInvalida };