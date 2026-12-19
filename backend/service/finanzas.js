// Economía del club (persistencia y orquestación). CAJA = club.presupuestoTraspasos (la misma cifra que
// gasta tu mercado), así no hay dos saldos que se desincronicen. Puede quedar en negativo: números rojos.
// Las reglas del modelo viven en economiaClub.js (puro); aquí solo se carga, se liquida y se guarda.
const Club = require('../models/club');
const Jugador = require('../models/jugador');
const Empleado = require('../models/empleado');
const Partido = require('../models/partido');
const Competicion = require('../models/competicion');
const { efectosFinanciero, deportivoDe, calidad, clamp } = require('./staff');
const E = require('./economiaClub');

const { suma, temporadaDe, claveMes, PREMIOS } = E;

/** Sueldo anual que paga `clubId` por un jugador, teniendo en cuenta las cesiones. */
function sueldoAsumido(j, clubId) {
    const salario = j.salario || 0;
    const id = String(clubId);
    const cedido = j.clubPropietario && String(j.clubPropietario) !== String(j.clubActual);
    if (!cedido) return String(j.clubActual) === id ? salario : 0;
    const parte = (j.cesion?.porcentajeSueldo ?? 100) / 100; // lo que paga el cesionario
    if (String(j.clubActual) === id) return salario * parte;
    return String(j.clubPropietario) === id ? salario * (1 - parte) : 0;
}

/** Posición en la liga, rendimiento frente a lo esperado y estrellas de cada club. */
function calcularEntornos(clubes, estrellas) {
    const grupos = new Map();
    for (const c of clubes) {
        if (!c.liga) continue;
        const k = String(c.liga);
        if (!grupos.has(k)) grupos.set(k, []);
        grupos.get(k).push(c);
    }
    const entornos = new Map();
    for (const [liga, grupo] of grupos) {
        const fila = c => c.statsTemporada?.find(s => String(s.competicionId) === liga) || {};
        const dif = c => (fila(c).gf || 0) - (fila(c).gc || 0);
        const n = grupo.length;
        const peso = clamp(grupo.reduce((t, c) => t + (fila(c).pj || 0), 0) / n / 10, 0, 1);   // al inicio la tabla aún no dice nada
        const tabla = [...grupo].sort((a, b) => (fila(b).puntos || 0) - (fila(a).puntos || 0) || dif(b) - dif(a));
        const porRep = [...grupo].sort((a, b) => (b.reputacion || 0) - (a.reputacion || 0));
        tabla.forEach((c, i) => {
            const esperada = c.expectativas?.posicionEsperada ?? porRep.indexOf(c) + 1;
            const norm = n > 1 ? 1 - i / (n - 1) : 0.5;
            entornos.set(String(c._id), {
                posicion: i + 1, total: n, posNorm: 0.5 + (norm - 0.5) * peso,
                rendimiento: n > 1 ? clamp((esperada - (i + 1)) / (n - 1) * 1.5, -1, 1) * peso : 0
            });
        });
    }
    for (const c of clubes) {
        const e = entornos.get(String(c._id)) || { posicion: null, total: 0, posNorm: 0.5, rendimiento: 0 };
        e.estrellas = estrellas.get(String(c._id)) || 0;
        e.estrellasEsperadas = Math.max(0, Math.round(((c.reputacion || 0) - 60) / 8));
        entornos.set(String(c._id), e);
    }
    return entornos;
}

/** Plantilla, cuerpo técnico y director financiero de cada club, con solo 3 consultas. */
async function cargarPartida(partidaId) {
    const [clubes, jugadores, empleados] = await Promise.all([
        Club.find({ partidaId }).lean(),
        Jugador.find({ partidaId, estadoClub: { $ne: 'retirado' } })
            .select('salario clubActual clubPropietario cesion valoracion').lean(),
        Empleado.find({ partidaId, clubActual: { $ne: null }, estado: { $ne: 'jubilado' } }).lean()
    ]);
    // Las canteras virtuales no tienen economía propia: la paga el club matriz
    const titular = new Map(clubes.map(c => [String(c._id), String(c.esCanteraVirtual && c.clubMatriz || c._id)]));
    const sueldosJ = new Map(), sueldosE = new Map(), financieros = new Map(), estrellas = new Map();
    const anotar = (mapa, clubId, v) => {
        const id = titular.get(String(clubId));
        if (id) mapa.set(id, (mapa.get(id) || 0) + v);
    };
    for (const j of jugadores) {
        for (const c of new Set([j.clubActual, j.clubPropietario].filter(Boolean).map(String))) anotar(sueldosJ, c, sueldoAsumido(j, c));
        if (j.clubActual && j.valoracion >= E.CFG.COSTE_ESTRELLA) anotar(estrellas, j.clubActual, 1);
    }
    for (const e of empleados) {
        anotar(sueldosE, e.clubActual, e.salario || 0);
        const actual = financieros.get(String(e.clubActual));
        if (e.tipo === 'directorFinanciero' && (!actual || calidad(e) > calidad(actual))) financieros.set(String(e.clubActual), e);
    }
    const sueldos = new Map([...titular.keys()].map(id => [id, (sueldosJ.get(id) || 0) + (sueldosE.get(id) || 0)]));
    const visibles = clubes.filter(c => !c.esCanteraVirtual);
    return { clubes: visibles, sueldos, sueldosJ, sueldosE, financieros, entornos: calcularEntornos(visibles, estrellas) };
}

/** Base de ingresos vigente: la guardada (modelo 2) o, en partidas antiguas, una recalibrada con el modelo nuevo. */
const baseDe = (club, sueldos) => club.finanzas?.modelo >= 2 && suma(club.finanzas.base) > 0
    ? club.finanzas.base : E.calibrarBase(club, sueldos, { forzar: true });

/**
 * Llamar cada día de juego: liquida el mes una sola vez por club.
 * `clubUsuarioId` importa porque el usuario cobra los patrocinios que firma y la CPU "lo normal".
 */
async function procesarMes(partidaId, fecha, clubUsuarioId = null) {
    const mes = claveMes(fecha), temporada = temporadaDe(fecha);
    if (!await Club.exists({ partidaId, esCanteraVirtual: { $ne: true }, 'finanzas.ultimoMes': { $ne: mes } })) return;
    const { clubes, sueldos, financieros, entornos } = await cargarPartida(partidaId);
    const ops = [];

    for (const c of clubes.filter(x => x.finanzas?.ultimoMes !== mes)) {
        const id = String(c._id), esUsuario = id === String(clubUsuarioId || '');
        const nueva = c.finanzas?.temporada !== temporada, migrado = c.finanzas?.modelo >= 2;
        const ef = efectosFinanciero(financieros.get(id));

        let base = baseDe(c, sueldos.get(id) || 0);
        if (migrado) {
            if (nueva) base = E.evolucionarBase(c, base);
            base = E.ajustarPorDivision(c, base);
        }
        const r = E.simularMes({ club: c, base, sueldos: sueldos.get(id) || 0, ef, entorno: entornos.get(id) || {}, fecha, esUsuario });
        const total = suma(base);
        const iny = E.inyeccionCapital(c, (c.presupuestoTraspasos || 0) + r.resultado, total, temporada);
        const ingresos = { ...r.ingresos, inyeccion: iny };

        const $set = {
            'finanzas.base': base, 'finanzas.ultimoMes': mes, 'finanzas.temporada': temporada, 'finanzas.modelo': 2,
            'finanzas.repRef': nueva || !migrado || c.finanzas?.repRef == null ? c.reputacion || 0 : c.finanzas.repRef,
            'finanzas.divisionRef': c.division || 1,
            'finanzas.ocupacionRef': c.finanzas?.ocupacionRef || r.detalle.ocupacionRef,
            'finanzas.mes': { ingresos, gastos: r.gastos },
            'aficion.ocupacionMedia': r.estado.ocupacion, 'aficion.moral': r.estado.moral
        };
        for (const a of E.AREAS) {
            $set[`infraestructuras.${a}`] = r.estado.infra[a].nivel;
            $set[`finanzas.progresoInfra.${a}`] = r.estado.infra[a].progreso;
        }
        // Contratos de patrocinio caducados
        for (const ranura of Object.keys(E.RANURAS)) {
            const k = c.finanzas?.patrocinio?.[ranura];
            if (k && new Date(k.fin) <= new Date(fecha)) $set[`finanzas.patrocinio.${ranura}`] = null;
        }
        const $inc = { presupuestoTraspasos: r.resultado + iny, deuda: -r.estado.amortizacion };
        for (const [grupo, valores] of [['ingresos', ingresos], ['gastos', r.gastos]]) {
            if (nueva) $set[`finanzas.${grupo}`] = valores;
            else for (const [k, v] of Object.entries(valores)) $inc[`finanzas.${grupo}.${k}`] = v;
        }
        if (iny) {
            $set['finanzas.inyectado'] = { temporada, importe: E.inyeccionUsada(c, temporada) + iny };
            // La propiedad ayuda, pero exige: pierdes paciencia (va ANTES del guardado principal, que fija ultimoMes)
            ops.push({ updateOne: { filter: { _id: c._id, 'finanzas.ultimoMes': { $ne: mes }, 'expectativas.paciencia': { $gte: 4 } }, update: { $inc: { 'expectativas.paciencia': -4 } } } });
        }
        ops.push({ updateOne: { filter: { _id: c._id, 'finanzas.ultimoMes': { $ne: mes } }, update: { $set, $inc } } });
    }
    if (ops.length) await Club.bulkWrite(ops, { ordered: true });
}

/** Llamar al cerrar una competición. `tipo`: liga, subcampeonLiga, copa, continental, ascenso. */
async function ingresarPremio(clubId, tipo, { extra = 0 } = {}) {
    if (!PREMIOS[tipo]) throw new Error(`Premio desconocido: ${tipo}`);
    const club = await Club.findById(clubId).lean();
    const importe = Math.round(suma(club?.finanzas?.base) * PREMIOS[tipo]) + extra;
    if (importe) await Club.updateOne({ _id: clubId }, { $inc: { presupuestoTraspasos: importe, 'finanzas.ingresos.premios': importe } });
    return importe;
}

/** Para el callback `alCoronar` del motor de competiciones. */
async function premiarCampeon(competicion, clubId) {
    const club = await Club.findById(clubId).select('finanzas.patrocinio').lean();
    if (competicion.tipo === 'copa') return ingresarPremio(clubId, 'copa', { extra: club ? E.bonusDe(club, 'copa') : 0 });
    const nombre = `${competicion.estadoFases?.formato} ${competicion.nombre}`;
    const menor = /sudamericana|europa[ _]?league|conference|conferencia/i.test(nombre);
    return ingresarPremio(clubId, menor ? 'continentalMenor' : 'continental');
}

/**
 * Llamar cada día: cuando una liga ya no tiene partidos pendientes, paga a campeón y subcampeón una sola vez
 * (desempata por diferencia de goles y goles a favor; en divisiones inferiores el campeón cobra el ascenso)
 * y liquida las primas de los patrocinadores por objetivos (liga, Europa, permanencia).
 */
async function premiarLigas(partidaId) {
    const ligas = await Competicion.find({ partidaId, tipo: 'liga' }).select('_id').lean();
    const pendientes = new Set((await Partido.distinct('competicionId', { partidaId, jugado: false })).map(String));

    for (const { _id } of ligas) {
        if (pendientes.has(String(_id))) continue;
        const ultimo = await Partido.findOne({ partidaId, competicionId: _id, jugado: true }).sort({ fecha: -1 }).select('fecha').lean();
        if (!ultimo) continue; // todavía sin calendario
        const clave = `${_id}:${new Date(ultimo.fecha).toISOString().slice(0, 10)}`;
        if (await Club.exists({ partidaId, 'finanzas.premioLiga': clave })) continue;

        const clubes = await Club.find({ partidaId, 'statsTemporada.competicionId': _id })
            .select('division statsTemporada finanzas.base finanzas.patrocinio').lean();
        const tabla = clubes
            .map(c => ({ c, s: c.statsTemporada.find(x => String(x.competicionId) === String(_id)) }))
            .filter(x => x.s.pj > 0)
            .sort((a, b) => b.s.puntos - a.s.puntos || (b.s.gf - b.s.gc) - (a.s.gf - a.s.gc) || b.s.gf - a.s.gf);
        if (tabla.length < 2) continue;

        const inferior = (tabla[0].c.division || 1) > 1;
        const premiados = inferior ? [['ascenso', tabla[0].c]] : [['liga', tabla[0].c], ['subcampeonLiga', tabla[1].c]];
        for (const [tipo, club] of premiados) {
            const importe = Math.round(suma(club.finanzas?.base) * PREMIOS[tipo]);
            if (!importe) continue;
            await Club.updateOne({ _id: club._id, 'finanzas.premioLiga': { $ne: clave } }, {
                $set: { 'finanzas.premioLiga': clave },
                $inc: { presupuestoTraspasos: importe, 'finanzas.ingresos.premios': importe }
            });
        }

        // Primas de patrocinio: cada club cobra una sola vez por final de liga
        const n = tabla.length, cupoEuropa = Math.min(6, Math.ceil(n * 0.3));
        for (const [i, { c }] of tabla.entries()) {
            const logros = [i === 0 && 'liga', i < cupoEuropa && 'europa', i < n - 3 && 'permanencia'].filter(Boolean);
            const prima = logros.reduce((t, k) => t + E.bonusDe(c, k, ultimo.fecha), 0);
            if (prima) await Club.updateOne({ _id: c._id, 'finanzas.bonusLiga': { $ne: clave } }, {
                $set: { 'finanzas.bonusLiga': clave },
                $inc: { presupuestoTraspasos: prima, 'finanzas.ingresos.premios': prima }
            });
        }
    }
}

/** Proyección de caja a 30 de junio. `salarioExtra` simula un fichaje antes de hacerlo. No cuenta premios ni primas. */
async function auditar(partidaId, clubId, fecha, { salarioExtra = 0, esUsuario = true } = {}) {
    const { clubes, sueldos, financieros, entornos } = await cargarPartida(partidaId);
    const club = clubes.find(c => String(c._id) === String(clubId));
    if (!club) return null;
    const id = String(club._id), actual = sueldos.get(id) || 0, ef = efectosFinanciero(financieros.get(id));
    const r = E.simularMes({ club, base: baseDe(club, actual), sueldos: actual + salarioExtra, ef, entorno: entornos.get(id) || {}, fecha, esUsuario });

    const hoy = new Date(fecha);
    const fin = new Date(Date.UTC(temporadaDe(fecha) + 1, 5, 30, 23, 59));
    const meses = (fin.getUTCFullYear() - hoy.getUTCFullYear()) * 12 + fin.getUTCMonth() - hoy.getUTCMonth()
        + (club.finanzas?.ultimoMes === claveMes(fecha) ? 0 : 1);
    const vence = f => f && new Date(f) <= fin;
    const comprometido = (club.pagosPendientes || []).filter(p => vence(p.fecha)).reduce((t, p) => t + (p.importe || 0), 0)
        + (club.variablesPendientes || []).filter(v => vence(v.fechaRevision)).reduce((t, v) => t + (v.importe || 0) * 0.5, 0);

    const cajaFinal = Math.round(club.presupuestoTraspasos + r.resultado * meses - comprometido);
    const ingresosMes = suma(r.ingresos);
    const ratioSalarial = clamp(ingresosMes ? r.gastos.sueldos / ingresosMes : 1, 0, 9);
    const nivel = cajaFinal < 0 ? 'critico' : ratioSalarial > 0.8 || cajaFinal < suma(r.gastos) * 2 ? 'riesgo' : 'ok';
    const mensajes = {
        critico: 'El club acabará la temporada en números rojos. Vende o reduce la masa salarial.',
        riesgo: 'Margen muy ajustado: cuidado con nuevos contratos.',
        ok: 'Las cuentas son viables.'
    };
    return { nivel, mensaje: mensajes[nivel], cajaActual: club.presupuestoTraspasos, cajaFinal, resultadoMensual: r.resultado,
        ratioSalarial: Math.round(ratioSalarial * 100), mesesRestantes: meses, detalleMensual: { ingresos: r.ingresos, gastos: r.gastos } };
}

/** Genera (una vez por temporada) las ofertas de patrocinio del club. Devuelve la lista vigente. */
async function asegurarOfertas(club, base, ef, fecha) {
    const temporada = temporadaDe(fecha);
    if (club.finanzas?.ofertasPatrocinio?.temporada === temporada) return club.finanzas.ofertasPatrocinio.lista || [];
    const lista = E.generarOfertas({ club, base, ef, temporada });
    await Club.updateOne({ _id: club._id }, { $set: { 'finanzas.ofertasPatrocinio': { temporada, lista } } });
    return lista;
}

const ETIQUETA_AREA = { entrenamiento: 'Centro de entrenamiento', cantera: 'Cantera', estadio: 'Estadio' };
const DESCRIPCION_PROPIEDAD = {
    socios: 'Club de socios: vives de lo que generas; nadie tapa un agujero.',
    sad: 'SAD: el consejo puede aportar capital limitado si hay pérdidas, a cambio de exigencia deportiva.',
    inversor: 'Inversor: aporta capital con más holgura, pero pierdes paciencia cada vez que lo necesitas.',
    'club-estado': 'Club-estado: respaldo amplio, con exigencia máxima y un tope anual estricto.'
};

/** Todos los datos del panel de Economía del club del usuario. */
async function panel(partidaId, clubId, fecha) {
    const { clubes, sueldos, sueldosJ, sueldosE, financieros, entornos } = await cargarPartida(partidaId);
    const club = clubes.find(c => String(c._id) === String(clubId));
    if (!club) return null;
    const id = String(club._id), temporada = temporadaDe(fecha);
    const sueldoTotal = sueldos.get(id) || 0, entorno = entornos.get(id) || {};
    const empFin = financieros.get(id), ef = efectosFinanciero(empFin), dd = await deportivoDe(partidaId, club._id);
    const base = baseDe(club, sueldoTotal), totalBase = suma(base), fin = club.finanzas || {};
    const sim = E.simularMes({ club, base, sueldos: sueldoTotal, ef, entorno, fecha, esUsuario: true });
    const informe = await auditar(partidaId, club._id, fecha);
    const ofertas = await asegurarOfertas(club, base, ef, fecha);
    const nombreClub = new Map(clubes.map(c => [String(c._id), c.nombre]));

    const pagos = [...(club.pagosPendientes || [])].sort((a, b) => new Date(a.fecha) - new Date(b.fecha))
        .map(p => ({ fecha: p.fecha, importe: p.importe, club: nombreClub.get(String(p.aClub)) || '—', concepto: p.concepto }));
    const jugadoresVar = await Jugador.find({ _id: { $in: (club.variablesPendientes || []).map(v => v.jugador) } }).select('nombre').lean();
    const nombreJ = new Map(jugadoresVar.map(j => [String(j._id), j.nombre]));
    const variables = (club.variablesPendientes || []).map(v => ({
        jugador: nombreJ.get(String(v.jugador)) || '—', club: nombreClub.get(String(v.aClub)) || '—',
        tipo: v.tipo, umbral: v.umbral, importe: v.importe, fecha: v.fechaRevision
    }));
    const totalPagos = pagos.reduce((t, p) => t + (p.importe || 0), 0), totalVariables = variables.reduce((t, v) => t + (v.importe || 0), 0);

    const mesActual = claveMes(fecha);
    const cambio = tipo => {
        const ultimo = fin.tarifas?.cambio?.[tipo];
        const faltan = ultimo ? Math.max(0, E.CFG.ENFRIAMIENTO_TARIFAS - E.mesesEntre(ultimo, mesActual)) : 0;
        return { puede: faltan === 0, meses: faltan };
    };
    const ocupacion = club.aficion?.ocupacionMedia || sim.detalle.ocupacionRef;
    const gastoMensual = suma(sim.gastos);
    const infra = E.AREAS.map(area => {
        const nivel = club.infraestructuras?.[area] || 1, minimo = E.PESO_MANT[area] * nivel * totalBase * (1 - ef.ahorroMantenimiento) / 12;
        return {
            area, etiqueta: ETIQUETA_AREA[area], nivel, progreso: fin.progresoInfra?.[area] || 0, inversion: fin.inversion?.[area] ?? 1,
            opciones: E.INVERSION.nombres.map((nombre, valor) => ({ valor, nombre, coste: Math.round(minimo * E.INVERSION.coste[valor]) }))
        };
    });
    const tope = E.topeInyeccion(club, totalBase), usado = E.inyeccionUsada(club, temporada);
    const restanteReasignable = Math.max(0, E.CFG.TOPE_REASIGNACION * totalBase - (fin.reasignado?.temporada === temporada ? fin.reasignado.importe || 0 : 0));

    return {
        club: { nombre: club.nombre, propiedad: club.propiedad || 'socios', reputacion: club.reputacion, popularidad: club.popularidad, division: club.division, posicion: entorno.posicion, total: entorno.total },
        temporada, mes: mesActual,
        resumen: {
            caja: club.presupuestoTraspasos || 0,
            disponible: Math.max(0, (club.presupuestoTraspasos || 0) - totalPagos - totalVariables),
            margenSalarial: club.presupuestoSalarios || 0, masaSalarial: sueldoTotal, balanceMensual: sim.resultado, deuda: club.deuda || 0,
            viabilidad: informe && { nivel: informe.nivel, mensaje: informe.mensaje, cajaFinal: informe.cajaFinal, ratioSalarial: informe.ratioSalarial }
        },
        tabla: {
            previsto: { ingresos: sim.ingresos, gastos: sim.gastos },
            ultimo: fin.mes && fin.ultimoMes ? { etiqueta: fin.ultimoMes, ingresos: fin.mes.ingresos || {}, gastos: fin.mes.gastos || {} } : null,
            acumulado: { ingresos: fin.temporada === temporada ? fin.ingresos || {} : {}, gastos: fin.temporada === temporada ? fin.gastos || {} : {} }
        },
        tv: { ...E.desgloseTV(base, entorno), posicion: entorno.posicion, total: entorno.total },
        premios: E.tablaPremios(base),
        masa: { jugadores: sueldosJ.get(id) || 0, empleados: sueldosE.get(id) || 0, ratio: Math.round(100 * (sueldoTotal / 12) / Math.max(1, suma(sim.ingresos))), pagos, totalPagos, variables, totalVariables },
        entradas: {
            nivel: E.nivelTarifa(club, 'entradas'), nombres: E.NIVELES.entradas.nombres, mult: E.NIVELES.entradas.mult, ocupacion,
            objetivo: sim.detalle.ocupacionObjetivo, porPartido: E.ingresoPorPartido(club, base, entorno, ocupacion),
            moral: club.aficion?.moral ?? 60, cambio: cambio('entradas')
        },
        merch: {
            nivel: E.nivelTarifa(club, 'merchandising'), nombres: E.NIVELES.merchandising.nombres, mult: E.NIVELES.merchandising.mult,
            factor: sim.detalle.factorMerch, estrellas: entorno.estrellas || 0, esperadas: entorno.estrellasEsperadas || 0, cambio: cambio('merchandising')
        },
        patrocinio: {
            principal: fin.patrocinio?.principal || null, secundario: fin.patrocinio?.secundario || null,
            ofertas: ofertas.map(o => ({ ...o, disponible: E.puedeFirmar(club, o.ranura, fecha) })),
            provisional: { principal: !fin.patrocinio?.principal, secundario: !fin.patrocinio?.secundario }
        },
        infra,
        deuda: {
            importe: club.deuda || 0, intereses: sim.gastos.deuda, amortizacion: sim.gastos.amortizacion,
            tasa: Math.round(E.CFG.INTERES * (1 - ef.ahorroMantenimiento) * 1000) / 10,
            maxAmortizar: Math.max(0, Math.min(club.deuda || 0, (club.presupuestoTraspasos || 0) - 3 * gastoMensual))
        },
        propiedad: { tipo: club.propiedad || 'socios', descripcion: DESCRIPCION_PROPIEDAD[club.propiedad || 'socios'], tope, usado, disponible: Math.max(0, tope - usado), paciencia: club.expectativas?.paciencia ?? 50 },
        staff: {
            financiero: empFin ? { nombre: empFin.nombre, bonusComercial: ef.bonusComercial, ahorro: ef.ahorroMantenimiento } : null,
            deportivo: dd.hayDirector ? { habilidad: dd.habilidad } : null
        },
        reparto: E.sugerirReparto({ club, informe, ef: dd, sueldosAnuales: sueldoTotal, gastoMensual }),
        transferencia: { comision: E.comisionTransferencia(dd), maxASalarios: club.presupuestoTraspasos || 0, maxACaja: Math.round((club.presupuestoSalarios || 0) * 0.5), restanteReasignable }
    };
}

module.exports = {
    procesarMes, ingresarPremio, premiarCampeon, premiarLigas, auditar, panel, cargarPartida, baseDe, asegurarOfertas,
    calibrarBase: E.calibrarBase, sueldoAsumido, temporadaDe, PREMIOS
};
