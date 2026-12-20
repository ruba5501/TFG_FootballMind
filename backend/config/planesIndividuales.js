'use strict';
/**
 * Planes de Desarrollo Individual (enfoque de rol).
 *
 * El calendario semanal + el staff deciden CUÁNTA XP gana el jugador y cuánta energía gasta.
 * El plan individual solo decide QUÉ atributos suben cuando esa XP se convierte en +1.
 *
 * Para añadir o balancear un plan basta con editar DEFINICION con la ayuda P(grupo, nombre, descripción, atributos):
 *   - grupo:     clave de GRUPOS (posiciones a las que va dirigido; LD/LI, CAD/CAI, MD/MI y ED/EI comparten planes)
 *   - atributos: 4-6 nombres de atributo SIN grupo, separados por espacios (son únicos; mismo estilo que arquetipos.js)
 *
 * Un atributo solo puede subir en la sesión de UN área (ver AREAS en entrenamientoService).
 * Los que ya figuran en AREAS usan su área; los que no (entradas, despejes...) se declaran
 * en AREAS_EXTRA, de modo que solo son entrenables mediante un plan y el modo EQUILIBRADO
 * conserva exactamente el comportamiento anterior. Los atributos técnicos de un portero
 * (pase, control) se entrenan con el área "portero", igual que su XP técnica.
 * Los atributos mentales ligados a la personalidad (liderazgo, motivación) no se entrenan con planes.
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

// Agrupación visual
const LINEAS = {
  porteros:     { nombre: 'Porteros' },
  defensas:     { nombre: 'Defensas y laterales' },
  mediocentros: { nombre: 'Mediocentros' },
  ataque:       { nombre: 'Extremos y delanteros' }
};

// Grupos de posición: cada plan va dirigido a un grupo (los dos lados comparten catálogo)
const GRUPOS = {
  POR: { nombre: 'Portero',                  linea: 'porteros',     posiciones: ['POR'] },
  DFC: { nombre: 'Central',                  linea: 'defensas',     posiciones: ['DFC'] },
  LAT: { nombre: 'Lateral (LD/LI)',          linea: 'defensas',     posiciones: ['LD', 'LI'] },
  CAR: { nombre: 'Carrilero (CAD/CAI)',      linea: 'defensas',     posiciones: ['CAD', 'CAI'] },
  MCD: { nombre: 'Pivote (MCD)',             linea: 'mediocentros', posiciones: ['MCD'] },
  MC:  { nombre: 'Mediocentro (MC)',         linea: 'mediocentros', posiciones: ['MC'] },
  MCO: { nombre: 'Mediapunta (MCO)',         linea: 'mediocentros', posiciones: ['MCO'] },
  BAN: { nombre: 'Banda (MD/MI)',            linea: 'mediocentros', posiciones: ['MD', 'MI'] },
  EXT: { nombre: 'Extremo (ED/EI)',          linea: 'ataque',       posiciones: ['ED', 'EI'] },
  SD:  { nombre: 'Segundo delantero (SD)',   linea: 'ataque',       posiciones: ['SD'] },
  DC:  { nombre: 'Delantero centro (DC)',    linea: 'ataque',       posiciones: ['DC'] }
};

// Atributos que no están en las AREAS base: ruta -> área de sesión que los entrena
const AREAS_EXTRA = {
  'defensa.entradas': 'tactico',
  'defensa.despejes': 'tactico',
  'defensa.duelosAereos': 'fisico',
  'mental.agresividad': 'fisico',
  'mental.composturaBajoPresion': 'tactico'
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

// nombre de atributo sin grupo -> ruta 'grupo.atributo' (los nombres son únicos)
const RUTA = Object.fromEntries(Object.keys(ETIQUETAS).map((r) => [r.split('.')[1], r]));

/** P(grupo, nombre, descripcion, 'atributo atributo ...') */
const P = (grupo, nombre, descripcion, atributos) => ({
  grupo, nombre, descripcion,
  atributos: atributos.split(/\s+/).filter(Boolean).map((n) => {
    if (!RUTA[n]) throw new Error(`Plan "${nombre}": atributo desconocido "${n}"`);
    return RUTA[n];
  })
});

const DEFINICION = {
  // ---------- Portero ----------
  POR_PARADOR:        P('POR', 'Parador', 'Reflejos y seguridad bajo palos: detiene lo imposible.', 'reflejos paradas estirada blocaje agilidad'),
  POR_DOMINADOR:      P('POR', 'Dominador del área', 'Manda en los balones aéreos y en los centros: grande, fuerte y vocal.', 'juegoAereo blocaje comunicacion salto fuerza colocacion'),
  POR_LIBERO:         P('POR', 'Portero líbero', 'Juega con los pies: saca desde atrás y se asocia con la defensa.', 'saque paseCorto paseLargo controlBalon composturaBajoPresion'),
  POR_UNO_CONTRA_UNO: P('POR', 'Especialista en el uno contra uno', 'Sale rápido, se hace grande y gana los mano a mano.', 'unoContraUno aceleracion agilidad estirada reflejos'),
  POR_SEGURO:         P('POR', 'Portero seguro', 'Fiable y sin riesgos: buena colocación, concentración y manos firmes.', 'paradas blocaje colocacion concentracion comunicacion'),

  // ---------- Central ----------
  DFC_STOPPER:     P('DFC', 'Central stopper', 'Duro y agresivo: sale al corte y no deja respirar al delantero.', 'marcaje entradas despejes duelosAereos fuerza agresividad'),
  DFC_SALIDA:      P('DFC', 'Central con salida de balón', 'Inicia el juego desde atrás con pase y serenidad bajo presión.', 'paseCorto paseLargo controlBalon vision colocacion composturaBajoPresion'),
  DFC_AEREO:       P('DFC', 'Central dominante', 'Torre en ambas áreas: gana todo lo que vuela y despeja con autoridad.', 'remateCabeza duelosAereos despejes salto fuerza'),
  DFC_RAPIDO:      P('DFC', 'Central rápido', 'Cubre mucho campo a su espalda y gana las carreras al delantero.', 'velocidad aceleracion entradas marcaje intercepciones'),
  DFC_ANTICIPADOR: P('DFC', 'Central anticipador', 'Lee el juego y corta el pase antes de que llegue.', 'intercepciones vision colocacion aceleracion concentracion'),

  // ---------- Lateral (LD / LI) ----------
  LAT_OFENSIVO:  P('LAT', 'Lateral ofensivo', 'Se suma al ataque en cada jugada: desborda y centra.', 'centros regate desmarques velocidad resistencia'),
  LAT_DEFENSIVO: P('LAT', 'Lateral defensivo', 'Prioriza cerrar su banda: marca, roba y despeja.', 'marcaje entradas intercepciones colocacion despejes fuerza'),
  LAT_CENTRADOR: P('LAT', 'Lateral centrador', 'Especialista en el servicio desde la banda con visión de juego.', 'centros paseLargo vision paseCorto resistencia'),
  LAT_INVERTIDO: P('LAT', 'Lateral interior', 'Se mete al centro para ayudar a construir con pase y control.', 'paseCorto vision controlBalon intercepciones colocacion'),
  LAT_VELOCISTA: P('LAT', 'Lateral explosivo', 'Velocidad pura por la banda: gana carreras y desmarca a la espalda.', 'velocidad aceleracion desmarques regate centros'),

  // ---------- Carrilero (CAD / CAI) ----------
  CAR_ATACANTE:    P('CAR', 'Carrilero ofensivo', 'Recorre toda la banda: desborda, centra y arriesga el disparo.', 'centros regate desmarques tiroLejano velocidad resistencia'),
  CAR_EQUILIBRADO: P('CAR', 'Carrilero equilibrado', 'Cumple en defensa y ataque: roba, pasa y no para de correr.', 'entradas paseCorto intercepciones resistencia marcaje'),
  CAR_CENTRADOR:   P('CAR', 'Carrilero centrador', 'Servicio constante al área sin descuidar su zona.', 'centros paseLargo vision resistencia colocacion'),
  CAR_INCANSABLE:  P('CAR', 'Carrilero incansable', 'Pulmones de acero: ida y vuelta durante los noventa minutos.', 'resistencia entradas desmarques intercepciones velocidad'),
  CAR_DEFENSIVO:   P('CAR', 'Carrilero defensivo', 'Se queda atrás: marca, protege su costado y gana duelos.', 'marcaje entradas colocacion fuerza intercepciones'),

  // ---------- Pivote (MCD) ----------
  MCD_RECUPERADOR: P('MCD', 'Pivote recuperador', 'Presiona y roba: el primer filtro del equipo.', 'intercepciones entradas marcaje aceleracion resistencia agresividad'),
  MCD_ORGANIZADOR: P('MCD', 'Pivote organizador', 'Inicia el juego con pase corto, control y visión.', 'paseCorto controlBalon vision paseLargo colocacion'),
  MCD_ESCUDO:      P('MCD', 'Escudo defensivo', 'Protege la zaga: posicionamiento, despeje y concentración.', 'colocacion despejes marcaje concentracion intercepciones'),
  MCD_REGISTA:     P('MCD', 'Regista profundo', 'Dirige desde atrás con pase largo, visión y balón parado.', 'paseLargo vision lanzamientoFaltas composturaBajoPresion paseCorto controlBalon'),
  MCD_DESTRUCTOR:  P('MCD', 'Destructor físico', 'Duelos, entradas y mucha presencia: nada pasa por su zona.', 'entradas marcaje duelosAereos agresividad fuerza resistencia'),

  // ---------- Mediocentro (MC) ----------
  MC_BOX_TO_BOX:   P('MC', 'Box to box', 'Presente en las dos áreas: pulmones, llegada y recuperación.', 'resistencia entradas tiroLejano desmarques fuerza'),
  MC_CREADOR:      P('MC', 'Centrocampista creador', 'Cerebro del medio: asociación, visión y último pase.', 'vision paseCorto controlBalon regate centros paseLargo'),
  MC_LLEGADOR:     P('MC', 'Llegador desde segunda línea', 'Aparece en el área rival con desmarques y disparo.', 'desmarques definicion tiroLejano potenciaTiro resistencia'),
  MC_REGISTA:      P('MC', 'Regista', 'Distribuye con pase largo y visión sin perder la calma.', 'paseLargo vision colocacion composturaBajoPresion paseCorto'),
  MC_EQUILIBRADOR: P('MC', 'Equilibrador', 'Mantiene la estructura: posición, cortes y concentración.', 'colocacion intercepciones marcaje concentracion entradas'),

  // ---------- Mediapunta (MCO) ----------
  MCO_CREADOR:     P('MCO', 'Enganche creador', 'Entre líneas: visión, pase corto y regate para abrir defensas.', 'vision paseCorto regate paseLargo desmarques'),
  MCO_ANOTADOR:    P('MCO', 'Mediapunta anotador', 'Llega al área y define: casi un segundo delantero.', 'definicion desmarques tiroLejano potenciaTiro controlBalon'),
  MCO_REGATEADOR:  P('MCO', 'Mediapunta técnico', 'Controla y gambetea en espacios cortos.', 'regate controlBalon desmarques equilibrio vision'),
  MCO_ASISTENTE:   P('MCO', 'Enganche clásico', 'Último pase y balón parado: surte de ocasiones al ataque.', 'centros paseLargo vision paseCorto lanzamientoFaltas'),
  MCO_PRESIONANTE: P('MCO', 'Mediapunta presionante', 'Primer defensor: presiona alto y no deja jugar al rival.', 'entradas intercepciones paseCorto resistencia agresividad'),

  // ---------- Banda (MD / MI) ----------
  BAN_CENTRADOR:  P('BAN', 'Banda centrador', 'Sirve balones al área con pase y visión.', 'centros paseCorto vision regate resistencia'),
  BAN_INTERIOR:   P('BAN', 'Interior llegador', 'Se mete hacia dentro para disparar y desmarcarse.', 'tiroLejano definicion desmarques potenciaTiro regate'),
  BAN_TECNICO:    P('BAN', 'Banda técnico', 'Regate, control y pase en el uno contra uno.', 'regate controlBalon paseCorto agilidad centros'),
  BAN_TRABAJADOR: P('BAN', 'Banda trabajador', 'Ayuda en defensa y recorre toda la banda.', 'resistencia entradas intercepciones colocacion marcaje'),
  BAN_VELOCISTA:  P('BAN', 'Banda velocista', 'Carreras largas y profundidad por el costado.', 'velocidad aceleracion centros resistencia regate'),

  // ---------- Extremo (ED / EI) ----------
  EXT_REGATEADOR: P('EXT', 'Extremo regateador', 'Uno contra uno puro: control, equilibrio y desmarque.', 'regate controlBalon desmarques agilidad equilibrio'),
  EXT_VELOCISTA:  P('EXT', 'Extremo velocista', 'Explosivo: gana la espalda y define a la carrera.', 'velocidad aceleracion desmarques regate definicion'),
  EXT_GOLEADOR:   P('EXT', 'Extremo goleador', 'Más delantero que extremo: ataca el área y remata.', 'definicion desmarques potenciaTiro remateCabeza tiroLejano'),
  EXT_CENTRADOR:  P('EXT', 'Extremo centrador', 'Llega a línea de fondo y sirve centros con precisión.', 'centros paseCorto vision paseLargo velocidad'),
  EXT_INVERTIDO:  P('EXT', 'Extremo invertido', 'Recorta hacia dentro y dispara con potencia o a balón parado.', 'tiroLejano potenciaTiro regate lanzamientoFaltas definicion'),

  // ---------- Segundo delantero (SD) ----------
  SD_CREADOR:     P('SD', 'Segundo delantero creador', 'Conecta el medio con el ataque: visión, pase y movimiento.', 'vision paseCorto controlBalon paseLargo desmarques'),
  SD_GOLEADOR:    P('SD', 'Segundo delantero goleador', 'Define cerca del área tras desmarcarse.', 'definicion desmarques potenciaTiro composturaBajoPresion controlBalon'),
  SD_REGATEADOR:  P('SD', 'Segundo delantero regateador', 'Desequilibra con regate y agilidad en espacios cortos.', 'regate controlBalon desmarques agilidad definicion'),
  SD_PRESIONANTE: P('SD', 'Segundo delantero presionante', 'Inicia la presión alta y recupera arriba.', 'entradas intercepciones desmarques aceleracion agresividad'),
  SD_COMBINATIVO: P('SD', 'Segundo delantero combinativo', 'Asociaciones rápidas de primeras con el delantero.', 'paseCorto controlBalon regate desmarques vision'),

  // ---------- Delantero centro (DC) ----------
  DC_REMATADOR:    P('DC', 'Rematador', 'Depredador del área: se desmarca y no falla ante el gol.', 'definicion desmarques lanzamientoPenaltis composturaBajoPresion remateCabeza'),
  DC_REFERENTE:    P('DC', 'Delantero de referencia', 'Punto de apoyo: fuerte, bueno de espaldas y de cabeza.', 'controlBalon fuerza paseCorto equilibrio duelosAereos remateCabeza'),
  DC_MOVIL:        P('DC', 'Delantero móvil', 'Se mueve por todo el frente: regate, desmarque y agilidad.', 'regate desmarques controlBalon aceleracion agilidad'),
  DC_FALSO_9:      P('DC', 'Falso 9', 'Baja a asociarse: pase, visión y regate entre líneas.', 'vision paseCorto regate paseLargo controlBalon'),
  DC_PROFUNDIDAD:  P('DC', 'Delantero de profundidad', 'Ataca el espacio a la espalda con velocidad y definición.', 'velocidad aceleracion desmarques definicion potenciaTiro')
};

// Planes resueltos: id incluido; línea y posiciones heredadas del grupo
const PLANES = Object.freeze(Object.fromEntries(Object.entries(DEFINICION).map(([id, p]) => {
  const g = GRUPOS[p.grupo];
  if (!g) throw new Error(`Plan ${id}: grupo desconocido "${p.grupo}"`);
  return [id, Object.freeze({
    id, ...p,
    linea: g.linea,
    posiciones: Object.freeze([...g.posiciones]),
    atributos: Object.freeze([...p.atributos])
  })];
})));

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
  grupo: p.grupo, grupoNombre: GRUPOS[p.grupo].nombre,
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
  const posicionesValidas = new Set(Object.values(GRUPOS).flatMap((g) => g.posiciones));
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
  ENFOQUE_DEFECTO, AJUSTES, LINEAS, GRUPOS, AREAS_EXTRA, ETIQUETAS, PLANES,
  getPlan, posicionDominada, factorPosicion, esPlanCompatible, esPlanAsignable, posicionObjetivoPorDefecto, planesParaJugador, catalogoPublico, planPublico, validarCatalogo
};