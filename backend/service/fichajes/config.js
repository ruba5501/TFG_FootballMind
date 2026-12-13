// Todas las "perillas" de balance del mercado. Importes en la misma unidad que tu base de datos;
// los salarios se interpretan como ANUALES.
module.exports = {
    VENTANAS: {
        verano:   { inicio: [6, 1], fin: [7, 31], actividad: 0.12, probCesion: 0.22, gastoMax: 1.0, inflacion: 1.00 },
        invierno: { inicio: [0, 1], fin: [0, 31], actividad: 0.05, probCesion: 0.55, gastoMax: 0.4, inflacion: 1.15 }
    },
    DIAS_CIERRE: 4,                     // "deadline day": se duplica la actividad
    VALOR: { base: 150000, pendiente: 0.19, mediaRef: 55, minimo: 25000, suavizado: 0.4 },
    SUELDO: { base: 40000, pendiente: 0.16, minimo: 20000 },
    CURVA_EDAD: [[16, 1.05], [20, 1.15], [23, 1.15], [26, 1.0], [28, 0.88], [30, 0.65], [32, 0.42], [34, 0.24], [38, 0.1]],
    CURVA_CONTRATO: [[0, 0.1], [6, 0.35], [12, 0.65], [18, 0.85], [24, 1.0], [36, 1.1], [60, 1.15]], // meses
    // línea: [posiciones, mínimo, ideal, titulares]
    LINEAS: {
        POR: [['POR'], 2, 3, 1], LATD: [['LD', 'CAD'], 2, 2, 1], LATI: [['LI', 'CAI'], 2, 2, 1],
        DFC: [['DFC'], 4, 5, 2], MCD: [['MCD'], 1, 2, 1], MC: [['MC', 'MCO'], 3, 4, 2],
        EXTD: [['ED', 'MD'], 2, 2, 1], EXTI: [['EI', 'MI'], 2, 2, 1], DEL: [['DC', 'SD'], 2, 3, 1]
    },
    PLANTILLA: { minima: 18, maxima: 28 },
    FACTOR_ESTATUS: { clave: 1.55, importante: 1.25, suplente: 1.0, reserva: 0.8, promesa: 1.3 },
    RANGO_ROL: { reserva: 0, promesa: 1, suplente: 2, importante: 3, clave: 4 }, // Estrella=clave, Titular=importante, Rotación=suplente
    DESCUENTO_PLAZOS: [1, 0.96, 0.92, 0.88],
    UMBRAL_JUGADOR: 52,
    RONDAS_MAX: 5,
    DIAS_CADUCIDAD_OFERTA: 12,
    ENFRIAMIENTO_MESES: 8,              // un recién fichado no vuelve a moverse
    MAX_OFERTAS_USUARIO_DIA: 2
};
