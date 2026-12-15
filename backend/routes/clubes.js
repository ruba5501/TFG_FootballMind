const express = require('express');
const clubRouter = express.Router();
const partidasDAO = require('../daos/partidasDAO');
const clubesDAO = require('../daos/clubesDAO');
const competicionesDAO = require('../daos/competicionesDAO');
const Partida = require('../models/partida');
const Partido = require('../models/partido');
const Club = require('../models/club');
const Jugador = require('../models/jugador');
const Empleado = require('../models/empleado');
const Competicion = require('../models/competicion');
const Negociacion = require('../models/negociacion');
const { requireLogin } = require('../middleware/autenticacion');
const { FORMACIONES } = require('../service/cargarFormaciones');
const { prepararJugador } = require('../utils/vistaJugador');
const mercado = require('../service/IAFichajesCPU').usuario;
const { crearContexto } = require('../service/fichajes/contexto');
const { liberar } = require('../service/fichajes/ejecucion');
const { str } = require('../service/fichajes/utils');

/** El documento debe pertenecer a la partida de la sesión. */
const esDeMiPartida = (req, doc) => str(doc.partidaId) === str(req.session.partidaId);

/** El filial DE TU CLUB que tiene a ese jugador (no basta con cualquier plantilla que lo contenga). */
async function filialPropio(req, jugadorId) {
    const partida = await partidasDAO.obtenerPartidaPorId(req.session.partidaId);
    const miClubId = str(partida.clubSeleccionado);
    const filial = await Club.findOne({ partidaId: partida._id, clubMatriz: miClubId, plantilla: jugadorId });
    return { partida, miClubId, filial };
}

const ORDEN_POSICIONES = { 
    'POR': 1, 
    'LD': 2, 'LI': 2, 'DFC': 3,
    'MCD': 4, 'MC': 5, 'MI': 6, 'MD': 6, 'MCO': 7,
    'ED': 8, 'EI': 8, 'SD': 9, 'DC': 10 
};

clubRouter.post('/clubes', async (req, res) => {
  try {
    if (req.body.esFilial && !req.body.clubMatriz) {
      return res.status(400).json({ error: 'Club filial sin club matriz' });
    }
    const nuevoClub = await clubesDAO.crearClub(req.body);
    res.json(nuevoClub);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

clubRouter.get('/clubes', async (req, res) => {
  const clubes = await clubesDAO.listarClubes();
  res.json(clubes);
});

clubRouter.get('/buscarClub/:id', async (req, res) => {
  const club = await clubesDAO.buscarClubPorId(req.params.id);
  res.json(club);
});

clubRouter.get('/formacion', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        const partida = await partidasDAO.obtenerPartidaPorId(partidaId);
        if (!partida) {
            return res.redirect('/');
        }

        const clubUsuario = await clubesDAO.buscarClubPorId(partida.clubSeleccionado);
        const filial = await clubesDAO.buscarFilialPorId(clubUsuario._id);

        const proximoPartido = await Partido.findOne({
            partidaId: partida._id,
            jugado: false,
            $or: [
                { equipoLocal: clubUsuario._id },
                { equipoVisitante: clubUsuario._id }
            ]
        }).sort({ fecha: 1 });
        const competicionActual = proximoPartido ? proximoPartido.competicionId.toString() : '';

        if (!clubUsuario.tactica || !clubUsuario.tactica.titulares || clubUsuario.tactica.titulares.length === 0) {
            let porteros = clubUsuario.plantilla.filter(j => j.posicionPrincipal === 'POR');
            let resto = clubUsuario.plantilla.filter(j => j.posicionPrincipal !== 'POR');

            porteros.sort((a, b) => b.media - a.media);
            resto.sort((a, b) => b.media - a.media);

            let titulares = [porteros[0], ...resto.slice(0, 10)];
            let demas = [...porteros.slice(1), ...resto.slice(10)];

            demas.sort((a, b) => (ORDEN_POSICIONES[a.posicionPrincipal] || 99) - (ORDEN_POSICIONES[b.posicionPrincipal] || 99));
            titulares.sort((a, b) => (ORDEN_POSICIONES[a.posicionPrincipal] || 99) - (ORDEN_POSICIONES[b.posicionPrincipal] || 99));

            clubUsuario.plantilla = [...titulares, ...demas];
            
            // Guardamos el orden inicial por defecto para que no se recalcule en el siguiente refresco
            await Club.findByIdAndUpdate(clubUsuario._id, {
                $set: {
                    plantilla: clubUsuario.plantilla.map(j => j._id),
                    "tactica.titulares": titulares.map(j => j._id),
                    "tactica.suplentes": demas.slice(0, 13).map(j => j._id),
                    "tactica.reservas": demas.slice(13).map(j => j._id)
                }
            });
        } else {
            // 1. Filtramos la plantilla para tener un mapa limpio de jugadores REALES indexados por su ID
            const plantillaValida = clubUsuario.plantilla.filter(j => j !== null && j !== undefined);
            const mapaPlantilla = new Map(plantillaValida.map(j => [j._id.toString(), j]));
            
            // 2. Traemos las listas tácticas guardadas que SÍ contienen los 'null' en sus posiciones
            const tactica = clubUsuario.tactica;
            const idsTitulares = tactica.titulares || [];
            const idsSuplentes = tactica.suplentes || [];
            const idsReservas = tactica.reservas || [];

            // CONTROL DE JUGADORES HUÉRFANOS (Canteranos recién subidos)
            const idsMapeados = new Set([...idsTitulares, ...idsSuplentes, ...idsReservas].filter(Boolean).map(id => id.toString()));
            
            // Buscamos si hay algún jugador de la plantilla real del club que NO esté en ese Set
            const huerfanos = [];
            plantillaValida.forEach(j => {
                if (!idsMapeados.has(j._id.toString())) {
                    huerfanos.push(j._id); // Guardamos el ID del jugador rezagado
                }
            });

            // 3. Reconstruimos la plantilla uniendo los bloques + los huérfanos al final del todo (Reservas)
            const estructuraVisual = [...idsTitulares, ...idsSuplentes, ...idsReservas, ...huerfanos];

            clubUsuario.plantilla = estructuraVisual.map(id => {
                // Si el ID es null o es el string 'vacio', inyectamos el objeto dummy de hueco libre
                if (!id || id === 'vacio') {
                    return { 
                        _id: 'vacio', 
                        nombre: 'Sin asignar', 
                        posicionPrincipal: '--', 
                        media: 0, 
                        esVacio: true 
                    };
                }
                
                // Si es un ID real, lo recuperamos del mapa de jugadores
                return mapaPlantilla.get(id.toString());
            }).filter(Boolean); // Limpieza por si acaso un ID ya no existiera
        }

        res.render('formacion', {
            partida,
            clubUsuario,
            filial,
            formaciones: FORMACIONES,
            competicionActual: competicionActual
        });
    } catch (err) {
        console.error(err);
        res.status(500).send("Error al cargar la formación");
    }
});

// GUARDAR ALINEACIÓN
clubRouter.post('/guardarAlineacion', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        const partida = await partidasDAO.obtenerPartidaPorId(partidaId);
        
        const clubUsuarioId = partida.clubSeleccionado; 
        const { nuevaPlantilla, formacion } = req.body;

        const nuevosTitulares = nuevaPlantilla.slice(0, 11);
        const nuevosSuplentes = nuevaPlantilla.slice(11, 24);
        const nuevasReservas = nuevaPlantilla.slice(24);

        const plantillaLimpiaSinVacios = nuevaPlantilla.filter(id => id !== null && id !== 'vacio');
        
        await Club.findByIdAndUpdate(clubUsuarioId, {
            $set: {
                plantilla: plantillaLimpiaSinVacios,
                "tactica.formacion": formacion,
                "tactica.titulares": nuevosTitulares,
                "tactica.suplentes": nuevosSuplentes,
                "tactica.reservas": nuevasReservas
            }
        });

        return res.json({ OK: true });
    } catch (err) {
        console.error("Error al guardar alineación:", err);
        return res.status(500).json({ error: "No se pudo guardar la estrategia" });
    }
});

// ACTUALIZAR ROLES
clubRouter.post('/actualizarRoles', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        const partida = await partidasDAO.obtenerPartidaPorId(partidaId);

        await clubesDAO.actualizarRoles(partida.clubSeleccionado, req.body);
        return res.json({ success: true });
    } catch (err) {
        console.error("Error al actualizar roles:", err);
        return res.status(500).json({ error: "Error al actualizar roles" });
    }
});

// GUARDAR TÁCTICA
clubRouter.post('/guardarTactica', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;

        const { estiloJuego, mentalidad } = req.body;
        if (!estiloJuego || !mentalidad) {
            return res.status(400).json({ error: "Faltan datos tácticos requeridos" });
        }

        const partida = await partidasDAO.obtenerPartidaPorId(partidaId);

        await clubesDAO.actualizarTactica(partida.clubSeleccionado, estiloJuego, mentalidad);
        
        return res.json({ success: true });
    } catch (err) {
        console.error("Error al guardar filosofía:", err);
        return res.status(500).json({ error: "Error al actualizar la filosofía táctica" });
    }
});

clubRouter.post('/subirCanterano/:jugadorId', requireLogin, async (req, res) => {
    try {
        const { jugadorId } = req.params;
        const { filial } = await filialPropio(req, jugadorId);
        
        if (!filial) return res.status(404).json({ error: "Canterano no encontrado" });
        if (!filial.clubMatriz) return res.status(400).json({ error: "Este filial no tiene un club matriz" });

        // Añade el jugador al array de la plantilla del primer equipo sin quitarlo del filial
        await clubesDAO.convocarCanterano(filial.clubMatriz, jugadorId);

        res.json({ success: true, mensaje: "Convocado para el próximo partido" });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Error al convocar al jugador" });
    }
});

clubRouter.post('/cantera/promocionar/:jugadorId', requireLogin, async (req, res) => {
    try {
        const { jugadorId } = req.params;
        const { filial } = await filialPropio(req, jugadorId);

        if (!filial) return res.status(404).json({ error: "Canterano no encontrado" });
        if (!filial.clubMatriz) return res.status(400).json({ error: "Este filial no posee un club matriz" });

        // Quita del filial y añade definitivamente al primer equipo utilizando tu DAO
        await clubesDAO.promoverCanteranoDefinitivo(filial.clubMatriz, filial._id, jugadorId);

        res.json({ success: true, mensaje: "Jugador promovido permanentemente al primer equipo" });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Error al promocionar definitivamente al jugador" });
    }
});

clubRouter.post('/cantera/despedir/:jugadorId', requireLogin, async (req, res) => {
    try {
        const { jugadorId } = req.params;
        
        const { partida, miClubId, filial } = await filialPropio(req, jugadorId);
        if (!filial) return res.status(404).json({ error: "Jugador no encontrado en tu filial" });

        const ctx = await crearContexto(str(partida._id), new Date(partida.fechaActual), miClubId);
        const jugador = ctx.jugadores.get(str(jugadorId));
        if (!jugador || str(jugador.clubActual) !== str(filial._id)) {
            return res.status(400).json({ error: "Ese jugador ya no pertenece al filial" });
        }
        // Libera de verdad: deja de cobrar y queda como agente libre
        await liberar(ctx, jugador);
        await Club.updateOne({ _id: miClubId }, { $pull: { plantilla: jugador._id } });

        res.json({ success: true, mensaje: "Se le ha otorgado la carta de libertad al jugador" });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: "Error al rescindir el contrato" });
    }
});

clubRouter.get('/plantilla', requireLogin, async (req, res) => {
    try {
        const partida = await partidasDAO.obtenerPartidaPorId(req.session.partidaId);
        const clubUsuario = await Club.findById(partida.clubSeleccionado).populate('plantilla');

        clubUsuario.plantilla.sort((a, b) =>
            (ORDEN_POSICIONES[a.posicionPrincipal] || 99) - (ORDEN_POSICIONES[b.posicionPrincipal] || 99));

        res.render('plantilla', {
            partida,
            clubUsuario,
            jugadores: clubUsuario.plantilla.map(j => prepararJugador(j, partida.fechaActual))
        });
    } catch (err) {
        console.error('Error al cargar la plantilla:', err);
        res.status(500).send('Error al cargar la plantilla');
    }
});

clubRouter.get('/club/dorsales-ocupados', requireLogin, async (req, res) => {
    try {
        const idDelClub = req.query.clubId;
        const jugadores = await Jugador.find({ clubActual: idDelClub });
        
        const ocupados = {};
        jugadores.forEach(j => {
            if (j.dorsal) {
                ocupados[String(j.dorsal)] = j.nombre;
            }
        });

        res.json({ ocupados });
    } catch (err) {
        console.error("Error en servidor:", err);
        res.status(500).json({ ocupados: {}, error: err.message });
    }
});

clubRouter.get('/cantera', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        const partida = await partidasDAO.obtenerPartidaPorId(partidaId);
        
        const clubUsuario = await Club.findById(partida.clubSeleccionado)
            .populate('empleados');

        const clubFilial = await Club.findOne({ 
            partidaId: partidaId,
            clubMatriz: clubUsuario._id,
            esFilial: true 
        }).populate('plantilla');

        const ojeadoresCantera = clubUsuario.empleados.filter(emp => 
            emp.tipo === 'ojeadorCantera' 
        );

        let jugadoresFilial = [];
        if (clubFilial && clubFilial.plantilla) {
            jugadoresFilial = clubFilial.plantilla.sort((a, b) => 
                (ORDEN_POSICIONES[a.posicionPrincipal] || 99) - (ORDEN_POSICIONES[b.posicionPrincipal] || 99)
            );
        }
        res.render('cantera', {
            partida,
            clubUsuario,
            clubFilial, 
            jugadoresFilial,
            ojeadores: ojeadoresCantera
        });

    } catch (err) {
        console.error(err);
        res.status(500).send("Error al cargar la gestión de cantera");
    }
});

clubRouter.get('/traspasos', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        const partida = await partidasDAO.obtenerPartidaPorId(partidaId);
        
        const ligas = await Competicion.find({ 
            tipo: 'liga',
            partidaId: partida._id,
        }).select('nombre').lean();

        const filial = await Club.findOne({ clubMatriz: partida.clubSeleccionado }).select('_id');
        
        const clubes = await Club.find({
            _id: { 
                $ne: partida.clubSeleccionado,
                $not: { $eq: filial ? filial._id : null }
            },
            partidaId: partida._id,
        }).lean();
        
        const clubUsuario = await Club.findById(partida.clubSeleccionado).populate('empleados').populate({
            path: 'listaObjetivos',
            populate: { path: 'clubActual', select: 'nombre escudo' }
        });

        const negociacionesActivas = await Negociacion.find({
            clubEmisor: partida.clubSeleccionado,
            finalizada: false
        }).lean();

        const listaConEstado = clubUsuario.listaObjetivos.map(obj => {
            const objetivo = obj.toObject(); 
            objetivo.negociacionActiva = negociacionesActivas.find(n => 
                n.objetivoId.toString() === objetivo._id.toString()
            );
            return objetivo;
        });

        const ojeadores = clubUsuario.empleados.filter(emp => emp.tipo === 'ojeador');

        res.render('traspasos', {
            partida,
            clubUsuario,
            ojeadores: ojeadores,
            ligas: ligas,  
            clubes: clubes,
            listaObjetivos: listaConEstado,
            errorFiltros: null
        });

    } catch (err) {
        console.error(err);
        res.status(500).send("Error al cargar el centro de traspasos");
    }
});
clubRouter.get('/negociaciones', requireLogin, async (req, res) => {
   try {
        const partidaId = req.session.partidaId;
        const partida = await Partida.findById(partidaId).populate('clubSeleccionado').lean();
        const miClubId = partida.clubSeleccionado._id;
        const ofertasEnviadas = await Negociacion.find({ partidaId, clubEmisor: miClubId })
        .populate('objetivoId') 
        .populate('clubReceptor')
        .sort({ ultimaModificacion: -1 })
        .lean();

        const ofertasRecibidas = await Negociacion.find({ partidaId, clubReceptor: miClubId, clubEmisor: { $ne: miClubId } })
        .populate('objetivoId')
        .populate('clubEmisor')
        .sort({ ultimaModificacion: -1 })
        .lean();

        res.render('negociaciones', {
            partida,
            miClub: partida.clubSeleccionado,
            ofertasEnviadas,
            ofertasRecibidas
        });

    } catch (error) {
        console.error("Error en vista negociaciones:", error);
        res.status(500).send("Error interno");
    }
});

const esRangoValido = (valorMin, valorMax, min, max) => {
    if (valorMin > valorMax) return false;
    if (valorMin < min) return false;
    if (valorMax > max) return false;
    return true;
}
// búsqueda manual traspasos
clubRouter.get('/traspasos/buscar', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        const partida = await partidasDAO.obtenerPartidaPorId(partidaId);
        const filtros = req.query;

        // Ejecutamos las consultas iniciales en paralelo para mejorar el rendimiento
        const [ligas, filial, clubUsuario] = await Promise.all([
            Competicion.find({ tipo: 'liga', partidaId: partida._id }).select('nombre').lean(),
            Club.findOne({ clubMatriz: partida.clubSeleccionado }).select('_id'),
            Club.findById(partida.clubSeleccionado)
                .populate('empleados')
                .populate({
                    path: 'listaObjetivos',
                    populate: { path: 'clubActual', select: 'nombre escudo' }
                })
        ]);

        if (!clubUsuario) return res.status(404).send("Club del usuario no encontrado");

        // Cargar clubes (excluyendo usuario y filial)
        const clubes = await Club.find({
            _id: { 
                $ne: partida.clubSeleccionado,
                $not: { $eq: filial ? filial._id : null }
            },
            partidaId: partida._id,
        }).lean();

        const ojeadores = clubUsuario.empleados.filter(emp => emp.tipo === 'ojeador');

        // Función auxiliar local para evitar repetir el res.render en caso de error de rango
        const renderizarConError = (mensajeError) => {
            return res.render('traspasos', {
                partida,
                clubUsuario,
                ojeadores,
                ligas,  
                clubes,
                listaObjetivos: clubUsuario.listaObjetivos,
                errorFiltros: mensajeError
            });
        };

        // Construcción de la Query de MongoDB
        let mongoQuery = { 
            partidaId: partidaId,
            clubActual: { $nin: [str(partida.clubSeleccionado), filial?._id].filter(Boolean) }
        };

        if (filtros.query) mongoQuery.nombre = { $regex: filtros.query, $options: 'i' };
        
        if (filtros.clubId && filtros.clubId !== "") {
            mongoQuery.clubActual = filtros.clubId;
        } else if (filtros.liga && filtros.liga !== "") {
            const clubesEnLiga = await Club.find({ 
                competiciones: filtros.liga,
                _id: { $ne: partida.clubSeleccionado, $not: { $eq: filial ? filial._id : null } }
            }).select('_id').lean();
            
            mongoQuery.clubActual = { $in: clubesEnLiga.map(c => c._id) };
        }

        if (filtros.posicion) mongoQuery.posicionPrincipal = filtros.posicion;
        if (filtros.estado) mongoQuery.estadoMercado = filtros.estado;
        
        // Validación de Edad
        if (filtros.edadMin || filtros.edadMax) {
            mongoQuery.edad = {};
            const valorMin = filtros.edadMin ? parseInt(filtros.edadMin) : 0;
            const valorMax = filtros.edadMax ? parseInt(filtros.edadMax) : 100;
            
            if (!esRangoValido(valorMin, valorMax, 0, 100)) {
                return renderizarConError('El valor de edad introducido está fuera del rango');
            }
            if (filtros.edadMin) mongoQuery.edad.$gte = valorMin;
            if (filtros.edadMax) mongoQuery.edad.$lte = valorMax;
        }

        // Validación de Valor de Mercado
        if (filtros.valorMin || filtros.valorMax) {
            mongoQuery.valorMercado = {};
            const valorMin = filtros.valorMin ? parseInt(filtros.valorMin) : 0;
            const valorMax = filtros.valorMax ? parseInt(filtros.valorMax) : 1000000000;
            
            if (!esRangoValido(valorMin, valorMax, 0, 1000000000)) {
                return renderizarConError('El valor de mercado introducido está fuera del rango');
            }
            if (filtros.valorMin) mongoQuery.valorMercado.$gte = valorMin;
            if (filtros.valorMax) mongoQuery.valorMercado.$lte = valorMax;
        }

        // Mapeo dinámico de Atributos
        const mapaAtributos = [
            ['reg', 'atributos.habilidad.regate'], ['contBal', 'atributos.habilidad.controlBalon'], ['des', 'atributos.habilidad.desmarques'],
            ['def', 'atributos.tiro.definicion'], ['potTir', 'atributos.tiro.potenciaTiro'], ['tirLej', 'atributos.tiro.tiroLejano'],
            ['fal', 'atributos.tiro.lanzamientoFaltas'], ['pen', 'atributos.tiro.lanzamientoPenaltis'], ['remCa', 'atributos.tiro.remateCabeza'],
            ['pasCor', 'atributos.pase.paseCorto'], ['pasLar', 'atributos.pase.paseLargo'], ['vis', 'atributos.pase.vision'], ['cen', 'atributos.pase.centros'],
            ['mar', 'atributos.defensa.marcaje'], ['ent', 'atributos.defensa.entradas'], ['int', 'atributos.defensa.intercepciones'],
            ['desp', 'atributos.defensa.despejes'], ['dueAr', 'atributos.defensa.duelosAereos'], ['col', 'atributos.defensa.colocacion'],
            ['vel', 'atributos.fisico.velocidad'], ['ace', 'atributos.fisico.aceleracion'], ['agi', 'atributos.fisico.agilidad'],
            ['fue', 'atributos.fisico.fuerza'], ['res', 'atributos.fisico.resistencia'], ['equi', 'atributos.fisico.equilibrio'], ['salt', 'atributos.fisico.salto'],
            ['conc', 'atributos.mental.concentracion'], ['lid', 'atributos.mental.liderazgo'], ['agre', 'atributos.mental.agresividad'],
            ['mot', 'atributos.mental.motivacion'], ['compBaPre', 'atributos.mental.composturaBajoPresion'],
            ['ref', 'atributos.portero.reflejos'], ['para', 'atributos.portero.paradas'], ['est', 'atributos.portero.estirada'],
            ['jueAr', 'atributos.portero.juegoAereo'], ['unoVSuno', 'atributos.portero.unoContraUno'], ['bloc', 'atributos.portero.blocaje'],
            ['saq', 'atributos.portero.saque'], ['comu', 'atributos.portero.comunicacion'], ['penal', 'atributos.portero.penales']
        ];

        for (const [prefijo, rutaDB] of mapaAtributos) {
            const minVal = filtros[`${prefijo}Min`];
            const maxVal = filtros[`${prefijo}Max`];

            if (minVal || maxVal) {
                mongoQuery[rutaDB] = {};
                const valorMin = minVal ? parseInt(minVal) : 0;
                const valorMax = maxVal ? parseInt(maxVal) : 99;

                if (!esRangoValido(valorMin, valorMax, 0, 99)) {
                    return renderizarConError('El atributo introducido está fuera del rango (0-99)');
                }
                if (minVal) mongoQuery[rutaDB].$gte = valorMin;
                if (maxVal) mongoQuery[rutaDB].$lte = valorMax;
            }
        }

        // Búsqueda de jugadores
        const jugadoresEncontrados = await Jugador.find(mongoQuery).populate('clubActual');

        res.type('html');
        return res.render('resultados-busqueda', {
            jugadores: jugadoresEncontrados,
            partida,
            clubUsuario 
        });

    } catch (err) {
        console.error("Error en la búsqueda de traspasos:", err);
        return res.status(500).send("Error en la búsqueda");
    }
});

clubRouter.post('/listaObjetivos/aniadir/:tipo/:id', requireLogin, async (req, res) => {
    try {
        const esEmpleado = (req.params.tipo === 'empleado') ? Empleado : Jugador;
        const esListaEmpleados = (req.params.tipo === 'empleado') ? 'listaObjetivosEmpleados' : 'listaObjetivos';
        
        const entidad = await esEmpleado.findById(req.params.id);
        if (!entidad || !esDeMiPartida(req, entidad)) return res.status(403).json({ success: false, message: 'No pertenece a tu partida' });
        const partida = await partidasDAO.obtenerPartidaPorId(entidad.partidaId);
        const clubSeleccionado = await clubesDAO.buscarClubPorId(partida.clubSeleccionado);
        
        await clubesDAO.actualizarClub(clubSeleccionado, {
            $addToSet: { [esListaEmpleados]: entidad._id }
        });

        res.json({ success: true });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});
clubRouter.post('/listaObjetivos/quitar/:tipo/:id', requireLogin, async (req, res) => {
    try {
        const esEmpleado = (req.params.tipo === 'empleado') ? Empleado : Jugador;
        const esListaEmpleados = (req.params.tipo === 'empleado') ? 'listaObjetivosEmpleados' : 'listaObjetivos';
        
        const entidad = await esEmpleado.findById(req.params.id);
        if (!entidad || !esDeMiPartida(req, entidad)) return res.status(403).json({ success: false, message: 'No pertenece a tu partida' });
        const partida = await partidasDAO.obtenerPartidaPorId(entidad.partidaId);
        const clubSeleccionado = await clubesDAO.buscarClubPorId(partida.clubSeleccionado);
        
        await clubesDAO.actualizarClub(clubSeleccionado, {
            $pull: { [esListaEmpleados]: entidad._id }
        });

        res.json({ success: true });
    } catch (error) {
        res.json({ success: false, message: error.message });
    }
});

clubRouter.get('/objetivo/detalleTraspaso/:id', requireLogin, async (req, res) => {
    try {
        const { id } = req.params;

        let objetivo = await Jugador.findById(id).populate('clubActual').lean();
        let tipo = 'jugador';

        if (!objetivo) {
            objetivo = await Empleado.findById(id).populate('clubActual').lean();
            tipo = 'empleado';
        }

        if (!objetivo || !esDeMiPartida(req, objetivo)) {
            return res.status(404).json({ success: false, message: "No se encontró el perfil" });
        }

        const partida = await Partida.findById(objetivo.partidaId)
                                           .populate('clubSeleccionado')
                                           .lean();
        const miClubId = partida.clubSeleccionado._id;
        const negActiva = await Negociacion.findOne({ 
            objetivoId: id, 
            clubEmisor: miClubId, 
            finalizada: false 
        }).lean();
        const precioAceptado = negActiva && negActiva.basicoAceptado === true;
        const precioContratoAceptado = negActiva && negActiva.basicoContratoAceptado === true;
        // Precio y sueldo orientativos, ya con el efecto de tu Director Deportivo
        let orientacion = null;
        if (tipo === 'jugador') {
            try {
                orientacion = await mercado.consultar(str(partida._id), str(miClubId), id, partida.fechaActual);
            } catch (error) {
                if (!error.esReglaDeMercado) throw error;
            }
        }
        res.json({
            success: true,
            orientacion,
            tipo: tipo,
            objetivo: objetivo,
            clubObjetivo: objetivo.clubActual || null,
            miClub: partida.clubSeleccionado,
            fechaActual: partida.fechaActual,
            basicoAceptado: precioAceptado, 
            basicoContratoAceptado: precioContratoAceptado, 
            ofertaPrevia: negActiva
        });

    } catch (error) {
        console.error("Error en detalleTraspaso:", error);
        res.status(500).json({ success: false, message: "Error interno del servidor" });
    }
});

clubRouter.get('/objetivo/detalleOfertaRecibida/:negociacionId', requireLogin, async (req, res) => {
    try {
        const { negociacionId } = req.params;

        const neg = await Negociacion.findById(negociacionId)
            .populate('objetivoId')
            .populate('clubEmisor')
            .lean();

        if (!neg || !esDeMiPartida(req, neg)) {
            return res.status(404).json({ success: false, message: "No se encontró la negociación" });
        }

        const partida = await Partida.findById(neg.partidaId)
            .populate('clubSeleccionado')
            .lean();

        res.json({
            success: true,
            negociacion: neg, 
            objetivo: neg.objetivoId, 
            clubEmisor: neg.clubEmisor,
            miClub: partida.clubSeleccionado,
            fechaActual: partida.fechaActual
        });

    } catch (error) {
        console.error("Error en detalleOfertaRecibida:", error);
        res.status(500).json({ success: false, message: "Error interno del servidor" });
    }
});


module.exports = clubRouter;