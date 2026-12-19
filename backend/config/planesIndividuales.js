'use strict';
/**
 * Planes de Desarrollo Individual (enfoque de rol).
 *
 * El calendario semanal + el staff deciden CUÁNTA XP gana el jugador y cuánta energía gasta.
 * El plan individual solo decide QUÉ atributos suben cuando esa XP se convierte en +1.
 *
 * Para añadir o balancear un plan basta con editar DEFINICION:
 *   - linea:       clave de LINEAS (agrupa en la UI y define las posiciones por defecto)
 *   - posiciones:  (opcional) sobrescribe las posiciones de la línea
 *   - atributos:   4-6 rutas 'grupo.atributo' del modelo Jugador, de cualquier categoría
 *
 * Un atributo solo puede subir en la sesión de UN área (ver AREAS en entrenamientoService).
 * Los que ya figuran en AREAS usan su área; los que no (entradas, despejes...) se declaran
 * en AREAS_EXTRA, de modo que solo son entrenables mediante un plan y el modo EQUILIBRADO
 * conserva exactamente el comportamiento anterior.
 */

const ENFOQUE_DEFECTO = 'EQUILIBRADO';

// Parámetros de balance
const AJUSTES = {
  pesoEnfoque: 0.7,        // probabilidad de que un +1 vaya a un atributo del plan (si hay alguno subible en esa área)
  redistribucionXp: 0.25,  // fracción de la XP de áreas SIN atributos del plan que se reconduce a áreas con ellos
  probPiernaMala: 0.1,     // con "trabajar pierna mala" activo: prob. de que una mejora técnica (+1) suba una estrella (0-5)

  // Plan de una posición que el jugador no domina: el peso del enfoque (y la redistribución de XP) se multiplica por un
  // factor que parte de este valor (familiaridad mínima) y sube linealmente hasta 1 al llegar a familiaridad.umbralDominada.
  // La XP total no baja: lo que no va a los atributos del plan se reparte como en el modo equilibrado.
  fueraDePosicion: { factorEnfoque: 0.6 },

  // Familiaridad con una posición (escala del modelo: 8-20, 20 = natural)
  familiaridad: {
    min: 8,               // valor asumido si la posición no figura en familiaridadPosiciones (y no es la principal)
    max: 20,
    umbralDominada: 18,   // desde aquí la posición cuenta como dominada: sus planes ya no sufren el factor "fuera de posición"
    porSesion: 0.06,      // puntos por sesión completa (peso total 1) con intensidad media; ~200 sesiones de 8 a 20
    promocionaASecundaria: true  // al llegar a `max`, la posición pasa a posicionesSecundarias y se deja de entrenar
  }
};

const LINEAS = {
  porteros:     { nombre: 'Porteros',              posiciones: ['POR'] },
  defensas:     { nombre: 'Defensas y laterales',  posiciones: ['DFC', 'LD', 'LI', 'CAD', 'CAI'] },
  mediocentros: { nombre: 'Mediocentros',          posiciones: ['MCD', 'MC', 'MCO', 'MD', 'MI'] },
  ataque:       { nombre: 'Extremos y delanteros', posiciones: ['ED', 'EI', 'DC', 'SD'] }
};

// Atributos que no están en las AREAS base: ruta -> área de sesión que los entrena
const AREAS_EXTRA = {
  'defensa.entradas': 'tactico',
  'defensa.despejes': 'tactico',
  'defensa.duelosAereos': 'fisico',
  'mental.agresividad': 'fisico',
  'mental.composturaBajoPresion': 'tactico'
};

const DEFINICION = {
  // ---------- Porteros ----------
  POR_PARADOR: {
    nombre: 'Parador', linea: 'porteros',
    descripcion: 'Reflejos y seguridad bajo palos: el especialista en detener lo imposible.',
    atributos: ['portero.reflejos', 'portero.paradas', 'portero.estirada', 'portero.blocaje', 'fisico.agilidad']
  },
  POR_LIBERO: {
    nombre: 'Portero líbero', linea: 'porteros',
    descripcion: 'Sale del área, dirige a la defensa y participa en la salida de balón.',
    atributos: ['portero.saque', 'portero.comunicacion', 'portero.unoContraUno', 'pase.vision', 'defensa.colocacion', 'mental.composturaBajoPresion']
  },
  POR_DOMINADOR: {
    nombre: 'Dominador del área', linea: 'porteros',
    descripcion: 'Manda en los balones aéreos y en los centros: grande, fuerte y vocal.',
    atributos: ['portero.juegoAereo', 'portero.blocaje', 'portero.comunicacion', 'fisico.salto', 'fisico.fuerza', 'defensa.colocacion']
  },

  // ---------- Defensas ----------
  DEF_STOPPER: {
    nombre: 'Central stopper', linea: 'defensas', posiciones: ['DFC'],
    descripcion: 'Duro, agresivo y dominante en el juego aéreo. Corta el ataque rival de raíz.',
    atributos: ['defensa.marcaje', 'defensa.entradas', 'defensa.despejes', 'defensa.duelosAereos', 'fisico.fuerza', 'mental.agresividad']
  },
  DEF_CENTRAL_SALIDA: {
    nombre: 'Central con salida de balón', linea: 'defensas', posiciones: ['DFC'],
    descripcion: 'Inicia el juego desde atrás con pase y serenidad bajo presión.',
    atributos: ['pase.paseCorto', 'pase.paseLargo', 'habilidad.controlBalon', 'pase.vision', 'defensa.colocacion', 'mental.composturaBajoPresion']
  },
  DEF_LATERAL_DEFENSIVO: {
    nombre: 'Lateral defensivo', linea: 'defensas', posiciones: ['LD', 'LI', 'CAD', 'CAI'],
    descripcion: 'Prioriza cerrar su banda: marca, roba y recupera posición.',
    atributos: ['defensa.marcaje', 'defensa.entradas', 'defensa.intercepciones', 'defensa.colocacion', 'fisico.velocidad', 'fisico.resistencia']
  },
  DEF_CARRILERO_OFENSIVO: {
    nombre: 'Carrilero ofensivo', linea: 'defensas', posiciones: ['LD', 'LI', 'CAD', 'CAI', 'MD', 'MI'],
    descripcion: 'Recorre toda la banda: desborda, centra y llega al fondo una y otra vez.',
    atributos: ['pase.centros', 'habilidad.regate', 'fisico.velocidad', 'fisico.resistencia', 'fisico.aceleracion']
  },

  // ---------- Mediocentros ----------
  MED_PIVOTE: {
    nombre: 'Pivote destructor', linea: 'mediocentros', posiciones: ['MCD', 'MC'],
    descripcion: 'Escudo de la defensa: roba, intercepta y gana los duelos físicos.',
    atributos: ['defensa.entradas', 'defensa.intercepciones', 'defensa.marcaje', 'fisico.resistencia', 'fisico.fuerza']
  },
  MED_REGISTA: {
    nombre: 'Regista', linea: 'mediocentros', posiciones: ['MCD', 'MC'],
    descripcion: 'Cerebro del equipo: distribuye con pase largo y visión sin perder la calma.',
    atributos: ['pase.paseLargo', 'pase.paseCorto', 'pase.vision', 'mental.composturaBajoPresion', 'habilidad.controlBalon', 'mental.concentracion']
  },
  MED_BOX_TO_BOX: {
    nombre: 'Box to box', linea: 'mediocentros', posiciones: ['MC', 'MCD', 'MD', 'MI'],
    descripcion: 'Presente en las dos áreas: pulmones, llegada y recuperación.',
    atributos: ['fisico.resistencia', 'fisico.fuerza', 'pase.paseCorto', 'tiro.tiroLejano', 'defensa.intercepciones', 'habilidad.desmarques']
  },
  MED_ENGANCHE: {
    nombre: 'Enganche creativo', linea: 'mediocentros', posiciones: ['MCO', 'MC', 'MD', 'MI'],
    descripcion: 'Entre líneas: último pase, regate corto y llegada desde segunda línea.',
    atributos: ['pase.vision', 'pase.paseCorto', 'habilidad.regate', 'habilidad.controlBalon', 'habilidad.desmarques', 'tiro.tiroLejano']
  },

  // ---------- Extremos y delanteros ----------
  ATQ_FALSO_9: {
    nombre: 'Falso 9', linea: 'ataque', posiciones: ['DC', 'SD'],
    descripcion: 'Delantero que baja a asociarse: pase, visión y movimiento entre líneas.',
    atributos: ['pase.paseCorto', 'pase.vision', 'habilidad.controlBalon', 'habilidad.desmarques', 'habilidad.regate']
  },
  ATQ_REMATADOR: {
    nombre: 'Rematador', linea: 'ataque', posiciones: ['DC', 'SD'],
    descripcion: 'Depredador del área: se desmarca, remata de todas las formas y no falla ante el gol.',
    atributos: ['tiro.definicion', 'tiro.potenciaTiro', 'tiro.remateCabeza', 'habilidad.desmarques', 'mental.composturaBajoPresion']
  },
  ATQ_DELANTERO_REFERENCIA: {
    nombre: 'Delantero de referencia', linea: 'ataque', posiciones: ['DC', 'SD'],
    descripcion: 'Punto de apoyo: fuerte, bueno de espaldas y rematador de cabeza.',
    atributos: ['fisico.fuerza', 'fisico.salto', 'fisico.equilibrio', 'tiro.remateCabeza', 'pase.paseCorto', 'habilidad.controlBalon']
  },
  ATQ_EXTREMO_REGATEADOR: {
    nombre: 'Extremo regateador', linea: 'ataque', posiciones: ['ED', 'EI', 'MD', 'MI'],
    descripcion: 'Uno contra uno puro: explosivo, ágil y con el balón pegado al pie.',
    atributos: ['habilidad.regate', 'fisico.velocidad', 'fisico.aceleracion', 'fisico.agilidad', 'habilidad.controlBalon']
  }
};

const ETIQUETAS = {
  'portero.reflejos': 'Reflejos', 'portero.paradas': 'Paradas', 'portero.estirada': 'Estirada',
  'portero.juegoAereo': 'Juego aéreo', 'portero.unoContraUno': 'Uno contra uno', 'portero.blocaje': 'Blocaje',
  'portero.saque': 'Saque', 'portero.comunicacion': 'Comunicación', 'portero.penales': 'Penales',
  'fisico.velocidad': 'Velocidad', 'fisico.aceleracion': 'Aceleración', 'fisico.agilidad': 'Agilidad',
  'fisico.fuerza': 'Fuerza', 'fisico.resistencia': 'Resistencia', 'fisico.equilibrio': 'Equilibrio', 'fisico.salto': 'Salto',
  'habilidad.regate': 'Regate', 'habilidad.controlBalon': 'Control de balón', 'habilidad.desmarques': 'Desmarques',
  'pase.paseCorto': 'Pase corto', 'pase.paseLargo': 'Pase largo', 'pase.vision': 'Visión', 'pase.centros': 'Centros',
  'tiro.definicion': 'Definición', 'tiro.potenciaTiro': 'Potencia de tiro', 'tiro.tiroLejano': 'Tiro lejano',
  'tiro.lanzamientoFaltas': 'Faltas', 'tiro.lanzamientoPenaltis': 'Penaltis', 'tiro.remateCabeza': 'Remate de cabeza',
  'defensa.marcaje': 'Marcaje', 'defensa.entradas': 'Entradas', 'defensa.intercepciones': 'Intercepciones',
  'defensa.despejes': 'Despejes', 'defensa.duelosAereos': 'Duelos aéreos', 'defensa.colocacion': 'Colocación',
  'mental.concentracion': 'Concentración', 'mental.agresividad': 'Agresividad',
  'mental.liderazgo': 'Liderazgo', 'mental.motivacion': 'Motivación',
  'mental.composturaBajoPresion': 'Compostura bajo presión'
};

// Planes resueltos: id incluido y posiciones heredadas de la línea si no se indican
const PLANES = Object.freeze(Object.fromEntries(Object.entries(DEFINICION).map(([id, p]) => [id, Object.freeze({
  id,
  ...p,
  posiciones: Object.freeze(p.posiciones || LINEAS[p.linea].posiciones),
  atributos: Object.freeze([...p.atributos])
})])));

const getPlan = (id) => (id && id !== ENFOQUE_DEFECTO ? PLANES[id] || null : null);

/** ¿Domina el jugador esta posición? (principal, secundaria o familiaridad entrenada >= umbral) */
function posicionDominada(jugador, pos) {
  if (pos === jugador.posicionPrincipal || (jugador.posicionesSecundarias || []).includes(pos)) return true;
  return (jugador.familiaridadPosiciones?.[pos] ?? 0) >= AJUSTES.familiaridad.umbralDominada;
}

/** ¿Es un plan "de su posición"? (alguna de las posiciones del plan está dominada). Si no, va "fuera de posición". */
function esPlanCompatible(id, jugador) {
  const plan = getPlan(id);
  if (!plan || !jugador) return false;
  return plan.posiciones.some((p) => posicionDominada(jugador, p));
}

/**
 * Multiplicador (entre fueraDePosicion.factorEnfoque y 1) del peso del plan según lo cerca que esté el jugador
 * de dominar la mejor posición del plan. 1 si ya la domina.
 */
function factorPosicion(plan, jugador) {
  if (plan.posiciones.some((p) => posicionDominada(jugador, p))) return 1;
  const F = AJUSTES.familiaridad;
  const mejor = Math.max(...plan.posiciones.map((p) => jugador.familiaridadPosiciones?.[p] ?? F.min));
  const t = Math.min(1, Math.max(0, (mejor - F.min) / (F.umbralDominada - F.min)));
  const base = AJUSTES.fueraDePosicion.factorEnfoque;
  return base + (1 - base) * t;
}

/** Un jugador de campo puede elegir cualquier plan de campo (aunque sea de otra posición); un portero, solo los de portero. */
function esPlanAsignable(id, jugador) {
  const plan = getPlan(id);
  if (!plan || !jugador) return false;
  return (jugador.posicionPrincipal === 'POR') === (plan.linea === 'porteros');
}

/** Posición cuya familiaridad se entrena por defecto al elegir un plan: la primera del plan si va fuera de posición; ninguna si no. */
const posicionObjetivoPorDefecto = (plan, jugador) => (esPlanCompatible(plan.id, jugador) ? null : plan.posiciones[0]);

const planPublico = (p) => ({
  id: p.id, nombre: p.nombre, linea: p.linea, lineaNombre: LINEAS[p.linea].nombre,
  descripcion: p.descripcion, posiciones: [...p.posiciones],
  atributos: p.atributos.map((ruta) => ({ ruta, etiqueta: ETIQUETAS[ruta] || ruta }))
});

/** Catálogo serializable para la vista. */
const catalogoPublico = () => Object.values(PLANES).map(planPublico);

/** Planes asignables a un jugador, marcando los que van fuera de su posición. */
const planesParaJugador = (jugador) => Object.keys(PLANES).filter((id) => esPlanAsignable(id, jugador))
  .map((id) => ({ ...planPublico(PLANES[id]), fueraDePosicion: !esPlanCompatible(id, jugador) }));

/**
 * Comprueba el catálogo contra el mapa atributo->área que usa el servicio.
 * Devuelve la lista de problemas (vacía si todo está bien).
 */
function validarCatalogo(areaDe) {
  const problemas = [];
  const posicionesValidas = new Set(Object.values(LINEAS).flatMap((l) => l.posiciones));
  for (const p of Object.values(PLANES)) {
    if (!LINEAS[p.linea]) problemas.push(`${p.id}: línea desconocida "${p.linea}"`);
    if (p.atributos.length < 4 || p.atributos.length > 6) problemas.push(`${p.id}: debe tener 4-6 atributos (tiene ${p.atributos.length})`);
    if (new Set(p.atributos).size !== p.atributos.length) problemas.push(`${p.id}: atributos repetidos`);
    for (const r of p.atributos) {
      if (!areaDe[r]) problemas.push(`${p.id}: "${r}" no pertenece a ningún área entrenable (añádelo a AREAS_EXTRA)`);
      if (!ETIQUETAS[r]) problemas.push(`${p.id}: falta etiqueta para "${r}"`);
    }
    for (const pos of p.posiciones) if (!posicionesValidas.has(pos)) problemas.push(`${p.id}: posición desconocida "${pos}"`);
  }
  return problemas;
}

module.exports = {
  ENFOQUE_DEFECTO, AJUSTES, LINEAS, AREAS_EXTRA, ETIQUETAS, PLANES,
  getPlan, posicionDominada, factorPosicion, esPlanCompatible, esPlanAsignable, posicionObjetivoPorDefecto, planesParaJugador, catalogoPublico, planPublico, validarCatalogo
};
