'use strict';
/**
 * Fechas de copas nacionales.
 *  - planificarVentanasCopa: reparte las rondas (y sus partidos de ida/vuelta) en semanas válidas, espaciadas,
 *    fuera de parones FIFA y de las jornadas europeas; la final, un sábado. Devuelve además los rangos de semana
 *    que el planificador de liga debe evitar para intersemanales.
 *  - programarPartidos: asigna cada partido de una ronda a una franja (asignación óptima): jamás pisa un
 *    partido FIJO (<72 h) si hay alternativa y minimiza los partidos de liga afectados; después reconcilia
 *    (la liga cede, la copa no).
 *  - programarFechaFija: coloca partidos en un instante EXACTO (finales continentales de mayo). Es la única vía que
 *    puede usar el hueco de la reserva FINAL_INTL; programarPartidos delega aquí cuando la ventana trae `fecha`.
 */
const { H, DIA, inicioDia } = require('../core/reglas');
const { hungaro } = require('./ligaScheduler');
const { crearPRNG } = require('../core/prng');

const MID_COPA = [{ off: 1, h: 18, valor: 3 }, { off: 1, h: 19, valor: 4 }, { off: 2, h: 18, valor: 3 }, { off: 2, h: 19, valor: 5 }, { off: 3, h: 18, valor: 1 }, { off: 3, h: 19, valor: 1 }];
const FDS_COPA = [{ off: 5, h: 14, valor: 3 }, { off: 5, h: 16, valor: 4 }, { off: 6, h: 13, valor: 3 }, { off: 6, h: 15, valor: 4 }, { off: 6, h: 17, valor: 5 }];
const FINAL_COPA = [{ off: 5, h: 18, valor: 9 }];
const err = (code, msg) => Object.assign(new Error(msg), { code });

function semanasDe(ventana) {
    const ini = +ventana.inicio, fin = +ventana.fin;
    let lunes = inicioDia(ini) - ((new Date(ini).getUTCDay() + 6) % 7) * DIA;
    const out = []; for (; lunes <= fin; lunes += 7 * DIA) out.push(lunes);
    return out;
}
const plantillaDe = (dia) => (dia === 'final' ? FINAL_COPA : dia === 'fds' ? FDS_COPA : MID_COPA);
const slotsSemana = (lunes, dia, ventana, tl) => plantillaDe(dia).map(s => ({ t: lunes + s.off * DIA + s.h * H, valor: s.valor }))
    .filter(s => s.t >= +ventana.inicio && s.t <= +ventana.fin && !tl.enBloqueo(s.t));
const enRangos = (lunes, rangos) => rangos.some(r => +r.desde <= lunes + 6 * DIA && +r.hasta >= lunes);

/**
 * @param rondas  salida de estructuraRondas().rondas
 * @returns { porClave: { clave: [{ lunes, dia }] (uno por partido de la eliminatoria) }, rangos: [{desde, hasta}] }
 */
function planificarVentanasCopa(rondas, { ventana, tl, evitar = [], inicioMin = 3, posFinal = 0.9 }) {
    const semanas = semanasDe(ventana);
    const validaMid = (w) => !enRangos(semanas[w], evitar) && slotsSemana(semanas[w], 'mid', ventana, tl).length > 0;
    const validaFinal = (w) => !enRangos(semanas[w], evitar) && slotsSemana(semanas[w], 'final', ventana, tl).length > 0;

    let semFinal = -1;
    for (let w = Math.min(semanas.length - 1, Math.floor(posFinal * semanas.length)); w > inicioMin; w--) if (validaFinal(w)) { semFinal = w; break; }
    if (semFinal < 0) throw err('COPA_SIN_VENTANA', 'copa: sin semana válida para la final');

    const V = []; for (let w = inicioMin; w <= semFinal - 2; w++) if (validaMid(w)) V.push(w);
    const final = rondas[rondas.length - 1];
    const noFinal = rondas.slice(0, -1);
    const S = noFinal.reduce((a, r) => a + r.legs, 0) + (final.legs - 1);
    if (V.length < S) throw err('COPA_SIN_VENTANA', `copa: ${S} fechas intermedias necesarias y solo hay ${V.length} semanas válidas`);

    const porClave = {}; let k = 0;
    const siguiente = () => ({ lunes: semanas[V[Math.floor((k++) * V.length / S)]], dia: 'mid' });
    for (const r of noFinal) porClave[r.clave] = Array.from({ length: r.legs }, siguiente);
    porClave[final.clave] = [...Array.from({ length: final.legs - 1 }, siguiente), { lunes: semanas[semFinal], dia: 'final' }];

    const usadas = new Set(Object.values(porClave).flat().map(v => v.lunes));
    return { porClave, rangos: [...usadas].map(l => ({ desde: new Date(l), hasta: new Date(l + 6 * DIA + 23 * H) })) };
}

/**
 * Coloca partidos en un instante exacto. Lo que sí comprueba (nada se calla):
 *  - dentro de la ventana de temporada y fuera de bloqueos duros (FIFA, Navidad); la reserva FINAL_INTL se ignora a propósito;
 *  - ningún partido FIJO de esos equipos a < 72 h (si lo hay, lanza FINAL_DESCANSO sin tocar la línea temporal).
 * Los partidos móviles (liga) a < 72 h se reubican con el gestor (con la reserva no debería haber ninguno).
 */
function programarFechaFija(partidos, fecha, { tl, gestor, ventana, limiteDe = null, motivo = 'solape_con_final' }) {
    const t = +new Date(fecha);
    if (Number.isNaN(t) || t < +ventana.inicio || t > +ventana.fin) throw err('FECHA_FIJA_FUERA_DE_VENTANA', `fecha fija ${fecha} fuera de la ventana de temporada`);
    if (tl.bloqueos.some(b => b.tipo !== 'FINAL_INTL' && t >= +b.desde && t <= +b.hasta)) throw err('FECHA_FIJA_EN_BLOQUEO', `fecha fija ${new Date(t).toISOString()} cae en un parón/bloqueo`);
    for (const p of partidos) for (const e of [p.local, p.visitante]) for (const id of tl.vecinosEnVentana(e, t, 72))
        if (tl.partidos.get(id).fijo) throw err('FINAL_DESCANSO', `${p.id}: el equipo ${e} tiene el partido fijo ${id} a menos de 72 h de ${new Date(t).toISOString()}`);
    partidos.forEach(p => { p.fecha = new Date(t); });
    return gestor.reconciliar(partidos, { limiteDe: limiteDe || (() => +ventana.fin), motivo });
}

/**
 * Asigna fecha a los partidos de UNA ronda/leg y los registra como fijos (reconcilia la liga).
 * @param partidos [{ id, local, visitante, ... }]  (se les asigna .fecha)
 * @param vr       { lunes, dia }  ó  { fecha }  (instante exacto: finales continentales -> programarFechaFija)
 */
function programarPartidos(partidos, vr, { tl, gestor, ventana, semilla = 1, prioridad = () => 0, limiteDe = null }) {
    if (vr && vr.fecha != null) return programarFechaFija(partidos, vr.fecha, { tl, gestor, ventana, limiteDe });

    if (vr && Array.isArray(vr.fechas)) {                       // un instante exacto por partido (semifinales en días distintos)
        if (vr.fechas.length !== partidos.length) throw err('FECHAS_DESCUADRADAS', `${vr.fechas.length} fechas para ${partidos.length} partidos`);
        const tot = { insertados: 0, movidos: 0, reducidos: 0, sinHueco: [], conflictosFijos: [], movidosIds: [] };
        partidos.forEach((p, i) => {
            const r = programarFechaFija([p], vr.fechas[i], { tl, gestor, ventana, limiteDe });
            for (const k of ['insertados', 'movidos', 'reducidos']) tot[k] += r[k] || 0;
            for (const k of ['sinHueco', 'conflictosFijos', 'movidosIds']) tot[k].push(...(r[k] || []));
        });
        return tot;
    }
    const { lunes, dia } = vr;
    const prng = crearPRNG(semilla);
    let slots = slotsSemana(lunes, dia, ventana, tl);
    if (!slots.length) throw err('COPA_SIN_VENTANA', 'copa: la semana asignada no tiene franjas libres');
    const M = partidos.length;
    const cap = Math.max(2, Math.ceil(M / slots.length) + 1);
    const inst = [];
    for (const s of slots) for (let c = 0; c < cap; c++) inst.push({ t: s.t, valor: s.valor, jit: prng.next() });
    for (const s of slots) for (let c = 0; c < M; c++) inst.push({ t: s.t, valor: s.valor * 0.3, jit: prng.next() });     // desborde
    const pr = partidos.map(p => prioridad(p)), mn = Math.min(...pr);
    const cost = partidos.map((p, i) => inst.map(s => {
        let fijos = 0, movibles = 0;
        for (const e of [p.local, p.visitante]) for (const id of tl.vecinosEnVentana(e, s.t, 72)) (tl.partidos.get(id).fijo ? fijos++ : movibles++);
        return fijos * 1e6 + movibles * 1e3 - (pr[i] - mn + 1) * s.valor + s.jit * 0.001;
    }));
    const col = hungaro(cost, M, inst.length);
    partidos.forEach((p, i) => { p.fecha = new Date(inst[col[i]].t); });
    return gestor.reconciliar(partidos, { limiteDe: limiteDe || (() => +ventana.fin), motivo: 'solape_con_copa' });
}

module.exports = { planificarVentanasCopa, programarPartidos, programarFechaFija, semanasDe };