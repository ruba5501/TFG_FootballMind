'use strict';
/**
 * Arquetipos (perfiles de juego) por posición. El `id` se PERSISTE en jugador.perfil (no cambiar ids existentes).
 *
 * Jerarquía que define cada perfil (nombres de atributo sin grupo; son únicos):
 *  - firma:       3-5 rasgos definitorios. Destacan sobre todo lo demás (≈ T+2..T+6). En jugadores de campo, ≥3 son técnicos.
 *  - refuerzos:   puntos fuertes de apoyo (parte alta del núcleo, sin llegar a la firma).
 *  - rebajados:   cosas que hace "de forma funcional" aunque su posición las pida más.
 *  - debilidades: carencias reales del perfil (zona de debilidad).
 *  - mods:        ajustes en puntos sobre MENTALES (salen de la personalidad). Admite también 'grupo.atributo' para retoques finos.
 * Lo que un perfil no menciona toma el nivel que dicte la relevancia de la posición (núcleo / funcional / debilidad).
 *
 * `arquetipo.mods` sigue existiendo en el objeto (derivado de las listas) para el código que ya lo lea.
 * altura: [min, max] opcional; si no hay, se usa ALTURA_BASE[pos].
 */
const { ATRIBUTOS } = require('./posiciones');
const PTS = require('./balance').AFINIDAD.PUNTOS_MODS;

const ALTURA_BASE = { POR: [188, 4.5], DFC: [185, 4.5], LD: [176, 4.5], LI: [176, 4.5], CAD: [177, 4.5], CAI: [177, 4.5], MCD: [181, 4.5],
  MC: [178, 5], MCO: [176, 5], MD: [175, 5], MI: [175, 5], ED: [175, 5], EI: [175, 5], SD: [178, 5], DC: [183, 5.5] };

const CLAVE = new Map(ATRIBUTOS.map((a) => [a.n, a.key]));
const claves = (lista, id) => (lista || '').split(/\s+/).filter(Boolean).map((n) => {
  const k = CLAVE.get(n);
  if (!k) throw new Error(`Arquetipo ${id}: atributo desconocido "${n}"`);
  return k;
});

/** A(id, peso, firma, refuerzos, rebajados, debilidades, { mods, altura }) */
const A = (id, peso, firma, refuerzos = '', rebajados = '', debilidades = '', { mods = {}, altura = null } = {}) => {
  const q = { id, peso, altura, firma: claves(firma, id), refuerzos: claves(refuerzos, id), rebajados: claves(rebajados, id), debilidades: claves(debilidades, id) };
  const niveles = {}, derivados = {};
  for (const [lista, nivel] of [['firma', 'firma'], ['refuerzos', 'refuerzo'], ['rebajados', 'rebajado'], ['debilidades', 'debil']]) {
    for (const k of q[lista]) {
      if (niveles[k]) throw new Error(`Arquetipo ${id}: "${k}" aparece en dos listas`);
      niveles[k] = nivel;
      derivados[k] = PTS[nivel];
    }
  }
  for (const [k, v] of Object.entries(mods)) derivados[k] = (k.startsWith('mental.') ? 0 : derivados[k] || 0) + v;
  return { ...q, niveles, ajustes: mods, mods: derivados };
};

const ARQUETIPOS = {
  POR: [
    A('PORTERO_ESTANDAR', 4, 'paradas reflejos blocaje', 'unoContraUno'),
    A('PORTERO_REFLEJOS', 2, 'reflejos estirada agilidad equilibrio', 'unoContraUno', 'blocaje', 'juegoAereo', { altura: [181, 190] }),
    A('PORTERO_JUEGO_AEREO', 1.5, 'juegoAereo blocaje salto fuerza', '', 'reflejos estirada agilidad', 'saque', { altura: [192, 202] }),
    A('PORTERO_LIBERO', 1.5, 'saque paseCorto paseLargo controlBalon', 'unoContraUno aceleracion', 'paradas blocaje', 'penales', { altura: [185, 195] }),
    A('PORTERO_SEGURO', 2, 'paradas blocaje colocacion concentracion', '', 'saque estirada'),
    A('PORTERO_UNO_CONTRA_UNO', 1.2, 'unoContraUno aceleracion agilidad', 'estirada reflejos', '', 'juegoAereo saque', { altura: [183, 191] }),
    A('PORTERO_LIDER', 1.2, 'comunicacion liderazgo concentracion', 'colocacion composturaBajoPresion', 'reflejos estirada', '',
      { mods: { 'mental.liderazgo': 14, 'mental.concentracion': 8, 'mental.composturaBajoPresion': 8 } }),
    A('PORTERO_PARAPENALTIS', 0.8, 'penales estirada composturaBajoPresion', 'reflejos', 'juegoAereo', 'saque', { mods: { 'mental.composturaBajoPresion': 6 } }),
    A('PORTERO_COMPLETO', 1, 'paradas reflejos juegoAereo saque comunicacion')
  ],
  DFC: [
    A('CENTRAL_ESTANDAR', 4, 'marcaje colocacion despejes', 'duelosAereos entradas intercepciones'),
    A('CENTRAL_SALIDA_BALON', 2, 'paseCorto paseLargo controlBalon vision', 'colocacion', 'velocidad aceleracion duelosAereos', 'remateCabeza'),
    A('CENTRAL_DOMINANTE', 2, 'remateCabeza duelosAereos despejes salto fuerza', 'marcaje', 'velocidad aceleracion', 'paseCorto paseLargo controlBalon', { altura: [188, 198] }),
    A('CENTRAL_RAPIDO', 1.5, 'velocidad aceleracion entradas marcaje intercepciones', 'agilidad', 'fuerza duelosAereos', 'remateCabeza paseLargo', { altura: [178, 188] }),
    A('CENTRAL_AGRESIVO', 1.5, 'entradas marcaje duelosAereos agresividad fuerza', '', 'colocacion', 'paseCorto paseLargo controlBalon',
      { mods: { 'mental.agresividad': 10 } }),
    A('CENTRAL_LIBERO_CORRECTOR', 1.3, 'colocacion intercepciones paseCorto concentracion', 'despejes', 'entradas duelosAereos fuerza', 'remateCabeza',
      { mods: { 'mental.concentracion': 8 } }),
    A('CENTRAL_MARCADOR', 1.3, 'marcaje entradas equilibrio fuerza duelosAereos', '', 'colocacion', 'paseCorto controlBalon paseLargo'),
    A('CENTRAL_LIDER', 1.1, 'colocacion marcaje despejes liderazgo concentracion', 'composturaBajoPresion', 'velocidad aceleracion', '',
      { mods: { 'mental.liderazgo': 16, 'mental.concentracion': 8, 'mental.composturaBajoPresion': 6 } }),
    A('CENTRAL_COMPLETO', 1.2, 'marcaje intercepciones paseCorto entradas colocacion', 'velocidad fuerza controlBalon'),
    A('CENTRAL_ANTICIPADOR', 1.2, 'intercepciones vision colocacion aceleracion', 'velocidad paseCorto', 'fuerza despejes', 'duelosAereos remateCabeza', { altura: [179, 189] })
  ],
  LD: [
    A('LATERAL_ESTANDAR', 3, 'marcaje entradas centros resistencia', 'intercepciones colocacion velocidad', '', 'despejes'),
    A('LATERAL_OFENSIVO', 2.5, 'centros regate desmarques velocidad', 'controlBalon resistencia', 'marcaje colocacion', 'despejes duelosAereos'),
    A('LATERAL_DEFENSIVO', 2, 'marcaje colocacion despejes fuerza', 'entradas intercepciones', 'centros velocidad', 'regate desmarques vision',
      { mods: { 'mental.concentracion': 4 } }),
    A('LATERAL_COMPLETO', 1.5, 'centros paseCorto entradas intercepciones resistencia', 'regate controlBalon', '', 'despejes'),
    A('LATERAL_CENTRADOR', 1.5, 'centros paseLargo vision resistencia', 'paseCorto', 'marcaje regate', 'despejes duelosAereos'),
    A('LATERAL_INVERTIDO', 1.2, 'paseCorto vision controlBalon intercepciones', 'colocacion', 'centros velocidad aceleracion', 'duelosAereos despejes'),
    A('LATERAL_VELOCISTA', 1.5, 'velocidad aceleracion desmarques regate centros', '', 'paseCorto colocacion marcaje', 'despejes duelosAereos vision'),
    A('LATERAL_DUELISTA', 1.3, 'entradas duelosAereos remateCabeza fuerza salto', 'marcaje agresividad', '', 'regate centros desmarques vision',
      { mods: { 'mental.agresividad': 8 }, altura: [179, 189] }),
    A('LATERAL_TECNICO', 1, 'regate controlBalon paseCorto agilidad', 'vision', 'marcaje', 'duelosAereos despejes fuerza', { altura: [170, 180] })
  ],
  CAD: [
    A('CARRILERO_ESTANDAR', 3, 'centros regate entradas resistencia', 'velocidad'),
    A('CARRILERO_ATACANTE', 2.5, 'centros regate desmarques tiroLejano velocidad', 'controlBalon', 'marcaje colocacion'),
    A('CARRILERO_EQUILIBRADO', 2, 'entradas paseCorto intercepciones resistencia', 'marcaje colocacion'),
    A('CARRILERO_CENTRADOR', 1.8, 'centros paseLargo vision', 'paseCorto', 'entradas regate', 'desmarques'),
    A('CARRILERO_INCANSABLE', 1.8, 'resistencia motivacion entradas desmarques intercepciones', '', 'regate fuerza', '', { mods: { 'mental.motivacion': 8 } }),
    A('CARRILERO_VELOCISTA', 1.5, 'velocidad aceleracion desmarques regate centros', '', 'paseCorto colocacion', 'vision'),
    A('CARRILERO_DEFENSIVO', 1.5, 'marcaje entradas colocacion fuerza', 'intercepciones', 'centros', 'regate desmarques'),
    A('CARRILERO_TECNICO', 1.2, 'regate controlBalon paseCorto agilidad', 'vision', 'entradas marcaje', 'fuerza', { altura: [170, 179] })
  ],
  MCD: [
    A('PIVOTE_ESTANDAR', 3, 'intercepciones colocacion paseCorto', 'entradas marcaje'),
    A('PIVOTE_RECUPERADOR', 2.5, 'intercepciones entradas marcaje aceleracion resistencia', 'agresividad velocidad', 'paseCorto vision', 'paseLargo',
      { mods: { 'mental.agresividad': 10 } }),
    A('PIVOTE_ORGANIZADOR', 2, 'paseCorto controlBalon vision regate', 'paseLargo', 'entradas fuerza', 'despejes duelosAereos'),
    A('PIVOTE_FISICO', 1.5, 'duelosAereos despejes remateCabeza fuerza salto', 'resistencia', '', 'regate controlBalon vision', { altura: [184, 194] }),
    A('PIVOTE_ESCUDO', 1.5, 'colocacion despejes marcaje concentracion', 'intercepciones', 'velocidad aceleracion', 'regate desmarques',
      { mods: { 'mental.concentracion': 10 } }),
    A('PIVOTE_REGISTA_PROFUNDO', 1.5, 'paseLargo vision lanzamientoFaltas composturaBajoPresion', 'paseCorto controlBalon',
      'entradas marcaje aceleracion fuerza', 'duelosAereos despejes', { mods: { 'mental.composturaBajoPresion': 8 } }),
    A('PIVOTE_DESTRUCTOR', 1.5, 'entradas marcaje duelosAereos agresividad fuerza', 'resistencia', 'paseCorto', 'paseLargo vision controlBalon',
      { mods: { 'mental.agresividad': 14 } }),
    A('PIVOTE_LLEGADOR', 1, 'tiroLejano potenciaTiro desmarques resistencia', 'controlBalon', 'colocacion marcaje'),
    A('PIVOTE_LIDER', 1, 'colocacion paseCorto marcaje liderazgo concentracion', '', '', '',
      { mods: { 'mental.liderazgo': 16, 'mental.concentracion': 8 } })
  ],
  MC: [
    A('MC_ESTANDAR', 3, 'paseCorto controlBalon colocacion resistencia', 'vision paseLargo', '', 'definicion centros marcaje'),
    A('MC_CREADOR', 2.5, 'vision paseCorto controlBalon regate centros', 'paseLargo', 'intercepciones colocacion', 'entradas marcaje definicion'),
    A('MC_BOX_TO_BOX', 2.5, 'resistencia entradas tiroLejano desmarques fuerza', 'marcaje intercepciones potenciaTiro', 'vision paseLargo', 'centros definicion'),
    A('MC_LLEGADOR', 1.5, 'desmarques definicion tiroLejano potenciaTiro resistencia', 'controlBalon', 'paseLargo vision intercepciones colocacion',
      'marcaje duelosAereos despejes lanzamientoFaltas remateCabeza centros'),
    A('MC_REGISTA', 1.4, 'paseLargo vision colocacion composturaBajoPresion', 'paseCorto', 'velocidad aceleracion intercepciones',
      'entradas marcaje desmarques definicion', { mods: { 'mental.composturaBajoPresion': 8 } }),
    A('MC_EQUILIBRADOR', 1.6, 'colocacion intercepciones marcaje concentracion', 'entradas', 'vision', 'regate definicion potenciaTiro centros',
      { mods: { 'mental.concentracion': 6 } }),
    A('MC_PRESIONANTE', 1.3, 'entradas marcaje desmarques resistencia agresividad', 'intercepciones', 'vision paseLargo', 'definicion centros',
      { mods: { 'mental.agresividad': 10 } }),
    A('MC_TECNICO', 1.3, 'regate controlBalon paseCorto agilidad', 'vision', 'intercepciones colocacion', 'marcaje entradas fuerza definicion potenciaTiro',
      { altura: [170, 180] }),
    A('MC_TIRADOR', 1, 'tiroLejano potenciaTiro lanzamientoFaltas lanzamientoPenaltis', '', 'vision intercepciones', 'marcaje entradas centros'),
    A('MC_VETERANO_TACTICO', 0.9, 'vision colocacion paseCorto liderazgo composturaBajoPresion', 'intercepciones', 'velocidad aceleracion resistencia',
      'definicion potenciaTiro centros', { mods: { 'mental.composturaBajoPresion': 8, 'mental.liderazgo': 8 } })
  ],
  MCO: [
    A('MEDIAPUNTA_ESTANDAR', 3, 'vision controlBalon paseCorto desmarques', 'regate'),
    A('MEDIAPUNTA_CREADOR', 2.5, 'vision paseCorto regate paseLargo', 'controlBalon', 'definicion potenciaTiro', 'fuerza'),
    A('MEDIAPUNTA_ANOTADOR', 2, 'definicion desmarques tiroLejano potenciaTiro', 'controlBalon', 'vision paseLargo', 'centros'),
    A('MEDIAPUNTA_REGATEADOR', 2, 'regate controlBalon desmarques agilidad equilibrio', '', 'paseLargo vision', 'fuerza potenciaTiro', { altura: [168, 178] }),
    A('MEDIAPUNTA_ENGANCHE_CLASICO', 1.3, 'vision paseCorto paseLargo lanzamientoFaltas', 'controlBalon', 'desmarques', 'velocidad resistencia aceleracion'),
    A('MEDIAPUNTA_PRESIONANTE', 1.3, 'entradas intercepciones desmarques resistencia agresividad', 'aceleracion', 'vision', 'lanzamientoFaltas',
      { mods: { 'mental.agresividad': 10 } }),
    A('MEDIAPUNTA_TIRADOR', 1.2, 'tiroLejano potenciaTiro lanzamientoFaltas lanzamientoPenaltis', '', 'vision regate', 'centros'),
    A('MEDIAPUNTA_ASISTENTE', 1.3, 'centros paseLargo vision', 'paseCorto', 'desmarques', 'definicion potenciaTiro'),
    A('MEDIAPUNTA_COMPLETO', 1.2, 'vision regate definicion resistencia composturaBajoPresion', 'controlBalon paseCorto',
      '', '', { mods: { 'mental.composturaBajoPresion': 5 } }),
    A('MEDIAPUNTA_FALSO_DELANTERO', 1, 'desmarques definicion remateCabeza aceleracion', 'fuerza', 'vision', 'paseLargo centros')
  ],
  MD: [
    A('BANDA_ESTANDAR', 3, 'centros controlBalon regate resistencia', 'velocidad', '', 'definicion'),
    A('EXTREMO_INTERIOR', 2, 'tiroLejano definicion desmarques potenciaTiro', 'regate', '', 'centros entradas'),
    A('BANDA_CENTRADOR', 2.5, 'centros paseLargo vision resistencia', 'paseCorto', 'regate desmarques', 'definicion'),
    A('BANDA_TRABAJADOR', 2, 'resistencia entradas intercepciones colocacion motivacion', 'marcaje', 'regate vision', 'definicion tiroLejano',
      { mods: { 'mental.motivacion': 6 } }),
    A('BANDA_REGATEADOR', 1.8, 'regate controlBalon desmarques agilidad equilibrio', '', 'centros', 'fuerza entradas', { altura: [166, 177] }),
    A('BANDA_VELOCISTA', 1.5, 'velocidad aceleracion desmarques centros regate', '', 'vision controlBalon', 'definicion entradas'),
    A('BANDA_CREADOR', 1.3, 'vision paseCorto paseLargo controlBalon', 'centros', 'velocidad aceleracion', 'definicion entradas'),
    A('BANDA_ANOTADOR', 1.3, 'definicion desmarques potenciaTiro remateCabeza', 'tiroLejano', '', 'centros entradas paseLargo'),
    A('BANDA_COMPLETO', 1.2, 'centros paseCorto regate entradas resistencia', 'controlBalon'),
    A('BANDA_FISICO', 1, 'duelosAereos remateCabeza despejes fuerza salto', 'resistencia', '', 'regate vision agilidad', { altura: [180, 190] })
  ],
  ED: [
    A('EXTREMO_ESTANDAR', 3, 'regate centros definicion velocidad', 'controlBalon aceleracion'),
    A('EXTREMO_REGATEADOR', 2.5, 'regate controlBalon desmarques agilidad equilibrio', '', 'potenciaTiro', 'fuerza', { altura: [166, 177] }),
    A('EXTREMO_VELOCISTA', 2, 'velocidad aceleracion desmarques centros regate', '', 'controlBalon definicion vision'),
    A('EXTREMO_GOLEADOR', 2, 'definicion desmarques potenciaTiro remateCabeza', 'tiroLejano', '', 'centros vision'),
    A('EXTREMO_CENTRADOR', 1.5, 'centros paseCorto vision paseLargo', '', 'desmarques', 'definicion potenciaTiro'),
    A('EXTREMO_INVERTIDO', 1.6, 'tiroLejano potenciaTiro regate lanzamientoFaltas', 'definicion', '', 'centros'),
    A('EXTREMO_CREADOR', 1.3, 'vision paseCorto controlBalon', 'regate', 'definicion desmarques', 'fuerza potenciaTiro'),
    A('EXTREMO_TRABAJADOR', 1.2, 'entradas marcaje intercepciones resistencia motivacion', 'colocacion', 'regate', 'definicion',
      { mods: { 'mental.motivacion': 6 } }),
    A('EXTREMO_COMPLETO', 1.2, 'regate centros definicion velocidad resistencia', 'controlBalon paseCorto'),
    A('EXTREMO_FISICO', 1, 'remateCabeza duelosAereos controlBalon fuerza equilibrio', 'salto', '', 'agilidad vision', { altura: [178, 188] })
  ],
  SD: [
    A('SEGUNDO_DELANTERO_ESTANDAR', 3, 'desmarques definicion controlBalon', 'paseCorto vision'),
    A('SEGUNDO_DELANTERO_CREADOR', 2.5, 'vision paseCorto controlBalon paseLargo', '', 'definicion potenciaTiro', 'remateCabeza'),
    A('SEGUNDO_DELANTERO_GOLEADOR', 2.5, 'definicion desmarques tiroLejano potenciaTiro', '', 'vision', 'paseLargo'),
    A('SEGUNDO_DELANTERO_REGATEADOR', 1.5, 'regate controlBalon desmarques agilidad equilibrio', '', 'potenciaTiro', 'fuerza remateCabeza'),
    A('SEGUNDO_DELANTERO_PRESIONANTE', 1.4, 'entradas intercepciones desmarques resistencia agresividad', 'aceleracion', 'vision', 'paseLargo',
      { mods: { 'mental.agresividad': 10 } }),
    A('SEGUNDO_DELANTERO_COMBINATIVO', 1.5, 'paseCorto controlBalon regate', 'desmarques vision', 'potenciaTiro tiroLejano', 'fuerza remateCabeza'),
    A('SEGUNDO_DELANTERO_VELOCISTA', 1.3, 'velocidad aceleracion desmarques regate definicion', '', 'paseCorto vision', 'remateCabeza paseLargo'),
    A('SEGUNDO_DELANTERO_FISICO', 1.1, 'remateCabeza duelosAereos potenciaTiro fuerza salto', 'definicion', 'vision', 'regate agilidad', { altura: [182, 192] }),
    A('SEGUNDO_DELANTERO_COMPLETO', 1.2, 'definicion vision regate desmarques resistencia', 'controlBalon paseCorto')
  ],
  DC: [
    A('DELANTERO_ESTANDAR', 3, 'definicion desmarques potenciaTiro remateCabeza', 'controlBalon'),
    A('DELANTERO_REMATADOR', 2.5, 'definicion desmarques lanzamientoPenaltis composturaBajoPresion', 'remateCabeza', 'controlBalon potenciaTiro', 'vision paseCorto fuerza',
      { mods: { 'mental.composturaBajoPresion': 8 } }),   // Cazagoles de área
    A('DELANTERO_POTENTE', 2, 'remateCabeza duelosAereos potenciaTiro fuerza salto', '', 'velocidad', 'regate vision', { altura: [188, 198] }),   // Torre aérea
    A('DELANTERO_MOVIL', 2, 'regate desmarques controlBalon aceleracion agilidad', 'velocidad', 'remateCabeza', 'fuerza', { altura: [174, 184] }),
    A('DELANTERO_REFERENTE', 1.5, 'controlBalon paseCorto vision liderazgo', 'definicion remateCabeza', 'velocidad aceleracion', '',
      { mods: { 'mental.liderazgo': 10 }, altura: [184, 194] }),
    A('DELANTERO_FALSO_9', 1.4, 'vision paseCorto regate paseLargo', 'controlBalon', 'definicion', 'remateCabeza duelosAereos fuerza potenciaTiro', { altura: [172, 183] }),
    A('DELANTERO_OBJETIVO_BOYA', 1.4, 'controlBalon duelosAereos paseCorto fuerza equilibrio', 'remateCabeza', 'definicion', 'aceleracion agilidad regate velocidad',
      { altura: [187, 197] }),
    A('DELANTERO_PRESIONANTE', 1.4, 'entradas marcaje intercepciones resistencia agresividad', 'aceleracion desmarques', 'definicion', '',
      { mods: { 'mental.agresividad': 10, 'mental.motivacion': 6 } }),
    A('DELANTERO_COMPLETO', 1.3, 'definicion controlBalon remateCabeza tiroLejano regate', 'paseCorto desmarques fuerza', '', '', { altura: [180, 190] }),
    A('DELANTERO_PROFUNDIDAD', 1.3, 'velocidad aceleracion desmarques definicion potenciaTiro', '', 'controlBalon', 'remateCabeza fuerza paseCorto', { altura: [174, 184] })
  ]
};
ARQUETIPOS.LI = ARQUETIPOS.LD; ARQUETIPOS.CAI = ARQUETIPOS.CAD; ARQUETIPOS.MI = ARQUETIPOS.MD; ARQUETIPOS.EI = ARQUETIPOS.ED;

module.exports = { ARQUETIPOS, ALTURA_BASE };
