'use strict';
/**
 * Datos de formato (declarativos). Sustituye a las listas por nombre y a los números mágicos de los archivos antiguos.
 * Lo marcado con [REVISAR] es una primera versión de referencia: ajústala con tus reglas reales.
 */
const { fechaEnSemanaDeMes } = require('../core/reglas');
const err = (code, msg) => Object.assign(new Error(msg), { code });

// ---- Detección del formato de una Competicion (config.formato manda; si no, por tipo + nombre) ----
const REGLAS_NOMBRE = {
    internacional_europa: [['uecl', /conference/i], ['ucl', /champions/i], ['uel', /europa|league/i]],
    internacional_america: [['libertadores', /libertadores/i], ['sudamericana', /sudamericana|sulamericana/i]]
};
function detectarFormato(comp) {
    if (comp.config && comp.config.formato) return comp.config.formato;
    if (comp.tipo === 'liga') return 'liga';
    if (comp.tipo === 'copa') return 'copa';
    if (comp.tipo === 'supercopa') return 'supercopa';
    for (const [f, re] of REGLAS_NOMBRE[comp.tipo] || []) if (re.test(comp.nombre)) return f;
    throw err('COMPETICION_SIN_FORMATO', `No se pudo determinar el formato de "${comp.nombre}" (${comp.tipo}). Define Competicion.config.formato.`);
}

// ---- Franjas internacionales (UTC de referencia) ----
const TUE_WED = [{ off: 1, h: 17, valor: 2 }, { off: 1, h: 19, valor: 5 }, { off: 2, h: 17, valor: 2 }, { off: 2, h: 19, valor: 5 }];
const THU = [{ off: 3, h: 17, valor: 2 }, { off: 3, h: 19, valor: 5 }];
const TUE_THU = [{ off: 1, h: 19, valor: 4 }, { off: 2, h: 19, valor: 5 }, { off: 3, h: 19, valor: 3 }];

// semanas = índice de semana (0 = lunes de la semana del 14-ago) de cada jornada.
const FORMATOS_INTL = {
    ucl:  { tipo: 'suizo',  numBombos: 4, rivalesPorBombo: 2, maxMismoPais: 2, jornadas: 8, semanas: [5, 7, 10, 12, 15, 17, 22, 23], plantilla: TUE_WED, ko: [{ clave: 'playoff', semanas: [26, 27] }, { clave: 'r16', semanas: [30, 31] }, { clave: 'qf', semanas: [34, 35] }, { clave: 'sf', semanas: [37, 38] }, { clave: 'final', semanas: [41] }] },
    uel:  { tipo: 'suizo',  numBombos: 4, rivalesPorBombo: 2, maxMismoPais: 2, jornadas: 8, semanas: [5, 7, 10, 12, 15, 17, 22, 23], plantilla: THU, ko: [{ clave: 'playoff', semanas: [26, 27] }, { clave: 'r16', semanas: [30, 31] }, { clave: 'qf', semanas: [34, 35] }, { clave: 'sf', semanas: [37, 38] }, { clave: 'final', semanas: [41] }] },
    uecl: { tipo: 'suizo',  numBombos: 6, rivalesPorBombo: 1, maxMismoPais: 2, jornadas: 6, semanas: [7, 10, 12, 15, 17, 23], plantilla: THU, ko: [{ clave: 'playoff', semanas: [26, 27] }, { clave: 'r16', semanas: [30, 31] }, { clave: 'qf', semanas: [34, 35] }, { clave: 'sf', semanas: [37, 38] }, { clave: 'final', semanas: [41] }] },
    libertadores: { tipo: 'grupos', numGrupos: 8, tamGrupo: 4, maxMismoPais: 1, jornadas: 6, semanas: [7, 10, 12, 15, 17, 18], plantilla: TUE_THU, ko: [{ clave: 'r16', semanas: [30, 31] }, { clave: 'qf', semanas: [34, 35] }, { clave: 'sf', semanas: [37, 38] }, { clave: 'final', semanas: [41] }] },
    sudamericana: { tipo: 'grupos', numGrupos: 8, tamGrupo: 4, maxMismoPais: 1, jornadas: 6, semanas: [7, 10, 12, 15, 17, 18], plantilla: TUE_THU, terceros: 'libertadores', ko: [{ clave: 'playoff', semanas: [26, 27] }, { clave: 'r16', semanas: [30, 31] }, { clave: 'qf', semanas: [34, 35] }, { clave: 'sf', semanas: [37, 38] }, { clave: 'final', semanas: [41] }] }
};
// Semanas reservadas para las eliminatorias continentales (aún sin cruces): copas y MID de liga las evitan.
const SEMANAS_KO_INTL = [26, 27, 30, 31, 34, 35, 37, 38, 41];

// ---- Finales continentales: fechas EXACTAS en mayo ----
// semana: 3 = semana del 3er sábado de mayo; 'ultima' = semana del último sábado de mayo (ver fechaEnSemanaDeMes).
// Esta tabla manda sobre `ko[final].semanas` de FORMATOS_INTL (índices de semana aproximados).
const MES_FINALES = 4;          // mayo (0-based)
const HORA_FINAL_UTC = 19;      // 21:00 CEST
const FINALES_INTL = {
    uecl:         { semana: 3,        dia: 'mie' },
    uel:          { semana: 'ultima', dia: 'mie' },
    sudamericana: { semana: 'ultima', dia: 'mie' },
    ucl:          { semana: 'ultima', dia: 'sab' },
    libertadores: { semana: 'ultima', dia: 'sab' }
};
/** Instante (Date, UTC) de la final del formato en la temporada que empieza en `anioInicio`; null si no tiene. */
function fechaFinalDe(formato, anioInicio) {
    const f = FINALES_INTL[formato];
    return f ? fechaEnSemanaDeMes(anioInicio + 1, MES_FINALES, f.semana, f.dia, HORA_FINAL_UTC) : null;
}

// ---- Copas nacionales [REVISAR por país] ----
const COPA_DEFECTO = { cabezas: true, cabezasDesde: 16, localia: 'menor_categoria', finalNeutral: true, legsPorTamano: {} };
const COPAS_POR_PAIS = {
    'España': { legsPorTamano: { 4: 2 } }, 'Italia': { legsPorTamano: { 4: 2 } }, 'Portugal': { legsPorTamano: { 4: 2 } },
    'Brasil': { legsPorTamano: { 16: 2, 8: 2, 4: 2 } }, 'Argentina': {}, 'Inglaterra': {}, 'Alemania': {}, 'Francia': {},
    'Turquía': { legsPorTamano: { 4: 2 } }, 'Bélgica': { legsPorTamano: { 4: 2 } },
    'Escocia': {}, 'Suiza': {}
};
function specCopaDe(comp) {
    return { ...COPA_DEFECTO, ...(COPAS_POR_PAIS[comp.pais] || {}), ...((comp.config && comp.config.spec) || {}) };
}

// ---- Liga: vueltas pedidas ----
function indexarLigas(json) {
    if (!json) return new Map();
    const arr = Array.isArray(json) ? json : (json.ligas || Object.values(json).filter(v => v && typeof v === 'object' && v.nombre));
    return new Map(arr.map(l => [l.nombre, l]));
}
/** liga_simple => 1 vuelta; liga_doble (o sin dato) => 'auto' (doble si cabe en la ventana). */
function vueltasDe(comp, ligasIdx) {
    if (comp.config && comp.config.vueltas) return comp.config.vueltas;
    const l = ligasIdx.get(comp.nombre);
    if (l && l.formato === 'liga_simple') return 1;
    return 'auto';
}
const simulacionDe = (comp, ligasIdx) => (comp.config && comp.config.simulacion) || (ligasIdx.get(comp.nombre) || {}).simulacion || 'completa';

module.exports = { detectarFormato, FORMATOS_INTL, SEMANAS_KO_INTL, FINALES_INTL, fechaFinalDe, specCopaDe, COPAS_POR_PAIS, indexarLigas, vueltasDe, simulacionDe };