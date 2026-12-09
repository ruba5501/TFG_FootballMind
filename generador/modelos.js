/**
 * MODELOS DE BALANCE: funciones puras, sin I/O ni aleatoriedad propia.
 * Cada función recibe los parámetros (de balance.json) y el ruido ya calculado.
 */
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
/** 0 (reputación <=50) .. 1 (reputación >=95): escala común para todas las curvas */
const nivel = (rep) => clamp((rep - 50) / 45, 0, 1);

/** Redondeos "bonitos" para presupuestos (misma filosofía que el generador antiguo) */
const redondearPresupuesto = (n) => {
    if (n >= 100e6) return Math.round(n / 1e6) * 1e6;
    if (n >= 10e6) return Math.round(n / 5e5) * 5e5;
    if (n >= 1e6) return Math.round(n / 1e5) * 1e5;
    if (n >= 5e5) return Math.round(n / 5e4) * 5e4;
    return Math.round(n / 1e4) * 1e4;
};
const redondearIngreso = (n) => (n >= 10e6 ? Math.round(n / 1e5) * 1e5 : Math.round(n / 1e4) * 1e4);

// --- Reputación y popularidad -------------------------------------------------
/** rango 1 = mejor club de la liga. Curva convexa: pocos arriba, muchos en la zona media. */
function reputacionPorRango(rango, n, cfg, gamma) {
    if (n <= 1) return cfg.repTecho;
    const f = clamp((n - rango) / (n - 1), 0, 1);
    return Math.round(cfg.repSuelo + (cfg.repTecho - cfg.repSuelo) * Math.pow(f, gamma));
}
function popularidad(rep, bonus, ruido, p) {
    return Math.round(clamp(p.pendiente * rep + p.base + bonus + ruido * p.ruido, p.min, p.max));
}

// --- Afición -----------------------------------------------------------------
function ocupacion(pop, ruido, o) {
    return clamp(o.base + o.rango * Math.pow(pop / 100, o.exp) + ruido * o.ruido, o.min, o.max);
}
function aficion(capacidad, pop, ruidoOcup, propiedad, A) {
    const ocup = ocupacion(pop, ruidoOcup, A.ocupacion);
    const asistencia = Math.round(capacidad * ocup);
    const abonados = Math.round(asistencia * (A.abonadosSobreAsistencia.base + A.abonadosSobreAsistencia.pop * pop / 100));
    const socios = Math.round(abonados * (A.sociosSobreAbonados[propiedad] ?? 1));
    const r100 = (n) => (n >= 1000 ? Math.round(n / 100) * 100 : n);
    return { ocupacionMedia: Math.round(ocup * 100) / 100, asistenciaMedia: r100(asistencia), abonados: r100(abonados), socios: r100(socios) };
}

// --- Ingresos ------------------------------------------------------------------
const precioEntrada = (precioBase, rep, e) => precioBase * (e.min + e.rango * Math.pow(nivel(rep), e.exp));
/** Cuota de la TV que se lleva el club: más para los mejores; tvExp=0 reparto igualitario */
function repartoTV(rango, n, exp) {
    const w = (k) => Math.pow(n - k + 1, exp);
    let s = 0; for (let k = 1; k <= n; k++) s += w(k);
    return w(rango) / s;
}
const comercial = (rep, pop, escala, c) => c.techoM * 1e6 * escala * Math.pow((rep + pop) / 200, c.exp);

// --- Perfil de gestión -----------------------------------------------------
function filosofiaFichajes(ctx) {
    const { t, cantera, propiedad } = ctx;
    return {
        cantera: 0.5 + (cantera >= 4 ? 2 : 0) + (propiedad === 'socios' ? 1 : 0) - (t > 0.8 ? 0.5 : 0),
        estrellas: t > 0.75 ? 3 : (propiedad === 'inversor' || propiedad === 'club-estado' ? 2 : 0.2),
        jovenes_promesas: 1 + (cantera >= 3 ? 1 : 0) + (t < 0.5 ? 1 : 0),
        veteranos: 0.5 + (t < 0.45 && cantera <= 2 ? 1.5 : 0),
        equilibrada: 1.5,
    };
}
/** Pesos de estilo de juego, con los valores del enum de tactica.estiloJuego del modelo Club */
function estiloJuego(ctx) {
    const { t, cantera } = ctx;
    return {
        'TIKI-TAKA': (t > 0.6 ? 2 : 0.4) + (cantera >= 4 ? 0.5 : 0),
        'PRESIÓN ALTA': 1 + (t > 0.5 ? 0.7 : 0),
        'CONTRAATAQUE': t < 0.5 ? 2 : (t > 0.8 ? 0.8 : 1.3),
        'BALÓN LARGO': t < 0.4 ? 1.2 : (t < 0.6 ? 0.2 : 0),   // imposible en clubes grandes
        'JUEGO POR BANDAS': 0.8,
        'PONER CENTROS': t < 0.5 ? 0.8 : (t < 0.65 ? 0.2 : 0),
        'AUTOBÚS': t < 0.25 ? 1.2 : 0,
        'ESTÁNDAR': 1.5,
    };
}
/** Pesos de mentalidad (enum de tactica.mentalidad), coherentes con el estilo elegido */
function mentalidad(ctx, estilo) {
    const { t } = ctx;
    const defensivo = estilo === 'AUTOBÚS' || estilo === 'CONTRAATAQUE';
    const ofensivo = estilo === 'TIKI-TAKA' || estilo === 'PRESIÓN ALTA';
    return {
        MUY_DEFENSIVA: estilo === 'AUTOBÚS' ? 2 : 0,
        DEFENSIVA: (t < 0.35 ? 1.5 : 0.2) + (defensivo ? 0.8 : 0),
        EQUILIBRADA: 2,
        OFENSIVA: (t > 0.6 ? 2 : 0.5) + (ofensivo ? 1 : 0),
        ULTRA_OFENSIVA: t > 0.85 && ofensivo ? 0.6 : 0,
    };
}
const FORMACIONES_POR_ESTILO = {
    'TIKI-TAKA': { '4-3-3': 3, '4-2-3-1': 2 },
    'PRESIÓN ALTA': { '4-3-3': 2, '4-2-3-1': 2, '3-5-2': 1, '4-4-2': 1 },
    'CONTRAATAQUE': { '4-4-2': 2, '4-2-3-1': 2, '5-3-2': 1.5, '3-5-2': 1 },
    'BALÓN LARGO': { '4-4-2': 3, '5-3-2': 1, '4-2-3-1': 1 },
    'JUEGO POR BANDAS': { '4-4-2': 2, '4-3-3': 2, '3-5-2': 1.5 },
    'PONER CENTROS': { '4-4-2': 3, '4-2-3-1': 1 },
    'AUTOBÚS': { '5-3-2': 3, '4-4-2': 1.5 },
    'ESTÁNDAR': { '4-2-3-1': 3, '4-3-3': 2, '4-4-2': 2, '3-5-2': 1 },
};

/** Fusión recursiva para los overrides manuales */
function fusionar(base, extra) {
    const r = { ...base };
    for (const [k, v] of Object.entries(extra)) {
        r[k] = v && typeof v === 'object' && !Array.isArray(v) ? fusionar(base[k] || {}, v) : v;
    }
    return r;
}

module.exports = {
    clamp, lerp, nivel, redondearPresupuesto, redondearIngreso,
    reputacionPorRango, popularidad, aficion, precioEntrada, repartoTV, comercial,
    filosofiaFichajes, estiloJuego, mentalidad, FORMACIONES_POR_ESTILO, fusionar,
};
