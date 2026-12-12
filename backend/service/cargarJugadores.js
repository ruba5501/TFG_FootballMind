'use strict';
const mongoose = require('mongoose');
const Club = require('../models/club');
const Jugador = require('../models/jugador');
const { crearRng } = require('../lib/rngSemillaJugEmp');
const { ESTILOS, MENTALIDADES, PESOS_FORMACIONES, FILTROS_ESTILOS } = require('../config/tacticas');
const { generarPlantillaClub } = require('../generador/plantilla');
const { generarJugadorAgenteLibre } = require('../generador/jugador');
const { ordenarPlantilla, asignarDorsal, elegirEspecialistas } = require('../service/alineacion');

const fechaInicioPorDefecto = () => new Date(new Date().getFullYear(), 6, 1); // 1 de julio del año en curso

async function generarJugadoresNuevaPartida(partidaId, listaClubes, nombrePartida, clubUsuarioId, opciones = {}) {
  try {
    const { FORMACIONES } = require('./cargarFormaciones');
    const rngBase = crearRng(opciones.seed ?? String(partidaId));
    const fechaPartida = opciones.fechaPartida || fechaInicioPorDefecto();
    const nombresUsados = new Set();
    const porId = new Map(listaClubes.map((c) => [c._id.toString(), c]));

    let lote = [], opsClubes = [], total = 0;
    const escalas = [];
    for (const club of listaClubes) {
      const rng = rngBase.fork(`jug:${club._id}`);
      const ctx = { rng, fechaPartida, nombresUsados };
      const rep = Number.isFinite(club.reputacion) ? club.reputacion : 60;
      const matriz = club.esFilial && club.clubMatriz ? porId.get(club.clubMatriz.toString()) : null;
      const repMatriz = Number.isFinite(matriz && matriz.reputacion) ? matriz.reputacion : rep;
      const esUsuario = clubUsuarioId && club._id.toString() === clubUsuarioId.toString();

      let estiloJuego = 'ESTÁNDAR', mentalidad = 'EQUILIBRADA';
      if (!esUsuario) { estiloJuego = rng.pick(ESTILOS); mentalidad = rng.pick(MENTALIDADES); }
      const pesos = {};
      FILTROS_ESTILOS[estiloJuego].forEach((f) => { if (PESOS_FORMACIONES[f] && FORMACIONES[f]) pesos[f] = PESOS_FORMACIONES[f]; });
      const nombreFormacion = Object.keys(pesos).length ? rng.weighted(pesos) : '4-4-2';
      const formacion = FORMACIONES[nombreFormacion] || FORMACIONES['4-4-2'];

      const generados = generarPlantillaClub(ctx, {
        club: { pais: club.pais, federacion: club.federacion, reputacion: rep, infraestructuras: club.infraestructuras, filosofiaFichajes: club.filosofiaFichajes, presupuestoSalarios: club.presupuestoSalarios, esCanteraVirtual: !!club.esCanteraVirtual },
        posicionesFormacion: formacion.posiciones, repMatriz, esFilial: !!club.esFilial
      });
      if (generados.escalaSalarial) escalas.push(generados.escalaSalarial);
      const comps = club.competiciones || [];
      const jugadores = generados.map((j) => ({
        ...j,
        _id: new mongoose.Types.ObjectId(),
        partidaId,
        clubActual: club._id,
        estadoClub: club.esFilial ? 'cantera' : 'primerEquipo',
        statsTemporada: comps.map((competicionId) => ({ competicionId, pj: 0, titular: 0, minutos: 0, goles: 0, asistencias: 0, porteriasACero: 0, amarillas: 0, rojas: 0, notaMedia: 0 }))
      }));

      const { titulares, suplentes, reservas } = ordenarPlantilla(jugadores, formacion.posiciones);
      const ordenados = [...titulares, ...suplentes, ...reservas];

      // Dorsales según la jerarquía REAL (ya ordenada)
      const ocupados = new Set();
      ordenados.forEach((j, i) => { j.dorsal = asignarDorsal(rng, j.posicionPrincipal, i < 11 ? 'titular' : 'suplente', ocupados); ocupados.add(j.dorsal); });

      // Mercado inicial coherente: descontentos/sobrantes veteranos en el mercado; promesas cedibles
      for (const j of reservas) {
        if (!club.esFilial && (j.estado.satisfaccion < 60 || j.edad >= 30) && rng.chance(0.35)) j.mercado.transferible = true;
        if (j.rolEquipo === 'promesa' && j.edad <= 22 && rng.chance(0.3)) j.mercado.cedible = true;
      }

      const tactica = {
        formacion: nombreFormacion, estiloJuego, mentalidad,
        titulares: titulares.map((j) => j._id), suplentes: suplentes.map((j) => j._id), reservas: reservas.map((j) => j._id),
        ...elegirEspecialistas(titulares)
      };
      opsClubes.push({ updateOne: { filter: { _id: club._id }, update: { $set: { plantilla: ordenados.map((j) => j._id), tactica } } } });

      lote.push(...ordenados); total += ordenados.length;
      if (lote.length > 600) { await Jugador.insertMany(lote); lote = []; }
    }

    // Bolsa inicial de jugadores agentes libres
    const cantidadAgentesLibres = Number.isFinite(opciones.agentesLibres) ? opciones.agentesLibres : 35;
    if (cantidadAgentesLibres > 0) {
      const rngLibres = rngBase.fork('jug:libres');
      const ctxLibres = { rng: rngLibres, fechaPartida, nombresUsados };
      for (let i = 0; i < cantidadAgentesLibres; i++) {
        const libre = generarJugadorAgenteLibre(ctxLibres);
        lote.push({
          ...libre,
          _id: new mongoose.Types.ObjectId(),
          partidaId,
          clubActual: null,
          estadoClub: 'libre',
          statsTemporada: []
        });
        total++;
        if (lote.length > 600) { await Jugador.insertMany(lote); lote = []; }
      }
    }

    if (lote.length) await Jugador.insertMany(lote);
    if (opsClubes.length) await Club.bulkWrite(opsClubes);
    console.log(`Se han añadido ${total} jugadores para partida ${nombrePartida}.`);
    if (escalas.length) { const o = escalas.sort((a, b) => a - b); console.log(`Reescalado salarial por presupuestoSalarios: mediana x${o[Math.floor(o.length / 2)].toFixed(2)} (min x${o[0].toFixed(2)}, max x${o[o.length - 1].toFixed(2)}) en ${o.length} clubes. Si la mediana se aleja mucho de 1, ajusta ECONOMIA.SALARIO_W0 en config/balance.js.`); }
    return true;
  } catch (err) { console.error('Error en carga masiva de jugadores:', err); throw err; }
}

module.exports = { generarJugadoresNuevaPartida };