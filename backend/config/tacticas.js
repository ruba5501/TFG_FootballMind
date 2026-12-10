'use strict';
// Constantes tácticas extraídas de tu cargarJugadores.js original.
const ESTILOS = ['TIKI-TAKA', 'CONTRAATAQUE', 'AUTOBÚS', 'BALÓN LARGO', 'PRESIÓN ALTA', 'JUEGO POR BANDAS', 'PONER CENTROS', 'ESTÁNDAR'];
const MENTALIDADES = ['MUY_DEFENSIVA', 'DEFENSIVA', 'EQUILIBRADA', 'OFENSIVA', 'ULTRA_OFENSIVA'];
const PESOS_FORMACIONES = {
  '4-4-2': 13, '4-3-3': 13, '4-3-3 (defensivo)': 10, '4-3-3 (falso 9)': 10, '4-2-3-1': 13, '4-2-3-1 (defensivo)': 10,
  '4-1-2-1-2': 7, '5-3-2': 7, '5-2-1-2': 7, '3-5-2': 5, '3-2-2-3': 5
};
const FILTROS_ESTILOS = {
  'TIKI-TAKA': ['4-3-3', '4-3-3 (falso 9)', '4-2-3-1', '3-2-2-3'],
  'CONTRAATAQUE': ['4-4-2', '4-2-3-1 (defensivo)', '5-3-2', '5-2-1-2'],
  'AUTOBÚS': ['5-3-2', '5-2-1-2', '4-3-3 (defensivo)', '4-4-2'],
  'BALÓN LARGO': ['4-4-2', '5-3-2', '3-5-2'],
  'PRESIÓN ALTA': ['4-3-3', '4-2-3-1', '3-5-2'],
  'JUEGO POR BANDAS': ['4-3-3', '4-4-2', '4-2-3-1', '3-2-2-3'],
  'PONER CENTROS': ['4-4-2', '4-3-3', '3-5-2'],
  'ESTÁNDAR': Object.keys(PESOS_FORMACIONES)
};
const MAPA_FLEXIBLE = {
  EI: ['EI', 'MI', 'SD'], ED: ['ED', 'MD', 'SD'], MI: ['MI', 'EI', 'MC'], MD: ['MD', 'ED', 'MC'],
  MCO: ['MCO', 'SD', 'MC'], SD: ['SD', 'DC', 'MCO'], MCD: ['MCD', 'MC'], MC: ['MC', 'MCD', 'MCO']
};
// Compatibilidad entre mentalidad y estilo para las "filosofías" de los entrenadores
const FILOSOFIA_POR_ESTILO = {
  'TIKI-TAKA':        { posesion: 90, presion: 65, juegoDirecto: 15, rotaciones: 50, confianzaJovenes: 60 },
  'CONTRAATAQUE':     { posesion: 35, presion: 40, juegoDirecto: 70, rotaciones: 40, confianzaJovenes: 45 },
  'AUTOBÚS':          { posesion: 25, presion: 20, juegoDirecto: 60, rotaciones: 30, confianzaJovenes: 30 },
  'BALÓN LARGO':      { posesion: 30, presion: 45, juegoDirecto: 90, rotaciones: 35, confianzaJovenes: 35 },
  'PRESIÓN ALTA':     { posesion: 60, presion: 92, juegoDirecto: 50, rotaciones: 60, confianzaJovenes: 55 },
  'JUEGO POR BANDAS': { posesion: 55, presion: 55, juegoDirecto: 55, rotaciones: 45, confianzaJovenes: 50 },
  'PONER CENTROS':    { posesion: 40, presion: 45, juegoDirecto: 75, rotaciones: 40, confianzaJovenes: 40 },
  'ESTÁNDAR':         { posesion: 50, presion: 50, juegoDirecto: 50, rotaciones: 50, confianzaJovenes: 50 }
};
const DORSALES_POR_JERARQUIA = {
  POR: { titular: [1], suplente: [13, 25] }, DFC: { titular: [2, 3, 4, 5], suplente: [6, 17, 18] },
  LATERAL: { titular: [2, 3, 12, 15], suplente: [17, 18] }, MCD: { titular: [6, 5, 14], suplente: [16, 19] },
  MC: { titular: [8, 10, 6], suplente: [14, 16, 21] }, MCO: { titular: [10, 21], suplente: [19, 22, 23, 16] },
  BANDA: { titular: [7, 11, 10], suplente: [19, 21, 22] }, DELANTERO: { titular: [9, 10], suplente: [20, 22, 23] }
};
const GRUPO_DORSAL = { POR: 'POR', DFC: 'DFC', LD: 'LATERAL', LI: 'LATERAL', CAD: 'LATERAL', CAI: 'LATERAL', MCD: 'MCD', MC: 'MC', MCO: 'MCO',
  MD: 'BANDA', MI: 'BANDA', ED: 'BANDA', EI: 'BANDA', DC: 'DELANTERO', SD: 'DELANTERO' };
module.exports = { ESTILOS, MENTALIDADES, PESOS_FORMACIONES, FILTROS_ESTILOS, MAPA_FLEXIBLE, FILOSOFIA_POR_ESTILO, DORSALES_POR_JERARQUIA, GRUPO_DORSAL };
