'use strict';
/**
 * Cuadros de eliminatorias continentales con recorrido fijo. Devuelven PLANTILLAS de rondas que el motor de
 * fases resuelve cuando las rondas previas se cierran. Todo el azar sale de la semilla (reproducible).
 * [REVISAR] Las tablas de cruces son una primera versión; son datos, no lógica: edítalas aquí.
 *
 * Referencias de equipo en una plantilla:  { equipo: id }  |  { ganadorDe: 'claveRonda:llave' }
 * local1: 'a' | 'b' | 'peor_ranking'  (anfitrión del primer partido; 'peor_ranking' => el mejor clasificado juega la vuelta en casa)
 */
const { crearPRNG } = require('../core/prng');
const { ordenarGlobal } = require('./clasificacion');
const err = (code, msg) => Object.assign(new Error(msg), { code });

const eq = (id) => ({ equipo: String(id) });
const gan = (clave, llave) => ({ ganadorDe: `${clave}:${llave}` });
const rankingDe = (orden) => Object.fromEntries(orden.map((id, i) => [String(id), i + 1]));

// ---- Fase de liga suiza (UCL/UEL/UECL): 1-8 directos, 9-24 playoff, 25+ eliminados ----
// [REVISAR] Cada grupo = [cabezas de serie, no cabezas] del playoff.
const GRUPOS_PLAYOFF = [[[9, 10], [23, 24]], [[11, 12], [21, 22]], [[13, 14], [19, 20]], [[15, 16], [17, 18]]];
// Pareja de cabezas de octavos -> grupo de playoff cuyos ganadores reciben.   [REVISAR]
const OCTAVOS_CONTRA_PLAYOFF = [[[1, 2], 3], [[3, 4], 2], [[5, 6], 1], [[7, 8], 0]];
// Cuartos: cada camino A={1/2 con 7/8}, B={3/4 con 5/6}; semifinales: un cuartos de A y uno de B.   [REVISAR]

function resto(prng, r16Llaves) {   // QF/SF/Final aleatorios por semilla para formatos sin recorrido publicado
    const q = prng.shuffle(r16Llaves), qf = [];
    for (let i = 0; i < q.length; i += 2) qf.push({ llave: `Q${i / 2 + 1}`, a: gan('r16', q[i]), b: gan('r16', q[i + 1]), local1: 'peor_ranking' });
    const s = prng.shuffle(qf.map(x => x.llave)), sf = [];
    for (let i = 0; i < s.length; i += 2) sf.push({ llave: `S${i / 2 + 1}`, a: gan('qf', s[i]), b: gan('qf', s[i + 1]), local1: 'peor_ranking' });
    return [
        { clave: 'qf', nombre: 'Cuartos de final', legs: 2, lazos: qf },
        { clave: 'sf', nombre: 'Semifinales', legs: 2, lazos: sf },
        { clave: 'final', nombre: 'Final', legs: 1, esFinal: true, neutral: true, lazos: [{ llave: 'F1', a: gan('sf', 'S1'), b: gan('sf', 'S2'), local1: 'a' }] }
    ];
}

function cuadroSuizo(ranking, { semilla = 1 } = {}) {
    if (ranking.length < 24) throw err('RANKING_INVALIDO', `cuadro suizo: se necesitan al menos 24 clasificados y hay ${ranking.length}`);
    const prng = crearPRNG(`${semilla}:cuadro`), pos = (i) => ranking[i - 1];
    const po = [], poPorGrupo = [];
    GRUPOS_PLAYOFF.forEach(([S, U], k) => {
        const u = prng.shuffle(U), llaves = [];
        S.forEach((s, j) => { const llave = `P${2 * k + j}`; po.push({ llave, a: eq(pos(s)), b: eq(pos(u[j])), local1: 'b' }); llaves.push(llave); });
        poPorGrupo.push(llaves);
    });
    const r16 = [];
    for (const [seeds, g] of OCTAVOS_CONTRA_PLAYOFF) {
        const ll = prng.shuffle(poPorGrupo[g]);
        seeds.forEach((s, j) => r16.push({ llave: `R${s}`, a: eq(pos(s)), b: gan('playoff', ll[j]), local1: 'b' }));
    }
    r16.sort((x, y) => Number(x.llave.slice(1)) - Number(y.llave.slice(1)));
    const A = prng.next() < 0.5 ? [['R1', 'R8'], ['R2', 'R7']] : [['R1', 'R7'], ['R2', 'R8']];
    const B = prng.next() < 0.5 ? [['R3', 'R5'], ['R4', 'R6']] : [['R3', 'R6'], ['R4', 'R5']];
    const qf = [...A, ...B].map(([x, y], i) => ({ llave: `Q${i + 1}`, a: gan('r16', x), b: gan('r16', y), local1: 'peor_ranking' }));
    const sfp = prng.next() < 0.5 ? [['Q1', 'Q3'], ['Q2', 'Q4']] : [['Q1', 'Q4'], ['Q2', 'Q3']];
    const sf = sfp.map(([x, y], i) => ({ llave: `S${i + 1}`, a: gan('qf', x), b: gan('qf', y), local1: 'peor_ranking' }));
    return {
        ranking: rankingDe(ranking),
        rondas: [
            { clave: 'playoff', nombre: 'Playoff de eliminatoria', legs: 2, lazos: po },
            { clave: 'r16', nombre: 'Octavos de final', legs: 2, lazos: r16 },
            { clave: 'qf', nombre: 'Cuartos de final', legs: 2, lazos: qf },
            { clave: 'sf', nombre: 'Semifinales', legs: 2, lazos: sf },
            { clave: 'final', nombre: 'Final', legs: 1, esFinal: true, neutral: true, lazos: [{ llave: 'F1', a: gan('sf', 'S1'), b: gan('sf', 'S2'), local1: 'a' }] }
        ]
    };
}

// ---- Fases de grupos sudamericanas ----
const tops = (tablas, n) => Object.keys(tablas).sort().map(g => tablas[g][n]);

function cuadroLibertadores(tablas, { semilla = 1 } = {}) {
    const prng = crearPRNG(`${semilla}:cuadro`);
    const primeros = ordenarGlobal(tops(tablas, 0), semilla), segundos = ordenarGlobal(tops(tablas, 1), semilla);
    if (primeros.length !== 8) throw err('GRUPOS_INVALIDOS', 'Libertadores: se esperan 8 grupos');
    let rivales = null;
    for (let i = 0; i < 500 && !rivales; i++) { const c = prng.shuffle(segundos); if (c.every((s, k) => s.grupo !== primeros[k].grupo)) rivales = c; }
    if (!rivales) throw err('SIN_SOLUCION', 'Libertadores: no se pudo sortear octavos sin repetir grupo');
    const r16 = primeros.map((p, k) => ({ llave: `R${k + 1}`, a: eq(p.id), b: eq(rivales[k].id), local1: 'b' }));
    return { ranking: rankingDe([...primeros, ...segundos].map(s => s.id)),
        rondas: [{ clave: 'r16', nombre: 'Octavos de final', legs: 2, lazos: r16 }, ...resto(prng, r16.map(x => x.llave))] };
}

/** terceros: 8 ids de los terceros de la Libertadores (ordenados de mejor a peor). */
function cuadroSudamericana(tablas, terceros, { semilla = 1 } = {}) {
    if (!terceros || terceros.length !== 8) throw err('TERCEROS_INVALIDOS', 'Sudamericana: se necesitan los 8 terceros de la Libertadores');
    const prng = crearPRNG(`${semilla}:cuadro`);
    const primeros = ordenarGlobal(tops(tablas, 0), semilla), segundos = ordenarGlobal(tops(tablas, 1), semilla);
    const rival = prng.shuffle(terceros.map(String));
    const po = segundos.map((s, k) => ({ llave: `P${k}`, a: eq(s.id), b: eq(rival[k]), local1: 'b' }));
    let asign = null;                                              // un primero no se cruza con un playoff cuyo cabeza es de su grupo
    for (let i = 0; i < 500 && !asign; i++) { const c = prng.shuffle(po.map((_, k) => k)); if (c.every((j, k) => segundos[j].grupo !== primeros[k].grupo)) asign = c; }
    if (!asign) throw err('SIN_SOLUCION', 'Sudamericana: no se pudo sortear octavos sin repetir grupo');
    const r16 = primeros.map((p, k) => ({ llave: `R${k + 1}`, a: eq(p.id), b: gan('playoff', `P${asign[k]}`), local1: 'b' }));
    return { ranking: rankingDe([...primeros, ...segundos].map(s => s.id).concat(terceros.map(String))),
        rondas: [{ clave: 'playoff', nombre: 'Playoff de octavos', legs: 2, lazos: po }, { clave: 'r16', nombre: 'Octavos de final', legs: 2, lazos: r16 }, ...resto(prng, r16.map(x => x.llave))] };
}

module.exports = { cuadroSuizo, cuadroLibertadores, cuadroSudamericana, GRUPOS_PLAYOFF, OCTAVOS_CONTRA_PLAYOFF };
