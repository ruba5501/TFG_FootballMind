'use strict';
/**
 * Progresión ANUAL de un jugador. Usa las mismas curvas (config/curvas.js) y la misma fórmula de overall
 * (config/posiciones.js) que el generador: lo que se genera hoy evoluciona de forma coherente.
 * Función pura: recibe el jugador (lean) y devuelve los campos actualizados; tú decides cuándo y cómo guardarlos.
 *
 *  - Antes del pico:  crece una fracción del margen restante (PA-CA) que sube a medida que se acerca al pico.
 *  - Pico → declive:  se mantiene (y cierra poco a poco lo que le quede de margen).
 *  - Tras el declive: pierde CA cada año; antes velocidad/aceleración, luego resistencia; gana lectura de juego.
 *  - factorEntrenamiento (~0.7-1.4): staff + instalaciones + minutos jugados. profesionalidad y volatilidad lo modulan.
 */
const { clamp } = require('../lib/rngSemillaJugEmp');
const { ATRIBUTOS, calcularOverall, calibrar } = require('../config/posiciones');
const { desplazamientoEdad } = require('../config/curvas');
const { LIMITES } = require('../config/balance');

function deltaCA(rng, j, factorEntrenamiento) {
  const { edadPico, edadDeclive, volatilidad } = j.desarrollo;
  const edad = j.edad, margenTotal = Math.max(0, j.potencial - j.valoracion);
  const prof = (j.personalidad && j.personalidad.profesionalidad) || 55;
  const mult = factorEntrenamiento * (0.8 + prof / 250) * volatilidad;
  // El PA es un techo en condiciones ideales: lo realizable depende de profesionalidad y entrenamiento (≈ 70-100% del margen).
  const margen = margenTotal * clamp(0.8 + (prof - 55) / 300 + (factorEntrenamiento - 1) * 0.3, 0.55, 1);
  if (edad < edadPico) {
    const aniosAlPico = Math.max(1, edadPico - edad);
    return (margen / (aniosAlPico + 0.5)) * mult * clamp(rng.gauss(1, 0.35), 0.2, 2);
  }
  if (edad <= edadDeclive) return margen * 0.12 * mult + rng.gauss(0, 0.4);
  const prop = ((j.lesiones && j.lesiones.propension) || 45) / 100;
  return -(0.7 + 0.35 * (edad - edadDeclive)) * rng.range(0.6, 1.4) * (0.9 + 0.3 * prop);
}

/** @returns {{edad, valoracion, atributos, deltaCA}} (potencial no cambia: es el techo verdadero) */
function progresarUnAnio(rng, j, { factorEntrenamiento = 1 } = {}) {
  const pos = j.posicionPrincipal, esPor = pos === 'POR';
  const d = deltaCA(rng, j, factorEntrenamiento);
  const nuevaEdad = j.edad + 1;
  const attrs = JSON.parse(JSON.stringify(j.atributos));
  // 1) cambio de composición por la edad (físico baja/sube, experiencia sube)
  for (const { g, n, key } of ATRIBUTOS) {
    if (g === 'mental' || g === 'portero' && !esPor) continue;
    attrs[g][n] += desplazamientoEdad(key, nuevaEdad, esPor) - desplazamientoEdad(key, j.edad, esPor);
  }
  // 2) el CA objetivo del año (nunca por encima del potencial)
  const objetivo = clamp(calcularOverall(pos, j.atributos) + d, LIMITES.CA_MIN, Math.max(j.potencial, j.valoracion));
  calibrar(pos, attrs, objetivo, { maxAttr: LIMITES.ATTR_MAX });
  for (const { g, n } of ATRIBUTOS) {
    if (g === 'portero' && !esPor) continue;
    attrs[g][n] = clamp(rng.redondeoEstocastico(attrs[g][n]), 1, LIMITES.ATTR_MAX);
  }
  return { edad: nuevaEdad, valoracion: Math.round(calcularOverall(pos, attrs)), atributos: attrs, deltaCA: +d.toFixed(2) };
}

module.exports = { progresarUnAnio };
