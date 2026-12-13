'use strict';
// Todos los números de diseño están aquí: ajusta sin tocar la lógica.
module.exports = {
  // Jugadores que puede atender bien UN profesional
  ratioIdeal: { preparadorFisico: 25, preparadorTecnico: 25, preparadorTactico: 30, preparadorPorteros: 4, fisio: 14 },
  cargaMinima: 0.6,               // la sobrecarga nunca quita más del 40 % del bonus

  xp: {
    porSesion: 18,
    porPunto: 100,
    sinStaff: 0.85,               // multiplicador sin preparador
    bonusMax: 0.5,                // preparador de 100 sin sobrecarga => 1.35
    intensidad: { baja: 0.7, media: 1, alta: 1.3 }
  },

  energia: {
    recuperacionDiaria: 12,
    costePartido: 32,             // por 90 minutos
    bonusFisio: 0.45,             // +45 % de recuperación con fisio de 100
    bonusNutricion: 0.1
  },

  lesiones: {
    probEntreno: 0.002,           // por jugador y día
    probPartido: 0.02,            // por jugador y 90 minutos
    intensidad: { baja: 0.7, media: 1, alta: 1.45 },
    reduccionFisio: 0.25,
    reduccionPreparador: 0.25,
    reduccionMedico: 0.1,
    reduccionBajaMedico: 0.3,     // médico de 100 => -30 % de días
    errorDiagnostico: 0.4,        // error máximo del parte sin médico
    tipos: [                      // [nombre, minDias, maxDias, peso]
      ['Sobrecarga muscular', 4, 10, 45],
      ['Esguince', 10, 30, 30],
      ['Rotura fibrilar', 18, 40, 20],
      ['Lesión de ligamentos', 90, 210, 5]
    ]
  },

  moral: {
    victoria: 4, empate: -1, derrota: -7,
    amortiguacionPsicologo: 0.5,
    suelo: 70,                    // por debajo, la moral se recupera sola
    recuperacionSemanal: 2,
    bonusRecuperacionPsicologo: 4,
    roce: { umbralTemperamento: 90, probSemanal: 0.08, caida: 4, afectados: 3 }
  },

  adaptacion: {
    diasVentana: 60,              // un fichaje más antiguo se considera ya adaptado
    inicialSinIdioma: 35,
    porDia: 0.35,
    bonusPsicologo: 0.35,
    bonusStaffIdioma: 0.2,
    bonusCompanerosIdioma: 0.15
  },

  tactica: { gananciaSemanal: 5, olvidoSemanal: 1, bonusPreparador: 0.6, bonusSegundo: 0.3 }
};
