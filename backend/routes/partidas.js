const express = require('express');
const partidaRouter = express.Router();
const mongoose = require('mongoose');
const fs = require('fs');
const path = require('path');

const partidaDAO = require('../daos/partidasDAO');
const empleadoDAO = require('../daos/empleadosDAO');
const clubesDAO = require('../daos/clubesDAO');

const Competicion = require('../models/competicion');
const Club = require('../models/club');
const Partida = require('../models/partida');
const Partido = require('../models/partido'); 

const { simularPartidosPendientes } = require('./juego');

const IAFichajesCPU = require('../service/IAFichajesCPU');
const cargarEstadios = require('../service/cargarEstadios'); 
const cargarCompeticiones = require('../service/cargarCompeticiones');
const cargarClubes = require('../service/cargarClubes');
const cargarJugadores = require('../service/cargarJugadores');
const { generarEmpleadosNuevaPartida } = require('../service/cargarEmpleados');
const { calcularSalarioEmpleado } = require('../generador/empleado');
const { generarCalendarioTemporada } = require('../service/calendario/persistence/mongoAdapter');
const { MongoStore } = require('../service/calendario/persistence/mongoStore');
const { avanzarCompeticiones } = require('../service/calendario/orchestrator/motorDinamico');
const { anioTemporada } = require('../service/calendario/orchestrator/seasonGenerator');

const ligasJson = require('../../base_datos/ligas.json');

function obtenerLigasYClubesCompletos() {
  const clubesBase = JSON.parse(fs.readFileSync(path.join(__dirname, '../../dist/clubes.json'), 'utf8'));
  const clubesExtras = JSON.parse(fs.readFileSync(path.join(__dirname, '../../dist/clubes_extras.json'), 'utf8'));
  const todosClubes = [...clubesBase, ...clubesExtras];

  const comps = JSON.parse(fs.readFileSync(path.join(__dirname, '../../base_datos/competiciones.json'), 'utf8'))
    .filter(c => c.tipo === 'liga');

  const ligasPath = path.join(__dirname, '../../base_datos/ligas.json');
  const conteoPorLiga = new Map();
  for (const c of todosClubes) {
    if (c.ligaId && !c.esFilial) {
      conteoPorLiga.set(c.ligaId, (conteoPorLiga.get(c.ligaId) || 0) + 1);
    }
  }

  let ligasCompletasIds = null;
  if (fs.existsSync(ligasPath)) {
    const rawLigas = JSON.parse(fs.readFileSync(ligasPath, 'utf8'));
    const listaLigas = Array.isArray(rawLigas) ? rawLigas : (rawLigas.ligas || []);
    ligasCompletasIds = new Set(
      listaLigas
        .filter(l => l.estado === 'completa' && l.jugable !== false && (!l.equipos || (conteoPorLiga.get(l.id) || 0) >= l.equipos))
        .map(l => l.id)
    );
  }

  const ligas = ligasCompletasIds
    ? comps.filter(c => {
        const ligaMeta = (Array.isArray(JSON.parse(fs.readFileSync(ligasPath, 'utf8')))
          ? JSON.parse(fs.readFileSync(ligasPath, 'utf8'))
          : (JSON.parse(fs.readFileSync(ligasPath, 'utf8')).ligas || [])).find(l => l.nombre === c.nombre);
        return ligaMeta ? ligasCompletasIds.has(ligaMeta.id) : false;
      })
    : comps;

  const nombrePorLigaId = new Map();
  if (fs.existsSync(ligasPath)) {
    const rawLigas = JSON.parse(fs.readFileSync(ligasPath, 'utf8'));
    const listaLigas = Array.isArray(rawLigas) ? rawLigas : (rawLigas.ligas || []);
    for (const l of listaLigas) nombrePorLigaId.set(l.id, l.nombre);
  }

  const clubes = todosClubes
    .filter(c => c.ligaId && (!ligasCompletasIds || ligasCompletasIds.has(c.ligaId)))
    .map(c => {
      const nombreLiga = nombrePorLigaId.get(c.ligaId);
      const competiciones = Array.isArray(c.competiciones) ? [...c.competiciones] : [];
      if (nombreLiga && competiciones[0] !== nombreLiga) {
        competiciones.unshift(nombreLiga);
      }
      return { ...c, competiciones };
    });

  return { ligas, clubes };
}

const { requireLogin } = require('../middleware/autenticacion');

const atributosDefault = {
  nivelFisico: 0,
  nivelTecnico: 0,
  nivelTactico: 0,
  nivelPortero: 0,
  nivelCantera: 0,
  motivacion: 0,
  desarrolloJovenes: 0,
  reputacion: 0,
  experiencia: 0
};

// Selección de partidas existentes
partidaRouter.get('/opcionPartida', requireLogin, async(req, res) => {
  const totalPartidas = await Partida.countDocuments({ usuarioId: req.session.user._id });
  res.render('opcionPartida', { totalPartidas });
});

// Redirección correcta al primer paso
partidaRouter.get('/crearPartida', requireLogin, (req, res) => {
  res.redirect('/crearPartida/step1?reset=true');
});

// Paso 1
partidaRouter.get('/crearPartida/step1', requireLogin, (req, res) => {
  if (req.query.reset === 'true') {
      req.session.crearPartida = {}; 
  }
  const datos = req.session.crearPartida || {};
  res.render('crearPartidaStep1', { datos, error: null });
});

partidaRouter.post('/crearPartida/step1', requireLogin, (req, res) => {
  const { nombrePartida, nombreEntrenador, apellidoEntrenador, edad, nacionalidad } = req.body;

  if (!nombrePartida || !nombreEntrenador || !apellidoEntrenador) {
    return res.render('crearPartidaStep1', {
      datos: req.body,
      error: "Debes rellenar todos los campos obligatorios."
    });
  }

  req.session.crearPartida = {
    nombrePartida,
    nombreEntrenador,
    apellidoEntrenador,
    edad,
    nacionalidad
  };

  req.session.save((err) => {
    if (err) return res.status(500).send("Error en sesión");
    res.redirect('/crearPartida/step2');
  });
});

// Paso 2
partidaRouter.get('/crearPartida/step2', requireLogin, async (req, res) => {
  if (!req.session.crearPartida) return res.redirect('/crearPartida/step1');
  try {
      const pathClubes = path.join(__dirname, '../../dist/clubes.json');
      const pathCompeticiones = path.join(__dirname, '../../base_datos/competiciones.json');
      const ligas = JSON.parse(fs.readFileSync(pathCompeticiones, 'utf8')).filter(c => c.tipo === 'liga');
      const clubes = JSON.parse(fs.readFileSync(pathClubes, 'utf8'));

      res.render('crearPartidaStep2', {
          datos: req.session.crearPartida,
          ligas,
          clubes,
          error: null
      });
    } catch (err) {
        console.error("Error al leer archivos base:", err);
        res.status(500).send("Error al cargar los datos de selección.");
    }
});

partidaRouter.post('/crearPartida/step2', requireLogin, async (req, res) => {
  const { ligaSelect, club } = req.body;

  if (!ligaSelect || !club) {
    const { ligas, clubes } = obtenerLigasYClubesCompletos();
    return res.render('crearPartidaStep2', {
      datos: req.session.crearPartida,
      ligas,
      clubes,
      error: "Debes seleccionar una liga y un club"
    });
  }

  req.session.crearPartida.liga = ligaSelect;
  req.session.crearPartida.clubSeleccionado = club;

  req.session.save((err) => {
    if (err) return res.status(500).send("Error en sesión");
    res.redirect('/crearPartida/step3');
  });
});

// Paso 3
partidaRouter.get('/crearPartida/step3', requireLogin, (req, res) => {
  if (!req.session.crearPartida?.clubSeleccionado)
    return res.redirect('/crearPartida/step1');

  res.render('crearPartidaStep3', {
    datos: req.session.crearPartida,
    error: null,
    atributosDefault
  });
});

partidaRouter.post('/crearPartida/step3', requireLogin, (req, res) => {
  req.session.crearPartida.atributos = req.body;
  req.session.save(() => {
    res.redirect('/crearPartida/final');
  });
});

// Paso Final
partidaRouter.get('/crearPartida/final', requireLogin, async (req, res) => {
  const datos = req.session.crearPartida;

  if (!datos) return res.redirect('/crearPartida/step1');

  try {
    const atributosCompletos = {
      nivelFisico: Number(datos.atributos.nivelFisico),
      nivelTecnico: Number(datos.atributos.nivelTecnico),
      nivelTactico: Number(datos.atributos.nivelTactico),
      nivelPortero: Number(datos.atributos.nivelPortero),
      nivelPsicologico: 40,
      nivelMedico: 10,
      nivelRecuperacion: 10,
      nivelPrevencionLesiones: 10,
      nivelDeteccion: 20,
      nivelCantera: Number(datos.atributos.nivelCantera),
      motivacion: Number(datos.atributos.motivacion),
      desarrolloJovenes: Number(datos.atributos.desarrolloJovenes),
      reputacion: Number(datos.atributos.reputacion),
      experiencia: Number(datos.atributos.experiencia),
      estiloJuego: 'ESTÁNDAR',
      mentalidad: 'EQUILIBRADA'
    };
    const partidaId = new mongoose.Types.ObjectId();
    const entrenadorId = new mongoose.Types.ObjectId();

    const estadios = await cargarEstadios(partidaId, datos.nombrePartida); 
    const competiciones = await cargarCompeticiones(partidaId, datos.nombrePartida);
    const clubes = await cargarClubes(partidaId, estadios, competiciones, datos.nombrePartida);

    const clubJugador = clubes.find(c => c.nombre === datos.clubSeleccionado);
    const salarioUsuario = calcularSalarioEmpleado(
        { tipo: 'entrenadorPrincipal', atributos: atributosCompletos }, 
        clubJugador.reputacion
    );

    const nuevaPartida = await partidaDAO.crearPartida(
      req.session.user._id,
      datos.nombrePartida,
      clubJugador._id,
      entrenadorId,
      partidaId
    );
    
    const fechaFinContrato = new Date(2026, 5, 30, 23, 59, 59);

    const entrenador = await empleadoDAO.crearEmpleado({
      _id: entrenadorId,
      partidaId: partidaId,
      nombre: `${datos.nombreEntrenador} ${datos.apellidoEntrenador}`,
      edad: datos.edad,
      nacionalidad: datos.nacionalidad,
      bandera: `${datos.nacionalidad}.png`,
      tipo: 'entrenadorPrincipal',
      clubActual: clubJugador._id,
      atributos: atributosCompletos,
      salario: salarioUsuario, 
      estado: 'libre',
      finContrato: fechaFinContrato,
    });

    await cargarJugadores.generarJugadoresNuevaPartida(partidaId, clubes, datos.nombrePartida, clubJugador._id);
    await generarEmpleadosNuevaPartida(partidaId, clubes, datos.nombrePartida, clubJugador._id);
    req.setTimeout(0)
    await generarCalendarioTemporada(partidaId, {
      models: { Partida, Competicion, Club, Partido },
      ligasJson
    });

    req.session.partidaId = partidaId.toString();
    req.session.clubId = clubJugador._id.toString();
    req.session.crearPartida = null;

    res.render('crearPartidaFinal', { 
      datos: {
        id: partidaId,
        nombrePartida: datos.nombrePartida,
        nombreEntrenador: entrenador.nombre,
        clubNombre: clubJugador ? clubJugador.nombre : 'Desconocido'
      }
    });
  } catch (err) {
    console.error(err);
    if (err.informe?.errores) {
        console.error('Detalle errores temporada:', JSON.stringify(err.informe.errores, null, 2));
    }
    res.status(500).send('Error al crear la partida');
  }
});

partidaRouter.get('/listarPartidas', requireLogin, async (req, res) => {
    try {
        const partidas = await partidaDAO.listarPartidasPorUsuario(req.session.user._id);
        
        res.render('listarPartidas', { partidas });
    } catch (error) {
        console.error("Error al cargar partidas:", error);
        res.status(500).send("Error al cargar tus partidas.");
    }
});

partidaRouter.post('/eliminarPartida/:id', requireLogin, async (req, res) => {
    try {
        const id = req.params.id;
        const partida = await partidaDAO.obtenerPartidaPorId(id);
        
        if (!partida || partida.usuarioId.toString() !== req.session.user._id.toString()) {
            return res.status(403).send("No tienes permiso para borrar esta partida.");
        }

        await partidaDAO.eliminarPartida(id);
        
        res.redirect('/listarPartidas');
    } catch (error) {
        console.error("Error al borrar la partida:", error);
        res.status(500).send("Error interno al intentar eliminar.");
    }
});

partidaRouter.get('/inicioJuego/:id', requireLogin, async (req, res) => {
    try {
        const partidaId = req.params.id;
        const usuarioId = req.session.user._id; 

        // Verificamos que la partida exista Y pertenezca al usuario por seguridad
        const partida = await Partida.findOne({ _id: partidaId, usuarioId: usuarioId });
        if (!partida) return res.redirect('/listarPartidas');

        req.session.partidaId = partidaId;
        req.session.clubId = partida.clubSeleccionado.toString();
        req.session.partidoEnVivo = null; 

        res.redirect('/inicioJuego');

    } catch (error) {
        console.error("Error al cargar la partida:", error);
        res.status(500).send("Error al cargar la partida");
    }
});
partidaRouter.get('/inicioJuego', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        const clubUsuarioId = req.session.clubId;

        // Si intenta entrar aquí directamente sin haber cargado una partida antes
        if (!partidaId || !clubUsuarioId) {
            return res.redirect('/listarPartidas');
        }

        // Buscamos los datos usando los IDs limpios de la sesión
        const partida = await Partida.findById(partidaId).populate('clubSeleccionado');
        if (!partida) return res.redirect('/listarPartidas');

        const clubUsuario = partida.clubSeleccionado;

        // Buscamos los partidos (Toda tu lógica se queda idéntica)
        const partidos = await Partido.find({
            partidaId: partidaId,
            $or: [{ equipoLocal: clubUsuario._id }, { equipoVisitante: clubUsuario._id }]
        }).populate('equipoLocal equipoVisitante competicionId').sort({ fecha: 1 });

        const competicionIds = [...new Set(partidos.map(p => p.competicionId._id.toString()))];
        
        const misCompeticiones = await Competicion.find({
            _id: { $in: competicionIds }
        });

        const ordenPrioridad = { 'liga': 1, 'copa': 2, 'internacional_europa': 3 };
        misCompeticiones.sort((a, b) => (ordenPrioridad[a.tipo] || 99) - (ordenPrioridad[b.tipo] || 99));

        const proximosPartidos = partidos.filter(p => p.jugado === false);
        const proximoPartido = proximosPartidos.length > 0 ? proximosPartidos[0] : null;

        let rivalId = null;
        if (proximoPartido) {
            const esLocal = proximoPartido.equipoLocal._id.toString() === clubUsuario._id.toString();
            rivalId = esLocal ? proximoPartido.equipoVisitante._id : proximoPartido.equipoLocal._id;
        }

        // Renderizamos la misma plantilla de siempre
        res.render('inicioJuego', { 
            user: req.session.user, 
            partida,
            clubUsuario,
            partidos,
            proximoPartido,
            rivalId,
            misCompeticiones
        });

    } catch (error) {
        console.error("Error al mostrar inicio de juego:", error);
        res.status(500).send("Error al cargar el inicio del juego");
    }
});

partidaRouter.get('/partida', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        const partida = await partidaDAO.obtenerPartidaPorId(partidaId);
        res.render('menuSalidaPartida', { partida });
    } catch (error) {
        res.redirect('/opcionPartida');
    }
});
// RUTA: SOLO GUARDAR
partidaRouter.get('/guardar', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        await partidaDAO.actualizarPartida(partidaId, {}); 
        const partida = await partidaDAO.obtenerPartidaPorId(req.params.id);
        res.render('menuSalidaPartida', { partida, mensaje: "¡Partida guardada con éxito!" });
    } catch (error) {
        res.redirect('/inicioJuego');
    }
});
// RUTA: GUARDAR Y SALIR
partidaRouter.get('/guardar-y-salir', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        await partidaDAO.actualizarPartida(partidaId, {});
        res.redirect('/opcionPartida');
    } catch (error) {
        res.redirect('/opcionPartida');
    }
});

async function avanzarMotor(partidaId, fecha) {
    const store = new MongoStore({
        partidaId,
        models: { Competicion, Club, Partido }
    });
    const anio = anioTemporada(fecha);
    return avanzarCompeticiones({ store, fecha, anio });
}

partidaRouter.get('/avanzar-fecha', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        const partida = await partidaDAO.obtenerPartidaPorId(partidaId);
        
        if (!partida) return res.redirect('/listarPartidas');

        // Simular los partidos que haya antes de ese dia si los hay
        await simularPartidosPendientes(partidaId, partida.fechaActual, partida.clubSeleccionado._id);

        // Comprobar si los partidos de HOY cerraron alguna ronda
        await avanzarMotor(partidaId, partida.fechaActual);

        // Sumar 1 día a la fecha actual de la partida
        const nuevaFecha = new Date(partida.fechaActual);
        nuevaFecha.setDate(nuevaFecha.getDate() + 1);
        partida.fechaActual = nuevaFecha;

        // Guardamos el cambio en la base de datos (asegúrate de que tu modelo tenga save o haz un update)
        await Partida.findByIdAndUpdate(partidaId, { fechaActual: nuevaFecha });

        //fichajes y renovaciones por parte de CPU
        await IAFichajesCPU.procesarAccionesCPU(partidaId, nuevaFecha, partida.clubSeleccionado);
        // Recargamos el menú de inicio
        res.redirect('/inicioJuego/' + partidaId);

    } catch (error) {
        console.error("Error al avanzar fecha:", error);
        res.status(500).send("Error interno al intentar avanzar el tiempo.");
    }
});

function calcularDiferenciaDias(fechaInicio, fechaFin) {
    const diffTime = Math.abs(fechaFin - fechaInicio);
    return Math.ceil(diffTime / (1000 * 60 * 60 * 24));
}

partidaRouter.get('/avanzar-hasta-partido', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        const partida = await partidaDAO.obtenerPartidaPorId(partidaId);
        if (!partida) return res.redirect('/listarPartidas');

        const clubUsuarioId = partida.clubSeleccionado._id;
        
        // Buscamos el próximo partido (sea cual sea la competición)
        const proximoPartido = await Partido.findOne({
            partidaId: partidaId,
            $or: [{ equipoLocal: clubUsuarioId }, { equipoVisitante: clubUsuarioId }],
            jugado: false
        }).sort({ fecha: 1 });

        if (proximoPartido) {
            const fechaInicio = new Date(partida.fechaActual);
            const fechaFin = new Date(proximoPartido.fecha);
            
            // Calculamos la diferencia real
            const diasSaltados = calcularDiferenciaDias(fechaInicio, fechaFin);

            for (let i = 0; i < diasSaltados; i++) {
                let fechaSimulada = new Date(fechaInicio);
                fechaSimulada.setDate(fechaSimulada.getDate() + i);

                //console.log(`\n--- INICIO SIMULACIÓN DÍA: ${fechaSimulada.toLocaleDateString()} ---`);

                //console.time(" > Tiempo en Simular Partidos");
                await simularPartidosPendientes(partidaId, fechaSimulada, clubUsuarioId);
                //console.timeEnd(" > Tiempo en Simular Partidos");

                //console.time(" > Tiempo en Motor Competiciones");
                await avanzarMotor(partidaId, fechaSimulada);
                //console.timeEnd(" > Tiempo en Motor Competiciones");

                //console.time(" > Tiempo en Fichajes IA");
                await IAFichajesCPU.procesarAccionesCPU(partidaId, fechaSimulada, partida.clubSeleccionado);
                //console.timeEnd(" > Tiempo en Fichajes IA");
            }

            // Actualizamos la fecha de la partida al día del partido del usuario
            await Partida.findByIdAndUpdate(partidaId, { fechaActual: fechaFin });
        }

        res.redirect('/inicioJuego/' + partidaId);
    } catch (error) {
        console.error("Error al avanzar hasta el partido:", error);
        res.status(500).send("Error interno al intentar avanzar el tiempo.");
    }
});
module.exports = partidaRouter;
