'use strict';
/**
 * FUENTE ÚNICA DE VERDAD del rating de un jugador.
 *  - RELEVANCIA[pos][grupo][i] ∈ [0,1]: cuánto importa cada atributo en cada posición.
 *  - calcularOverall(pos, atributos, perfil?): media ponderada (peso = relevancia³). Es la "valoracion".
 *    Con `perfil`, la relevancia se ajusta por la jerarquía del arquetipo (AFINIDAD.OVR en balance.js).
 *  - SISTEMA DE AFINIDAD: cada atributo es FIRMA, REFUERZO/NÚCLEO, FUNCIONAL o DEBILIDAD y vive en un rango relativo a la
 *    media objetivo T. El calibrado al CA mueve un único desplazamiento sin sacar a nadie de su rango.
 *  - objetivoBase / calibrar: API ANTIGUA (sin zonas). Se conserva por compatibilidad con herramientas.
 *
 * TOPES:
 *  - Técnicos / mentales / portero: ≤ 94 con T ≤ 90 y ≤ 96 con T ≥ 91 (topeTecnico / techoAbsoluto).
 *  - Físicos: ≤ 99, con curva de escasez.
 */
const AFIN = require('./balance').AFINIDAD;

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
const acotar = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, u) => a + (b - a) * u;

// ───────────────────────── OVERALL (ponderado por posición y, opcionalmente, por perfil) ─────────────────────────
const _pesosPerfil = new Map();

/** Busca el arquetipo `perfil` (id u objeto) dentro de los de `pos`. null si no pertenece a esa posición. */
function arquetipoDe(pos, perfil) {
  if (!perfil) return null;
  const { ARQUETIPOS } = require('./arquetipos');   // require perezoso: arquetipos.js requiere este módulo
  const id = typeof perfil === 'string' ? perfil : perfil.id;
  return (ARQUETIPOS[pos] || []).find((a) => a.id === id) || null;
}

/** Relevancia efectiva de un atributo para (posición, nivel que le da el perfil). Los mentales no cambian. */
function relevanciaEfectiva(pos, g, i, nivel) {
  const r = RELEVANCIA[pos][g][i];
  const O = AFIN.OVR;
  if (!nivel || g === 'mental' || !O.PONDERAR_PERFIL) return r;
  let e = r;
  if (nivel === 'firma') e = Math.max(r, O.FIRMA_MIN);
  else if (nivel === 'refuerzo') e = Math.max(r, O.REFUERZO_MIN);
  else if (nivel === 'rebajado') e = Math.min(r, O.REBAJADO_MAX);
  else if (nivel === 'debil') e = Math.min(r, O.DEBIL_MAX);
  if (pos === 'POR' && g !== 'portero' && e > r) e = Math.max(r, Math.min(e, O.POR_CAMPO_MAX));
  return e;
}

/** Pesos (r³) en el orden de ATRIBUTOS. Cacheados por posición + perfil. */
function pesosOverall(pos, perfil = null) {
  const arq = AFIN.OVR.PONDERAR_PERFIL ? arquetipoDe(pos, perfil) : null;
  const clave = `${pos}|${arq ? arq.id : ''}`;
  let w = _pesosPerfil.get(clave);
  if (!w) {
    w = ATRIBUTOS.map(({ g, i, key }) => peso(relevanciaEfectiva(pos, g, i, arq && arq.niveles[key])));
    _pesosPerfil.set(clave, w);
  }
  return w;
}

/**
 * Sin `perfil` se comporta como siempre (solo posición). Con `perfil` (jugador.perfil) pondera lo que el rol le pide.
 * Si el perfil no pertenece a `pos` (posición secundaria distinta), se usa solo la posición.
 */
function calcularOverall(pos, atributos, perfil = null) {
  const w = pesosOverall(pos, perfil);
  let num = 0, den = 0;
  for (let k = 0; k < ATRIBUTOS.length; k++) {
    if (w[k] <= 0) continue;
    const { g, n } = ATRIBUTOS[k];
    num += w[k] * atributos[g][n]; den += w[k];
  }
  return num / den;
}

/** Valoración de un jugador guardado, respetando el modelo con el que se generó (partidas antiguas: solo posición). */
function overallDeJugador(jugador, pos = jugador.posicionPrincipal) {
  return calcularOverall(pos, jugador.atributos, jugador.modeloAtributos >= 2 ? jugador.perfil : null);
}

// ───────────────────────── TOPES Y CURVAS DE ESCASEZ ─────────────────────────
const TOPES = { tecnico: AFIN.TECHO.ABSOLUTO, fisico: 99 };

/** Techo absoluto de un atributo técnico para un jugador de media T (incluida la experiencia). */
const techoAbsoluto = (T) => (T >= AFIN.TECHO.CA_ELITE ? AFIN.TECHO.ABSOLUTO : AFIN.TECHO.NORMAL);

/** Techo "natural" de un atributo técnico/mental/portero para un jugador de media T. T=85 → 91; T=90 → 94; T≥91 → 96. */
function topeTecnico(T) {
  return Math.min(techoAbsoluto(T), T + AFIN.TECHO.SOBRE_T);
}

/** Compresión suave por encima de (techo-5): sigue creciendo pero con rendimientos decrecientes y nunca supera el techo. */
function comprimirTecnico(v, T) {
  const top = topeTecnico(T), knee = top - 5, h = top - knee;
  if (v <= knee) return v;
  return knee + h * (1 - Math.exp(-(v - knee) / h));
}

/** Escasez física: lineal hasta KNEE; después cada punto vale PEND; por encima de SUAVE, asintótica hacia 99. */
function comprimirFisico(v) {
  const { KNEE, PEND, SUAVE } = AFIN.ESCASEZ_FISICA;
  if (v <= KNEE) return v;
  const w = KNEE + (v - KNEE) * PEND;
  if (w <= SUAVE) return w;
  const h = TOPES.fisico - SUAVE;
  return SUAVE + h * (1 - Math.exp(-(w - SUAVE) / h));
}

// ═════════════════════ SISTEMA DE AFINIDAD: FIRMA / NÚCLEO / FUNCIONAL / DEBILIDAD ═════════════════════

/**
 * Nivel de un atributo para (posición + perfil).
 *  - nivel: lo que dice el perfil ('firma' | 'refuerzo' | 'rebajado' | 'debil' | null).
 *  - mod: ajuste fino en puntos (arquetipo.ajustes), desplaza el valor dentro de la zona.
 *  - completo: las debilidades pasan a ser "suaves".
 * Devuelve { tier, u } con tier ∈ firma|refuerzo|nucleo|funcional|debil|suave y u ∈ [0,1] = posición dentro de la zona.
 */
function clasificarAfinidad(pos, g, i, mod = 0, completo = false, nivel = null) {
  const U = AFIN.UMBRAL;
  const r = RELEVANCIA[pos][g][i];
  let tier = r >= U.NUCLEO ? 'nucleo' : r >= U.FUNCIONAL ? 'funcional' : 'debil';
  if (nivel === 'firma' || nivel === 'refuerzo' || nivel === 'debil') tier = nivel;
  else if (nivel === 'rebajado' && tier === 'nucleo') tier = 'funcional';
  const Z_ = AFIN.POSICION_EN_ZONA;
  const enZona = (z, rel) => z.base + z.pend * acotar(rel, 0, 1);
  let u = Z_.medio;
  if (tier === 'nucleo') u = enZona(Z_.nucleo, (r - U.NUCLEO) / (1 - U.NUCLEO));
  else if (tier === 'funcional' && nivel !== 'rebajado') u = enZona(Z_.funcional, (r - U.FUNCIONAL) / (U.NUCLEO - U.FUNCIONAL));
  else if (tier === 'debil') u = enZona(Z_.debil, r / U.FUNCIONAL);
  if (completo && tier === 'debil') tier = 'suave';
  return { tier, u: acotar(u + mod / AFIN.DIV_MOD, 0, 1) };
}

/** Rangos absolutos [min,max] de cada nivel para una media T y un grupo de atributos. */
function rangosAfinidad(pos, g, T) {
  const tabla = g === 'fisico' ? AFIN.RANGOS.FISICO : pos !== 'POR' ? AFIN.RANGOS.TECNICO : g === 'portero' ? AFIN.RANGOS.PORTERO : AFIN.RANGOS.POR_CAMPO;
  const salida = {};
  for (const [nivel, cfg] of Object.entries(tabla)) {
    let [a, b] = cfg.f ? cfg.f.map((f) => f * T) : cfg.d.map((d) => T + d);
    if (g !== 'fisico') {
      // El techo natural comprime la zona alta: la firma sigue por encima del resto aunque T esté cerca de 96.
      b = Math.min(b, topeTecnico(T));
      a = Math.min(a, b - 2);
    }
    salida[nivel] = [Math.max(AFIN.SUELO, a), Math.max(AFIN.SUELO + 1, b)];
  }
  return salida;
}

/** Valor central y límites entre los que puede moverse el atributo (ruido / calibrado / edad). */
function valorAfinidad({ tier, u }, rg) {
  const [min, max] = rg[tier];
  return { tier, centro: lerp(min, max, u), min, max };
}

/**
 * Calibra los atributos NO mentales hasta que calcularOverall(pos, perfil) ≈ objetivo, sin sacar ninguno de su zona.
 * items: [{g, n, i, raw, min, max, sens, techo}] — `min/max` ya desplazados por la edad.
 * Bisección sobre UN desplazamiento s. Como cada atributo está enjaulado, subir o bajar la media nunca rompe la jerarquía:
 * Si las zonas no dan para llegar se abre RESCATE_MAX el techo de los `rescatable`; si ni así, se acepta el déficit.
 */
function calibrarAfinidad(pos, atributos, items, objetivo, T = objetivo, perfil = null) {
  const pesos = pesosOverall(pos, perfil);
  const porClave = new Map(ATRIBUTOS.map((a, k) => [a.key, pesos[k]]));
  let fijoN = 0, fijoD = 0;
  ATRIBUTOS.forEach(({ g, n }, k) => {
    if (g === 'mental' && pesos[k] > 0) { fijoN += pesos[k] * atributos[g][n]; fijoD += pesos[k]; }
  });
  const w = items.map((it) => porClave.get(`${it.g}.${it.n}`));
  let extra = 0;                             // holgura de rescate (solo si las zonas no alcanzan el objetivo)
  const obs = (it, s) => {
    const v = acotar(it.raw + s * it.sens, it.min, it.rescatable ? it.max + extra : it.max);
    return it.g === 'fisico' ? acotar(comprimirFisico(v), 1, TOPES.fisico) : acotar(v, 1, it.techo ?? topeTecnico(T));
  };
  const overall = (s) => {
    let num = fijoN, den = fijoD;
    for (let k = 0; k < items.length; k++) if (w[k] > 0) { num += w[k] * obs(items[k], s); den += w[k]; }
    return num / den;
  };
  let lo = -80, hi = 80, s;
  if (overall(lo) > objetivo) s = lo;
  else if (overall(hi) < objetivo) {
    s = hi;
    let a = 0, b = AFIN.RESCATE_MAX;
    for (let k = 0; k < 20; k++) { extra = (a + b) / 2; if (overall(s) < objetivo) a = extra; else b = extra; }
    extra = b;
  } else {
    for (let k = 0; k < 30; k++) { const mid = (lo + hi) / 2; if (overall(mid) < objetivo) lo = mid; else hi = mid; }
    s = (lo + hi) / 2;
  }
  for (const it of items) atributos[it.g][it.n] = obs(it, s);
  return atributos;
}

// ───────────────────────── API ANTIGUA (compatibilidad) ─────────────────────────
// valor_k = T + AMP(T)·kg·(r_k − c): los atributos clave quedan ~T+5, los irrelevantes ~T−25, y la media ponderada = T.
const AMP = (T) => 0.26 * T + 5;
const KG_FISICO = 0.55;              // lo físico se separa menos de T que lo técnico
const _centro = {};
function centroRelevancia(pos) {
  if (_centro[pos] !== undefined) return _centro[pos];
  const rel = RELEVANCIA[pos];
  let a = 0, b = 0;
  for (const { g, i } of ATRIBUTOS) {
    if (g === 'mental') continue;
    const r = rel[g][i], w = peso(r) * (g === 'fisico' ? KG_FISICO : 1);
    a += w * r; b += w;
  }
  return (_centro[pos] = a / b);
}

/** (Antiguo) Valor de partida de un atributo no mental para una media T. El generador de jugadores ya usa valorAfinidad. */
function objetivoBase(pos, g, i, T) {
  const r = RELEVANCIA[pos][g][i];
  const k = g === 'fisico' ? KG_FISICO : 1;
  const v = T + AMP(T) * k * (r - centroRelevancia(pos));
  if (pos === 'POR' && g !== 'portero' && g !== 'fisico' && r < 0.2) return Math.max(8, v * 0.6);
  const suelo = g === 'fisico' ? 0.45 * T + 8 : 0.38 * T + 12;
  return Math.max(v, suelo);
}

/** (Antiguo) Calibrado por desplazamiento único, sin zonas de afinidad. Ver calibrarAfinidad para el sistema nuevo. */
function calibrar(pos, atributos, objetivo, { maxAttr = TOPES.fisico, suave = false, T = objetivo } = {}) {
  const rel = RELEVANCIA[pos];
  let fijoN = 0, fijoD = 0;
  const items = [];
  for (const { g, n, i } of ATRIBUTOS) {
    const r = rel[g][i], w = peso(r);
    if (w <= 0) continue;
    if (g === 'mental') { fijoN += w * atributos[g][n]; fijoD += w; continue; }
    items.push({ g, n, w, raw: atributos[g][n], u: (0.6 + 0.4 * r) * (g === 'fisico' ? 0.25 : 1) });
  }
  const tope = (g) => (g === 'fisico' ? Math.min(maxAttr, TOPES.fisico) : Math.min(maxAttr, TOPES.tecnico));
  const obs = (it, s) => {
    let v = it.raw + s * it.u;
    if (suave) v = it.g === 'fisico' ? comprimirFisico(v) : comprimirTecnico(v, T);
    return acotar(v, 1, tope(it.g));
  };
  const overall = (s) => {
    let num = fijoN, den = fijoD;
    for (const it of items) { num += it.w * obs(it, s); den += it.w; }
    return num / den;
  };
  let lo = -90, hi = 90;
  if (overall(lo) > objetivo) hi = lo;
  else if (overall(hi) < objetivo) lo = hi;
  else for (let k = 0; k < 34; k++) { const mid = (lo + hi) / 2; if (overall(mid) < objetivo) lo = mid; else hi = mid; }
  const s = (lo + hi) / 2;
  for (const it of items) atributos[it.g][it.n] = obs(it, s);
  return atributos;
}

module.exports = {
  GRUPOS, CLUSTER, RELEVANCIA, POSICIONES, LADO, AFINIDADES, ATRIBUTOS, TOPES,
  calcularOverall, overallDeJugador, pesosOverall, relevanciaEfectiva, arquetipoDe, techoAbsoluto, calibrar, objetivoBase, topeTecnico, comprimirTecnico, comprimirFisico,
  clasificarAfinidad, rangosAfinidad, valorAfinidad, calibrarAfinidad
};
