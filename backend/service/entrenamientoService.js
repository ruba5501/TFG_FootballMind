'use strict';
/** Sesión diaria de entrenamiento (cálculo puro, muta los jugadores en memoria). */
const B = require('../config/staffBalance');
const { clamp } = require('./staffEffectsService');
const PI = require('../config/planesIndividuales');

const AREAS = {
  fisico: ['fisico.velocidad', 'fisico.aceleracion', 'fisico.agilidad', 'fisico.fuerza', 'fisico.resistencia', 'fisico.equilibrio', 'fisico.salto'],
  tecnico: ['habilidad.regate', 'habilidad.controlBalon', 'pase.paseCorto', 'pase.paseLargo', 'pase.centros', 'tiro.definicion',
    'tiro.potenciaTiro', 'tiro.tiroLejano', 'tiro.lanzamientoFaltas', 'tiro.lanzamientoPenaltis', 'tiro.remateCabeza'],
  tactico: ['defensa.colocacion', 'defensa.marcaje', 'defensa.intercepciones', 'pase.vision', 'habilidad.desmarques', 'mental.concentracion'],
  portero: ['portero.reflejos', 'portero.paradas', 'portero.estirada', 'portero.juegoAereo', 'portero.unoContraUno',
    'portero.blocaje', 'portero.saque', 'portero.comunicacion', 'portero.penales']
};

// ruta de atributo -> área de sesión que lo entrena (base + extras que solo alcanzan los planes individuales)
const AREA_DE = { ...PI.AREAS_EXTRA };
for (const [area, rutas] of Object.entries(AREAS)) for (const r of rutas) AREA_DE[r] = area;

// Un portero entrena lo "técnico" con el área portero (igual que su XP en entrenarJugador): sus atributos de pase y control cuelgan de ahí
const areaDe = (j, ruta) => {
  const a = AREA_DE[ruta];
  return a === 'tecnico' && j.posicionPrincipal === 'POR' ? 'portero' : a;
};

const problemasCatalogo = PI.validarCatalogo(AREA_DE);
if (problemasCatalogo.length) console.warn('[planesIndividuales] Catálogo con problemas:\n - ' + problemasCatalogo.join('\n - '));

function factorEdad(j) {
  const d = j.desarrollo || {};
  if (j.edad <= 21) return d.ritmo === 'tardio' ? 1.1 : d.ritmo === 'precoz' ? 1.6 : 1.4;
  if (j.edad < (d.edadPico ?? 27)) return d.ritmo === 'tardio' ? 1.15 : 1;
  if (j.edad < (d.edadDeclive ?? 31)) return 0.5;
  return 0.2;
}

const topeAtributo = (j) => (j.potencial > 0 ? Math.min(99, j.potencial + 10) : 99);

/** Un atributo es subible si está inicializado (>0) y por debajo del tope. */
function subible(j, ruta, tope) {
  const [g, a] = ruta.split('.');
  const v = j.atributos?.[g]?.[a];
  return v > 0 && v < tope;
}

/** Plan individual vigente, o null si es EQUILIBRADO, desconocido o no asignable (p. ej. portero con plan de campo). */
function planActivo(j) {
  const id = j.entrenamiento?.enfoqueRol;
  if (!id || id === PI.ENFOQUE_DEFECTO) return null;
  return PI.esPlanAsignable(id, j) ? PI.getPlan(id) : null;
}

/**
 * Sube un atributo del área. Ignora los que están a 0 (no inicializados o no aplicables).
 * Con plan: con probabilidad `pesoEnfoque` elige entre los atributos del plan que entrena esta área;
 * en el resto (o si el plan no tiene nada subible aquí) elige del resto del área, como siempre.
 * Si el jugador aún no domina la posición del plan, `factor` (< 1) reduce ese peso (ver factorPosicion).
 * Sin plan el comportamiento y el consumo de rng son idénticos al original.
 */
function subirAtributo(j, area, rng, plan = null, factor = 1) {
  // Pierna mala: solo si el jugador la trabaja; este +1 se destina a una estrella en vez de a un atributo
  if (area === 'tecnico' && j.entrenamiento?.trabajarPiernaMala && (j.piernaMala ?? 0) < 5 && rng() < PI.AJUSTES.probPiernaMala) {
    j.piernaMala = (j.piernaMala ?? 0) + 1;
    (j.mejoras ||= []).push('piernaMala');
    return true;
  }

  const tope = topeAtributo(j);
  const delPlan = plan ? new Set(plan.atributos) : null;

  const enfocados = plan ? plan.atributos.filter((r) => areaDe(j, r) === area && subible(j, r, tope)) : [];
  const generales = AREAS[area].filter((r) => !delPlan?.has(r) && subible(j, r, tope));

  const pesoEnfoque = PI.AJUSTES.pesoEnfoque * factor;
  let candidatos = generales;
  if (enfocados.length && (!generales.length || rng() < pesoEnfoque)) candidatos = enfocados;
  if (!candidatos.length) return false;

  const [g, a] = candidatos[Math.floor(rng() * candidatos.length)].split('.');
  j.atributos[g][a] += 1;
  (j.mejoras ||= []).push(`atributos.${g}.${a}`);
  return true;
}

/** Nº de atributos del plan aún subibles, por área de sesión que los entrena. */
function coberturaPlan(j, plan) {
  const tope = topeAtributo(j);
  const cuenta = {};
  for (const r of plan.atributos) {
    const area = areaDe(j, r);
    if (area && subible(j, r, tope)) cuenta[area] = (cuenta[area] || 0) + 1;
  }
  return cuenta;
}

/**
 * Reconduce parte de la XP de las áreas sin atributos del plan hacia las áreas que sí los tienen.
 * La XP total se conserva (ya incluye staff, edad, profesionalidad, etc.).
 */
function aplicarEnfoque(ganancias, cuenta, factor = 1) {
  const total = Object.values(cuenta).reduce((s, n) => s + n, 0);
  if (!total) return ganancias;

  const redis = PI.AJUSTES.redistribucionXp * factor;
  const out = {};
  let bolsa = 0;
  for (const [area, xp] of Object.entries(ganancias)) {
    if (cuenta[area]) { out[area] = xp; continue; }
    const mueve = xp * redis;
    bolsa += mueve;
    out[area] = xp - mueve;
  }
  if (!bolsa) return ganancias;
  for (const [area, n] of Object.entries(cuenta)) out[area] = (out[area] || 0) + bolsa * n / total;
  return out;
}

/**
 * Familiaridad con la posición objetivo del plan (j.familiaridadPosiciones, escala 8-20).
 * Crece con cada sesión que entrena algo (descanso y recuperación no cuentan), más rápido con más adaptabilidad.
 */
function entrenarPosicion(j, plan, sesion, intensidad) {
  const pos = j.entrenamiento?.posicionObjetivo;
  if (!pos || !plan.posiciones.includes(pos)) return;
  const F = PI.AJUSTES.familiaridad;
  const mapa = j.familiaridadPosiciones || {};
  const actual = mapa[pos] ?? (pos === j.posicionPrincipal ? F.max : F.min);
  if (actual >= F.max) return;
  const pesoSesion = Object.values(sesion.xp).reduce((s, v) => s + v, 0);
  if (!pesoSesion) return;
  const adaptabilidad = 0.5 + (j.personalidad?.adaptabilidad ?? 50) / 100;
  const nuevo = Math.min(F.max, actual + F.porSesion * pesoSesion * B.xp.intensidad[intensidad] * adaptabilidad);
  // Se reasigna el objeto entero: en un campo Mixed Mongoose no detecta cambios internos
  j.familiaridadPosiciones = { ...mapa, [pos]: Math.round(nuevo * 100) / 100 };
  (j.mejoras ||= []).push('familiaridadPosiciones'); // procesarDia persiste las rutas listadas en `mejoras`

  // Posición aprendida del todo: pasa a secundaria y deja de ser objetivo de entrenamiento
  if (nuevo >= F.max && F.promocionaASecundaria) {
    const secundarias = j.posicionesSecundarias || [];
    if (pos !== 'POR' && pos !== j.posicionPrincipal && !secundarias.includes(pos)) {
      j.posicionesSecundarias = [...secundarias, pos];
      j.mejoras.push('posicionesSecundarias');
    }
    j.entrenamiento.posicionObjetivo = null;
    j.mejoras.push('entrenamiento.posicionObjetivo');
  }
}

function entrenarJugador(j, sesion, intensidad, fx, rng, { conStaff = true } = {}) {
  if (j.estado.lesion) return;
  const esPortero = j.posicionPrincipal === 'POR';
  const reparto = {};
  for (const [area, peso] of Object.entries(sesion.xp)) reparto[area === 'tecnico' && esPortero ? 'portero' : area] = peso;
  const profesionalidad = 0.7 + (j.personalidad?.profesionalidad ?? 50) / 170;
  const margen = j.potencial > 0 && j.valoracion >= j.potencial ? 0.3 : 1;
  const frescura = j.estado.energia < 50 ? 0.7 : 1;
  const adaptacion = 0.75 + j.estado.adaptacion / 400;
  const base = B.xp.porSesion * B.xp.intensidad[intensidad] * factorEdad(j) * profesionalidad * margen * frescura * adaptacion;

  // XP ganada por área: sesión del equipo × staff. Es lo que manda el calendario.
  const ganancias = {};
  for (const [area, peso] of Object.entries(reparto)) ganancias[area] = base * peso * (conStaff ? fx.xp[area] : 1);

  // El plan individual solo reorienta hacia qué área/atributos va esa XP
  const plan = planActivo(j);
  const factor = plan ? PI.factorPosicion(plan, j) : 1; // posición del plan poco dominada: progresa más despacio
  const xpFinal = plan ? aplicarEnfoque(ganancias, coberturaPlan(j, plan), factor) : ganancias;

  j.entrenamiento ||= {};
  j.entrenamiento.xp ||= {};
  for (const [area, ganado] of Object.entries(xpFinal)) {
    let xp = (j.entrenamiento.xp[area] || 0) + ganado;
    while (xp >= B.xp.porPunto && subirAtributo(j, area, rng, plan, factor)) xp -= B.xp.porPunto;
    j.entrenamiento.xp[area] = Math.round(Math.min(xp, B.xp.porPunto) * 100) / 100;
  }

  if (plan) entrenarPosicion(j, plan, sesion, intensidad);

  // Asimilación del estilo de juego (usa el reparto original: el plan individual no toca la táctica de equipo)
  const fam = j.estado.familiaridadTactica; // cada punto cuesta más cuanto más alta es
  const gana = B.tactica.gananciaSemanal * (reparto.tactico || 0) * (conStaff ? fx.aprendizajeTactico : 1) * adaptacion * (1 - fam / 100);
  j.estado.familiaridadTactica = clamp(fam + gana - B.tactica.olvidoSemanal / 7);
}

module.exports = { entrenarJugador, AREAS, planActivo };
