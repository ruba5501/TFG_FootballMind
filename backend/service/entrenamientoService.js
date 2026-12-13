'use strict';
/** Sesión diaria de entrenamiento (cálculo puro, muta los jugadores en memoria). */
const B = require('../config/staffBalance');
const { clamp } = require('./staffEffectsService');

const AREAS = {
  fisico: ['fisico.velocidad', 'fisico.aceleracion', 'fisico.agilidad', 'fisico.fuerza', 'fisico.resistencia', 'fisico.equilibrio', 'fisico.salto'],
  tecnico: ['habilidad.regate', 'habilidad.controlBalon', 'pase.paseCorto', 'pase.paseLargo', 'pase.centros', 'tiro.definicion',
    'tiro.potenciaTiro', 'tiro.tiroLejano', 'tiro.lanzamientoFaltas', 'tiro.lanzamientoPenaltis', 'tiro.remateCabeza'],
  tactico: ['defensa.colocacion', 'defensa.marcaje', 'defensa.intercepciones', 'pase.vision', 'habilidad.desmarques', 'mental.concentracion'],
  portero: ['portero.reflejos', 'portero.paradas', 'portero.estirada', 'portero.juegoAereo', 'portero.unoContraUno',
    'portero.blocaje', 'portero.saque', 'portero.comunicacion', 'portero.penales']
};

function factorEdad(j) {
  const d = j.desarrollo || {};
  if (j.edad <= 21) return d.ritmo === 'tardio' ? 1.1 : d.ritmo === 'precoz' ? 1.6 : 1.4;
  if (j.edad < (d.edadPico ?? 27)) return d.ritmo === 'tardio' ? 1.15 : 1;
  if (j.edad < (d.edadDeclive ?? 31)) return 0.5;
  return 0.2;
}

/** Sube un atributo del área. Ignora los que están a 0 (no inicializados o no aplicables). */
function subirAtributo(j, area, rng) {
  const tope = j.potencial > 0 ? Math.min(99, j.potencial + 10) : 99;
  const candidatos = AREAS[area].map((ruta) => ruta.split('.'))
    .filter(([g, a]) => j.atributos?.[g]?.[a] > 0 && j.atributos[g][a] < tope);
  if (!candidatos.length) return false;
  const [g, a] = candidatos[Math.floor(rng() * candidatos.length)];
  j.atributos[g][a] += 1;
  (j.mejoras ||= []).push(`atributos.${g}.${a}`);
  return true;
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

  j.entrenamiento ||= {};
  j.entrenamiento.xp ||= {};
  for (const [area, peso] of Object.entries(reparto)) {
    let xp = (j.entrenamiento.xp[area] || 0) + base * peso * (conStaff ? fx.xp[area] : 1);
    while (xp >= B.xp.porPunto && subirAtributo(j, area, rng)) xp -= B.xp.porPunto;
    j.entrenamiento.xp[area] = Math.round(Math.min(xp, B.xp.porPunto) * 100) / 100;
  }

  // Asimilación del estilo de juego
  const fam = j.estado.familiaridadTactica; // cada punto cuesta más cuanto más alta es
  const gana = B.tactica.gananciaSemanal * (reparto.tactico || 0) * (conStaff ? fx.aprendizajeTactico : 1) * adaptacion * (1 - fam / 100);
  j.estado.familiaridadTactica = clamp(fam + gana - B.tactica.olvidoSemanal / 7);
}

module.exports = { entrenarJugador, AREAS };
