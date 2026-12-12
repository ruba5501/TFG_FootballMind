/**
 * PASO 3 - Generador de clubes (sustituye a generarJsonCompleto.js).
 *
 * Uso: node generarClubes.js [dirDatos=./datos_v2] [balance=./balance.json] [dirSalida=./dist]
 *
 * Entrada : datos_v2/{clubes_sin_datos,clubes_extras,estadios,ligas}.json  (+ rivalidades.json opcional)
 * Salida  : dist/clubes.json, dist/clubes_extras.json, dist/informe_balance.txt
 *
 * Reglas de oro:
 *  - Determinista: misma semilla => mismo universo (ver generador/rng.js).
 *  - Todo parámetro ajustable está en balance.json; la lógica numérica en generador/modelos.js.
 *  - Falla en voz alta si falta un dato (nada de caer en silencio a un valor por defecto).
 *  - Ya NO crea una filial "B" competitiva para cada club: solo procesa las filiales que existen en los datos.
 *  - Los clubes que no tienen filial reciben una CANTERA VIRTUAL (esFilial + esCanteraVirtual): no compite, solo guarda canteranos.
 */
const fs = require('fs');
const path = require('path');
const { crearAzar } = require('./backend/generador/rng');
const M = require('./backend/generador/modelos');
const { crearCanterasVirtuales } = require('./backend/generador/canterasVirtuales');

const DIR = process.argv[2] || './datos_v2';
const BALANCE = process.argv[3] || './balance.json';
const OUT = process.argv[4] || './dist';
fs.mkdirSync(OUT, { recursive: true });

const leer = (p) => JSON.parse(fs.readFileSync(p, 'utf-8'));
const B = leer(BALANCE);
const clubes = leer(path.join(DIR, 'clubes_sin_datos.json'));
const extras = leer(path.join(DIR, 'clubes_extras.json'));
const estadios = new Map(leer(path.join(DIR, 'estadios.json')).map((e) => [e.nombre, e]));
const ligas = new Map(leer(path.join(DIR, 'ligas.json')).ligas.map((l) => [l.id, l]));
const RIVALIDADES = path.join(path.dirname(path.resolve(BALANCE)), 'rivalidades.json');
const rivalCurada = fs.existsSync(RIVALIDADES) ? leer(RIVALIDADES).pares : [];
const azar = crearAzar(B.semilla);

const errores = [];
const avisos = [];

// ---------------------------------------------------------------------------
// 0. VALIDACIÓN DE ENTRADA
// ---------------------------------------------------------------------------
const tamLiga = new Map(); // ligaId -> nº de clubes no filiales
for (const c of [...clubes, ...extras]) {
  if (c.ligaId && !c.esFilial) tamLiga.set(c.ligaId, (tamLiga.get(c.ligaId) || 0) + 1);
}
for (const [id, n] of tamLiga) {
    if (!B.ligas[id]) { errores.push(`balance.json no tiene parámetros para la liga ${id}`); continue; }
    const rangos = [...clubes, ...extras].filter((c) => c.ligaId === id && !c.esFilial).map((c) => c.rangoLiga).sort((a, b) => a - b);
    const esperado = Array.from({ length: n }, (_, i) => i + 1);
    if (JSON.stringify(rangos) !== JSON.stringify(esperado))
        errores.push(`${id}: rangoLiga debe ser 1..${n} sin huecos ni repetidos (revisa clubes_sin_datos.json)`);
}
for (const c of [...clubes, ...extras]) {
    if (!estadios.has(c.estadio)) errores.push(`${c.nombre}: estadio "${c.estadio}" inexistente`);
}
if (errores.length) { console.error('ERRORES DE ENTRADA:\n' + errores.map((e) => ' ✗ ' + e).join('\n')); process.exit(1); }

// ---------------------------------------------------------------------------
// 1. GENERACIÓN DE UN CLUB (no filial)
// ---------------------------------------------------------------------------
function propiedadDe(c) {
    return B.propiedadOverrides[c.nombre] || B.propiedadPorFederacion[c.federacion] || B.propiedadPorFederacion.default;
}

function generarClub(c) {
    const liga = c.ligaId ? ligas.get(c.ligaId) : null;
    const cfg = liga ? B.ligas[c.ligaId] : B.fallbackExtras;
    const E = B.economia;
    const k = (attr) => `${c.id}:${attr}`; // clave de azar única por club y atributo

    // --- reputación y popularidad
    const reputacion = liga
        ? M.reputacionPorRango(c.rangoLiga, tamLiga.get(c.ligaId), cfg, B.reputacion.gamma)
        : M.clamp(Math.round(c.reputacion), 40, 90); // extras: su valor manual hasta que tengan liga
    const popularidad = M.popularidad(reputacion, cfg.popBonus || 0, azar.gauss(k('pop')), B.popularidad);
    const t = M.nivel(reputacion);
    const propiedad = propiedadDe(c);
    const estadio = estadios.get(c.estadio);

    // --- afición
    const aficion = M.aficion(estadio.capacidad, popularidad, azar.gauss(k('ocup')), propiedad, B.aficion);

    // --- ingresos
    const partidosCasa = liga
        ? (liga.formato.tipo === 'liga_simple' ? Math.ceil((liga.equipos - 1) / 2) : liga.equipos - 1)
        : cfg.partidosCasa;
    const precio = M.precioEntrada(cfg.precioEntrada, reputacion, E.precioEntrada);
    const entradas = aficion.asistenciaMedia * precio * partidosCasa * E.recargoCopas;
    const television = liga
        ? cfg.tvM * 1e6 * M.repartoTV(c.rangoLiga, tamLiga.get(c.ligaId), cfg.tvExp ?? E.tvExpDefecto)
        : cfg.tvPorClubM * 1e6 * (0.5 + (reputacion - 50) / 60);
    const com = M.comercial(reputacion, popularidad, cfg.escalaComercial, E.comercial);
    const merchandising = com * E.comercial.reparto.merchandising;
    const patrocinio = com * E.comercial.reparto.patrocinio;
    const ingresosTotal = entradas + television + merchandising + patrocinio;

    // --- presupuestos (derivados de ingresos)
    const mec = E.mecenazgo[propiedad] || { traspasos: 1, salarios: 1 };
    const ratio = M.lerp(E.ratioSalarial.base, E.ratioSalarial.elite, t) * (1 + azar.gauss(k('ratio')) * E.ratioSalarial.ruido);
    const fraccion = M.lerp(E.fraccionFichajes.base, E.fraccionFichajes.elite, t) * (1 + azar.gauss(k('frac')) * E.fraccionFichajes.ruido);
    const presupuestoSalarios = M.redondearPresupuesto(ingresosTotal * ratio * mec.salarios);
    const presupuestoTraspasos = M.redondearPresupuesto(ingresosTotal * fraccion * mec.traspasos);
    const [dMin, dMax] = E.deudaSobreIngresos[propiedad] || [0.1, 0.5];
    const deuda = M.redondearPresupuesto(ingresosTotal * M.lerp(dMin, dMax, azar.u(k('deuda'))));

    // --- instalaciones
    const entrenamiento = (B.instalaciones.entrenamientoPorReputacion.find((x) => reputacion >= x.min) || { nivel: 1 }).nivel;
    const ic = B.instalaciones.cantera;
    const cantera = M.clamp(Math.round(ic.base + ic.porNivel * t + azar.gauss(k('cantera')) * ic.ruido), 1, 5);
    const nivelEstadio = B.instalaciones.estadioPorEstado[estadio.estadoActual] ?? 3;

    // --- perfil de gestión
    const filosofiaFichajes = azar.elegir(k('filosofia'), M.filosofiaFichajes({ t, cantera, propiedad }));
    const estilo = azar.elegir(k('estilo'), M.estiloJuego({ t, cantera }));
    const pesosFormacion = Object.fromEntries(
        Object.entries(M.FORMACIONES_POR_ESTILO[estilo]).filter(([f]) => B.formacionesSoportadas.includes(f)));
    const formacion = azar.elegir(k('formacion'), pesosFormacion);
    const ex = B.expectativas;
    const paciencia = Math.round(M.clamp(
        ex.pacienciaBase - ex.pacienciaPorReputacion * (reputacion - 50) + azar.gauss(k('paciencia')) * ex.ruido, ex.min, ex.max));

    const { generaFilial, override, ...base } = c; // `generaFilial` queda obsoleto
    return {
        ...base,
        reputacion,
        popularidad,
        propiedad,
        presupuestoTraspasos,
        presupuestoSalarios,
        deuda,
        ingresos: {
            entradas: M.redondearIngreso(entradas),
            television: M.redondearIngreso(television),
            merchandising: M.redondearIngreso(merchandising),
            patrocinio: M.redondearIngreso(patrocinio),
        },
        aficion,
        infraestructuras: { entrenamiento, cantera, estadio: nivelEstadio },
        filosofiaFichajes,
        expectativas: { posicionEsperada: c.rangoLiga ?? null, paciencia },
        rivalidades: [],
        tactica: { ...c.tactica, formacion, estiloJuego: estilo },
        statsTemporada: [],
        listaObjetivos: [],
        listaObjetivosEmpleados: [],
    };
}

// ---------------------------------------------------------------------------
// 2. FILIALES: derivan de su club matriz
// ---------------------------------------------------------------------------
function generarFilial(c, matriz) {
    const k = (attr) => `${c.id}:${attr}`;
    const tabla = B.instalaciones.reputacionFilialPorCantera;
    const reputacion = M.clamp(tabla[matriz.infraestructuras.cantera] + Math.round(azar.gauss(k('rep')) * 1.3), 48, 70);
    const estadio = estadios.get(c.estadio);
    const { generaFilial, override, ...base } = c;
    return {
        ...base,
        reputacion,
        popularidad: Math.round(matriz.popularidad * 0.7),
        propiedad: matriz.propiedad,
        presupuestoTraspasos: 0,
        presupuestoSalarios: 0,
        deuda: 0,
        ingresos: { entradas: 0, television: 0, merchandising: 0, patrocinio: 0 },
        aficion: { ocupacionMedia: 0.15, asistenciaMedia: Math.round(estadio.capacidad * 0.15), abonados: 0, socios: 0 },
        infraestructuras: { ...matriz.infraestructuras, estadio: B.instalaciones.estadioPorEstado[estadio.estadoActual] ?? 3 },
        filosofiaFichajes: 'cantera',
        expectativas: { posicionEsperada: null, paciencia: 90 },
        rivalidades: [],
        tactica: { ...c.tactica, formacion: matriz.tactica.formacion, estiloJuego: matriz.tactica.estiloJuego },
        statsTemporada: [],
        listaObjetivos: [],
        listaObjetivosEmpleados: [],
    };
}

// ---------------------------------------------------------------------------
// 3. RIVALIDADES: curadas + derbis automáticos por ciudad
// ---------------------------------------------------------------------------
function asignarRivalidades(todos) {
    const porNombre = new Map(todos.map((c) => [c.nombre, c]));
    const pares = new Map(); // "idA|idB" -> intensidad
    const clavePar = (a, b) => [a.id, b.id].sort().join('|');
    const cuenta = new Map(todos.map((c) => [c.id, 0]));
    const anadir = (a, b, intensidad) => {
        const cl = clavePar(a, b);
        if (pares.has(cl)) { pares.set(cl, Math.max(pares.get(cl), intensidad)); return; }
        pares.set(cl, intensidad);
        cuenta.set(a.id, cuenta.get(a.id) + 1); cuenta.set(b.id, cuenta.get(b.id) + 1);
    };
    for (const p of rivalCurada) {
        const a = porNombre.get(p.a), b = porNombre.get(p.b);
        if (!a || !b) { avisos.push(`rivalidades.json: par no resuelto "${p.a}" - "${p.b}"`); continue; }
        anadir(a, b, p.intensidad);
    }
    // Derbis automáticos: misma ciudad y federación, hasta 3 rivales por club, empezando por los más igualados
    const grupos = new Map();
    todos.filter((c) => !c.esFilial).forEach((c) => {
        const g = `${c.federacion}|${c.ciudad}`;
        grupos.set(g, [...(grupos.get(g) || []), c]);
    });
    for (const miembros of grupos.values()) {
        const cand = [];
        for (let i = 0; i < miembros.length; i++)
            for (let j = i + 1; j < miembros.length; j++)
                cand.push([miembros[i], miembros[j], Math.abs(miembros[i].reputacion - miembros[j].reputacion)]);
        cand.sort((x, y) => x[2] - y[2]);
        for (const [a, b, dif] of cand) {
            if (pares.has(clavePar(a, b))) continue;
            // derbi "de verdad" si los dos clubes son parecidos de nivel; rivalidad menor si no
            if (cuenta.get(a.id) < 3 && cuenta.get(b.id) < 3) anadir(a, b, dif <= 8 ? 2 : 1);
        }
    }
    const porId = new Map(todos.map((c) => [c.id, c]));
    for (const [cl, intensidad] of pares) {
        const [ida, idb] = cl.split('|');
        porId.get(ida).rivalidades.push({ club: idb, intensidad });
        porId.get(idb).rivalidades.push({ club: ida, intensidad });
    }
    todos.forEach((c) => c.rivalidades.sort((x, y) => y.intensidad - x.intensidad));
}

// ---------------------------------------------------------------------------
// 4. PIPELINE
// ---------------------------------------------------------------------------
const noFiliales = [...clubes, ...extras].filter((c) => !c.esFilial).map(generarClub);
const porNombre = new Map(noFiliales.map((c) => [c.nombre, c]));
const filiales = [...clubes, ...extras].filter((c) => c.esFilial).map((c) => {
    const m = porNombre.get(c.clubMatriz);
    if (!m) throw new Error(`Filial ${c.nombre}: matriz "${c.clubMatriz}" no encontrada`);
    return generarFilial(c, m);
});
const todos = [...noFiliales, ...filiales];
asignarRivalidades(todos);

// Overrides manuales por nombre (pisan lo calculado)
for (const [nombre, ov] of Object.entries(B.overridesClub)) {
    if (nombre.startsWith('_')) continue;
    const i = todos.findIndex((c) => c.nombre === nombre);
    if (i < 0) { avisos.push(`overridesClub: club no encontrado "${nombre}"`); continue; }
    todos[i] = M.fusionar(todos[i], ov);
}

// Canteras virtuales: se crean tras los overrides para heredar la cantera/reputación FINAL del club matriz
const virtuales = crearCanterasVirtuales(todos, generarFilial);
const idsPrincipales = new Set(clubes.map((c) => c.id));

// Salida respetando la separación original (principales / extras) y el orden de entrada; cada cantera virtual
// viaja en el mismo fichero que su matriz, al final, para que el cargador existente la procese sin cambios.
const ordenar = (lista, fuente) => fuente.map((src) => lista.find((c) => c.id === src.id));
const salidaClubes = [...ordenar(todos, clubes), ...virtuales.filter((v) => idsPrincipales.has(v.matriz.id)).map((v) => v.cantera)];
const salidaExtras = [...ordenar(todos, extras), ...virtuales.filter((v) => !idsPrincipales.has(v.matriz.id)).map((v) => v.cantera)];
fs.writeFileSync(path.join(OUT, 'clubes.json'), JSON.stringify(salidaClubes, null, 2));
fs.writeFileSync(path.join(OUT, 'clubes_extras.json'), JSON.stringify(salidaExtras, null, 2));

// ---------------------------------------------------------------------------
// 5. INFORME DE BALANCE (para ajustar balance.json mirando números reales)
// ---------------------------------------------------------------------------
const fmtM = (n) => (n / 1e6).toFixed(1).padStart(7);
const media = (a) => a.reduce((x, y) => x + y, 0) / (a.length || 1);
const grupos = new Map();
todos.forEach((c) => {
    const g = c.ligaId || `extras(${c.competiciones[0] || 'sin comp.'})`.replace(/\(.*\)/, '');
    grupos.set(g, [...(grupos.get(g) || []), c]);
});
const filas = [...grupos.entries()].map(([g, cs]) => {
    const real = cs.filter((c) => !c.esFilial);
    const ing = (c) => c.ingresos.entradas + c.ingresos.television + c.ingresos.merchandising + c.ingresos.patrocinio;
    const rep = real.map((c) => c.reputacion);
    return `${g.padEnd(8)} n=${String(cs.length).padStart(3)}  rep ${Math.min(...rep)}-${Math.max(...rep)} (media ${media(rep).toFixed(0)})  pop media ${media(real.map((c) => c.popularidad)).toFixed(0).padStart(2)}` +
        `  ingresos media ${fmtM(media(real.map(ing)))}M  salarios media ${fmtM(media(real.map((c) => c.presupuestoSalarios)))}M` +
        `  fichajes max ${fmtM(Math.max(...real.map((c) => c.presupuestoTraspasos)))}M min ${fmtM(Math.min(...real.map((c) => c.presupuestoTraspasos)))}M`;
});
const top = (liga) => (grupos.get(liga) || []).filter((c) => !c.esFilial).sort((a, b) => a.expectativas.posicionEsperada - b.expectativas.posicionEsperada).slice(0, 3)
    .map((c) => `${c.nombre}: ing ${fmtM(c.ingresos.entradas + c.ingresos.television + c.ingresos.merchandising + c.ingresos.patrocinio).trim()}M, sal ${fmtM(c.presupuestoSalarios).trim()}M, fich ${fmtM(c.presupuestoTraspasos).trim()}M, pop ${c.popularidad}, cant ${c.infraestructuras.cantera}, ${c.filosofiaFichajes}/${c.tactica.estiloJuego}`);
const informe = [
    'INFORME DE BALANCE', '==================', `semilla: ${B.semilla} | clubes: ${todos.length} (${noFiliales.length} no filiales, ${filiales.length} filiales) + ${virtuales.length} canteras virtuales`,
    '', 'RESUMEN POR LIGA (M€ por temporada)', ...filas,
    '', 'TOP 3 DE ALGUNAS LIGAS', ...['esp-1', 'eng-1', 'bra-1', 'esp-2'].flatMap((l) => [`[${l}]`, ...top(l).map((x) => '  ' + x)]),
    '', `AVISOS (${avisos.length})`, ...avisos.map((a) => ' ! ' + a),
].join('\n');
fs.writeFileSync(path.join(OUT, 'informe_balance.txt'), informe);
console.log(informe);
