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
const InformeOjeo = require('../models/informeOjeo');
const B = require('../config/balance');
const { isValidObjectId } = require('mongoose');
const ROLES = require('../config/roles');
const { repEfectivaFilial, huecosFilial, indemnizacion, filialDe } = require('../service/staffFilial');

// Club del usuario (la partida puede traerlo poblado o como id)
const idClubUsuario = (partida) => (partida.clubSeleccionado && partida.clubSeleccionado._id) || partida.clubSeleccionado;

// IDs de clubes cuyo staff gestiona el usuario: su club y, si dirige una MATRIZ, también su filial/cantera.
// Si dirige un FILIAL solo ve su staff (lo gestiona la IA del club matriz).
const clubesGestionables = async (partida) => {
    const id = idClubUsuario(partida);
    const club = await Club.findById(id).select('esFilial').lean();
    const ids = [id];
    if (club && !club.esFilial) {
        const fs = await Club.find({ partidaId: partida._id, clubMatriz: id, esFilial: true }).select('_id').lean();
        ids.push(...fs.map((f) => f._id));
    }
    return { ids, esFilial: !!(club && club.esFilial) };
};

// Contratar, despedir y mandar de misión solo si el usuario dirige un club MATRIZ (en un filial lo hace la IA de la matriz)
const requireMatriz = async (req, res, next) => {
    try {
        const partida = await partidasDAO.obtenerPartidaPorId(req.session.partidaId);
        if (!partida) return res.status(404).json({ success: false, message: 'Partida no encontrada' });
        const { esFilial } = await clubesGestionables(partida);
        if (esFilial) return res.status(403).json({ success: false, message: 'El staff del filial lo gestiona la IA del club matriz' });
        next();
    } catch (err) {
        res.status(500).json({ success: false, message: 'No se pudo comprobar el club' });
    }
};

// El empleado debe ser de la partida en sesión y, con soloMiClub, de tu club
const comprobarEmpleado = (soloMiClub = false) => async (req, res, next) => {
    try {
        const { partidaId } = req.session;
        const p = req.params;
        const filtro = { _id: p.id || p.empleadoId || p.ojeadorId || req.body?.ojeadorId, partidaId };
        if (partidaId && soloMiClub) {
            const partida = await partidasDAO.obtenerPartidaPorId(partidaId);
            filtro.clubActual = { $in: (await clubesGestionables(partida)).ids };   // tu club y, si es matriz, su filial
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
        const filial = await filialDe(Club, partida._id, partida.clubSeleccionado);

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

        // ----- Staff de la cantera / filial (solo si el usuario dirige una MATRIZ) -----
        // Si dirige un FILIAL no hay apartado de cantera: el usuario es su entrenador principal y la IA de la matriz gestiona el resto.
        const esFilial = clubUsuario.esFilial === true;
        let staffFilial = [], vacantesFilial = [], candidatosFilial = [], paisesOjeo = [];
        if (!esFilial && filial) {
            const rep = repEfectivaFilial(filial, clubUsuario);
            const staffDocs = await Empleado.find({ partidaId: partida._id, clubActual: filial._id }).lean();
            // Mismo estado de negociación que en la lista principal: permite "Renovar" desde la pestaña del filial
            staffFilial = staffDocs.map(e => {
                e.negociacionActiva = negociacionesActivas.find(n => n.objetivoId.toString() === e._id.toString());
                return prepararEmpleado(e, partida.fechaActual);
            });
            const huecos = huecosFilial(rep, staffDocs);
            const etiqueta = t => CARGOS[t] || ROLES[t].etiqueta;
            vacantesFilial = Object.keys(huecos).map(etiqueta);
            if (Object.keys(huecos).length) {
                const libres = await Empleado.find({ partidaId: partida._id, clubActual: null, estado: 'libre', tipo: { $in: Object.keys(huecos) } }).limit(300).lean();
                candidatosFilial = libres.map(e => prepararEmpleado(e, partida.fechaActual))
                    .sort((a, b) => (b.calidad ?? 0) - (a.calidad ?? 0)).slice(0, 40);
            }
            paisesOjeo = (await Club.distinct('pais', { partidaId: partida._id, esFilial: { $ne: true } })).sort();
        }

        res.type('html');
        return res.render('empleados', {
            partida,
            empleados: empleadosConEstado.map(e => prepararEmpleado(e, partida.fechaActual)),
            // El entrenador principal es el propio usuario: nunca es un puesto vacante
            vacantes: Object.keys(CARGOS).filter(t => ROLES[t] && t !== 'entrenadorPrincipal' && !clubUsuario.empleados.some(e => e.tipo === t)
                && (!esFilial || ROLES[t].cantidad(repEfectivaFilial(clubUsuario, null), true, true) > 0)).map(t => CARGOS[t]),
            esFilial, filial, staffFilial, vacantesFilial, candidatosFilial, paisesOjeo,
            costes: { prima: B.STAFF_FILIAL.PRIMA_FICHAJE_PCT, mision: B.MISIONES.DURACION, aniosContrato: B.STAFF_FILIAL.ANIOS_CONTRATO },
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

empleadoRouter.post('/empleados/despedir/:id', requireLogin, comprobarEmpleado(true), requireMatriz, async (req, res) => {
    try {
        const emp = await Empleado.findById(req.params.id).lean();
        const clubEmp = emp && emp.clubActual ? await Club.findById(emp.clubActual).select('esFilial').lean() : null;
        if (clubEmp && clubEmp.esFilial) {
            // Staff del filial: el despido (indemnización) lo paga la caja del club matriz
            const partida = await partidasDAO.obtenerPartidaPorId(req.session.partidaId);
            const coste = indemnizacion(emp, partida.fechaActual);
            if (coste > 0) {
                const r = await Club.updateOne({ _id: idClubUsuario(partida), presupuestoTraspasos: { $gte: coste } }, { $inc: { presupuestoTraspasos: -coste } });
                if (acertados(r) !== 1) return res.status(400).send('Fondos insuficientes para pagar la indemnización');
            }
            await empleadosDAO.eliminarEmpleado(req.params.id);
            await Club.updateOne({ _id: emp.clubActual }, { $pull: { empleados: emp._id } });
            if (emp.salario) await Club.updateOne({ _id: idClubUsuario(partida) }, { $inc: { presupuestoSalarios: emp.salario } });   // libera su margen salarial
            return res.status(200).send(coste > 0 ? `Empleado despedido (indemnización: ${coste.toLocaleString('es-ES')} €)` : 'Empleado despedido');
        }
        await empleadosDAO.eliminarEmpleado(req.params.id);
        res.status(200).send('Empleado despedido');
    } catch (err) {
        res.status(500).send('No se pudo despedir al empleado');
    }
});

// Contratar un agente libre para el staff del FILIAL (paga la caja del club matriz una prima sobre su salario anual)
empleadoRouter.post('/empleados/filial/contratar/:id', requireLogin, requireMatriz, async (req, res) => {
    try {
        const partida = await partidasDAO.obtenerPartidaPorId(req.session.partidaId);
        const matriz = await Club.findById(idClubUsuario(partida)).select('reputacion presupuestoSalarios').lean();
        const filial = matriz && await filialDe(Club, partida._id, matriz._id);
        if (!filial) return res.status(404).json({ success: false, message: 'Tu club no tiene filial ni cantera' });
        if (!isValidObjectId(req.params.id)) return res.status(404).json({ success: false, message: 'Empleado no encontrado' });

        const emp = await Empleado.findOne({ _id: req.params.id, partidaId: partida._id, clubActual: null, estado: 'libre' }).lean();
        if (!emp || !ROLES[emp.tipo]) return res.status(404).json({ success: false, message: 'Empleado no disponible' });

        const staff = await Empleado.find({ partidaId: partida._id, clubActual: filial._id }).select('tipo').lean();
        if (!huecosFilial(repEfectivaFilial(filial, matriz), staff)[emp.tipo]) {
            return res.status(400).json({ success: false, message: 'El filial no tiene esa vacante' });
        }

        const [aMin, aMax] = B.STAFF_FILIAL.ANIOS_CONTRATO;
        const anios = Math.min(aMax, Math.max(aMin, parseInt(req.body.anios, 10) || 2));
        const prima = Math.round((emp.salario || 0) * B.STAFF_FILIAL.PRIMA_FICHAJE_PCT);
        // Igual que en la negociación de empleados: la prima sale de la caja y el sueldo consume margen salarial de la matriz
        const sueldo = emp.salario || 0;
        const cobro = await Club.updateOne(
            { _id: matriz._id, presupuestoTraspasos: { $gte: prima }, presupuestoSalarios: { $gte: sueldo } },
            { $inc: { presupuestoTraspasos: -prima, presupuestoSalarios: -sueldo } });
        if (acertados(cobro) !== 1) return res.status(400).json({ success: false, message: 'Fondos o margen salarial insuficientes' });
        const fin = new Date(partida.fechaActual); fin.setFullYear(fin.getFullYear() + anios);
        // Atómico: solo un clic puede ficharlo
        const r = await Empleado.updateOne({ _id: emp._id, clubActual: null, estado: 'libre' }, { $set: { clubActual: filial._id, finContrato: fin } });
        if (acertados(r) !== 1) {
            await Club.updateOne({ _id: matriz._id }, { $inc: { presupuestoTraspasos: prima, presupuestoSalarios: sueldo } });
            return res.status(409).json({ success: false, message: 'El empleado ya no está disponible' });
        }
        await Club.updateOne({ _id: filial._id }, { $addToSet: { empleados: emp._id } });
        res.json({ success: true, prima });
    } catch (err) {
        res.status(500).json({ success: false, message: 'No se pudo contratar' });
    }
});

// ---------- Misiones de ojeo / cantera ----------
// La resolución (fechaRegreso → informe) la hace service/misionesOjeo.procesarDiaOjeo en el procesador diario.
const acertados = (r) => (r ? (r.matchedCount != null ? r.matchedCount : r.n != null ? r.n : 0) : 0);

// Ruta para mandar a misión
// Un ojeador cuyo clubActual es el filial busca promesas juveniles (15-17) para la cantera; el coste lo paga la matriz.
empleadoRouter.post('/ojeador/enviar-ojeador', requireLogin, comprobarEmpleado(true), requireMatriz, async (req, res) => {
  try {
        const { ojeadorId, pais, meses } = req.body;
        const ojeador = await empleadosDAO.buscarEmpleadoPorId(ojeadorId);
        const club = await clubesDAO.buscarClubPorId(ojeador.clubActual);
        const partida = await partidasDAO.obtenerPartidaPorId(club.partidaId);

        const D = B.MISIONES.DURACION;
        const duracion = Number(meses);
        if (!B.MISIONES.TIPOS.includes(ojeador.tipo)) {
            return res.status(400).json({ success: false, message: 'Este empleado no puede ir de misión' });
        }
        if (!Number.isInteger(duracion) || duracion < D.MIN_MESES || duracion > D.MAX_MESES || ojeador.estado !== 'libre') {
            return res.status(400).json({ success: false, message: 'Misión no válida' });
        }
        // El destino debe tener clubes en esta partida; si no, la misión volvería con las manos vacías
        const paisesJuego = await Club.distinct('pais', { partidaId: club.partidaId, esFilial: { $ne: true } });
        if (!pais || !paisesJuego.includes(pais)) {
            return res.status(400).json({ success: false, message: 'País no válido' });
        }

        const costeTotal = D.COSTE_MES * duracion;
        const pagadorId = club.esFilial && club.clubMatriz ? club.clubMatriz : club._id;   // la caja de la matriz paga las misiones del filial
        const pagador = await Club.findById(pagadorId).select('presupuestoTraspasos').lean();
        if (!pagador || pagador.presupuestoTraspasos < costeTotal) {
            return res.status(400).json({ success: false, message: "Fondos insuficientes" });
        }

        const fechaRegreso = new Date(partida.fechaActual);
        fechaRegreso.setMonth(fechaRegreso.getMonth() + duracion);

        // Atómico: si dos clics llegan a la vez, solo uno pasa de 'libre' a 'enMision' (y solo uno cobra)
        const r = await Empleado.updateOne({ _id: ojeadorId, estado: 'libre' }, {
            $set: { estado: 'enMision', paisDestino: pais, fechaRegreso, fechaInicioMision: partida.fechaActual }
        });
        if (acertados(r) !== 1) return res.status(400).json({ success: false, message: 'Misión no válida' });

        await clubesDAO.modificarPresupuesto(pagadorId, -costeTotal);

        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: "Error interno" });
    }
});


// Ruta para ver el último informe de un ojeador (sustituye a la búsqueda por Jugador.informeOrigen, campo que no existe en el schema)
empleadoRouter.get('/ojeador/informe/:ojeadorId', requireLogin, comprobarEmpleado(true), async (req, res) => {
    try {
        const ojeador = await Empleado.findById(req.params.ojeadorId);
        const informe = await InformeOjeo.findOne({
            partidaId: req.session.partidaId, empleadoId: ojeador._id, tipo: 'mision'
        }).sort({ fecha: -1 }).populate('hallazgos.jugador');
        const jugadores = informe ? informe.hallazgos.map(h => h.jugador).filter(Boolean) : [];
        if (informe && !informe.leido) { informe.leido = true; await informe.save(); }

        res.render('informe-cantera', { ojeador, jugadores, informe });
    } catch (err) {
        res.status(500).send("Error al cargar el informe");
    }
});

// Ruta para cancelar misión (solo si está en misión; el coste ya pagado no se devuelve)
empleadoRouter.post('/ojeador/cancelar', requireLogin, comprobarEmpleado(true), requireMatriz, async (req, res) => {
    try {
        const { ojeadorId } = req.body;
        const r = await Empleado.updateOne({ _id: ojeadorId, estado: 'enMision' }, {
            $set: { estado: 'libre', paisDestino: null, fechaRegreso: null, fechaInicioMision: null }
        });
        if (acertados(r) !== 1) return res.status(400).json({ success: false, message: 'El empleado no está en misión' });
        res.json({ success: true, message: "Misión cancelada" });
    } catch (err) {
        res.status(500).json({ success: false, error: "No se pudo cancelar" });
    }
});

// ---------- Radar del club: informes de ojeo (JSON) ----------
const comprobarInforme = async (req, res, next) => {
    try {
        const { informeId } = req.params;
        if (!isValidObjectId(informeId)) return res.status(404).json({ success: false, message: 'Informe no encontrado' });
        const partida = await partidasDAO.obtenerPartidaPorId(req.session.partidaId);
        const informe = await InformeOjeo.findOne({ _id: informeId, partidaId: req.session.partidaId, clubId: idClubUsuario(partida) });
        if (!informe) return res.status(404).json({ success: false, message: 'Informe no encontrado' });
        req.informe = informe; req.clubUsuarioId = idClubUsuario(partida);
        next();
    } catch (err) {
        res.status(500).json({ success: false, message: 'No se pudo comprobar el informe' });
    }
};

// Lista de informes del club del usuario (misiones y oportunidades mensuales)
empleadoRouter.get('/ojeo/informes', requireLogin, async (req, res) => {
    try {
        const partida = await partidasDAO.obtenerPartidaPorId(req.session.partidaId);
        if (!partida) return res.status(404).json({ success: false, message: 'Partida no encontrada' });
        const informes = await InformeOjeo.find({
            partidaId: req.session.partidaId, clubId: idClubUsuario(partida), archivado: { $ne: true }
        }).sort({ fecha: -1 }).limit(50)
          .populate('hallazgos.jugador', 'nombre edad nacionalidad posicionPrincipal valoracion potencial clubActual estadoClub')
          .lean();
        res.json({ success: true, informes });
    } catch (err) {
        res.status(500).json({ success: false, message: 'No se pudieron cargar los informes' });
    }
});

empleadoRouter.post('/ojeo/informes/:informeId/archivar', requireLogin, comprobarInforme, async (req, res) => {
    req.informe.archivado = true;
    await req.informe.save();
    res.json({ success: true });
});

// Añade un jugador recomendado a la lista de objetivos del club
empleadoRouter.post('/ojeo/informes/:informeId/objetivo/:jugadorId', requireLogin, comprobarInforme, async (req, res) => {
    try {
        const { jugadorId } = req.params;
        if (!req.informe.hallazgos.some(h => String(h.jugador) === jugadorId)) {
            return res.status(404).json({ success: false, message: 'El jugador no figura en este informe' });
        }
        await Club.updateOne({ _id: req.clubUsuarioId }, { $addToSet: { listaObjetivos: jugadorId } });
        res.json({ success: true });
    } catch (err) {
        res.status(500).json({ success: false, message: 'No se pudo añadir a objetivos' });
    }
});


module.exports = empleadoRouter;