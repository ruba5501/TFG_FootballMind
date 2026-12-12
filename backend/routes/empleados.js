const express = require('express');
const empleadoRouter = express.Router();
const Empleado = require('../models/empleado');
const clubesDAO = require('../daos/clubesDAO');
const empleadosDAO = require('../daos/empleadosDAO');
const partidasDAO = require('../daos/partidasDAO');
const Club = require('../models/club');
const Competicion = require('../models/competicion');
const Negociacion = require('../models/negociacion');
const { requireLogin } = require('../middleware/autenticacion');
const Jugador = require('../models/jugador');
const { prepararEmpleado, CARGOS } = require('../utils/vistaEmpleado');

// El empleado debe ser de la partida en sesión y, con soloMiClub, de tu club
const comprobarEmpleado = (soloMiClub = false) => async (req, res, next) => {
    try {
        const { partidaId } = req.session;
        const p = req.params;
        const filtro = { _id: p.id || p.empleadoId || p.ojeadorId || req.body?.ojeadorId, partidaId };
        if (partidaId && soloMiClub) {
            filtro.clubActual = (await partidasDAO.obtenerPartidaPorId(partidaId)).clubSeleccionado;
        }
        if (!partidaId || !filtro._id || !(await Empleado.exists(filtro))) {
            return res.status(404).json({ success: false, message: 'Empleado no encontrado' });
        }
        next();
    } catch (err) {
        res.status(500).json({ success: false, message: 'No se pudo comprobar el empleado' });
    }
};

const grupos = {
    "Preparadores": ['preparadorFisico', 'preparadorTecnico', 'preparadorTactico', 'preparadorPorteros'],
    "Médicos y Salud": ['psicologo', 'medico', 'fisio'],
    "Ojeadores": ['ojeador'],
    "Cantera": ['ojeadorCantera', 'entrenadorCantera'],
    "Equipo Técnico": ['entrenadorPrincipal', 'segundoEntrenador'],
    "Dirección": ['directorDeportivo', 'directorFinanciero', 'jefeOjeadores']
};

empleadoRouter.post('/empleados', requireLogin, async (req, res) => {
  try {
    const empleado = new Empleado({ ...req.body, partidaId: req.session.partidaId });
    const guardado = await empleado.save();
    res.json(guardado);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

empleadoRouter.get('/buscarEmpleado/:id', requireLogin, comprobarEmpleado(), async (req, res) => {
  try {
    const empleado = await Empleado.findById(req.params.id);
    if (!empleado) return res.status(404).json({ error: 'Empleado no encontrado' });
    res.json(empleado);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

empleadoRouter.get('/empleados', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        if (!partidaId) {
            return res.redirect('/partidas'); 
        }

        // Obtener los datos de la partida actual
        const partida = await partidasDAO.obtenerPartidaPorId(partidaId);
        if (!partida) {
            return res.status(404).send("Partida no encontrada");
        }

        // Cargar ligas de la partida actual
        const ligas = await Competicion.find({ 
            tipo: 'liga',
            partidaId: partida._id,
        }).select('nombre').lean();

        // Buscar posibles clubes filiales para excluirlos de la lista general
        const filial = await Club.findOne({ clubMatriz: partida.clubSeleccionado }).select('_id');

        // Cargar los clubes rivales de la misma partida
        const clubes = await Club.find({
            _id: { 
                $ne: partida.clubSeleccionado,
                $not: { $eq: filial ? filial._id : null }
            },
            partidaId: partida._id,
        }).lean();

        // Cargar el club del usuario con sus empleados y su lista de objetivos
        const clubUsuario = await Club.findById(partida.clubSeleccionado)
            .populate('empleados')
            .populate({
                path: 'listaObjetivosEmpleados',
                populate: { path: 'clubActual', select: 'nombre escudo' }
            });

        if (!clubUsuario) {
            return res.status(404).send("Club del usuario no encontrado");
        }

        // Cargar las negociaciones de empleados en curso
        const negociacionesActivas = await Negociacion.find({
            clubEmisor: partida.clubSeleccionado,
            tipoObjetivo: 'Empleado', 
            finalizada: false
        }).lean();

        // Mapear la lista de objetivos inyectando si tienen una negociación activa
        const listaConEstado = clubUsuario.listaObjetivosEmpleados.map(obj => {
            const objetivo = typeof obj.toObject === 'function' ? obj.toObject() : obj; 
            objetivo.negociacionActiva = negociacionesActivas.find(n => 
                n.objetivoId.toString() === objetivo._id.toString()
            );
            return objetivo;
        });
        
        // Construir filtros para el buscador (por defecto busca los del club del usuario)
        const filtros = {
            nombre: req.query.nombre,
            estado: req.query.estado,
            clubActual: partida.clubSeleccionado,
            atributos: {}
        };

        // Si el usuario filtra específicamente por desempleados, quitamos la restricción de su club
        if (req.query.estado === 'libre') {
            delete filtros.clubActual;
        }

        // Buscar empleados aplicando los filtros y mapearles su estado de negociación
        const empleados = await empleadosDAO.buscarEmpleados(filtros);
        const empleadosConEstado = empleados.map(emp => {
            const empleadoObj = typeof emp.toObject === 'function' ? emp.toObject() : emp;
            
            empleadoObj.negociacionActiva = negociacionesActivas.find(n => 
                n.objetivoId.toString() === empleadoObj._id.toString()
            );
            return empleadoObj;
        });

        res.type('html');
        return res.render('empleados', {
            partida,
            empleados: empleadosConEstado.map(e => prepararEmpleado(e, partida.fechaActual)),
            // El entrenador principal es el propio usuario: nunca es un puesto vacante
            vacantes: Object.keys(CARGOS).filter(t => t !== 'entrenadorPrincipal' && !clubUsuario.empleados.some(e => e.tipo === t)).map(t => CARGOS[t]),
            grupos, 
            ligas: ligas,  
            clubes: clubes,
            listaObjetivos: listaConEstado,
            errorFiltros: req.query.error ? 'Revisa los rangos de edad y atributos' : null
        });

    } catch (err) {
        console.error("Error crítico en GET /empleados:", err);
        return res.status(500).send("Error al cargar los empleados");
    }
});

const esRangoValido = (valorMin, valorMax, min, max) => {
    if (valorMin > valorMax) return false;
    if (valorMin < min) return false;
    if (valorMax > max) return false;
    return true;
}

empleadoRouter.get('/empleados/buscar', requireLogin, async (req, res) => {
    try {
        const partidaId = req.session.partidaId;
        if (!partidaId) return res.redirect('/partidas');

        const partida = await partidasDAO.obtenerPartidaPorId(partidaId);
        if (!partida) return res.status(404).send("Partida no encontrada");

        const filtros = req.query;

        // Consultas iniciales optimizadas en paralelo
        const [ligas, filial, clubUsuario] = await Promise.all([
            Competicion.find({ tipo: 'liga', partidaId: partida._id }).select('nombre').lean(),
            Club.findOne({ clubMatriz: partida.clubSeleccionado }).select('_id'),
            Club.findById(partida.clubSeleccionado)
                .populate('empleados')
                .populate({
                    path: 'listaObjetivosEmpleados',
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

        const renderizarConError = () => res.redirect('/empleados?error=rango');

        // Construcción de la Query de MongoDB
        let mongoQuery = { 
            partidaId: partidaId,
            clubActual: { 
                $ne: partida.clubSeleccionado,
                $not: { $eq: filial ? filial._id : null }
            }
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

        if (filtros.cargo) mongoQuery.tipo = filtros.cargo;
        // "Con/Sin equipo" se refiere al club, no al estado de misión
        if (filtros.estado === 'libre') mongoQuery.clubActual = null;
        if (filtros.estado === 'transferible' && !filtros.clubId && !filtros.liga) {
            mongoQuery.clubActual = { $nin: [null, partida.clubSeleccionado, filial?._id].filter(x => x !== undefined) };
        }
        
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

        // Mapeo dinámico de Atributos de los Empleados
        const mapaAtributos = [
            ['nivFis', 'atributos.nivelFisico'],
            ['nivTec', 'atributos.nivelTecnico'],
            ['nivTac', 'atributos.nivelTactico'],
            ['nivPor', 'atributos.nivelPortero'],
            ['nivPsi', 'atributos.nivelPsicologico'],
            ['nivMed', 'atributos.nivelMedico'],
            ['nivRec', 'atributos.nivelRecuperacion'],
            ['nivPrevLes', 'atributos.nivelPrevencionLesiones'],
            ['nivDet', 'atributos.nivelDeteccion'],
            ['nivCan', 'atributos.nivelCantera'],
            ['nivMot', 'atributos.motivacion'],
            ['nivDesJov', 'atributos.desarrolloJovenes'],
            ['nivRep', 'atributos.reputacion'],
            ['nivExp', 'atributos.experiencia']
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

        // Búsqueda de empleados
        const empleadosEncontrados = await Empleado.find(mongoQuery).populate('clubActual');

        res.type('html');
        return res.render('resultadosBusquedaEmpleados', {
            empleados: empleadosEncontrados,
            partida,
            clubUsuario
        });

    } catch (err) {
        console.error("Error en la búsqueda de empleados:", err);
        return res.status(500).send("Error en la búsqueda");
    }
});

empleadoRouter.get('/empleado/detalle/:empleadoId', requireLogin, comprobarEmpleado(), async (req, res) => {
    try {
        const empleado = await empleadosDAO.buscarEmpleadoPorId(req.params.empleadoId);   
        const club = await clubesDAO.buscarClubPorId(empleado.clubActual);
        const partida = await partidasDAO.obtenerPartidaPorId(empleado.partidaId);
        const clubSeleccionado = await clubesDAO.buscarClubPorId(partida.clubSeleccionado);     
        const estaEnListaObjetivos = clubSeleccionado.listaObjetivosEmpleados.some(objId => 
            objId.equals(empleado._id)
        ); 
        res.render('partials/detalleEmpleado', { 
            empleado,
            layout: false,
            club,
            clubSeleccionado,
            estaEnListaObjetivos
        });
    } catch (err) {
        res.status(500).send("Error al obtener detalles");
    }
});

empleadoRouter.get('/empleado/atributos/:id', requireLogin, comprobarEmpleado(), async (req, res) => {
    try {
        const empleado = await empleadosDAO.buscarEmpleadoPorId(req.params.id);        
        const partida = await partidasDAO.obtenerPartidaPorId(req.session.partidaId);
        const propio = String(empleado.clubActual?._id || empleado.clubActual) === String(partida.clubSeleccionado);
        res.render('partials/fichaEmpleado', { empleado, propio, v: prepararEmpleado(empleado, partida.fechaActual), layout: false });
    } catch (error) {
        res.status(500).send("Error");
    }
});

empleadoRouter.post('/empleados/despedir/:id', requireLogin, comprobarEmpleado(true), async (req, res) => {
    await empleadosDAO.eliminarEmpleado(req.params.id);
    res.status(200).send('Empleado despedido');
});

// Ruta para mandar a misión
empleadoRouter.post('/ojeador/enviar-ojeador', requireLogin, comprobarEmpleado(true), async (req, res) => {
  try {
        const { ojeadorId, pais, meses } = req.body;
        const ojeador = await empleadosDAO.buscarEmpleadoPorId(ojeadorId);
        const club = await clubesDAO.buscarClubPorId(ojeador.clubActual);
        const partida = await partidasDAO.obtenerPartidaPorId(club.partidaId);

        const duracion = Number(meses);
        if (!Number.isInteger(duracion) || duracion < 1 || duracion > 24 || ojeador.estado === 'enMision') {
            return res.status(400).json({ success: false, message: 'Misión no válida' });
        }

        const costePorMes = 35000;
        const costeTotal = costePorMes * meses;
      
        if (club.presupuestoTraspasos < costeTotal) {
            return res.status(400).json({ success: false, message: "Fondos insuficientes" });
        }

        const fechaRegreso = new Date(partida.fechaActual);
        fechaRegreso.setMonth(fechaRegreso.getMonth() + parseInt(meses));

        await empleadosDAO.actualizarEmpleado(ojeadorId, {
            estado: 'enMision',
            paisDestino: pais,
            fechaRegreso: fechaRegreso,
            fechaInicioMision: partida.fechaActual
        });

        await clubesDAO.modificarPresupuesto(club._id, -costeTotal);

        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: "Error interno" });
    }
});


// Ruta para ver el informe
empleadoRouter.get('/ojeador/informe/:ojeadorId', requireLogin, comprobarEmpleado(true), async (req, res) => {
    try {
        const ojeador = await Empleado.findById(req.params.ojeadorId);
        const jugadoresEncontrados = await Jugador.find({ 
            informeOrigen: ojeador._id 
        });

        res.render('informe-cantera', { 
            ojeador, 
            jugadores: jugadoresEncontrados 
        });
    } catch (err) {
        res.status(500).send("Error al cargar el informe");
    }
});

// Ruta para cancelar misión
empleadoRouter.post('/ojeador/cancelar', requireLogin, comprobarEmpleado(true), async (req, res) => {
    try {
        const { ojeadorId } = req.body;
        await Empleado.findByIdAndUpdate(ojeadorId, { 
            estado: 'libre', 
            paisDestino: null, 
            fechaRegreso: null 
        });
        res.json({ success: true, message: "Misión cancelada" });
    } catch (err) {
        res.status(500).json({ success: false, error: "No se pudo cancelar" });
    }
});


module.exports = empleadoRouter;