'use strict';
/**
 * TODAS las perillas de balance en un solo sitio. Cambia números aquí, no en los generadores.
 * Usa `npm run balance` (tools/balanceReport.js) para ver el efecto antes de generar una partida.
 */
module.exports = {
  LIMITES: { CA_MIN: 12, CA_MAX: 92, ATTR_MAX: 99, MENTAL_MAX: 96, PA_MAX: 99, SOFT_CAP_DESDE: 84, SOFT_CAP_FACTOR: 0.65 },

  // ---------- Calidad de plantilla según reputación del club ----------
  CLUB: {
    OFFSET_MEDIA: 8,                    // media de la plantilla = reputación - OFFSET (+ variación del club)
    VARIACION_CLUB: 1.5,                // "generación dorada / mala racha" por club (sd)
    SIGMA: [[30, 7.5], [60, 6.5], [80, 5.5], [95, 4.5]],   // dispersión interna según reputación
    PROB_ESTRELLA_EXTRA: 0.35, ESTRELLA_BONUS: [1, 4],      // la mejor ficha puede destacar sobre el resto
    // Probabilidad de que la "estrella" ocupe cada posición (la calidad se reparte a huecos, ya no por orden de lista)
    PESO_ESTRELLA_POS: { POR: 0.7, DFC: 1.0, LD: 0.85, LI: 0.85, CAD: 0.9, CAI: 0.9, MCD: 0.95, MC: 1.1, MCO: 1.3, MD: 1.15, MI: 1.15, ED: 1.35, EI: 1.35, SD: 1.3, DC: 1.4 }
  },
  PLANTILLA: { TAM_MIN: 24, TAM_MAX: 27, TAM_CANTERA: [20, 23], PROB_TERCER_PORTERO: 0.5, PROB_POSICION_FLEXIBLE: 0.2, ROLES_PRIMER_EQUIPO: { clave: 4, importante: 14, suplente: 21 }, ROLES_FILIAL: { clave: 3, importante: 11, suplente: 20 } },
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
  // (SD_FISICO y SD_TECNICO quedan OBSOLETOS: el ruido de atributos vive ahora en AFINIDAD.RUIDO)
  CUERPO: { BMI_MEDIA: 22.7, BMI_SD: 0.95, SD_FISICO: 11.5, SD_TECNICO: 7.5 },

  // ---------- Afinidad de atributos (identidad del jugador) ----------
  // Jerarquía por (posición + perfil). Sin perfil, el nivel sale de la relevancia r de la posición:
  //   r ≥ UMBRAL.NUCLEO → nucleo;  r ≥ UMBRAL.FUNCIONAL → funcional;  si no → debil.
  // El perfil puede forzar: firma, refuerzo, rebajado (→ funcional) o debil.
  // RANGOS: `d` = desplazamiento respecto a T (el CA objetivo); `f` = fracción de T.
  AFINIDAD: {
    UMBRAL: { NUCLEO: 0.65, FUNCIONAL: 0.30 },
    // Dónde cae un atributo dentro de su zona (0 = suelo, 1 = techo): base + pend * relevancia relativa de la posición
    POSICION_EN_ZONA: { nucleo: { base: 0.3, pend: 0.55 }, funcional: { base: 0.25, pend: 0.55 }, debil: { base: 0.55, pend: 0.35 }, medio: 0.5 },
    MENTAL_FIRMA_SD: 2.5,                 // dispersión por encima del suelo de un mental de firma
    DIV_MOD: 24,                          // un ajuste fino de ±12 mueve el atributo media zona
    RANGOS: {
      TECNICO:   { firma: { d: [2, 6] },  refuerzo: { d: [-5, 1] },  nucleo: { d: [-10, 1] },  funcional: { d: [-22, -8] }, debil: { f: [0.30, 0.62] }, suave: { d: [-24, -12] } },
      FISICO:    { firma: { d: [4, 11] }, refuerzo: { d: [-3, 4] },  nucleo: { d: [-9, 2] },   funcional: { d: [-18, -6] }, debil: { f: [0.55, 0.78] }, suave: { d: [-18, -8] } },
      PORTERO:   { firma: { d: [3, 7] },  refuerzo: { d: [-4, 2] },  nucleo: { d: [-10, 1] },  funcional: { d: [-18, -7] }, debil: { f: [0.58, 0.78] }, suave: { d: [-18, -8] } },
      POR_CAMPO: { firma: { d: [-4, 4] }, refuerzo: { d: [-14, -4] }, nucleo: { d: [-20, -8] }, funcional: { d: [-32, -14] }, debil: { f: [0.20, 0.50] }, suave: { d: [-32, -14] } }
    },
    SUELO: 5,                             // ningún límite de zona baja de aquí
    // Sd del ruido por nivel (técnico). Lo físico usa los factores latentes correlacionados * RUIDO.FISICO
    RUIDO: { firma: 1.6, refuerzo: 2.5, nucleo: 3.5, funcional: 4.5, debil: 6, suave: 3.5, FISICO: 4.8 },
    HOLGURA_FISICO: 3,                    // margen extra de los físicos fuera de su zona (conserva las correlaciones)
    // Cola de debilidades extremas (solo nivel debil, técnico, jugador no completo)
    COLA: { PROB: 0.08, F: [0.24, 0.32] },
    // Cuánto se mueve cada nivel al calibrar al CA
    SENS: { firma: 0.45, refuerzo: 0.8, nucleo: 1, funcional: 0.75, debil: 0.15, suave: 0.4 },
    // Si ni con todo el desplazamiento se llega al CA (veteranos, chavales de élite, porteros), se abre como mucho esto
    // el techo de núcleo/refuerzo/funcional. Firma y debilidades no se tocan.
    RESCATE_MAX: 8,
    // Techos técnicos: T+SOBRE_T, nunca más de NORMAL si T < CA_ELITE, ni más de ABSOLUTO
    TECHO: { SOBRE_T: 6, NORMAL: 94, ABSOLUTO: 96, CA_ELITE: 91 },
    ESCASEZ_FISICA: { KNEE: 88, PEND: 0.65, SUAVE: 95 },
    // Peso del OVR ajustado por perfil (no afecta a mentales). r efectiva: firma/refuerzo suben, rebajado/debil bajan.
    OVR: { PONDERAR_PERFIL: true, FIRMA_MIN: 0.9, REFUERZO_MIN: 0.65, REBAJADO_MAX: 0.5, DEBIL_MAX: 0.2, POR_CAMPO_MAX: 0.6 },
    PUNTOS_MODS: { firma: 12, refuerzo: 6, rebajado: -6, debil: -10 },   // solo para derivar arquetipo.mods (compatibilidad)
    MENTAL_FIRMA_MIN: 1,                  // un mental de firma no baja de T + esto
    // "Jugador completo" (Valverde / Bellingham / Alaba): excepción, no regla
    COMPLETO: {
      PROB_ALEATORIA: [[75, 0], [80, 0.01], [85, 0.02], [92, 0.03]],   // perfiles normales, por CA
      PERFIL_MIN_CA: 80, PERFIL_PROB: 0.6                              // perfiles *_COMPLETO
    }
  },

  // ---------- Posiciones secundarias ----------
  SECUNDARIAS: { MAX: 3, PERDIDA_MAX: 7, PROB_BASE: 0.62, PROB_PEND: 0.05, PROB_MIN: 0.1, PROB_MAX: 0.8 },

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
  },

  // =====================================================================================================
  // CICLO VITAL DEL MUNDO: retiros, jubilaciones, reconversión, regens, agentes libres, ojeo (Fase 2)
  // Convención de tablas por edad: [[edadDesde, valor], ...] ascendente; se aplica la última fila con edad >= edadDesde.
  // Todas las probabilidades son anuales (una evaluación por cierre de temporada) salvo que se indique lo contrario.
  // =====================================================================================================
  // Cuándo corre el ciclo de plantillas (service/cicloTemporadaPlantillas.js). MES es 1-12.
  CICLO: { MES: 7, DIA: 1 },

  RETIROS: {
    JUGADOR: {
      EDAD_MIN: 32,                       // por debajo de esto nunca se retira (salvo decisión futura por lesión)
      PORTERO_DESPLAZAMIENTO: 3,          // un portero se evalúa con (edad - 3): sus carreras duran más
      PROB_POR_EDAD: [[32, 0.01], [33, 0.04], [35, 0.15], [37, 0.40], [39, 0.75], [41, 1]],
      PROB_MAX: 0.97,                     // tope tras aplicar modificadores (salvo la fila de 41+, que es 1 forzado)
      // Modificadores multiplicativos sobre la probabilidad base
      MODS: {
        SIN_CLUB: 1.8,                                            // agente libre al cierre de temporada
        LESION_GRAVE: { DIAS_BAJA: 120, MULT: 1.8 },              // estado.diasBaja >= DIAS_BAJA
        CAIDA_VALORACION: { PUNTOS: 10, MULT: 1.4 },               // (mejorValoracion ?? valoracion) - valoracion >= PUNTOS
        AMBICION: { BAJA_MAX: 35, BAJA_MULT: 1.3, ALTA_MIN: 75, ALTA_MULT: 0.7 },   // sobre jugador.ambicion
        ROL_EQUIPO: { clave: 0.8, importante: 0.9, suplente: 1, reserva: 1.1, promesa: 1 }
      },
      // Retiro inmediato (sin esperar al cierre): veterano que lleva meses sin equipo
      LIBRE_INMEDIATO: { EDAD_MIN: 35, MESES_SIN_CLUB: 6, PROB: 0.5 },
      PROB_ANUNCIAR: 0.6                  // prob. de marcar retiroAnunciado durante la temporada si va a retirarse
    },

    STAFF: {
      // Edad a partir de la cual el rol entra en la tabla de jubilación (los generados en roles.js llegan hasta edad[3])
      EDAD_INICIO_DEFAULT: 62,
      EDAD_INICIO_POR_ROL: {
        entrenadorPrincipal: 62, segundoEntrenador: 62, preparadorFisico: 58, preparadorTecnico: 60, preparadorTactico: 60,
        preparadorPorteros: 62, psicologo: 64, medico: 64, fisio: 58, ojeador: 64, jefeOjeadores: 65,
        directorDeportivo: 64, directorFinanciero: 62
      },
      // [[añosSobreEdadInicio, prob]]: con años < 0 no hay jubilación
      PROB_POR_ANIOS: [[0, 0.04], [2, 0.12], [4, 0.30], [6, 0.55], [8, 0.85], [10, 1]],
      PROB_MAX: 0.97,
      MODS: { SIN_CLUB: 1.6, TRAS_DESCENSO_O_DESTITUCION: 1.4 },
      // Reposición de la bolsa de empleados libres (service/generadorCamadas.generarNuevosEmpleadosMercado)
      REPOSICION: { RATIO_JUBILADOS: 1.0, MIN_LIBRES_POR_ROL: 2, EDAD_RANGO: [30, 52] }
    },

    RECONVERSION: {
      EDAD_MIN: 32,                       // solo se plantean reconvertirse jugadores ya retirados con esta edad o más
      PROB_BASE: 0.15,
      PROB_MAX: 0.6,
      // Bonus aditivos a la probabilidad
      BONUS_PICO: [[55, 0.05], [70, 0.12], [82, 0.20]],            // [[mejorValoracion >=, +prob]]
      BONUS_LIDERAZGO: { MIN: 70, BONUS: 0.08 },                   // atributos.mental.liderazgo
      BONUS_PROFESIONALIDAD: { MIN: 70, BONUS: 0.08 },             // personalidad.profesionalidad
      // Nivel de carrera (empleado.carrera.nivel) derivado del pico de valoración
      NIVEL_CARRERA: { elite: 80, profesional: 55 },               // >= elite → 'elite'; >= profesional → 'profesional'; si no 'semiprofesional'
      // Peso relativo de cada tipo de empleado al que puede reconvertirse (los no listados valen 0)
      PESOS_ROL: {
        // (antes: entrenadorCantera 3 + ojeadorCantera 2) → los hereda el entrenador principal del filial y el ojeador
        segundoEntrenador: 2.5, ojeador: 4, preparadorTecnico: 1.5,
        preparadorTactico: 1, preparadorFisico: 0.5, directorDeportivo: 0.4, entrenadorPrincipal: 1.5, jefeOjeadores: 0.2
      },
      // Solo si el jugador era portero (posicionPrincipal 'POR'): se SUSTITUYE esta tabla completa
      PESOS_ROL_PORTERO: { preparadorPorteros: 8, ojeador: 2, entrenadorPrincipal: 1, segundoEntrenador: 0.5 },
      // Multiplicador de peso para exjugadores de nivel 'elite' (los grandes nombres aspiran a los puestos altos)
      MULT_ELITE_ROL: { entrenadorPrincipal: 6, directorDeportivo: 5, segundoEntrenador: 1.5, jefeOjeadores: 3 },
      // Pesos del enum licencia según nivel de carrera (solo relevante si el rol exige licencia, ver roles.js)
      LICENCIA_POR_NIVEL: {
        semiprofesional: { sinLicencia: 0.5, C: 0.4, B: 0.1 },
        profesional: { sinLicencia: 0.2, C: 0.4, B: 0.3, A: 0.1 },
        elite: { C: 0.15, B: 0.3, A: 0.4, Pro: 0.15 }
      },
      // reputacion inicial del empleado = BASE + POR_VALORACION * mejorValoracion + (elite ? BONUS_ELITE : 0) + N(0, SD), acotada
      REPUTACION: { BASE: 8, POR_VALORACION: 0.55, BONUS_ELITE: 8, SD: 4, MIN: 10, MAX: 85 }
    }
  },

  REGENS: {
    // Pesos de posición de campo para camadas y lotes (el portero se decide aparte con PROB_PORTERO). Mismo reparto que generarJugadorAgenteLibre.
    PESOS_POS: { DFC: 1.2, LD: 0.9, LI: 0.9, CAD: 0.5, CAI: 0.5, MCD: 0.9, MC: 1.2, MCO: 0.8, MD: 0.8, MI: 0.8, ED: 0.8, EI: 0.8, SD: 0.6, DC: 1.1 },

    // ----- Camada anual de cantera por club (service/generadorCamadas.generarCamadaClub) -----
    // `cantera` normalizada a 0..1 (misma escala que POTENCIAL.CANTERA_MULT). Si club.infraestructuras.cantera usa otra escala, normalizar en el servicio.
    CAMADA: {
      TAMANO: [[0.2, [1, 2]], [0.4, [2, 3]], [0.6, [2, 4]], [0.8, [3, 5]], [1, [4, 6]]],   // [[canteraMax, [min, max]]]
      EDAD_PESOS: { 15: 0.3, 16: 0.4, 17: 0.3 },
      PROB_PORTERO: 0.09,
      // CA objetivo a los EDAD_REF años = A_REP*rep + BASE + A_CANTERA*(cantera-0.5) + TALENTO_LOG_K*log2(talentoPais/2.5);
      // se resta POR_ANIO por cada año por debajo de EDAD_REF. Después sigue el pipeline normal de generarJugador.
      CALIDAD: { A_REP: 0.5, BASE: 4, A_CANTERA: 8, TALENTO_LOG_K: 1.2, EDAD_REF: 17, POR_ANIO: 1.8, SIGMA: 4.5, PROB_JOYA: 0.05, JOYA_BONUS: [5, 10] },
      // El potencial reutiliza POTENCIAL.* y POTENCIAL.CANTERA_MULT; aquí solo el extra por cantera
      POTENCIAL: { WONDERKID_EXTRA_POR_CANTERA: 0.04 }         // prob. de un multiplicador wonderkid extra = valor * cantera(0..1) (vía potencialMult)
    },

    // ----- Lote inicial de agentes libres por temporada (generarLoteAgentesLibresInicio) -----
    LOTE_LIBRES: {
      TOTAL: [30, 60],
      PROP_JOVENES: 0.4,                         // fracción con EDAD_JOVEN; el resto EDAD_FORMADO
      EDAD_JOVEN: [17, 19], EDAD_FORMADO: [20, 31],
      CA_MEDIA: 50, CA_SIGMA: 9, CA_MAX: 78,    // agentes libres: mayoría mediocres, alguno aprovechable
      EDAD_REF_JOVEN: 21, CA_JOVEN_PENALIZA_POR_ANIO: 2.0,   // por debajo de EDAD_REF_JOVEN el CA baja esto por año
      PROB_PORTERO: 0.10,
      PESO_PAIS: 'talento'                       // origen ponderado por PAISES[x].talento
    },

    // ----- Supervivencia de agentes libres generados -----
    SUPERVIVENCIA_LIBRE: {
      TEMPORADAS_MAX: 1,                         // se eliminan si llevan más de esto sin equipo al cierre de temporada
      ORIGENES: ['libreInicio', 'ojeo'],         // los 'cantera' e 'inicial' NUNCA se borran (se retiran por edad)
      SOLO_SIN_FICHAJES: true                    // exige fechaUltimoFichaje == null (jamás han tenido club)
    },

    // ----- Fase 2: descubrimientos en misiones de ojeo (service/misionesOjeo.js) -----
    OJEO: {
      MAX_GENERADOS_OJEO_TEMPORADA: 120,         // tope global por temporada y partida (cuenta jugadores con origenGeneracion 'ojeo')
      // ojeador (primer equipo): prob. de generar un agente libre formado al vuelo; interpolada con el nivel (0..100) del ojeador
      PROB_FORMADO: [0.08, 0.15],
      EDAD_FORMADO: [19, 30],
      CA_FORMADO: { BASE: 45, POR_NIVEL: 0.30, SIGMA: 6, TALENTO_LOG_K: 1.2 },   // CA = BASE + POR_NIVEL*nivel + talento
      // ojeador DEL FILIAL (misión de cantera): prob. de que el hallazgo sea un juvenil generado (el resto se escoge entre juveniles existentes)
      PROB_JUVENIL_GENERADO: [0.70, 0.80],
      EDAD_JUVENIL: [15, 17],
      CA_JUVENIL: { BASE: 30, POR_NIVEL: 0.18, SIGMA: 4.5, TALENTO_LOG_K: 1.2 },
      POTENCIAL_MULT_POR_NIVEL: [0.9, 0.5]      // formados y juveniles: potencialMult = a + b*(nivel/100) sobre el margen de potencial base
    }
  },

  // =====================================================================================================
  // FASE 2 · MISIONES DE OJEO Y CANTERA (service/ojeoCriterios.js + service/misionesOjeo.js)
  // Las probabilidades de hallazgo generado (8-15 % / 70-80 %) y el tope MAX_GENERADOS_OJEO_TEMPORADA viven en REGENS.OJEO.
  // =====================================================================================================
  MISIONES: {
    TIPOS: ['ojeador', 'jefeOjeadores'],                            // quién puede ir de misión (el ojeador de un FILIAL busca promesas 15-17; el de un matriz, primer equipo)
    DURACION: { MIN_MESES: 1, MAX_MESES: 24, COSTE_MES: 35_000 },
    INFORME_ADULTO: [4, 8],                                         // nº de hallazgos de un ojeador / jefe de ojeadores
    INFORME_CANTERA: [2, 3],                                        // nº de promesas de un ojeador cuyo clubActual es un filial
    // Bonus por conocer el destino. Suma (con tope) → más recomendaciones (mejor de 2-3 sorteos) y mejor criterio
    BONUS: { IDIOMA: 0.12, REGION: 0.10, PAIS_CONOCIDO: 0.15, MAX: 0.35, EXTRA_SORTEO_UMBRAL: 0.30 },
    // criterio (0..1) = precisión/100 * PRECISION_PESO + bonus + duración. 0 = al azar entre lo visible; 1 = casi siempre lo más acorde
    CRITERIO: { PRECISION_PESO: 0.8, POR_MES: 0.01, MAX_MES: 0.10 },
    // Visibilidad de un jugador para el ojeador: p = n + (1 - n) * detección/100, con n = notoriedad (club grande y valoración alta se ven solos)
    VISIBILIDAD: { PESO_REP_CLUB: 0.6, PESO_VALORACION: 0.4, REP_LIBRE: 30 },
    EDAD_ADULTO_MIN: 18,
    EDAD_JUVENIL: [15, 17],
    // Puntuación de ajuste de un fichaje al club (0-100)
    PESOS: { nivel: 0.4, necesidad: 0.3, precio: 0.3 },
    NIVEL_CLUB: { TOP_N: 14, MARGEN: 1, TOLERANCIA: 14, POT_RANGO: 15 },   // nivel = media de los TOP_N; se busca nivel + MARGEN
    PRECIO: { OK: 0.5, MAX: 1.5 },                                          // valor/presupuesto ≤ OK → 1; ≥ MAX → 0
    NECESIDAD: {
      PESO_DEFICIT: 0.6, UPGRADE_TOLERANCIA: 4, UPGRADE_RANGO: 12,
      PROFUNDIDAD: { POR: 2, DFC: 4, LD: 2, LI: 2, CAD: 1, CAI: 1, MCD: 2, MC: 3, MCO: 2, MD: 2, MI: 2, ED: 2, EI: 2, SD: 1, DC: 3 }
    },
    PROMESA: { POT_MIN: 45, POT_RANGO: 40 },                                // puntuación de un juvenil: (potencial - POT_MIN) / POT_RANGO
    // Informe mensual del jefe de ojeadores (oportunidades de mercado) en el club del usuario
    JEFE: { CALIDAD_MIN: 50, INFORMES: [3, 8], CONTRATO_MESES: 6, DIA_MES: 1 },
    // Entrenador PRINCIPAL DEL FILIAL: XP semanal extra a los sub-20 del filial y de su club matriz + subida lenta de profesionalidad
    // (nivel = 0.6·desarrolloJovenes + 0.4·pedagogia; disciplina = 0.5·disciplina + 0.5·pedagogia, todo de empleado.ficha)
    ENTRENADOR_FILIAL: {
      DIA_SEMANA: 1, EDAD_MAX: 19,                                          // 1 = lunes (Date.getDay)
      XP_BASE: 5, XP_POR_NIVEL: 0.10, XP_BONUS_EDAD: 0.10,                  // xp = (BASE + POR_NIVEL * nivel) * (1 + BONUS_EDAD * (19 - edad))
      REPARTO: { campo: { tecnico: 0.45, tactico: 0.25, fisico: 0.30 }, portero: { portero: 0.6, fisico: 0.2, tactico: 0.2 } },
      PROFESIONALIDAD: { PROB_BASE: 0.02, PROB_POR_NIVEL: 0.06, CAP: 90 }   // prob. semanal de +1 = BASE + POR_NIVEL * disciplina/100
    },
    // Relación matriz → filial del USUARIO cuando dirige un filial: la IA del club matriz convoca (1 partido) o asciende jugadores.
    FILIAL: {
      DIA_SEMANA: 3,                     // miércoles (Date.getDay)
      PROB_ASCENSO: 0.12, PROB_CONVOCATORIA: 0.35,   // por semana (como mucho 1 de cada)
      MARGEN_ASCENSO: 0,                 // valoración ≥ la del jugador nº PROFUNDIDAD de su posición en la matriz + margen
      MARGEN_CONVOCATORIA: -6,
      EDAD_MAX_ASCENSO: 23,
      MAX_ASCENSOS_TEMPORADA: 2, MAX_CONVOCADOS: 2, MAX_PLANTILLA_MATRIZ: 27,
      CONVOCATORIA_DIAS: 10              // caducidad de seguridad si el motor no consume la convocatoria tras 1 partido
    }
  },

  // Staff del filial (service/staffFilial.js, iaStaff.js y rutas de empleados)
  STAFF_FILIAL: {
    REP_FACTOR: 0.7,                     // reputación efectiva del filial = max(propia, 0.7 · reputación de la matriz) → calidad del staff
    PRIMA_FICHAJE_PCT: 0.25,             // el usuario (matriz) paga de su caja este % del salario anual al contratar para el filial
    INDEMNIZACION_PCT: 0.5,              // al despedir: % del salario de los meses de contrato restantes (máx. 12), pagado por la matriz
    ANIOS_CONTRATO: [1, 3],
    RENOVAR_ANTES_DIAS: 60               // la IA renueva solo al staff del filial que expira en menos de este plazo
  }
};