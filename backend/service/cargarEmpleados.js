'use strict';
const mongoose = require('mongoose');
const Club = require('../models/club');
const Empleado = require('../models/empleado');
const { crearRng } = require('../lib/rngSemillaJugEmp');
const ROLES = require('../config/roles');
const { generarEmpleado, generarAgenteLibre, calcularSalarioEmpleado } = require('../generador/empleado');
const { repEfectivaFilial } = require('./staffFilial');

const fechaInicioPorDefecto = () => new Date(new Date().getFullYear(), 6, 1);

async function generarEmpleadosNuevaPartida(partidaId, listaClubes, nombrePartida, clubUsuarioId, opciones = {}) {
  try {
    const rngBase = crearRng(opciones.seed ?? String(partidaId));
    const fechaPartida = opciones.fechaPartida || fechaInicioPorDefecto();
    const nombresUsados = new Set();
    const libresPorRol = opciones.agentesLibresPorRol ?? 3;

    // La táctica del club la escribe el loader de jugadores: la leemos fresca de BD (la lista en memoria puede estar desfasada).
    // También leemos si es filial y quién es su matriz (la lista en memoria puede no traer esos campos).
    const tacticas = new Map(), frescos = new Map();
    (await Club.find({ _id: { $in: listaClubes.map((c) => c._id) } }).select('tactica esFilial clubMatriz reputacion').lean())
      .forEach((c) => { tacticas.set(c._id.toString(), c.tactica || {}); frescos.set(c._id.toString(), c); });
    const repDe = (c) => { const f = frescos.get(c._id.toString()) || {}; return Number.isFinite(c.reputacion) ? c.reputacion : Number.isFinite(f.reputacion) ? f.reputacion : null; };

    const empleados = [], opsClubes = [];
    for (const club of listaClubes) {
      const rng = rngBase.fork(`emp:${club._id}`);
      const ctx = { rng, fechaPartida, nombresUsados };
      const fresco = frescos.get(club._id.toString()) || {};
      const esFilial = (club.esFilial ?? fresco.esFilial) === true;
      const matrizId = club.clubMatriz || fresco.clubMatriz;
      const matriz = esFilial && matrizId ? (listaClubes.find((c) => c._id.toString() === matrizId.toString()) || frescos.get(matrizId.toString())) : null;
      const repBase = repDe(club);
      // Filial: su staff se genera con la reputación de la matriz atenuada (el filial no es un club "sin nombre")
      const rep = esFilial ? repEfectivaFilial({ reputacion: repBase ?? 0 }, { reputacion: matriz ? (repDe(matriz) ?? 60) : 60 }) : (repBase ?? 60);
      const esUsuario = clubUsuarioId && club._id.toString() === clubUsuarioId.toString();
      const t = (club.tactica && club.tactica.estiloJuego ? club.tactica : tacticas.get(club._id.toString())) || {};
      const ids = [];
      for (const tipo of Object.keys(ROLES)) {
        const n = ROLES[tipo].cantidad(rep, esUsuario, esFilial);   // los roles exclusivos de la matriz devuelven 0 en un filial
        for (let i = 0; i < n; i++) {
          const e = generarEmpleado(ctx, { tipo, club: { pais: club.pais, federacion: club.federacion, reputacion: rep, esFilial }, estiloClub: t.estiloJuego, mentalidadClub: t.mentalidad });
          const _id = new mongoose.Types.ObjectId();
          empleados.push({ ...e, _id, partidaId, clubActual: club._id });
          ids.push(_id);
        }
      }
      opsClubes.push({ updateOne: { filter: { _id: club._id }, update: { $set: { empleados: ids } } } });
    }

    if (libresPorRol > 0) {
      // La bolsa de libres cubre los roles de ROLES (ya sin entrenadorCantera / ojeadorCantera): sirve a matrices y filiales
      const rng = rngBase.fork('emp:libres');
      const ctx = { rng, fechaPartida, nombresUsados };
      for (const tipo of Object.keys(ROLES)) {
        const n = libresPorRol * (tipo === 'ojeador' ? 2 : 1);
        for (let i = 0; i < n; i++) empleados.push({ ...generarAgenteLibre(ctx, tipo), _id: new mongoose.Types.ObjectId(), partidaId, clubActual: null });
      }
    }

    for (let i = 0; i < empleados.length; i += 500) await Empleado.insertMany(empleados.slice(i, i + 500));
    if (opsClubes.length) await Club.bulkWrite(opsClubes);
    console.log(`Se han añadido ${empleados.length} empleados para partida ${nombrePartida}.`);
    return true;
  } catch (err) { console.error('Error en carga masiva de empleados:', err); throw err; }
}

module.exports = { generarEmpleadosNuevaPartida, calcularSalarioEmpleado };
