'use strict';
// Modelo económico PURO del club (sin base de datos): fácil de probar y de equilibrar.
// Importes anuales salvo que se indique. Los ingresos parten de una "base" anual por club que SOLO crece
// con reputación (máx. +6 %/temporada) o al cambiar de división; las decisiones del presidente mueven
// los ingresos dentro de rangos acotados y los gastos escalan con el nivel del club.
const { clamp, lerp } = require('./staff');
const { redondear } = require('./fichajes/utils');

const AREAS = ['entrenamiento', 'cantera', 'estadio'];
const REPARTO = { television: 0.35, patrocinio: 0.25, entradas: 0.25, merchandising: 0.15 };
const PESO_MANT = { entrenamiento: 0.012, cantera: 0.010, estadio: 0.015 };   // por nivel, sobre ingresos base
const NIVELES = {
    entradas: { nombres: ['Muy bajo', 'Bajo', 'Equilibrado', 'Alto', 'Élite'], mult: [0.6, 0.8, 1, 1.3, 1.7] },
    merchandising: { nombres: ['Muy bajo', 'Bajo', 'Equilibrado', 'Alto', 'Élite'], mult: [0.8, 0.9, 1, 1.15, 1.35] }
};
const INVERSION = { nombres: ['Recorte', 'Mínimo', 'Mejora', 'Intensiva'], coste: [0.55, 1, 1.45, 2.0], progreso: [-25, 0, 8, 16] };
const RANURAS = { principal: 0.65, secundario: 0.35 };                         // reparto del patrocinio
const PREMIOS = { liga: 0.15, subcampeonLiga: 0.08, copa: 0.06, continental: 0.30, continentalMenor: 0.12, ascenso: 0.20 };
const DIVISION = { television: 1.8, patrocinio: 1.35, entradas: 1.25, merchandising: 1.25 };   // por escalón
// Tope de capital que puede inyectar la propiedad cada temporada (fracción de los ingresos base)
const PROPIEDAD = { socios: 0, sad: 0.12, inversor: 0.30, 'club-estado': 0.35 };
const CFG = {
    OPERATIVOS: 0.07, IMPUESTO: 0.15, INTERES: 0.07, AMORTIZACION: 0.08, CUOTA_MAX: 0.15,
    SIN_PATROCINIO: 0.8, OCUP_BAJA: 0.6, OCUP_SUBE: 0.25, MORAL_INERCIA: 0.15, ENFRIAMIENTO_TARIFAS: 3, PARTIDOS_CASA: 19,
    COMISION: [0.35, 0.15], TOPE_REASIGNACION: 0.12, COSTE_ESTRELLA: 82
};

const suma = o => Object.values(o || {}).reduce((a, b) => a + (b || 0), 0);
const temporadaDe = f => new Date(f).getUTCFullYear() - (new Date(f).getUTCMonth() < 6 ? 1 : 0);
const claveMes = f => new Date(f).toISOString().slice(0, 7);
const mesesEntre = (a, b) => { const [ya, ma] = a.split('-').map(Number), [yb, mb] = b.split('-').map(Number); return (yb - ya) * 12 + mb - ma; };

// ---------------------------------------------------------------- calibración y crecimiento
/**
 * Ingresos base anuales. Si el club trae cifras curadas en `ingresos` se respetan; si no, se calibran
 * con sus costes para que parta con un margen pequeño (2-10 % sobre el sueldo): nadie nace rico.
 */
function calibrarBase(club, sueldos, { forzar = false } = {}) {
    if (!forzar && suma(club.finanzas?.base) > 0) return club.finanzas.base;
    const i = club.ingresos || {};
    const curados = { television: i.television, patrocinio: i.patrocinio, entradas: i.entradas, merchandising: i.merchandising };
    if (suma(curados) > 0) return curados;
    const infra = club.infraestructuras || {};
    const peso = AREAS.reduce((t, a) => t + PESO_MANT[a] * (infra[a] || 1), 0);
    const margen = 1.02 + 0.08 * (club.reputacion || 0) / 100;
    const total = sueldos * margen / (1 - Math.min(peso, 0.5) - CFG.OPERATIVOS);
    return Object.fromEntries(Object.entries(REPARTO).map(([k, v]) => [k, Math.round(total * v)]));
}

const escalar = (base, f) => Object.fromEntries(Object.entries(base).map(([k, v]) => [k, Math.round((v || 0) * (typeof f === 'function' ? f(k) : f))]));

/** Cada temporada: los ingresos siguen a la reputación, de forma gradual (entre -5 % y +6 %). */
function evolucionarBase(club, base) {
    const ref = club.finanzas?.repRef ?? club.reputacion ?? 0;
    return escalar(base, clamp(1 + 0.8 * ((club.reputacion || 0) - ref) / 100, 0.95, 1.06));
}

/** Ascenso/descenso: cada escalón de división cambia los ingresos (la TV mucho más que el resto). */
function ajustarPorDivision(club, base) {
    const paso = (club.finanzas?.divisionRef ?? club.division ?? 1) - (club.division || 1);   // >0 = ascenso
    return paso ? escalar(base, k => Math.pow(DIVISION[k] || 1, paso)) : base;
}

// ---------------------------------------------------------------- palancas de ingresos
const nivelTarifa = (club, tipo) => clamp(Math.round(club.finanzas?.tarifas?.[tipo] ?? 3), 1, 5);
const multTarifa = (club, tipo) => NIVELES[tipo].mult[nivelTarifa(club, tipo) - 1];

/** Demanda potencial (1 = estadio justo lleno a precio equilibrado). Sube con popularidad, resultados y estadio. */
function demandaBase(club, entorno) {
    const resultados = 1 + 0.15 * (entorno.rendimiento || 0);
    const estadio = 0.92 + 0.04 * (club.infraestructuras?.estadio ?? 3);
    const ambiente = 0.9 + 0.2 * (club.aficion?.moral ?? 60) / 100;
    return (0.30 + 0.0085 * (club.popularidad ?? 50)) * resultados * estadio * ambiente;
}

/** Ocupación a la que tiende el estadio con ese precio. Los clubes grandes toleran subidas; los modestos, no. */
function ocupacionObjetivo(club, entorno, mult = multTarifa(club, 'entradas')) {
    const elasticidad = 1.4 - 0.6 * (club.popularidad ?? 50) / 100;
    return clamp(demandaBase(club, entorno) * Math.pow(mult, -elasticidad), 0.1, 1);
}

/** Beneficio relativo del merchandising: precio alto = más margen pero menos volumen; las estrellas empujan. */
function factorMerch(club, entorno) {
    const m = multTarifa(club, 'merchandising'), e = 2.0 - 1.2 * (club.popularidad ?? 50) / 100, coste = 0.5;
    const margen = (m - coste) * Math.pow(m, -e) / (1 - coste);
    const estrellas = clamp(1 + 0.05 * ((entorno.estrellas || 0) - (entorno.estrellasEsperadas || 0)), 0.9, 1.25);
    return margen * estrellas;
}

/** TV según liga (ya incluida en la base) y posición en la tabla: entre ×0,85 y ×1,15. */
const factorTV = entorno => 0.85 + 0.30 * (entorno.posNorm ?? 0.5);

const vigente = (c, fecha) => !!c && (!fecha || new Date(c.fin) > new Date(fecha));

function patrocinioAnualDe(club, base, ef, esUsuario, fecha) {
    if (!esUsuario) return (base.patrocinio || 0) * (1 + ef.bonusComercial);          // la CPU firma "lo normal"
    const p = club.finanzas?.patrocinio || {};
    return Object.entries(RANURAS).reduce((t, [r, peso]) =>
        t + (vigente(p[r], fecha) ? p[r].fijoAnual : (base.patrocinio || 0) * peso * CFG.SIN_PATROCINIO), 0);
}

// ---------------------------------------------------------------- infraestructuras
/** Mínimo = mantiene. Por encima acumula progreso (sube de nivel a +100); recortar degrada (baja a -100). */
function evolucionarInfra(nivel, progresoActual, inversion) {
    const delta = INVERSION.progreso[inversion];
    let p = progresoActual + (delta > 0 ? delta / (1 + 0.3 * (nivel - 1)) : delta);
    if (inversion === 1) p *= 0.8;                       // sin extra, el progreso se diluye hacia 0
    let n = nivel;
    if (p >= 100) { if (n < 5) { n++; p = 0; } else p = 100; }
    else if (p <= -100) { if (n > 1) { n--; p = -40; } else p = -100; }
    return { nivel: n, progreso: Math.round(p * 10) / 10 };
}

// ---------------------------------------------------------------- simulación mensual
/**
 * Un mes completo de un club. Devuelve cuenta de resultados y el nuevo estado (ocupación, ambiente, infraestructuras).
 * No toca nada: sirve igual para liquidar, para la previsión del panel y para la auditoría.
 */
function simularMes({ club, base, sueldos, ef, entorno = {}, fecha, esUsuario = false }) {
    const fin = club.finanzas || {}, totalBase = suma(base);
    const b = k => base[k] || 0, mes = v => Math.round(v / 12);

    // Taquilla: el precio actúa al instante, la afición reacciona despacio
    const mult = multTarifa(club, 'entradas');
    const ref = fin.ocupacionRef || ocupacionObjetivo(club, entorno, 1);
    const objetivo = ocupacionObjetivo(club, entorno, mult);
    const previa = club.aficion?.ocupacionMedia || ref;
    // La grada se vacía rápido ante una subida de precios y vuelve despacio: alternar tarifas no compensa
    const ocupacion = previa + (objetivo < previa ? CFG.OCUP_BAJA : CFG.OCUP_SUBE) * (objetivo - previa);
    const fTV = factorTV(entorno), fMerch = factorMerch(club, entorno);
    const patrocinioAnual = patrocinioAnualDe(club, base, ef, esUsuario, fecha);

    const ingresos = {
        television: mes(b('television') * fTV),
        entradas: mes(b('entradas') * mult * ocupacion / ref),
        patrocinio: mes(patrocinioAnual),
        merchandising: mes(b('merchandising') * fMerch * (1 + ef.bonusComercial))
    };

    // Instalaciones: el coste crece con el nivel y con lo que inviertas
    const infra = {};
    let mantenimiento = 0;
    for (const a of AREAS) {
        const nivel = clamp(club.infraestructuras?.[a] || 1, 1, 5), inv = clamp(fin.inversion?.[a] ?? 1, 0, 3);
        mantenimiento += PESO_MANT[a] * nivel * totalBase * INVERSION.coste[inv];
        infra[a] = evolucionarInfra(nivel, fin.progresoInfra?.[a] || 0, inv);
    }
    mantenimiento *= 1 - ef.ahorroMantenimiento;

    // Deuda: intereses (el director financiero los abarata) + amortización obligatoria con tope
    const deuda = club.deuda || 0;
    const intereses = deuda * CFG.INTERES * (1 - ef.ahorroMantenimiento) / 12;
    const amortizacion = Math.max(0, Math.min(deuda, deuda * CFG.AMORTIZACION / 12, CFG.CUOTA_MAX * totalBase / 12 - intereses));

    const operativos = CFG.OPERATIVOS * totalBase / 12;
    const antesImpuestos = suma(ingresos) - mes(sueldos) - mantenimiento / 12 - operativos - intereses;
    const gastos = {
        sueldos: mes(sueldos), mantenimiento: mes(mantenimiento), operativos: Math.round(operativos),
        deuda: Math.round(intereses), amortizacion: Math.round(amortizacion),
        impuestos: Math.round(CFG.IMPUESTO * Math.max(0, antesImpuestos))
    };

    // Ambiente de la grada: precios altos sin resultados lo enfrían; precios bajos lo calientan
    const nivelE = nivelTarifa(club, 'entradas'), rend = entorno.rendimiento || 0;
    const castigo = Math.max(0, nivelE - 3) * 8 * (rend < 0.1 ? 1.5 : 0.4), premio = Math.max(0, 3 - nivelE) * 3;
    const moralPrevia = club.aficion?.moral ?? 60;
    const moral = clamp(moralPrevia + CFG.MORAL_INERCIA * (clamp(60 + 40 * rend - castigo + premio, 0, 100) - moralPrevia), 0, 100);

    return {
        ingresos, gastos, resultado: suma(ingresos) - suma(gastos),
        estado: { ocupacion, moral, infra, amortizacion: gastos.amortizacion },
        detalle: { factorTV: fTV, multEntradas: mult, ocupacionObjetivo: objetivo, ocupacionRef: ref, factorMerch: fMerch, patrocinioAnual }
    };
}

/** Ingreso estimado por partido en casa (informativo: la taquilla se liquida prorrateada cada mes). */
const ingresoPorPartido = (club, base, entorno, ocupacion) =>
    Math.round((base.entradas || 0) * multTarifa(club, 'entradas') * ocupacion / (club.finanzas?.ocupacionRef || ocupacionObjetivo(club, entorno, 1)) / CFG.PARTIDOS_CASA);

const desgloseTV = (base, entorno) => {
    const factor = factorTV(entorno);
    return { base: base.television || 0, factor, anual: Math.round((base.television || 0) * factor), mensual: Math.round((base.television || 0) * factor / 12) };
};
const tablaPremios = base => [
    ['liga', 'Campeón de liga'], ['subcampeonLiga', 'Subcampeón de liga'], ['ascenso', 'Campeón de división inferior (ascenso)'],
    ['copa', 'Campeón de copa'], ['continental', 'Campeón continental'], ['continentalMenor', 'Campeón de torneo continental menor']
].map(([clave, nombre]) => ({ clave, nombre, importe: Math.round(suma(base) * PREMIOS[clave]) }));

// ---------------------------------------------------------------- patrocinio
const MARCAS = ['Aurora Telecom', 'Nórdica Energía', 'Banco Meridiano', 'Costa Airways', 'Velox Motors', 'Atlas Seguros',
    'Helios Solar', 'Puerto Sur Logística', 'Quantia Tecnología', 'Alba Bebidas'];
const PERFILES = [
    { ranura: 'principal', perfil: 'seguro', anios: 4, mult: 1.08, bonus: 'pocos' },
    { ranura: 'principal', perfil: 'objetivos', anios: 3, mult: 0.70, bonus: 'altos' },
    { ranura: 'secundario', perfil: 'corto', anios: 1, mult: 1.04, bonus: null },
    { ranura: 'secundario', perfil: 'largo', anios: 5, mult: 0.90, bonus: null }
];
const OBJETIVOS = {   // [clave, fracción del fijo de referencia]
    alto: [['liga', 0.45], ['europa', 0.25]],
    medio: [['europa', 0.30], ['copa', 0.10], ['permanencia', 0.10]],
    bajo: [['permanencia', 0.25], ['copa', 0.15]]
};
const hash = s => { let h = 2166136261; for (const ch of String(s)) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
const prng = semilla => () => {
    semilla = (semilla + 0x6D2B79F5) | 0;
    let t = Math.imul(semilla ^ (semilla >>> 15), 1 | semilla);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** 4 ofertas por temporada, deterministas (recargar la página no las cambia). El director financiero mejora todo un %. */
function generarOfertas({ club, base, ef, temporada }) {
    const rnd = prng(hash(`${club.slug || club._id}:${temporada}`));
    const marcas = [...MARCAS].sort(() => rnd() - 0.5);
    const tier = (club.reputacion || 0) >= 75 ? 'alto' : (club.reputacion || 0) >= 50 ? 'medio' : 'bajo';
    const comercial = 1 + (ef.bonusComercial || 0);
    return PERFILES.map((p, i) => {
        const ref = (base.patrocinio || 0) * RANURAS[p.ranura];
        const reparto = p.bonus === 'altos' ? OBJETIVOS[tier] : p.bonus === 'pocos' ? [[OBJETIVOS[tier][0][0], 0.05]] : [];
        return {
            id: `${temporada}-${i + 1}`, ranura: p.ranura, perfil: p.perfil, anios: p.anios, patrocinador: marcas[i],
            fijoAnual: redondear(ref * p.mult * lerp(0.94, 1.06, rnd()) * comercial),
            bonus: reparto.map(([clave, k]) => ({ clave, importe: redondear(ref * k * comercial) }))
        };
    });
}

const contratoDesdeOferta = (o, fecha) => ({
    id: o.id, patrocinador: o.patrocinador, ranura: o.ranura, perfil: o.perfil, fijoAnual: o.fijoAnual, bonus: o.bonus,
    inicio: new Date(fecha), fin: new Date(Date.UTC(temporadaDe(fecha) + o.anios, 5, 30, 12))
});

/** Solo se puede firmar sobre una ranura libre o cuyo contrato acaba esta temporada. */
function puedeFirmar(club, ranura, fecha) {
    const c = club.finanzas?.patrocinio?.[ranura];
    return !vigente(c, fecha) || new Date(c.fin) <= new Date(Date.UTC(temporadaDe(fecha) + 1, 5, 30, 23, 59));
}

/** Primas de los patrocinadores vigentes para ese logro (fecha = null: se aceptan todos los contratos guardados). */
const bonusDe = (club, clave, fecha = null) => ['principal', 'secundario']
    .map(r => club.finanzas?.patrocinio?.[r]).filter(c => vigente(c, fecha))
    .flatMap(c => c.bonus || []).filter(b => b.clave === clave).reduce((t, b) => t + (b.importe || 0), 0);

// ---------------------------------------------------------------- propiedad, fondos, staff
const topeInyeccion = (club, totalBase) => (PROPIEDAD[club.propiedad] ?? 0) * totalBase;
const inyeccionUsada = (club, temporada) => club.finanzas?.inyectado?.temporada === temporada ? club.finanzas.inyectado.importe || 0 : 0;

/** La propiedad solo tapa el agujero (nunca deja superávit) y hasta su tope anual. */
function inyeccionCapital(club, cajaTras, totalBase, temporada) {
    const margen = topeInyeccion(club, totalBase) - inyeccionUsada(club, temporada);
    return Math.round(Math.max(0, Math.min(-cajaTras, margen)));
}

const comisionTransferencia = ef => lerp(CFG.COMISION[0], CFG.COMISION[1], ef.habilidad || 0);

/** Reasignar entre fichajes y salarios siempre pierde una comisión (menor con buen Director Deportivo). */
function planTransferencia({ club, desde, importe, ef, totalBase, temporada }) {
    if (!['traspasos', 'salarios'].includes(desde)) return { error: 'Origen no válido' };
    if (!(importe > 0)) return { error: 'Importe no válido' };
    const comision = comisionTransferencia(ef), recibe = Math.round(importe * (1 - comision));
    if (desde === 'traspasos') {
        if (importe > (club.presupuestoTraspasos || 0)) return { error: 'No tienes tanta caja' };
        return { comision, recibe, inc: { presupuestoTraspasos: -importe, presupuestoSalarios: recibe } };
    }
    if (importe > (club.presupuestoSalarios || 0) * 0.5) return { error: 'Solo puedes mover hasta la mitad del margen salarial' };
    const usado = club.finanzas?.reasignado?.temporada === temporada ? club.finanzas.reasignado.importe || 0 : 0;
    const restante = Math.max(0, CFG.TOPE_REASIGNACION * totalBase - usado);
    if (recibe > restante) return { error: `Límite de la temporada: solo puedes convertir en caja ${Math.round(restante)} más` };
    return { comision, recibe, reasignar: recibe, inc: { presupuestoSalarios: -importe, presupuestoTraspasos: recibe } };
}

/** Consejo del Director Deportivo sobre el reparto entre fichajes y salarios (solo si lo tienes). */
function sugerirReparto({ club, informe, ef, sueldosAnuales, gastoMensual }) {
    if (!ef.hayDirector || !informe) return null;
    const margen = club.presupuestoSalarios || 0;
    if (informe.nivel === 'critico') return { desde: null, importe: 0, motivo: 'Las cuentas no admiten mover dinero: toca reducir gastos o vender.' };
    if (margen < 0.05 * sueldosAnuales && informe.cajaFinal > 3 * gastoMensual) {
        return { desde: 'traspasos', importe: Math.round(informe.cajaFinal * 0.25), motivo: 'Te queda poco margen salarial pero la caja aguanta: conviene ampliarlo.' };
    }
    if (margen > 0.35 * sueldosAnuales && (club.presupuestoTraspasos || 0) < 3 * gastoMensual) {
        return { desde: 'salarios', importe: Math.round(margen * 0.2), motivo: 'Tienes margen salarial sin usar y poca caja para fichar.' };
    }
    return null;
}

module.exports = {
    AREAS, REPARTO, PESO_MANT, NIVELES, INVERSION, RANURAS, PREMIOS, PROPIEDAD, CFG, suma, temporadaDe, claveMes, mesesEntre,
    calibrarBase, evolucionarBase, ajustarPorDivision, nivelTarifa, multTarifa, ocupacionObjetivo, factorMerch, factorTV,
    evolucionarInfra, simularMes, ingresoPorPartido, desgloseTV, tablaPremios, generarOfertas, contratoDesdeOferta,
    puedeFirmar, bonusDe, topeInyeccion, inyeccionUsada, inyeccionCapital, comisionTransferencia, planTransferencia, sugerirReparto
};
