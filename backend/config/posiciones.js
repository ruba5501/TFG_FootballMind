'use strict';
/**
 * FUENTE ÚNICA DE VERDAD del rating de un jugador.
 *  - RELEVANCIA[pos][grupo][i] ∈ [0,1]: cuánto importa cada atributo en cada posición.
 *  - calcularOverall(pos, atributos): media ponderada (peso = relevancia³). Es la "valoracion".
 *  - calibrar(...): ajusta atributos hasta que el overall coincida con un objetivo.
 * Tu motor de partidos puede (y debería) reutilizar calcularOverall para evaluar jugadores fuera de posición.
 */
const GRUPOS = {
  habilidad: ['regate', 'controlBalon', 'desmarques'],
  tiro: ['definicion', 'potenciaTiro', 'tiroLejano', 'lanzamientoFaltas', 'lanzamientoPenaltis', 'remateCabeza'],
  pase: ['paseCorto', 'paseLargo', 'vision', 'centros'],
  defensa: ['marcaje', 'entradas', 'intercepciones', 'despejes', 'duelosAereos', 'colocacion'],
  fisico: ['velocidad', 'aceleracion', 'agilidad', 'fuerza', 'resistencia', 'equilibrio', 'salto'],
  mental: ['concentracion', 'liderazgo', 'agresividad', 'motivacion', 'composturaBajoPresion'],
  portero: ['reflejos', 'paradas', 'estirada', 'juegoAereo', 'unoContraUno', 'blocaje', 'saque', 'comunicacion', 'penales']
};

// Clúster de habilidad: atributos del mismo clúster comparten un factor latente (correlación realista).
const CLUSTER = {
  'habilidad.regate': 'toque', 'habilidad.controlBalon': 'toque', 'pase.paseCorto': 'toque',
  'habilidad.desmarques': 'remate',
  'tiro.definicion': 'remate', 'tiro.potenciaTiro': 'remate', 'tiro.tiroLejano': 'remate',
  'tiro.lanzamientoFaltas': 'remate', 'tiro.lanzamientoPenaltis': 'remate', 'tiro.remateCabeza': 'aereo',
  'pase.paseLargo': 'creacion', 'pase.vision': 'creacion', 'pase.centros': 'creacion',
  'defensa.marcaje': 'defensivo', 'defensa.entradas': 'defensivo', 'defensa.intercepciones': 'defensivo',
  'defensa.despejes': 'defensivo', 'defensa.colocacion': 'defensivo', 'defensa.duelosAereos': 'aereo'
};
GRUPOS.portero.forEach((n) => { CLUSTER[`portero.${n}`] = 'portero'; });

const Z = [0, 0, 0, 0, 0, 0, 0, 0, 0];
const MENTAL = [.5, .15, .25, .2, .45];
// Orden de cada array = orden en GRUPOS.
const RELEVANCIA = {
  POR: { habilidad: [.05, .1, .02], tiro: [.02, .02, .02, .02, .05, .02], pase: [.35, .4, .2, .02], defensa: [.05, .02, .05, .05, .1, .25],
         fisico: [.05, .15, .55, .25, .08, .3, .45], mental: [.8, .3, .1, .2, .6], portero: [1, 1, .9, .75, .85, .8, .45, .5, .3] },
  DFC: { habilidad: [.08, .3, .05], tiro: [.03, .05, .03, .03, .02, .45], pase: [.45, .4, .25, .05], defensa: [1, .85, .9, .8, .85, 1],
         fisico: [.5, .4, .3, .8, .35, .4, .7], mental: [.5, .15, .45, .2, .45], portero: Z },
  LD:  { habilidad: [.45, .5, .3], tiro: [.05, .08, .1, .05, .03, .1], pase: [.55, .35, .3, .7], defensa: [.75, .7, .7, .3, .3, .7],
         fisico: [.75, .7, .5, .4, .8, .35, .2], mental: MENTAL, portero: Z },
  CAD: { habilidad: [.6, .6, .45], tiro: [.1, .15, .15, .08, .05, .1], pase: [.6, .4, .4, .85], defensa: [.55, .55, .55, .2, .2, .5],
         fisico: [.8, .75, .6, .35, 1, .35, .2], mental: MENTAL, portero: Z },
  MCD: { habilidad: [.15, .5, .15], tiro: [.1, .15, .2, .08, .05, .2], pase: [.7, .55, .5, .1], defensa: [.8, .9, 1, .4, .5, .85],
         fisico: [.3, .3, .3, .7, .8, .45, .35], mental: [.55, .2, .4, .2, .45], portero: Z },
  MC:  { habilidad: [.5, .75, .4], tiro: [.3, .3, .45, .15, .1, .1], pase: [1, .65, .8, .3], defensa: [.4, .5, .55, .1, .2, .5],
         fisico: [.4, .4, .45, .4, .9, .4, .2], mental: MENTAL, portero: Z },
  MCO: { habilidad: [.8, .9, .7], tiro: [.6, .45, .6, .35, .25, .1], pase: [.85, .5, 1, .45], defensa: [.15, .12, .2, .05, .05, .15],
         fisico: [.5, .6, .7, .25, .55, .5, .15], mental: MENTAL, portero: Z },
  MD:  { habilidad: [.8, .75, .6], tiro: [.35, .35, .4, .15, .1, .1], pase: [.65, .35, .55, .85], defensa: [.25, .3, .3, .05, .1, .3],
         fisico: [.85, .85, .75, .3, .8, .5, .15], mental: MENTAL, portero: Z },
  ED:  { habilidad: [1, .85, .7], tiro: [.65, .55, .5, .2, .2, .2], pase: [.55, .25, .5, .65], defensa: [.1, .08, .12, .03, .05, .1],
         fisico: [1, 1, .85, .3, .6, .55, .15], mental: MENTAL, portero: Z },
  SD:  { habilidad: [.65, .85, .9], tiro: [.85, .65, .5, .3, .4, .5], pase: [.7, .3, .7, .2], defensa: [.1, .08, .1, .03, .05, .1],
         fisico: [.6, .65, .65, .45, .5, .6, .35], mental: MENTAL, portero: Z },
  DC:  { habilidad: [.5, .75, 1], tiro: [1, .75, .35, .15, .4, .8], pase: [.45, .15, .35, .1], defensa: [.12, .1, .1, .03, .25, .1],
         fisico: [.65, .65, .5, .65, .5, .6, .6], mental: MENTAL, portero: Z }
};
// Posiciones espejo (misma relevancia)
RELEVANCIA.LI = RELEVANCIA.LD; RELEVANCIA.CAI = RELEVANCIA.CAD; RELEVANCIA.MI = RELEVANCIA.MD; RELEVANCIA.EI = RELEVANCIA.ED;

const POSICIONES = Object.keys(RELEVANCIA);
const LADO = { LI: 'izq', CAI: 'izq', MI: 'izq', EI: 'izq', LD: 'der', CAD: 'der', MD: 'der', ED: 'der' };

// Afinidades entre posiciones (candidatas a posición secundaria)
const AFINIDADES = {
  POR: [], DFC: ['LD', 'LI', 'MCD'], LD: ['LI', 'CAD', 'DFC', 'MD'], LI: ['LD', 'CAI', 'DFC', 'MI'],
  CAD: ['LD', 'MD', 'ED'], CAI: ['LI', 'MI', 'EI'], MCD: ['MC', 'DFC'], MC: ['MCD', 'MCO', 'MD', 'MI'],
  MCO: ['MC', 'SD', 'MD', 'MI', 'ED', 'EI'], MD: ['ED', 'LD', 'MC', 'MI', 'CAD'], MI: ['EI', 'LI', 'MC', 'MD', 'CAI'],
  ED: ['MD', 'EI', 'DC', 'SD'], EI: ['MI', 'ED', 'DC', 'SD'], SD: ['DC', 'MCO', 'ED', 'EI'], DC: ['SD', 'ED', 'EI']
};

const ATRIBUTOS = [];
for (const [g, ns] of Object.entries(GRUPOS)) ns.forEach((n, i) => ATRIBUTOS.push({ g, n, i, key: `${g}.${n}` }));

const peso = (r) => r * r * r;   // el overall lo deciden sobre todo los atributos clave (r alto)

function calcularOverall(pos, atributos) {
  const rel = RELEVANCIA[pos];
  let num = 0, den = 0;
  for (const { g, n, i } of ATRIBUTOS) {
    const w = peso(rel[g][i]);
    if (w <= 0) continue;
    num += w * atributos[g][n]; den += w;
  }
  return num / den;
}

/**
 * Ajusta los atributos NO mentales (los mentales vienen de la personalidad) hasta que
 * calcularOverall(pos) ≈ objetivo. Los atributos más relevantes absorben más del ajuste.
 */
function calibrar(pos, atributos, objetivo, { maxAttr = 99, iteraciones = 10 } = {}) {
  const rel = RELEVANCIA[pos];
  const FACTOR_FISICO = 0.25;
  const f = (g) => (g === 'fisico' ? FACTOR_FISICO : 1);
  const techoNoFisico = objetivo >= 90 ? maxAttr : Math.min(maxAttr, Math.max(85, Math.round(objetivo + 7)));

  let W = 0, N = 0;
  for (const { g, i } of ATRIBUTOS) {
    const r = rel[g][i];
    W += peso(r);
    if (g !== 'mental') N += peso(r) * (0.35 + r) * f(g);
  }
  const norma = N / W;

  for (let k = 0; k < iteraciones; k++) {
    const d = objetivo - calcularOverall(pos, atributos);
    if (Math.abs(d) < 0.2) break;
    for (const { g, n, i } of ATRIBUTOS) {
      if (g === 'mental') continue;
      const r = rel[g][i];
      if (peso(r) <= 0) continue;
      const tope = g === 'fisico' ? maxAttr : (r >= 0.85 && objetivo >= 90 ? maxAttr : techoNoFisico);
      atributos[g][n] = Math.min(tope, Math.max(1, atributos[g][n] + (d * (0.35 + r) * f(g)) / norma));
    }
  }
  return atributos;
}

module.exports = { GRUPOS, CLUSTER, RELEVANCIA, POSICIONES, LADO, AFINIDADES, ATRIBUTOS, calcularOverall, calibrar };
