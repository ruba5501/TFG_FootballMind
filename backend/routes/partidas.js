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
const PlanEntrenamiento = require('../models/planEntrenamiento');
const Jugador = require('../models/jugador');
const Empleado = require('../models/empleado');
const InformeOjeo = require('../models/informeOjeo');

const SESIONES = require('../config/sesiones');
const PLANES = require('../config/planesIndividuales');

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
const { procesarDia } = require('../service/avanceDiarioService');
const { sugerir, soloDia, clave, DIA } = require('../service/calendarioEntreno');
const cicloPlantillas = require('../service/cicloTemporadaPlantillas');
const { procesarDiaOjeo } = require('../service/misionesOjeo');
const { FORMACIONES } = require('../service/cargarFormaciones');
const { gestionarSalidas } = require('../service/operacionSalida');
const { premiarCampeon } = require('../service/finanzas');
const {procesarStaffIA} = require('../service/iaStaff')
const finanzas = require('../service/finanzas')
const { opcionesStep1, opcionesStep3, validarStep1, validarStep3, construirEntrenadorUsuario } = require('../service/entrenadorUsuario');
const carreraManager = require('../service/carreraManager');
const { otorgarPuntosTemporada } = require('../service/mejoraEntrenador');
const { obtenerResultadoTemporada } = require('../service/resultadoTemporada');
const { clubesControlados, controla } = require('../service/controlEntrenamiento');

const ligasJson = require('../../base_datos/ligas.json');

const modelosCarrera = { Partida, Club, Empleado, Competicion, Partido }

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

async function jugadorDelClubUsuario(req, res) {
    const partidaId = req.session.partidaId;
    if (!partidaId) { res.status(400).json({ ok: false, error: 'No hay partida activa.' }); return null; }
    if (!mongoose.isValidObjectId(req.params.id)) { res.status(400).json({ ok: false, error: 'Jugador no válido.' }); return null; }

    const partida = await partidaDAO.obtenerPartidaPorId(partidaId);
    if (!partida) { res.status(404).json({ ok: false, error: 'Partida no encontrada.' }); return null; }

    // La partida debe ser del usuario en sesión (si el documento guarda su propietario)
    const propietario = partida.usuarioId?._id || partida.usuarioId;
    if (propietario && String(propietario) !== String(req.session.user._id)) {
        res.status(403).json({ ok: false, error: 'Esta partida no te pertenece.' }); return null;
    }

    const controlados = await clubesControlados(Club, partidaId, partida.clubSeleccionado._id);
    const jugador = await Jugador.findOne({
        _id: req.params.id, partidaId, clubActual: { $in: controlados.map((c) => c._id) }, estadoClub: { $nin: ['retirado', 'libre'] }
    }).select('posicionPrincipal posicionesSecundarias piernaMala familiaridadPosiciones').lean();
    if (!jugador) { res.status(404).json({ ok: false, error: 'No controlas el entrenamiento de ese jugador.' }); return null; }
    return jugador;
}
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
  res.render('crearPartidaStep1', { datos, error: null, ...opcionesStep1() });
});

partidaRouter.post('/crearPartida/step1', requireLogin, (req, res) => {
  const { error, datos } = validarStep1(req.body);

  if (error) {
    return res.render('crearPartidaStep1', {
      datos: { ...req.body, idiomasExtra: [].concat(req.body.idiomas || []) },
      error,
      ...opcionesStep1()
    });
  }

  req.session.crearPartida = datos;
  req.session.save((err) => {
    if (err) return res.status(500).send('Error en sesión');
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
  const datos = req.session.crearPartida;
  if (!datos?.clubSeleccionado || !datos.trasfondo) return res.redirect('/crearPartida/step1');

  res.render('crearPartidaStep3', {
    datos,
    error: null,
    valores: { ...(datos.atributos || {}), estiloJuego: datos.estiloJuego, mentalidad: datos.mentalidad, personalidad: datos.personalidadId },
    ...opcionesStep3(datos)
  });
});

partidaRouter.post('/crearPartida/step3', requireLogin, (req, res) => {
  const datos = req.session.crearPartida;
  if (!datos?.clubSeleccionado || !datos.trasfondo) return res.redirect('/crearPartida/step1');

  const { error, datos: nuevos } = validarStep3(req.body, datos);
  if (error) {
    return res.render('crearPartidaStep3', { datos, error, valores: req.body, ...opcionesStep3(datos) });
  }

  Object.assign(req.session.crearPartida, nuevos);
  req.session.save(() => {
    res.redirect('/crearPartida/final');
  });
});

// Paso Final
partidaRouter.get('/crearPartida/final', requireLogin, async (req, res) => {
  const datos = req.session.crearPartida;

  if (!datos || !datos.atributos || !datos.trasfondo || !datos.clubSeleccionado) return res.redirect('/crearPartida/step1');

  try {
    const partidaId = new mongoose.Types.ObjectId();
    const entrenadorId = new mongoose.Types.ObjectId();

    const estadios = await cargarEstadios(partidaId, datos.nombrePartida);
    const competiciones = await cargarCompeticiones(partidaId, datos.nombrePartida);
    const clubes = await cargarClubes(partidaId, estadios, competiciones, datos.nombrePartida);

    const clubJugador = clubes.find(c => c.nombre === datos.clubSeleccionado);
    if (!clubJugador) throw new Error(`Club no encontrado: ${datos.clubSeleccionado}`);

    const fechaFinContrato = new Date(2026, 5, 30, 23, 59, 59);
    // Referencia para calcular la fecha de nacimiento: inicio de la temporada (1 jul del año anterior al fin de contrato).
    // Si Partida guarda su fecha de inicio real, úsala aquí.
    const fechaInicioPartida = new Date(fechaFinContrato.getFullYear() - 1, 6, 1);

    // Ficha + atributos legacy + personalidad + carrera + licencia + reputación + idiomas + salario
    const perfilEntrenador = construirEntrenadorUsuario(datos, { club: clubJugador, fechaReferencia: fechaInicioPartida });

    const nuevaPartida = await partidaDAO.crearPartida(
      req.session.user._id,
      datos.nombrePartida,
      clubJugador._id,
      entrenadorId,
      partidaId
    );

    const entrenador = await empleadoDAO.crearEmpleado({
      _id: entrenadorId,
      partidaId,
      ...perfilEntrenador,
      clubActual: clubJugador._id,
      estado: 'libre',
      finContrato: fechaFinContrato
    });

    await cargarJugadores.generarJugadoresNuevaPartida(partidaId, clubes, datos.nombrePartida, clubJugador._id);
    await generarEmpleadosNuevaPartida(partidaId, clubes, datos.nombrePartida, clubJugador._id);

    // Táctica inicial del club = filosofía elegida por el entrenador (así no hay penalización de "cambio de estilo" el día 1)
    await PlanEntrenamiento.updateOne(
      { partidaId, clubId: clubJugador._id },
      { $set: { estiloJuego: datos.estiloJuego, mentalidad: datos.mentalidad }, $setOnInsert: { intensidad: 'media' } },
      { upsert: true }
    );
    // Si tu Club guarda también estilo/mentalidad en `tactica`, se actualiza aquí (si el schema no los define, Mongoose los ignora)
    await Club.updateOne(
      { _id: clubJugador._id },
      { $set: { 'tactica.estiloJuego': datos.estiloJuego, 'tactica.mentalidad': datos.mentalidad } }
    );

    req.setTimeout(0);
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
        clubNombre: clubJugador.nombre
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
  const semilla = `${partidaId}:${anio}`;
  return avanzarCompeticiones({ store, fecha, anio, semilla, alCoronar: premiarCampeon });
}

async function valorarTemporadaEntrenador(partidaId, clubUsuarioId) {
  try {
    const resultado = await obtenerResultadoTemporada({
      models: { Club, Competicion, Partido }, partidaId, clubId: clubUsuarioId,
      // evita repetir el cálculo completo cada día una vez valorada la temporada
      yaValorada: async (anio) => !!(await Empleado.exists({
        partidaId, clubActual: clubUsuarioId, tipo: 'entrenadorPrincipal', 'historialMejoras.anio': anio
      }))
    });
    if (!resultado) return;
    const r = await otorgarPuntosTemporada({
      models: { Empleado }, partidaId, clubId: clubUsuarioId, anio: resultado.anio, resultado
    });
    if (r.puntos != null) console.log(`Entrenador ${resultado.anio}: +${r.puntos} pt (${r.motivo})`);
  } catch (e) {
    console.error('Valoración de temporada del entrenador:', e); // nunca debe bloquear el avance de días
  }
}

function obtenerPosicionesFormacion(formacion) {
  const entry = FORMACIONES[formacion] || FORMACIONES['4-4-2'];
  return entry?.posiciones || ['POR', 'LI', 'DFC', 'DFC', 'LD', 'MI', 'MC', 'MC', 'MD', 'DC', 'DC'];
}

const posicionesFormacion = (formacionOClub) => {
  const formacion = typeof formacionOClub === 'string'
    ? formacionOClub
    : formacionOClub?.tactica?.formacion;
  return obtenerPosicionesFormacion(formacion);
};

partidaRouter.get('/avanzar-fecha', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        const partida = await partidaDAO.obtenerPartidaPorId(partidaId);
        if (!partida) return res.redirect('/listarPartidas');

        const fechaDia = new Date(partida.fechaActual);
        const clubUsuarioId = partida.clubSeleccionado._id;
        const fechaInicioPartida = partida.fechaInicio || partida.createdAt || null;

        // Simular los partidos que haya antes de ese dia si los hay
        await simularPartidosPendientes(partidaId, fechaDia, clubUsuarioId);

        // Comprobar si los partidos de HOY cerraron alguna ronda
        await avanzarMotor(partidaId, fechaDia);

        // Desgaste, recuperación, lesiones, moral y entrenamiento del día
        await procesarDia(partidaId, fechaDia);

        const resumen = await cicloPlantillas.ejecutarSiCorresponde({
          models: { Jugador, Empleado, Club, Partida },
          partidaId,
          fecha: fechaDia, // o fechaSimulada en avanzar-hasta-partido
          clubUsuarioId,
          fechaInicioPartida: partida.fechaInicio || partida.createdAt || null,
          deps: { posicionesFormacion }
        });
        if (resumen && !resumen.omitido) {
            console.log('Ciclo de plantillas', resumen.anio, resumen.error || 'ok');
        }

        await valorarTemporadaEntrenador(partidaId, clubUsuarioId);

        const ojeo = await procesarDiaOjeo({
            models: { Jugador, Empleado, Club, Partida, InformeOjeo },
            partidaId,
            fecha: fechaDia,
            clubUsuarioId
        });

        await procesarStaffIA({ 
          models: { Empleado, Club, Competicion, Partido }, 
          partidaId, 
          fecha: fechaDia, 
          clubUsuarioId 
        });

        const nuevaFecha = new Date(fechaDia);
        nuevaFecha.setDate(nuevaFecha.getDate() + 1);
        partida.fechaActual = nuevaFecha;
        await Partida.findByIdAndUpdate(partidaId, { fechaActual: nuevaFecha });

        // fichajes y renovaciones por parte de CPU
        await IAFichajesCPU.procesarAccionesCPU(partidaId, nuevaFecha, partida.clubSeleccionado);

        await finanzas.procesarMes(partidaId, fechaDia);
        await gestionarSalidas(partidaId, clubUsuarioId, fechaDia);

        const carrera = await carreraManager.procesarCarreraDia({
          models: modelosCarrera, partidaId, fecha: fechaDia, clubUsuarioId, deps: { anioTemporada }
        });
        if (carrera.despido) return res.redirect('/empleo/rescate');

        res.redirect('/inicioJuego/' + partidaId);
    } catch (error) {
        console.error('Error al avanzar fecha:', error);
        res.status(500).send('Error interno al intentar avanzar el tiempo.');
    }
});

function calcularDiferenciaDias(fechaInicio, fechaFin) {
    // Sin Math.abs: un partido atrasado no debe hacer retroceder el calendario
    return Math.max(0, Math.ceil((fechaFin - fechaInicio) / (1000 * 60 * 60 * 24)));
}

partidaRouter.get('/avanzar-hasta-partido', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        const partida = await partidaDAO.obtenerPartidaPorId(partidaId);
        if (!partida) return res.redirect('/listarPartidas');

        const clubUsuarioId = partida.clubSeleccionado._id;
        const proximoPartido = await Partido.findOne({
            partidaId: partidaId,
            $or: [{ equipoLocal: clubUsuarioId }, { equipoVisitante: clubUsuarioId }],
            jugado: false
        }).sort({ fecha: 1 });

        if (proximoPartido) {
            const fechaInicio = new Date(partida.fechaActual);
            const fechaFin = new Date(proximoPartido.fecha);
            const diasSaltados = calcularDiferenciaDias(fechaInicio, fechaFin);

            let despedido = false, fechaCorte = null;

            for (let i = 0; i < diasSaltados; i++) {
                const fechaSimulada = new Date(fechaInicio);
                fechaSimulada.setDate(fechaSimulada.getDate() + i);

                await simularPartidosPendientes(partidaId, fechaSimulada, clubUsuarioId);
                await avanzarMotor(partidaId, fechaSimulada);
                await procesarDia(partidaId, fechaSimulada);

                const resumen = await cicloPlantillas.ejecutarSiCorresponde({
                  models: { Jugador, Empleado, Club, Partida },
                  partidaId,
                  fecha: fechaSimulada,
                  clubUsuarioId,
                  fechaInicioPartida: partida.fechaInicio || partida.createdAt || null,
                  deps: { posicionesFormacion }
                });
                if (resumen && !resumen.omitido) {
                    console.log('Ciclo de plantillas', resumen.anio, resumen.error || 'ok');
                }

                await valorarTemporadaEntrenador(partidaId, clubUsuarioId);

                const ojeo = await procesarDiaOjeo({
                    models: { Jugador, Empleado, Club, Partida, InformeOjeo },
                    partidaId,
                    fecha: fechaSimulada,
                    clubUsuarioId
                });

                await procesarStaffIA({ 
                  models: { Empleado, Club, Competicion, Partido }, 
                  partidaId, 
                  fecha: fechaSimulada, 
                  clubUsuarioId 
                });

                await IAFichajesCPU.procesarAccionesCPU(partidaId, fechaSimulada, partida.clubSeleccionado);

                await finanzas.procesarMes(partidaId, fechaSimulada);
                await gestionarSalidas(partidaId, clubUsuarioId, fechaSimulada);

                const carrera = await carreraManager.procesarCarreraDia({
                  models: modelosCarrera, partidaId, fecha: fechaSimulada, clubUsuarioId, deps: { anioTemporada }
                });
                if (carrera.despido) { despedido = true; fechaCorte = new Date(fechaSimulada); fechaCorte.setDate(fechaCorte.getDate() + 1); break; }
            }

            if (despedido) {
              await Partida.findByIdAndUpdate(partidaId, { fechaActual: fechaCorte });
              return res.redirect('/empleo/rescate');
            }

            if (diasSaltados > 0) {
                await Partida.findByIdAndUpdate(partidaId, { fechaActual: fechaFin });
            }
        }

        res.redirect('/inicioJuego/' + partidaId);
    } catch (error) {
        console.error('Error al avanzar hasta el partido:', error);
        res.status(500).send('Error interno al intentar avanzar el tiempo.');
    }
});

// ----- Entrenamientos del club del usuario -----
partidaRouter.get('/entrenamiento', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        const partida = await partidaDAO.obtenerPartidaPorId(partidaId);
        if (!partida) return res.redirect('/listarPartidas');

        const controlados = await clubesControlados(Club, partidaId, partida.clubSeleccionado._id);
        if (!controlados.length) return res.redirect('/listarPartidas');
        const clubTrabajo = controlados.find((c) => String(c._id) === String(req.query.club)) || controlados[0];
        const clubId = clubTrabajo._id;
        const hoy = soloDia(new Date(partida.fechaActual));

        const plan = await PlanEntrenamiento.findOne({ partidaId, clubId }).lean() || { intensidad: 'media' };
        const partidos = await Partido.find({
            partidaId,
            $or: [{ equipoLocal: clubId }, { equipoVisitante: clubId }],   // una cantera virtual no tiene partidos: usa la semana tipo
            fecha: { $gte: new Date(hoy.getTime() - 3 * DIA), $lt: new Date(hoy.getTime() + 17 * DIA) }
        }).lean();
        const fechas = partidos.map((p) => soloDia(new Date(p.fecha)));

        const dias = Array.from({ length: 14 }, (_, i) => {
            const fecha = new Date(hoy.getTime() + i * DIA);
            return { fecha, clave: clave(fecha), elegida: plan.dias?.[clave(fecha)] || '', ...sugerir(fecha, fechas) };
        });

        // Plantilla del club elegido (primer equipo o cantera) para los planes individuales
        const plantilla = await Jugador.find({
            partidaId, clubActual: clubId, estadoClub: { $nin: ['retirado', 'libre'] }
        }).select('nombre dorsal posicionPrincipal posicionesSecundarias atributos valoracion potencial piernaMala familiaridadPosiciones ' +
                  'entrenamiento.enfoqueRol entrenamiento.posicionObjetivo entrenamiento.trabajarPiernaMala')
          .sort({ posicionPrincipal: 1, dorsal: 1 }).lean();

        res.render('entrenamiento', {
            partida, user: req.session.user, plan, dias, SESIONES,
            controlados, clubTrabajo, plantilla,
            planes: PLANES.catalogoPublico(), etiquetas: PLANES.ETIQUETAS, ajustesPlanes: PLANES.AJUSTES,
            estilos: Empleado.schema.path('atributos.estiloJuego').enumValues,
            mentalidades: Empleado.schema.path('atributos.mentalidad').enumValues,
            guardado: req.query.guardado === '1'
        });
    } catch (error) {
        console.error('Error al leer el entrenamiento:', error);
        res.status(500).send('Error interno.');
    }
});

partidaRouter.post('/entrenamiento', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        const partida = await partidaDAO.obtenerPartidaPorId(partidaId);
        if (!partida) return res.redirect('/listarPartidas');

        const controlados = await clubesControlados(Club, partidaId, partida.clubSeleccionado._id);
        const clubId = req.query.club || partida.clubSeleccionado._id;
        if (!controla(controlados, clubId)) return res.status(403).send('No controlas el entrenamiento de ese club.');

        const { intensidad, estiloJuego, mentalidad, dias = {} } = req.body;
        const $set = { intensidad, estiloJuego: estiloJuego || null, mentalidad: mentalidad || null };
        const $unset = {};
        for (const [fecha, sesion] of Object.entries(dias)) {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) continue;
            if (SESIONES[sesion]) $set[`dias.${fecha}`] = sesion;
            else $unset[`dias.${fecha}`] = 1;
        }

        const anterior = await PlanEntrenamiento.findOne({ partidaId, clubId }).lean();
        const update = Object.keys($unset).length ? { $set, $unset } : { $set };
        await PlanEntrenamiento.updateOne({ partidaId, clubId }, update, { upsert: true, runValidators: true });

        // Cambiar de estilo obliga a reaprender
        if (estiloJuego && anterior?.estiloJuego && anterior.estiloJuego !== estiloJuego) {
            await Jugador.updateMany({ partidaId, clubActual: clubId }, { $mul: { 'estado.familiaridadTactica': 0.6 } });
        }
        res.redirect(`/entrenamiento?club=${clubId}&guardado=1`);
    } catch (error) {
        console.error('Error al guardar el entrenamiento:', error);
        res.status(400).send('Plan de entrenamiento no válido.');
    }
});

// Plan de desarrollo individual
partidaRouter.post('/jugador/:id/enfoque-entrenamiento', requireLogin, async (req, res) => {
    try {
        const jugador = await jugadorDelClubUsuario(req, res);
        if (!jugador) return;

        const enfoqueRol = String(req.body.enfoqueRol || PLANES.ENFOQUE_DEFECTO);
        const plan = PLANES.getPlan(enfoqueRol); // null si es EQUILIBRADO o desconocido
        let posicionObjetivo = null;

        if (enfoqueRol !== PLANES.ENFOQUE_DEFECTO) {
            if (!PLANES.esPlanAsignable(enfoqueRol, jugador)) {
                return res.status(400).json({ ok: false, error: 'Ese plan no está disponible para este jugador.' });
            }
            if (Object.prototype.hasOwnProperty.call(req.body, 'posicionObjetivo')) {
                const pos = String(req.body.posicionObjetivo);
                if (pos && !plan.posiciones.includes(pos)) {
                    return res.status(400).json({ ok: false, error: 'Esa posición no pertenece al plan.' });
                }
                posicionObjetivo = pos || null;
            } else {
                posicionObjetivo = PLANES.posicionObjetivoPorDefecto(plan, jugador);
            }
        }

        await Jugador.updateOne({ _id: jugador._id }, {
            $set: { 'entrenamiento.enfoqueRol': enfoqueRol, 'entrenamiento.posicionObjetivo': posicionObjetivo }
        });
        res.json({
            ok: true, enfoqueRol, posicionObjetivo,
            fueraDePosicion: plan ? !PLANES.esPlanCompatible(enfoqueRol, jugador) : false,
            plan: plan ? PLANES.planPublico(plan) : null
        });
    } catch (error) {
        console.error('Error al guardar el enfoque de entrenamiento:', error);
        res.status(500).json({ ok: false, error: 'Error interno.' });
    }
});

// Trabajar la pierna mala (activar / desactivar)
partidaRouter.post('/jugador/:id/pierna-mala-entrenamiento', requireLogin, async (req, res) => {
    try {
        const jugador = await jugadorDelClubUsuario(req, res);
        if (!jugador) return;

        const activar = req.body.trabajarPiernaMala === '1';
        if (activar && (jugador.piernaMala ?? 0) >= 5) {
            return res.status(400).json({ ok: false, error: 'La pierna mala ya está al máximo.' });
        }
        await Jugador.updateOne({ _id: jugador._id }, { $set: { 'entrenamiento.trabajarPiernaMala': activar } });
        res.json({ ok: true, trabajarPiernaMala: activar });
    } catch (error) {
        console.error('Error al guardar el trabajo de pierna mala:', error);
        res.status(500).json({ ok: false, error: 'Error interno.' });
    }
});

express.urlencoded({ extended: true });
module.exports = partidaRouter;
