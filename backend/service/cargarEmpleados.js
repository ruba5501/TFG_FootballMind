'use strict';
const mongoose = require('mongoose');
const Club = require('../models/club');
const Empleado = require('../models/empleado');
const { crearRng } = require('../lib/rngSemillaJugEmp');
const ROLES = require('../config/roles');
const { generarEmpleado, generarAgenteLibre, calcularSalarioEmpleado } = require('../generador/empleado');

const fechaInicioPorDefecto = () => new Date(new Date().getFullYear(), 6, 1);

/**
 * Misma firma que tu función original. `opciones` (todo opcional):
 *   seed, fechaPartida: igual que en jugadores.
 *   agentesLibresPorRol: nº de empleados SIN club por rol para el mercado de staff (por defecto 3; los ojeadores x2). 0 = ninguno.
 */
async function generarEmpleadosNuevaPartida(partidaId, listaClubes, nombrePartida, clubUsuarioId, opciones = {}) {
  try {
    const rngBase = crearRng(opciones.seed ?? String(partidaId));
    const fechaPartida = opciones.fechaPartida || fechaInicioPorDefecto();
    const nombresUsados = new Set();
    const libresPorRol = opciones.agentesLibresPorRol ?? 3;

    // La táctica del club la escribe el loader de jugadores: la leemos fresca de BD (la lista en memoria puede estar desfasada)
    const tacticas = new Map();
    (await Club.find({ _id: { $in: listaClubes.map((c) => c._id) } }).select('tactica').lean()).forEach((c) => tacticas.set(c._id.toString(), c.tactica || {}));

    const empleados = [], opsClubes = [];
    for (const club of listaClubes) {
      const rng = rngBase.fork(`emp:${club._id}`);
      const ctx = { rng, fechaPartida, nombresUsados };
      const rep = Number.isFinite(club.reputacion) ? club.reputacion : 60;
      const esUsuario = clubUsuarioId && club._id.toString() === clubUsuarioId.toString();
      const t = (club.tactica && club.tactica.estiloJuego ? club.tactica : tacticas.get(club._id.toString())) || {};
      const ids = [];
      for (const tipo of Object.keys(ROLES)) {
        const n = ROLES[tipo].cantidad(rep, esUsuario);
        for (let i = 0; i < n; i++) {
          const e = generarEmpleado(ctx, { tipo, club: { pais: club.pais, federacion: club.federacion, reputacion: rep }, estiloClub: t.estiloJuego, mentalidadClub: t.mentalidad });
          const _id = new mongoose.Types.ObjectId();
          empleados.push({ ...e, _id, partidaId, clubActual: club._id });
          ids.push(_id);
        }
      }
      opsClubes.push({ updateOne: { filter: { _id: club._id }, update: { $set: { empleados: ids } } } });
    }

    if (libresPorRol > 0) {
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
