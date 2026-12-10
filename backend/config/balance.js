'use strict';
/**
 * TODAS las perillas de balance en un solo sitio. Cambia números aquí, no en los generadores.
 * Usa `npm run balance` (tools/balanceReport.js) para ver el efecto antes de generar una partida.
 */
module.exports = {
  LIMITES: { CA_MIN: 12, CA_MAX: 92, ATTR_MAX: 99, MENTAL_MAX: 95, PA_MAX: 99, SOFT_CAP_DESDE: 84, SOFT_CAP_FACTOR: 0.65 },

  // ---------- Calidad de plantilla según reputación del club ----------
  CLUB: {
    OFFSET_MEDIA: 8,                    // media de la plantilla = reputación - OFFSET (+ variación del club)
    VARIACION_CLUB: 1.5,                // "generación dorada / mala racha" por club (sd)
    SIGMA: [[30, 7.5], [60, 6.5], [80, 5.5], [95, 4.5]],   // dispersión interna según reputación
    PROB_ESTRELLA_EXTRA: 0.35, ESTRELLA_BONUS: [1, 4],      // la mejor ficha puede destacar sobre el resto
    // Probabilidad de que la "estrella" ocupe cada posición (la calidad se reparte a huecos, ya no por orden de lista)
    PESO_ESTRELLA_POS: { POR: 0.7, DFC: 1.0, LD: 0.85, LI: 0.85, CAD: 0.9, CAI: 0.9, MCD: 0.95, MC: 1.1, MCO: 1.3, MD: 1.15, MI: 1.15, ED: 1.35, EI: 1.35, SD: 1.3, DC: 1.4 }
  },
  PLANTILLA: { TAM_MIN: 24, TAM_MAX: 27, PROB_TERCER_PORTERO: 0.5, PROB_POSICION_FLEXIBLE: 0.2, ROLES_PRIMER_EQUIPO: { clave: 4, importante: 14, suplente: 21 }, ROLES_FILIAL: { clave: 3, importante: 11, suplente: 20 } },
  // Efecto de club.filosofiaFichajes en la plantilla inicial (edadShift en años; estrellaBonus en puntos de CA para la mejor ficha)
  FILOSOFIA: {
    equilibrada:      { edadShift: 0,    potencialMult: 1.0,  estrellaBonus: 0 },
    cantera:          { edadShift: -1.2, potencialMult: 1.1,  estrellaBonus: -0.5 },
    jovenes_promesas: { edadShift: -1.8, potencialMult: 1.25, estrellaBonus: 0 },
    veteranos:        { edadShift: 2.2,  potencialMult: 0.85, estrellaBonus: 0 },
    estrellas:        { edadShift: 0.5,  potencialMult: 0.95, estrellaBonus: 1.5 }
  },
  // Si el club tiene presupuestoSalarios > 0, los salarios de la plantilla se reescalan para que su suma ≈ FRACCION * presupuesto
  MASA_SALARIAL: { FRACCION_JUGADORES: 0.85, VARIACION: [0.9, 1.05], ESCALA_MIN: 0.35, ESCALA_MAX: 3 },
  FILIAL: { MEDIA_A_REP: 0.88, MEDIA_BASE: 5, SIGMA: 5, EDAD_MEDIA: 18, EDAD_SD: 1.3, BONUS_POR_ANIO: 1.8, PROB_JOYA: 0.06, JOYA_BONUS: [6, 12] },

  // ---------- Edad ----------
  EDAD: {
    TOP_PROB_JOVEN_CRACK: 0.10,
    // [media, sd] por categoría de ranking dentro de la plantilla
    TOP: [27.5, 3.2], TITULAR: [27, 3.8], BANQUILLO: [25.8, 4.4],
    RESERVA_PROB_JOVEN: 0.62, RESERVA_JOVEN: [20.6, 2.0], RESERVA_VETERANO: [31.2, 2.6],
    PORTERO_OFFSET: 2.5, MIN: 17, MAX: 39
  },

  // ---------- Margen de crecimiento (potencial) ----------
  POTENCIAL: {
    SIGMA_LOGNORMAL: 0.55,                       // dispersión del margen: la mayoría normal, algunos con techo alto
    PROB_WONDERKID: 0.05, WONDERKID_MULT: [1.8, 2.6], WONDERKID_EDAD_MAX: 22,
    PROB_ESTANCADO: 0.12, ESTANCADO_MULT: 0.35,
    BONUS_REP_CLUB: 0.004,                       // clubes grandes fichan más potencial (por punto de rep. sobre 50)
    CANTERA_MULT: [0.9, 0.4]                     // filial: mult = 0.9 + 0.4*cantera(0..1)
  },

  // ---------- Cuerpo y físico ----------
  CUERPO: { BMI_MEDIA: 22.7, BMI_SD: 0.95, SD_FISICO: 11.5, SD_TECNICO: 7.5 },

  // ---------- Piernas ----------
  PIERNA: {
    ZURDO_BASE: 0.18, ZURDO_POR_POSICION: { LI: 0.62, CAI: 0.62, MI: 0.55, EI: 0.5, DFC: 0.30, POR: 0.12, LD: 0.08, CAD: 0.08, MD: 0.10, ED: 0.12 },
    PIERNA_MALA_PESOS: { 1: 0.2, 2: 0.33, 3: 0.27, 4: 0.14, 5: 0.06 }
  },

  // ---------- Economía de jugadores ----------
  ECONOMIA: {
    VALOR_V0: 2_000_000, VALOR_K: 0.133, VALOR_MAX: 200_000_000,       // valor = V0 * exp(K*(ca-60))
    EDAD_VALOR: [[16, 0.5], [17, 0.6], [19, 0.85], [21, 1.0], [24, 1.15], [26, 1.15], [28, 1.0], [30, 0.75], [32, 0.5], [34, 0.28], [36, 0.14], [38, 0.07]],
    POSICION_VALOR: { POR: 0.75, DFC: 0.9, LD: 0.85, LI: 0.85, CAD: 0.85, CAI: 0.85, MCD: 0.95, MC: 1, MCO: 1.1, MD: 1, MI: 1, ED: 1.1, EI: 1.1, SD: 1.1, DC: 1.25 },
    SALARIO_W0: 900_000, SALARIO_K: 0.105,                             // salario = W0 * exp(K*(ca_efectivo-60))
    SALARIO_EDAD: [[16, 0.5], [19, 0.6], [21, 0.8], [23, 1.0], [27, 1.1], [30, 1.1], [33, 0.85], [36, 0.65]],
    SALARIO_CLUB: [[20, 0.55], [60, 0.85], [100, 1.2]],                  // por reputación del club
    SALARIO_MIN: 100_000, SALARIO_MIN_FILIAL: 12_000, FILIAL_FACTOR: 0.3,
    CLAUSULA_MULT: [1.8, 4], CLAUSULA_ROL_CLAVE: 1.3
  },

  // ---------- Contratos ----------
  CONTRATO: {
    // distribución de años restantes por tramo de edad: [maxEdad, {años: peso}]
    JUGADOR: [
      [21, { 1: 0.15, 2: 0.2, 3: 0.3, 4: 0.25, 5: 0.1 }],
      [28, { 1: 0.2, 2: 0.25, 3: 0.25, 4: 0.2, 5: 0.1 }],
      [31, { 1: 0.35, 2: 0.35, 3: 0.2, 4: 0.1 }],
      [99, { 1: 0.7, 2: 0.25, 3: 0.05 }]
    ],
    BONUS_ESTRELLA_ANIOS: 1, FILIAL: { 1: 0.3, 2: 0.4, 3: 0.3 },
    STAFF: { 1: 0.3, 2: 0.35, 3: 0.25, 4: 0.1 }
  },

  // ---------- Nacionalidad ----------
  NACIONALIDAD: {
    PROB_EXTRANJERO_JUGADOR: [[30, 0.07], [50, 0.10], [65, 0.14], [75, 0.20], [82, 0.31], [88, 0.45], [94, 0.60]],
    PROB_EXTRANJERO_STAFF: [[30, 0.04], [60, 0.06], [72, 0.14], [80, 0.24], [88, 0.36], [95, 0.45]],
    FILIAL_FACTOR_EXTRANJERO: 0.5, MAX_PROB: 0.85,
    // Multiplicador de peso por tier de origen según calidad del jugador (las estrellas vienen más de países top)
    TILT_JUGADOR: {
      TOP: [[60, 0.6], [75, 1], [88, 2.2]], MEDIO_ALTO: [[60, 0.95], [75, 1], [88, 0.8]],
      MEDIO: [[60, 1.15], [75, 0.9], [88, 0.35]], RARO: [[60, 1.5], [75, 0.8], [88, 0.08]]
    },
    TILT_STAFF: { TOP: 1.8, MEDIO_ALTO: 1, MEDIO: 0.5, RARO: 0.15 },
    PROB_INGLES: [[20, 0.2], [60, 0.4], [90, 0.7]], PROB_IDIOMA_CLUB_EXTRANJERO: 0.35
  }
};
