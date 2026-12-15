'use strict';
/**
 * Orquestador (único sitio con BD) del relevo generacional al cambiar de temporada:
 * limpieza de agentes libres generados → retiros → reconversión a staff → jubilaciones → reposición de staff →
 * camadas de cantera → lote de agentes libres → saneo de alineaciones/especialistas/dorsales → resumen.
 *
 * La lógica de decisión vive en service/retirosYReconversion.js y service/generadorCamadas.js (puros);
 * los números, en config/balance.js (CICLO, RETIROS, REGENS).
 *
 * Idempotencia / reanudación: el progreso se guarda en `Partida.cicloPlantillas = { anio, fecha, pasos[], completo, clubesAfectados[] }`
 * mediante la colección nativa (no hace falta tocar el schema de Partida). Un ciclo completo del mismo año no se repite
 * y uno interrumpido se reanuda saltando los pasos ya hechos (ver ejecutarSiCorresponde).
 *
 * Inyección de dependencias (no importa modelos ni config de tácticas, para no asumir rutas):
 *   models = { Jugador, Empleado, Club, Partida }
 *   deps   = { posicionesFormacion: (formacion:string) => string[] }   // p. ej. '4-3-3' → ['POR','LD','DFC',...] (11 posiciones)
 */
const mongoose = require('mongoose');
const { crearRng } = require('../lib/rngSemillaJugEmp');
const B = require('../config/balance');
const { ordenarPlantilla, asignarDorsal, elegirEspecialistas } = require('./alineacion');
const retiros = require('./retirosYReconversion');
const camadas = require('./generadorCamadas');

const ESPECIALISTAS = ['capitan', 'penaltis', 'faltasIzquierda', 'faltasDerecha', 'faltasLejanas', 'cornersIzquierda', 'cornersDerecha'];
const PASOS = ['limpiezaLibres', 'retiros', 'reconversion', 'jubilaciones', 'reposicionStaff', 'camadas', 'loteLibres', 'saneo'];

// ---------- Utilidades ----------
const sid = (x) => String(x);
const aniosAtras = (f, n) => new Date(f.getFullYear() - n, f.getMonth(), f.getDate());
const rangoDia = (f) => ({ $gte: new Date(f.getFullYear(), f.getMonth(), f.getDate()), $lt: new Date(f.getFullYear(), f.getMonth(), f.getDate() + 1) });
const idNativo = (id) => { const s = sid(id); return /^[0-9a-f]{24}$/i.test(s) ? new mongoose.Types.ObjectId(s) : id; };
const esFechaDeCiclo = (fecha) => { const f = new Date(fecha); return f.getMonth() + 1 === B.CICLO.MES && f.getDate() === B.CICLO.DIA; };

async function leerMarca(Partida, partidaId) {
  const p = await Partida.collection.findOne({ _id: idNativo(partidaId) }, { projection: { cicloPlantillas: 1 } });
  return p ? p.cicloPlantillas || null : undefined;   // undefined = la partida no existe
}

/** Quita jugadores de listas de objetivos y, si `tactica`, de plantilla/titulares/suplentes/reservas/especialistas de TODOS los clubes. */
async function limpiarReferenciasJugadores(E, ids, { tactica = true } = {}) {
  const { Club } = E.models;
  const q = { $in: ids };
  const pull = { listaObjetivos: q };
  if (tactica) Object.assign(pull, { plantilla: q, 'tactica.titulares': q, 'tactica.suplentes': q, 'tactica.reservas': q });
  await Club.updateMany({ partidaId: E.partidaId, $or: Object.keys(pull).map((k) => ({ [k]: q })) }, { $pull: pull });
  if (tactica) for (const f of ESPECIALISTAS) await Club.updateMany({ partidaId: E.partidaId, [`tactica.${f}`]: q }, { $set: { [`tactica.${f}`]: null } });
}

/** Devuelve a cada club el margen salarial de quienes dejan de cobrar (pares [clubId, importe]). */
async function liberarSueldos(Club, pares) {
  const ops = pares.filter(([id, importe]) => id && importe)
    .map(([id, importe]) => ({ updateOne: { filter: { _id: id }, update: { $inc: { presupuestoSalarios: importe } } } }));
  if (ops.length) await Club.bulkWrite(ops);
}

/** Reparto del sueldo entre clubes, igual que en el motor de mercado (cesiones incluidas). */
function sueldosDe(j) {
  const salario = j.salario || 0;
  if (!j.clubPropietario) return [[j.clubActual, salario]];
  const parte = j.cesion?.sinAjusteSalarial ? 0 : Math.round(salario * (j.cesion?.porcentajeSueldo ?? 100) / 100);
  return [[j.clubActual, parte], [j.clubPropietario, salario - parte]];
}

// ---------- PASO 2: limpiar agentes libres generados que nadie fichó ----------
async function pasoLimpiezaLibres(E) {
  const { Jugador } = E.models;
  const L = B.REGENS.SUPERVIVENCIA_LIBRE;
  const filtro = {
    partidaId: E.partidaId, estadoClub: 'libre', clubActual: null,
    origenGeneracion: { $in: L.ORIGENES }, agenteLibreDesde: { $lte: aniosAtras(E.f, L.TEMPORADAS_MAX) }
  };
  if (L.SOLO_SIN_FICHAJES) filtro.fechaUltimoFichaje = null;
  const ids = (await Jugador.find(filtro).select('_id').lean()).map((j) => j._id);
  if (ids.length) {
    await limpiarReferenciasJugadores(E, ids, { tactica: false });   // nunca estuvieron en un club; solo listas de objetivos
    await Jugador.deleteMany({ _id: { $in: ids } });
  }
  E.resumen.limpieza = { agentesLibresEliminados: ids.length };
}

// ---------- PASO 3: retiros de jugadores ----------
async function pasoRetiros(E) {
  const { Jugador, Club } = E.models;
  const R = B.RETIROS.JUGADOR;
  const candidatos = await Jugador.find({
    partidaId: E.partidaId, estadoClub: { $ne: 'retirado' },
    $or: [{ fechaNacimiento: { $lte: aniosAtras(E.f, R.EDAD_MIN) } }, { fechaNacimiento: null, edad: { $gte: R.EDAD_MIN } }]
  }).select('_id nombre edad fechaNacimiento posicionPrincipal estadoClub clubActual clubPropietario retiroAnunciado estado.diasBaja mejorValoracion valoracion ambicion rolEquipo agenteLibreDesde salario cesion').lean();

  const retirados = [];
  for (const j of candidatos) {
    const r = retiros.evaluarRetiroJugador(E.rng.fork(`retiro:${E.anio}:${j._id}`), j, E.f);
    if (r.retira) retirados.push({ j, r });
  }
  if (!retirados.length) return;
  const ids = retirados.map(({ j }) => j._id);

  // Clubes que referencian a algún retirado (antes de limpiar): después hay que sanear su alineación
  const q = { $in: ids };
  const afectados = await Club.find({
    partidaId: E.partidaId,
    $or: [{ plantilla: q }, { 'tactica.titulares': q }, { 'tactica.suplentes': q }, { 'tactica.reservas': q }, ...ESPECIALISTAS.map((f) => ({ [`tactica.${f}`]: q }))]
  }).select('_id').lean();

  await Jugador.updateMany({ _id: { $in: ids } }, {
    $set: {
      estadoClub: 'retirado', fechaRetiro: E.f, clubActual: null, clubPropietario: null,
      cesion: { hasta: null, porcentajeSueldo: null, opcionCompra: 0, compraObligatoria: false, sinAjusteSalarial: false },
      recompra: { club: null, precio: 0, hasta: null }, derechosVenta: [],
      dorsal: null, agenteLibreDesde: null, retiroAnunciado: false, salario: 0, finContrato: null,
      'mercado.transferible': false, 'mercado.cedible': false
    }
  });
  await liberarSueldos(Club, retirados.flatMap(({ j }) => sueldosDe(j)));
  await limpiarReferenciasJugadores(E, ids);   // cubre clubActual Y clubPropietario (cedidos) sin asumir dónde figura el id

  const idsAfectados = afectados.map((c) => c._id);
  if (idsAfectados.length) {
    await E.col.updateOne({ _id: E.pidNativo }, { $addToSet: { 'cicloPlantillas.clubesAfectados': { $each: idsAfectados } } });
    E.marca.clubesAfectados = [...(E.marca.clubesAfectados || []), ...idsAfectados];
  }
  E.resumen.retiros = retirados.map(({ j, r }) => ({
    jugadorId: j._id, nombre: j.nombre, edad: retiros.edadA(j, E.f), posicion: j.posicionPrincipal, valoracion: j.valoracion,
    clubId: j.clubActual || j.clubPropietario || null, clubPropietarioId: j.clubPropietario || null, motivo: r.motivo, cedido: !!(j.clubPropietario && j.clubActual)
  }));
}

// ---------- PASO 4: reconversión de retirados a empleados libres ----------
async function pasoReconversion(E) {
  const { Jugador, Empleado } = E.models;
  const retirados = await Jugador.find({ partidaId: E.partidaId, estadoClub: 'retirado', fechaRetiro: rangoDia(E.f) }).lean();
  if (!retirados.length) return;
  const ya = new Set((await Empleado.find({ partidaId: E.partidaId, jugadorOrigenId: { $in: retirados.map((j) => j._id) } }).select('jugadorOrigenId').lean()).map((e) => sid(e.jugadorOrigenId)));

  const docs = [];
  for (const j of retirados) {
    if (ya.has(sid(j._id))) continue;
    const ev = retiros.evaluarReconversion(E.rng.fork(`reconv:${E.anio}:${j._id}`), j, E.f);
    if (!ev.reconvierte) continue;
    docs.push(retiros.convertirJugadorAEmpleado(E.rng.fork(`conv:${E.anio}:${j._id}`), j, E.f, { tipo: ev.tipo, nivel: ev.nivel }));
  }
  if (!docs.length) return;
  const creados = await Empleado.insertMany(docs);
  E.resumen.reconversiones = creados.map((e) => ({ empleadoId: e._id, jugadorId: e.jugadorOrigenId, nombre: e.nombre, tipo: e.tipo, nivel: e.carrera && e.carrera.nivel }));
}

// ---------- PASO 5: jubilaciones de staff ----------
async function pasoJubilaciones(E) {
  const { Empleado, Club } = E.models;
  const S = B.RETIROS.STAFF;
  const minInicio = Math.min(S.EDAD_INICIO_DEFAULT, ...Object.values(S.EDAD_INICIO_POR_ROL));
  const candidatos = await Empleado.find({
    partidaId: E.partidaId, estado: { $nin: ['jubilado', 'enMision'] },
    $or: [{ fechaNacimiento: { $lte: aniosAtras(E.f, minInicio) } }, { fechaNacimiento: null, edad: { $gte: minInicio } }]
  }).select('_id nombre tipo edad fechaNacimiento estado clubActual salario').lean();

  const jubilados = [];
  for (const e of candidatos) {
    const r = retiros.evaluarJubilacionEmpleado(E.rng.fork(`jubila:${E.anio}:${e._id}`), e, E.f, { trasDescensoODestitucion: E.destituidos.has(sid(e._id)) });
    if (r.jubila) jubilados.push({ e, r });
  }
  if (!jubilados.length) return;
  const ids = jubilados.map(({ e }) => e._id);

  await Empleado.updateMany({ _id: { $in: ids } }, { $set: { estado: 'jubilado', fechaJubilacion: E.f, clubActual: null, paisDestino: null, fechaRegreso: null, salario: 0 } });
  await liberarSueldos(Club, jubilados.map(({ e }) => [e.clubActual, e.salario]));
  await Club.updateMany(
    { partidaId: E.partidaId, $or: [{ empleados: { $in: ids } }, { listaObjetivosEmpleados: { $in: ids } }] },
    { $pull: { empleados: { $in: ids }, listaObjetivosEmpleados: { $in: ids } } }
  );
  E.resumen.jubilaciones = jubilados.map(({ e, r }) => ({ empleadoId: e._id, nombre: e.nombre, tipo: e.tipo, edad: retiros.edadA(e, E.f), clubId: e.clubActual || null, motivo: r.motivo }));
  E.resumen.vacantes = jubilados.filter(({ e }) => e.clubActual).map(({ e }) => ({ clubId: e.clubActual, tipo: e.tipo, exEmpleadoId: e._id }));   // el fichaje de sustitutos lo hace la IA / el usuario
}

// ---------- PASO 6a: reposición de empleados libres ----------
async function pasoReposicionStaff(E) {
  const { Empleado } = E.models;
  const contar = (lista) => lista.reduce((m, e) => ((m[e.tipo] = (m[e.tipo] || 0) + 1), m), {});
  const jubilados = contar(await Empleado.find({ partidaId: E.partidaId, estado: 'jubilado', fechaJubilacion: rangoDia(E.f) }).select('tipo').lean());
  const libres = contar(await Empleado.find({ partidaId: E.partidaId, estado: 'libre', clubActual: null }).select('tipo').lean());   // incluye los reconvertidos
  const deficit = camadas.calcularDeficitStaff(E.rng.fork(`deficit:${E.anio}`), jubilados, libres);
  const nuevos = camadas.generarNuevosEmpleadosMercado(camadas.ctxDerivado(E.ctx, `staff:${E.anio}`), deficit);
  if (nuevos.length) await Empleado.insertMany(nuevos.map((e) => ({ ...e, partidaId: E.partidaId, clubActual: null })));
  E.resumen.reposicionStaff = deficit;
}

// ---------- PASO 6b: camadas de cantera ----------
async function pasoCamadas(E) {
  const { Club, Jugador } = E.models;
  const clubes = await Club.find({ partidaId: E.partidaId }).select('_id nombre slug pais federacion reputacion esFilial esCanteraVirtual clubMatriz infraestructuras').lean();
  const filialDe = new Map();   // matriz -> su filial/cantera (se prefiere la filial real a la virtual)
  for (const c of clubes) {
    if (!c.esFilial || !c.clubMatriz) continue;
    const k = sid(c.clubMatriz), previo = filialDe.get(k);
    if (!previo || (previo.esCanteraVirtual && !c.esCanteraVirtual)) filialDe.set(k, c);
  }
  const matrices = clubes.filter((c) => !c.esFilial);
  const filialIds = [...filialDe.values()].map((c) => c._id);
  const ocupadosPor = new Map();
  for (const j of await Jugador.find({ partidaId: E.partidaId, clubActual: { $in: filialIds } }).select('clubActual dorsal').lean()) {
    const k = sid(j.clubActual); if (!ocupadosPor.has(k)) ocupadosPor.set(k, new Set()); if (j.dorsal) ocupadosPor.get(k).add(j.dorsal);
  }

  const docs = [];
  for (const m of matrices) {
    const filial = filialDe.get(sid(m._id));
    if (!filial) { E.resumen.avisos.push(`Sin filial/cantera para "${m.nombre}": no se genera camada`); continue; }
    const ctxClub = camadas.ctxDerivado(E.ctx, `regen:${E.anio}:${m.slug || m._id}`);
    const ocupados = ocupadosPor.get(sid(filial._id)) || new Set();
    const normCantera = ((m.infraestructuras && m.infraestructuras.cantera) || 1) - 1;   // 1..5 → 0..4
    const camada = camadas.generarCamadaClub(ctxClub, { pais: m.pais, federacion: m.federacion, reputacion: m.reputacion }, { normCantera: normCantera / 4 });
    for (const j of camada) {
      j.partidaId = E.partidaId; j.clubActual = filial._id;
      j.dorsal = asignarDorsal(ctxClub.rng, j.posicionPrincipal, 'suplente', ocupados); ocupados.add(j.dorsal);
      docs.push(j);
    }
  }
  if (!docs.length) return;
  const creados = await Jugador.insertMany(docs);
  const porFilial = new Map();
  for (const j of creados) { const k = sid(j.clubActual); if (!porFilial.has(k)) porFilial.set(k, []); porFilial.get(k).push(j); }
  await Club.bulkWrite([...porFilial.entries()].map(([k, js]) => ({ updateOne: { filter: { _id: js[0].clubActual }, update: { $push: { plantilla: { $each: js.map((j) => j._id) } } } } })));

  const matrizDe = new Map([...filialDe.entries()].map(([m, f]) => [sid(f._id), m]));
  E.resumen.camadas = [...porFilial.entries()].map(([k, js]) => {
    const mejor = js.reduce((a, b) => (b.potencial > a.potencial ? b : a));
    return { clubId: matrizDe.get(k), filialId: js[0].clubActual, n: js.length, mejor: { jugadorId: mejor._id, nombre: mejor.nombre, edad: mejor.edad, potencial: mejor.potencial } };
  });
}

// ---------- PASO 6c: lote de agentes libres ----------
async function pasoLoteLibres(E) {
  const { Jugador } = E.models;
  const lote = camadas.generarLoteAgentesLibresInicio(camadas.ctxDerivado(E.ctx, `libres:${E.anio}`));
  if (!lote.length) return;
  const creados = await Jugador.insertMany(lote.map((j) => ({ ...j, partidaId: E.partidaId, clubActual: null })));
  E.resumen.lote = { total: creados.length, ids: creados.map((j) => j._id) };
}

// ---------- PASO 7: sanear clubes (alineación, especialistas, dorsales) ----------
async function pasoSaneo(E) {
  const { Club, Jugador } = E.models;
  const afectados = new Set((E.marca.clubesAfectados || []).map(sid));
  // Red de seguridad derivada del estado: cualquier club con XI incompleto o especialistas vacíos
  const incompletos = await Club.find({
    partidaId: E.partidaId, esCanteraVirtual: { $ne: true }, 'plantilla.0': { $exists: true },
    $or: [{ 'tactica.titulares.10': { $exists: false } }, ...ESPECIALISTAS.map((f) => ({ [`tactica.${f}`]: null }))]
  }).select('_id').lean();
  incompletos.forEach((c) => afectados.add(sid(c._id)));
  if (!afectados.size) return;

  const clubes = await Club.find({ _id: { $in: [...afectados] } }).lean();
  const opsClub = [], opsJug = [];
  for (const club of clubes) {
    if (club.esCanteraVirtual) continue;
    const t = club.tactica || {};
    const esUsuario = E.clubUsuarioId && (sid(club._id) === sid(E.clubUsuarioId) || sid(club.clubMatriz) === sid(E.clubUsuarioId));
    const jugadores = await Jugador.find({ _id: { $in: club.plantilla || [] }, clubActual: club._id, estadoClub: { $nin: ['retirado', 'libre'] } }).lean();
    const rng = E.rng.fork(`saneo:${E.anio}:${club.slug || club._id}`);
    const min = club.esFilial ? B.PLANTILLA.TAM_CANTERA[0] : B.PLANTILLA.TAM_MIN;
    if (jugadores.length < min) E.resumen.clubesBajoMinimo.push({ clubId: club._id, tamano: jugadores.length, minimo: min });

    const set = {};
    let titularesIds = new Set((t.titulares || []).map(sid));

    if (!esUsuario) {
      // CPU: recomponer XI, banquillo y reservas; conservar especialistas que siguen siendo titulares
      const posiciones = E.deps.posicionesFormacion(t.formacion);
      if (Array.isArray(posiciones) && posiciones.length && jugadores.length) {
        const { titulares, suplentes, reservas } = ordenarPlantilla(jugadores, posiciones);
        titularesIds = new Set(titulares.map((j) => sid(j._id)));
        set['tactica.titulares'] = titulares.map((j) => j._id);
        set['tactica.suplentes'] = suplentes.map((j) => j._id);
        set['tactica.reservas'] = reservas.map((j) => j._id);
        const esp = titulares.length ? elegirEspecialistas(titulares) : {};
        for (const f of ESPECIALISTAS) set[`tactica.${f}`] = t[f] && titularesIds.has(sid(t[f])) ? t[f] : esp[f] || null;
      } else E.resumen.avisos.push(`No se pudo recomponer la alineación de "${club.nombre}" (formación "${t.formacion}")`);
    } else {
      // Usuario: NO se toca su once. Solo se rellenan especialistas vacíos con titulares actuales y se avisa de los huecos
      const titulares = jugadores.filter((j) => titularesIds.has(sid(j._id)));
      if (titulares.length) {
        const esp = elegirEspecialistas(titulares);
        for (const f of ESPECIALISTAS) if (!t[f]) set[`tactica.${f}`] = esp[f] || null;
      }
      const huecos = Math.max(0, 11 - (t.titulares || []).length);
      if (huecos > 0) E.resumen.usuario.alineacionIncompleta.push({ clubId: club._id, huecosTitulares: huecos });
    }
    if (Object.keys(set).length) opsClub.push({ updateOne: { filter: { _id: club._id }, update: { $set: set } } });

    // Dorsales: a quien no tenga o lo repita
    const vistos = new Set();
    for (const j of jugadores) {
      if (j.dorsal && !vistos.has(j.dorsal)) { vistos.add(j.dorsal); continue; }
      const d = asignarDorsal(rng, j.posicionPrincipal, titularesIds.has(sid(j._id)) ? 'titular' : 'suplente', vistos);
      vistos.add(d);
      opsJug.push({ updateOne: { filter: { _id: j._id }, update: { $set: { dorsal: d } } } });
    }
    E.resumen.saneados.push({ clubId: club._id, usuario: !!esUsuario });
  }
  if (opsClub.length) await Club.bulkWrite(opsClub);
  if (opsJug.length) await Jugador.bulkWrite(opsJug);
}

const IMPL = { limpiezaLibres: pasoLimpiezaLibres, retiros: pasoRetiros, reconversion: pasoReconversion, jubilaciones: pasoJubilaciones, reposicionStaff: pasoReposicionStaff, camadas: pasoCamadas, loteLibres: pasoLoteLibres, saneo: pasoSaneo };

// ---------- API ----------
/**
 * Ejecuta (o reanuda) el ciclo de la temporada `fecha.getFullYear()`.
 * @param opciones { semilla?, forzar?: boolean, destituidos?: Set<string> (ids de empleados destituidos este año) }
 * @returns resumen estructurado (ver `resumen` abajo). No lanza por fallos de un paso: devuelve `error` y `completo:false`.
 */
async function ejecutarCicloTemporada({ models, partidaId, fecha, clubUsuarioId = null, deps = {}, opciones = {} }) {
  const { Jugador, Empleado, Club, Partida } = models;
  if (typeof deps.posicionesFormacion !== 'function') throw new Error('ejecutarCicloTemporada: falta deps.posicionesFormacion(formacion) → string[]');
  const f = new Date(fecha), anio = f.getFullYear();
  const pidNativo = idNativo(partidaId), col = Partida.collection;

  let marca = await leerMarca(Partida, partidaId);
  if (marca === undefined) throw new Error('ejecutarCicloTemporada: la partida no existe');
  if (marca && marca.anio === anio && marca.completo && !opciones.forzar) return { omitido: true, motivo: 'yaEjecutado', anio };
  if (!marca || marca.anio !== anio || opciones.forzar) {
    marca = { anio, fecha: f, pasos: [], completo: false, clubesAfectados: [] };
    await col.updateOne({ _id: pidNativo }, { $set: { cicloPlantillas: marca } });
  }

  // PASO 1: nombres de la partida (Jugador + Empleado) para evitar duplicados al generar
  const [nj, ne] = await Promise.all([Jugador.distinct('nombre', { partidaId }), Empleado.distinct('nombre', { partidaId })]);
  const nombresUsados = new Set([...nj, ...ne]);
  const rng = crearRng(opciones.semilla != null ? opciones.semilla : `ciclo:${partidaId}:${anio}`);
  const resumen = {
    anio, fecha: f, completo: false, limpieza: { agentesLibresEliminados: 0 }, retiros: [], reconversiones: [], jubilaciones: [], vacantes: [],
    reposicionStaff: {}, camadas: [], lote: { total: 0, ids: [] }, saneados: [], clubesBajoMinimo: [], avisos: [],
    usuario: { alineacionIncompleta: [], retiros: [], jubilaciones: [], vacantes: [], camada: null }
  };
  const E = {
    models, partidaId, pidNativo, col, f, anio, rng, marca, resumen, clubUsuarioId, deps,
    ctx: { rng, fechaPartida: f, nombresUsados }, destituidos: opciones.destituidos || new Set()
  };

  for (const paso of PASOS) {
    if (marca.pasos.includes(paso)) continue;
    try {
      await IMPL[paso](E);
      marca.pasos.push(paso);
      await col.updateOne({ _id: pidNativo }, { $addToSet: { 'cicloPlantillas.pasos': paso } });
    } catch (err) {
      resumen.error = { paso, mensaje: err.message };
      return resumen;   // el marcador queda incompleto: ejecutarSiCorresponde lo reanudará en la siguiente llamada
    }
  }
  await col.updateOne({ _id: pidNativo }, { $set: { 'cicloPlantillas.completo': true } });
  resumen.completo = true;

  // Nombres de club y vista para el buzón del usuario
  const nombres = new Map((await Club.find({ partidaId }).select('_id nombre').lean()).map((c) => [sid(c._id), c.nombre]));
  const nom = (id) => (id ? nombres.get(sid(id)) || null : null);
  for (const lista of [resumen.retiros, resumen.jubilaciones, resumen.vacantes, resumen.camadas, resumen.saneados, resumen.clubesBajoMinimo]) for (const x of lista) x.clubNombre = nom(x.clubId);
  if (clubUsuarioId) {
    const u = sid(clubUsuarioId);
    const delUsuario = (x) => x.clubId && sid(x.clubId) === u;
    resumen.usuario.retiros = resumen.retiros.filter((x) => delUsuario(x) || (x.clubPropietarioId && sid(x.clubPropietarioId) === u));   // incluye cedidos suyos que juegan en otro club
    resumen.usuario.jubilaciones = resumen.jubilaciones.filter(delUsuario);
    resumen.usuario.vacantes = resumen.vacantes.filter(delUsuario);
    resumen.usuario.camada = resumen.camadas.find(delUsuario) || null;
  }
  return resumen;
}

/**
 * Punto de enganche para el bucle diario: reanuda un ciclo interrumpido o ejecuta el de hoy si es la fecha configurada (B.CICLO).
 * Llamar DESPUÉS de procesarDia y ANTES de IAFichajesCPU.procesarAccionesCPU, para que la IA vea el mercado ya renovado.
 * @param fechaInicioPartida  si se pasa, no se ejecuta en el día de inicio ni antes (el mundo inicial ya lo crearon los cargadores)
 */
async function ejecutarSiCorresponde({ fecha, fechaInicioPartida = null, ...resto }) {
  const marca = await leerMarca(resto.models.Partida, resto.partidaId);
  if (marca && marca.completo === false && marca.fecha) return ejecutarCicloTemporada({ ...resto, fecha: marca.fecha });   // reanudar
  if (!esFechaDeCiclo(fecha)) return { omitido: true, motivo: 'noEsFecha' };
  if (fechaInicioPartida && new Date(fecha) <= new Date(fechaInicioPartida)) return { omitido: true, motivo: 'temporadaInicial' };
  return ejecutarCicloTemporada({ ...resto, fecha });
}

module.exports = { ejecutarCicloTemporada, ejecutarSiCorresponde, esFechaDeCiclo };
