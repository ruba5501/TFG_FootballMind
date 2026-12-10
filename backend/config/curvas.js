'use strict';
/**
 * Curvas de edad y progresión. Las usan TANTO el generador inicial como el sistema de progresión anual,
 * así lo que se genera hoy es coherente con cómo evolucionará en el juego.
 */
const { clamp } = require('../lib/rngSemillaJugEmp');

// Edad de pico por posición (años). El ritmo de desarrollo la desplaza.
const EDAD_PICO_BASE = { POR: 29, DFC: 28, LD: 27, LI: 27, CAD: 27, CAI: 27, MCD: 28, MC: 27, MCO: 26.5, MD: 26, MI: 26, ED: 25.5, EI: 25.5, SD: 27, DC: 27 };
const RITMOS = {
  precoz: { peso: 0.2, picoShift: -1.5, headroom: 0.8 },
  normal: { peso: 0.6, picoShift: 0, headroom: 1.0 },
  tardio: { peso: 0.2, picoShift: 1.5, headroom: 1.3 }
};

// Margen medio de mejora (PA - CA) según edad, antes de ruido. Es el "colchón de crecimiento".
const HEADROOM_MEDIO = [[15, 21], [16, 20], [17, 18], [18, 15], [19, 12.5], [20, 10], [21, 8], [22, 6.2], [23, 4.8],
  [24, 3.6], [25, 2.6], [26, 1.8], [27, 1.2], [28, 0.8], [30, 0.3], [32, 0]];

/**
 * Desplazamiento de un atributo (en puntos) por la edad, respecto a un jugador de 25-28 años.
 * Se aplica ANTES de calibrar al overall: un veterano de CA 80 tiene menos velocidad pero más lectura de juego,
 * y un chaval de CA 80 menos fuerza/resistencia pero más frescura. El CA total no cambia, solo su composición.
 */
const EXPERIENCIA = new Set(['pase.vision', 'defensa.colocacion', 'defensa.intercepciones', 'defensa.marcaje',
  'portero.comunicacion', 'portero.unoContraUno', 'portero.blocaje', 'tiro.lanzamientoPenaltis']);

function desplazamientoEdad(key, edad, esPortero = false) {
  const vejez = esPortero ? 0.55 : 1; // los porteros envejecen mejor
  switch (key) {
    case 'fisico.velocidad':
    case 'fisico.aceleracion': {
      let s = 0;
      if (edad <= 21) s -= (22 - edad) * 1.3;
      if (edad > 28) s -= (edad - 28) * 1.8 * vejez;
      return s;
    }
    case 'fisico.agilidad':
      return (edad <= 20 ? -(21 - edad) * 0.8 : 0) - (edad > 29 ? (edad - 29) * 1.3 * vejez : 0);
    case 'fisico.resistencia':
      return (edad <= 20 ? -(21 - edad) * 1.6 : 0) - (edad > 31 ? (edad - 31) * 1.3 * vejez : 0);
    case 'fisico.fuerza':
      return (edad <= 23 ? -(24 - edad) * 2.0 : 0) - (edad > 32 ? (edad - 32) * 1.0 * vejez : 0);
    case 'fisico.equilibrio':
      return (edad <= 20 ? -(21 - edad) * 1.2 : 0) - (edad > 33 ? (edad - 33) * 0.7 * vejez : 0);
    case 'fisico.salto':
      return (edad <= 19 ? -(20 - edad) * 0.8 : 0) - (edad > 30 ? (edad - 30) * 0.9 * vejez : 0);
    default:
      if (EXPERIENCIA.has(key)) return clamp((edad - 24) * 0.55, -3, 5);
      return 0;
  }
}

module.exports = { EDAD_PICO_BASE, RITMOS, HEADROOM_MEDIO, desplazamientoEdad };
