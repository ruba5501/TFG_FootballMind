'use strict';
/**
 * Creación del Entrenador del Usuario (pasos 1 y 3 del asistente de nueva partida).
 *
 * Todo lo "de diseño" vive aquí (trasfondos, arquetipos de personalidad, límites de atributos) para que
 * las vistas, las rutas y el motor lean de UNA sola fuente. El entrenador resultante tiene exactamente la
 * misma forma que un `entrenadorPrincipal` generado por generador/empleado.js:
 *    ficha {calidad, experiencia, perfil, etiqueta, estiloPreferido, mentalidadPreferida, formacionesPreferidas, filosofia, + 7 atributos del rol}
 *    atributos (legacy), personalidad, carrera, licencia, reputacion, idiomas, fechaNacimiento...
 */
const ROLES = require('../config/roles');
const { PAISES } = require('../config/paises');
const { ESTILOS, MENTALIDADES, FILTROS_ESTILOS, FILOSOFIA_POR_ESTILO } = require('../config/tacticas');
const { clamp } = require('../lib/rngSemillaJugEmp');
const { calcularSalarioEmpleado } = require('../generador/empleado');

const ROL = ROLES.entrenadorPrincipal;

// ---------------------------------------------------------------------------------------------
// 1. TRASFONDOS (paso 1)
// ---------------------------------------------------------------------------------------------
const TRASFONDOS = {
  ELITE: {
    id: 'ELITE', nombre: 'Exjugador de élite', lema: 'Una leyenda en el banquillo',
    descripcion: 'Brillaste en la élite y el mundo del fútbol conoce tu nombre. El vestuario te escucha desde el primer día y los agentes cogen el teléfono, pero tu formación en el banquillo es más corta.',
    licencia: 'A', reputacion: 78, puntos: 380, edadMinima: 31,
    carrera: { exJugador: true, nivel: 'elite' },
    respetoVestuario: 85, atractivoFichajes: 80, experienciaBase: 30,
    pros: ['Reputación muy alta', 'Máximo respeto del vestuario', 'Atrae fichajes y ofertas'],
    contras: ['Menos puntos de habilidad (380)']
  },
  PROFESIONAL: {
    id: 'PROFESIONAL', nombre: 'Exjugador profesional', lema: 'Del césped a la pizarra',
    descripcion: 'Una carrera digna en categorías profesionales. Tienes crédito con la plantilla y has estudiado lo suficiente para defenderte con la pizarra.',
    licencia: 'B', reputacion: 60, puntos: 430, edadMinima: 26,
    carrera: { exJugador: true, nivel: 'profesional' },
    respetoVestuario: 62, atractivoFichajes: 58, experienciaBase: 28,
    pros: ['Reputación media-alta', 'Buen equilibrio'], contras: ['Sin ventajas extremas']
  },
  PIZARRA: {
    id: 'PIZARRA', nombre: 'Entrenador de pizarra', lema: 'El fútbol se gana con la cabeza',
    descripcion: 'Nunca fuiste futbolista, pero llevas media vida estudiando el juego. Máxima titulación y conocimiento táctico; ganarte al vestuario te costará más.',
    licencia: 'Pro', reputacion: 45, puntos: 490, edadMinima: 35,
    carrera: { exJugador: false, nivel: 'ninguna' },
    respetoVestuario: 40, atractivoFichajes: 42, experienciaBase: 38,
    pros: ['Licencia Pro', 'Máximos puntos de habilidad (490)'], contras: ['Reputación moderada', 'Sin pasado como futbolista']
  },
  AMATEUR: {
    id: 'AMATEUR', nombre: 'Mánager amateur', lema: 'Empezar desde cero',
    descripcion: 'Sin nombre, sin pasado y con lo justo de titulación. El reto máximo: cada respeto y cada fichaje habrá que ganarlo a pulso.',
    licencia: 'C', reputacion: 25, puntos: 340, edadMinima: 18,
    carrera: { exJugador: false, nivel: 'ninguna' },
    respetoVestuario: 25, atractivoFichajes: 22, experienciaBase: 6,
    pros: ['Máximo reto', 'Mucho margen de mejora'], contras: ['Reputación baja', 'Pocos puntos de habilidad (340)']
  }
};

// ---------------------------------------------------------------------------------------------
// 2. IDIOMAS / NACIONALIDADES
// ---------------------------------------------------------------------------------------------
const IDIOMA_NATIVO = {
  'España': 'Español', 'México': 'Español', 'Argentina': 'Español', 'Uruguay': 'Español', 'Colombia': 'Español',
  'Chile': 'Español', 'Paraguay': 'Español', 'Perú': 'Español', 'Venezuela': 'Español', 'Ecuador': 'Español', 'Bolivia': 'Español',
  'Inglaterra': 'Inglés', 'Escocia': 'Inglés', 'Gales': 'Inglés', 'Irlanda': 'Inglés', 'Estados Unidos': 'Inglés',
  'Francia': 'Francés', 'Alemania': 'Alemán', 'Italia': 'Italiano', 'Portugal': 'Portugués', 'Brasil': 'Portugués',
  'Países Bajos': 'Neerlandés', 'Turquía': 'Turco', 'Rusia': 'Ruso', 'Polonia': 'Polaco', 'Japón': 'Japonés'
};
const IDIOMAS_DISPONIBLES = ['Español', 'Inglés', 'Francés', 'Alemán', 'Italiano', 'Portugués', 'Neerlandés', 'Turco', 'Ruso', 'Árabe', 'Japonés', 'Polaco'];
const MAX_IDIOMAS_EXTRA = 4;

function listaNacionalidades() {
  const base = Object.keys(PAISES || {});
  const nombres = base.length ? base : Object.keys(IDIOMA_NATIVO);
  return nombres.sort((a, b) => a.localeCompare(b, 'es')).map((n) => ({ n, idioma: IDIOMA_NATIVO[n] || '' }));
}

// ---------------------------------------------------------------------------------------------
// 3. ATRIBUTOS DEL ROL (paso 3): salen de config/roles.js, así que si cambias el rol, cambia el formulario
// ---------------------------------------------------------------------------------------------
const ETIQUETAS_ATRIBUTO = {
  tactica: 'Táctica', gestionVestuario: 'Gestión de vestuario', motivacion: 'Motivación', desarrolloJovenes: 'Desarrollo de jóvenes',
  lecturaPartido: 'Lectura de partido', disciplina: 'Disciplina', adaptabilidadTactica: 'Adaptabilidad táctica'
};
const ATTR_MIN = 10;
const ATTR_MAX = 95;
const ATRIBUTOS = Object.keys(ROL.atributos).map((key) => ({
  key, label: ETIQUETAS_ATRIBUTO[key] || key, efecto: ROL.efectos[key] || '', peso: ROL.atributos[key]
}));

// ---------------------------------------------------------------------------------------------
// 4. PERSONALIDADES (valores 0-100 de `personalidad` en el schema)
//    OJO: `temperamento` alto = más sereno/controlado; bajo = más volátil. `presion` alto = rinde mejor bajo presión.
// ---------------------------------------------------------------------------------------------
const PERSONALIDADES = {
  MOTIVADOR: {
    id: 'MOTIVADOR', nombre: 'Motivador carismático',
    descripcion: 'Contagia energía. La plantilla da un paso más en partidos grandes; es algo sensible cuando las cosas se tuercen y tiende a mirar a clubes mayores.',
    valores: { profesionalidad: 60, ambicion: 78, lealtad: 60, temperamento: 55, presion: 72, adaptabilidad: 68 }
  },
  ESTRATEGA: {
    id: 'ESTRATEGA', nombre: 'Estratega metódico',
    descripcion: 'Planifica cada detalle y mantiene la calma. Muy fiable semana a semana, pero cambia de plan con dificultad si lo preparado no funciona.',
    valores: { profesionalidad: 85, ambicion: 60, lealtad: 55, temperamento: 80, presion: 62, adaptabilidad: 45 }
  },
  SARGENTO: {
    id: 'SARGENTO', nombre: 'Sargento de hierro',
    descripcion: 'Disciplina ante todo. Reduce conflictos y relajación, pero choca con los díscolos y los egos del vestuario, y se adapta mal a cambios.',
    valores: { profesionalidad: 82, ambicion: 66, lealtad: 48, temperamento: 30, presion: 60, adaptabilidad: 28 }
  },
  FORMADOR: {
    id: 'FORMADOR', nombre: 'Formador de cantera',
    descripcion: 'Paciente y leal: se queda en el club y confía en los jóvenes. Poco ambicioso a corto plazo; no es el más sólido bajo presión.',
    valores: { profesionalidad: 72, ambicion: 38, lealtad: 85, temperamento: 75, presion: 50, adaptabilidad: 66 }
  },
  EQUILIBRADO: {
    id: 'EQUILIBRADO', nombre: 'Gestor equilibrado',
    descripcion: 'Sin extremos: se adapta a casi cualquier situación y no tiene puntos débiles de carácter evidentes, pero tampoco una seña de identidad.',
    valores: { profesionalidad: 65, ambicion: 55, lealtad: 60, temperamento: 65, presion: 60, adaptabilidad: 62 }
  }
};
const ETIQUETAS_PERSONALIDAD = [
  ['profesionalidad', 'Profesionalidad'], ['ambicion', 'Ambición'], ['lealtad', 'Lealtad'],
  ['temperamento', 'Temperamento'], ['presion', 'Manejo de presión'], ['adaptabilidad', 'Adaptabilidad']
];

// ---------------------------------------------------------------------------------------------
// 5. OPCIONES PARA LAS VISTAS
// ---------------------------------------------------------------------------------------------
function opcionesStep1() {
  return { trasfondos: Object.values(TRASFONDOS), idiomasDisponibles: IDIOMAS_DISPONIBLES, maxIdiomas: MAX_IDIOMAS_EXTRA, nacionalidades: listaNacionalidades() };
}
function opcionesStep3(datos) {
  return {
    trasfondo: TRASFONDOS[datos.trasfondo] || null,
    atributos: ATRIBUTOS, attrMin: ATTR_MIN, attrMax: ATTR_MAX,
    estilos: ESTILOS, mentalidades: MENTALIDADES,
    personalidades: Object.values(PERSONALIDADES), etiquetasPersonalidad: ETIQUETAS_PERSONALIDAD
  };
}

// ---------------------------------------------------------------------------------------------
// 6. VALIDACIÓN (nunca nos fiamos del cliente)
// ---------------------------------------------------------------------------------------------
const lista = (x) => (x == null || x === '' ? [] : [].concat(x));

function validarStep1(body) {
  const nombrePartida = String(body.nombrePartida || '').trim();
  const nombreEntrenador = String(body.nombreEntrenador || '').trim();
  const apellidoEntrenador = String(body.apellidoEntrenador || '').trim();
  const edad = parseInt(body.edad, 10);
  const nacionalidad = String(body.nacionalidad || '').trim();
  const trasfondo = String(body.trasfondo || '');

  if (!nombrePartida || !nombreEntrenador || !apellidoEntrenador) return { error: 'Debes rellenar todos los campos obligatorios.' };
  if (!Number.isInteger(edad) || edad < 18 || edad > 80) return { error: 'La edad debe estar entre 18 y 80 años.' };
  if (!listaNacionalidades().some((p) => p.n === nacionalidad)) return { error: 'Selecciona una nacionalidad válida.' };
  const t = TRASFONDOS[trasfondo];
  if (!t) return { error: 'Elige tu trayectoria como entrenador.' };
  if (edad < t.edadMinima) return { error: `Con la trayectoria «${t.nombre}» necesitas al menos ${t.edadMinima} años.` };

  const nativo = IDIOMA_NATIVO[nacionalidad] || null;
  const idiomasExtra = [...new Set(lista(body.idiomas))].filter((i) => IDIOMAS_DISPONIBLES.includes(i) && i !== nativo);
  if (idiomasExtra.length > MAX_IDIOMAS_EXTRA) return { error: `Puedes elegir como máximo ${MAX_IDIOMAS_EXTRA} idiomas adicionales.` };

  return { datos: { nombrePartida, nombreEntrenador, apellidoEntrenador, edad, nacionalidad, trasfondo, idiomasExtra } };
}

function validarStep3(body, datos) {
  const t = TRASFONDOS[datos.trasfondo];
  if (!t) return { error: 'Falta la trayectoria del entrenador. Vuelve al paso 1.' };

  const atributos = {};
  let suma = 0;
  for (const a of ATRIBUTOS) {
    const v = Math.round(Number(body[a.key]));
    if (!Number.isFinite(v)) return { error: 'Hay atributos con un valor no válido.' };
    atributos[a.key] = clamp(v, ATTR_MIN, ATTR_MAX);
    suma += atributos[a.key];
  }
  if (suma > t.puntos) return { error: `Has repartido ${suma} puntos y tu trayectoria solo permite ${t.puntos}.` };

  const { estiloJuego, mentalidad, personalidad } = body;
  if (!ESTILOS.includes(estiloJuego)) return { error: 'Elige un estilo de juego válido.' };
  if (!MENTALIDADES.includes(mentalidad)) return { error: 'Elige una mentalidad válida.' };
  if (!PERSONALIDADES[personalidad]) return { error: 'Elige un arquetipo de personalidad.' };

  return { datos: { atributos, estiloJuego, mentalidad, personalidadId: personalidad } };
}

// ---------------------------------------------------------------------------------------------
// 7. CONSTRUCCIÓN DEL EMPLEADO
// ---------------------------------------------------------------------------------------------

/** Equivalente local de fechaNacimientoDesdeEdad: la edad es exacta en `fechaReferencia`. Sustitúyela por la de generador/persona.js si su firma es (edad, fecha). */
function fechaNacimientoDesdeEdad(edad, fechaReferencia) {
  const d = new Date(fechaReferencia);
  d.setFullYear(d.getFullYear() - edad);
  d.setDate(d.getDate() - Math.floor(Math.random() * 364));
  return d;
}

/** Misma media ponderada que generarFicha() de generador/empleado.js. */
function calidadDeFicha(v) {
  const nombres = Object.keys(ROL.atributos);
  const pesoTotal = nombres.reduce((s, a) => s + ROL.atributos[a], 0);
  return Math.round(nombres.reduce((s, a) => s + v[a] * ROL.atributos[a], 0) / pesoTotal);
}

/** Deduce el perfil (especialización) de lo que el usuario ha subido; si no destaca nada, GENERALISTA. */
function derivarPerfil(v) {
  const media = (xs) => xs.reduce((s, a) => s + v[a], 0) / xs.length;
  let mejor = ROL.perfiles.find((p) => p.id === 'GENERALISTA');
  let mejorScore = 15; // diferencia mínima fuertes-débiles para considerarse especialista
  for (const p of ROL.perfiles) {
    if (!p.fuertes.length || !p.debiles.length) continue;
    const score = media(p.fuertes) - media(p.debiles);
    if (score > mejorScore) { mejor = p; mejorScore = score; }
  }
  return mejor;
}

function barajar(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}

/** Mapeo legacy idéntico al caso 'entrenadorPrincipal' de legacyAtributos() en generador/empleado.js. */
function legacyAtributos(f, { reputacion, experiencia, estiloJuego, mentalidad }) {
  return {
    nivelFisico: 40, nivelTecnico: Math.round((f.tactica + f.desarrolloJovenes) / 2), nivelTactico: f.tactica, nivelPortero: 40,
    nivelPsicologico: 40, nivelMedico: 10, nivelRecuperacion: 10, nivelPrevencionLesiones: 10, nivelDeteccion: 20,
    nivelCantera: f.desarrolloJovenes, motivacion: f.motivacion, desarrolloJovenes: f.desarrolloJovenes,
    reputacion, experiencia, estiloJuego, mentalidad
  };
}

/**
 * @param datos  req.session.crearPartida ya validada (pasos 1-3)
 * @param opts   { club: {reputacion,...}, fechaReferencia: Date (inicio de la partida) }
 * @returns campos del Empleado (sin _id, partidaId, clubActual ni finContrato: los pone la ruta)
 */
function construirEntrenadorUsuario(datos, { club, fechaReferencia }) {
  const t = TRASFONDOS[datos.trasfondo];
  const p = PERSONALIDADES[datos.personalidadId];
  const edad = Number(datos.edad);
  const { estiloJuego, mentalidad } = datos;

  const ficha = { ...datos.atributos };
  const perfil = derivarPerfil(ficha);
  const experiencia = Math.round(clamp(t.experienciaBase + Math.max(0, edad - 30) * 1.5, 5, 90));

  ficha.calidad = calidadDeFicha(ficha);
  ficha.experiencia = experiencia;
  ficha.perfil = perfil.id;
  ficha.etiqueta = perfil.nombre;
  ficha.estiloPreferido = estiloJuego;
  ficha.mentalidadPreferida = mentalidad;
  ficha.formacionesPreferidas = barajar(FILTROS_ESTILOS[estiloJuego] || []).slice(0, 2);
  ficha.filosofia = { ...(FILOSOFIA_POR_ESTILO[estiloJuego] || {}) };
  // Extras propios del entrenador humano (el motor puede leerlos; los generados por la IA no los traen)
  ficha.trasfondo = t.id;
  ficha.respetoVestuario = t.respetoVestuario;
  ficha.atractivoFichajes = t.atractivoFichajes;

  const nativo = IDIOMA_NATIVO[datos.nacionalidad];
  const idiomas = [...new Set([nativo, ...(datos.idiomasExtra || [])].filter(Boolean))];

  const empleado = {
    nombre: `${datos.nombreEntrenador} ${datos.apellidoEntrenador}`,
    edad,
    fechaNacimiento: fechaNacimientoDesdeEdad(edad, fechaReferencia),
    nacionalidad: datos.nacionalidad,
    bandera: `${datos.nacionalidad}.png`,
    idiomas,
    tipo: 'entrenadorPrincipal',
    reputacion: t.reputacion,
    licencia: t.licencia,
    carrera: { ...t.carrera },
    personalidad: { ...p.valores, etiqueta: p.nombre },
    ficha,
    atributos: legacyAtributos(ficha, { reputacion: t.reputacion, experiencia, estiloJuego, mentalidad })
  };
  empleado.salario = calcularSalarioEmpleado(empleado, club.reputacion);
  return empleado;
}

module.exports = {
  TRASFONDOS, PERSONALIDADES, ETIQUETAS_PERSONALIDAD, ATRIBUTOS, ATTR_MIN, ATTR_MAX,
  calidadDeFicha, derivarPerfil,
  opcionesStep1, opcionesStep3, validarStep1, validarStep3, construirEntrenadorUsuario
};