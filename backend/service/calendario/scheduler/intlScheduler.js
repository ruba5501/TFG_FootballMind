'use strict';
/**
 * Programa una fase de liga/grupos continental: la jornada k va a la semana `semanas[k-1]` del formato,
 * con la plantilla de franjas del formato. Son partidos FIJOS: la liga nacional se planifica alrededor.
 */
const { programarPartidos, semanasDe } = require('./copaScheduler');
const err = (code, msg) => Object.assign(new Error(msg), { code });

function programarCalendarioInternacional(partidos, fmt, ctx) {
    const lunes = semanasDe(ctx.ventana), porJ = new Map();
    for (const p of partidos) { if (!porJ.has(p.jornada)) porJ.set(p.jornada, []); porJ.get(p.jornada).push(p); }
    const informes = [];
    for (const [j, ps] of [...porJ].sort((a, b) => a[0] - b[0])) {
        const w = fmt.semanas[j - 1];
        if (w === undefined || lunes[w] === undefined) throw err('INTL_SEMANA_INVALIDA', `internacional: la jornada ${j} no tiene semana válida`);
        informes.push(programarPartidos(ps, { lunes: lunes[w], plantilla: fmt.plantilla }, ctx));
    }
    return informes;
}
module.exports = { programarCalendarioInternacional };
