// backend/engine/motorJuego.js
// Motor de simulación de partidos v2: táctico, jerárquico y con margen para la sorpresa.
//
// Contrato público (compatible con juego.js / partidoEnVivo.js):
//   simularPartido(local, visitante, tipoPartido, opcionesEliminatoria)
//        -> { marcador, posesion, eventos, ganadorPenaltis, marcadorTanda,
//             jugadoresLocal, jugadoresVisitante, + goles, estadisticas, participantes... }
//   simularTramoMinutos(local, visitante, minIni, minFin, estadoPartido)
//        -> { golesLocal, golesVisitante, posesionLocal, momentumLocal, momentumVisitante, eventos }
//
// Todo el estado interno del partido vive en `local.motor` (JSON-safe, sobrevive a la sesión de Express)
// y NUNCA se escribe en campos que Mongoose pueda descartar. La única mutación sobre el modelo es
// `jugador.estado.forma` (fatiga en vivo), igual que el motor anterior.

'use strict';

// =====================================================================================
//  UTILIDADES
// =====================================================================================
let R = Math.random;
function fijarAleatorio(fn) { R = (typeof fn === 'function') ? fn : Math.random; } // útil para tests

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const sig = x => 1 / (1 + Math.exp(-x));
const logit = p => Math.log(p / (1 - p));
const elige = arr => arr[Math.floor(R() * arr.length)];
function gauss() { let u = 0, v = 0; while (!u) u = R(); while (!v) v = R(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
const otro = lado => (lado === 'local' ? 'visitante' : 'local');
const idDe = j => String(j && j._id !== undefined ? j._id : (j && j.id));

function eligePonderado(items, pesoFn) {
    if (!items.length) return null;
    let total = 0;
    const pesos = items.map(it => { const p = Math.max(0, pesoFn(it)); total += p; return p; });
    if (total <= 0) return elige(items);
    let r = R() * total;
    for (let i = 0; i < items.length; i++) { r -= pesos[i]; if (r <= 0) return items[i]; }
    return items[items.length - 1];
}

// =====================================================================================
//  ATRIBUTOS (nombres EXACTOS del esquema Jugador)
// =====================================================================================
// Lectura con fallback: si el atributo no existe o está a 0 (valor por defecto del esquema), se usa
// la valoración global del jugador; si tampoco hay, 50.
function attr(j, cat, nombre) {
    const v = j && j.atributos && j.atributos[cat] ? j.atributos[cat][nombre] : undefined;
    if (Number.isFinite(v) && v > 0) return v;
    const val = j && j.valoracion;
    return (Number.isFinite(val) && val > 0) ? val : 50;
}
// Sin fallback (para atributos de portero en jugadores de campo, que son 0 legítimo)
function attrRaw(j, cat, nombre) {
    const v = j && j.atributos && j.atributos[cat] ? j.atributos[cat][nombre] : undefined;
    return Number.isFinite(v) ? v : 0;
}
const mezcla = (j, lista) => lista.reduce((s, [c, n, w]) => s + attr(j, c, n) * w, 0);

// Habilidades derivadas (se calculan una vez por jugador y partido)
function calcularBase(j) {
    const esPOR = j.posicionPrincipal === 'POR';
    const b = {};
    b.def = mezcla(j, [['defensa', 'marcaje', .2], ['defensa', 'entradas', .2], ['defensa', 'intercepciones', .2],
                        ['defensa', 'colocacion', .2], ['defensa', 'despejes', .1], ['defensa', 'duelosAereos', .1]]);
    b.mid = mezcla(j, [['pase', 'paseCorto', .25], ['pase', 'vision', .2], ['habilidad', 'controlBalon', .2],
                        ['defensa', 'intercepciones', .1], ['defensa', 'colocacion', .1], ['fisico', 'resistencia', .1], ['mental', 'concentracion', .05]]);
    b.att = mezcla(j, [['tiro', 'definicion', .25], ['habilidad', 'regate', .2], ['habilidad', 'desmarques', .15], ['pase', 'paseCorto', .1],
                        ['pase', 'vision', .1], ['fisico', 'velocidad', .1], ['fisico', 'aceleracion', .05], ['habilidad', 'controlBalon', .05]]);
    b.fin = mezcla(j, [['tiro', 'definicion', .42], ['tiro', 'potenciaTiro', .18], ['mental', 'composturaBajoPresion', .15], ['habilidad', 'desmarques', .25]]);
    b.cab = mezcla(j, [['tiro', 'remateCabeza', .6], ['fisico', 'salto', .2], ['fisico', 'fuerza', .2]]);
    b.lej = mezcla(j, [['tiro', 'tiroLejano', .55], ['tiro', 'potenciaTiro', .3], ['tiro', 'definicion', .15]]);
    b.crea = mezcla(j, [['pase', 'vision', .3], ['pase', 'paseCorto', .25], ['pase', 'paseLargo', .15], ['habilidad', 'controlBalon', .15], ['habilidad', 'regate', .15]]);
    b.pase = mezcla(j, [['pase', 'paseCorto', .4], ['pase', 'vision', .35], ['habilidad', 'controlBalon', .25]]);
    b.larg = mezcla(j, [['pase', 'paseLargo', .5], ['pase', 'vision', .2], ['fisico', 'fuerza', .15], ['defensa', 'duelosAereos', .15]]);
    b.cen = mezcla(j, [['pase', 'centros', .7], ['habilidad', 'regate', .15], ['fisico', 'velocidad', .15]]);
    b.ala = mezcla(j, [['pase', 'centros', .5], ['habilidad', 'regate', .3], ['fisico', 'velocidad', .2]]);
    b.vel = mezcla(j, [['fisico', 'velocidad', .55], ['fisico', 'aceleracion', .45]]);
    b.res = attr(j, 'fisico', 'resistencia');
    b.fue = attr(j, 'fisico', 'fuerza');
    b.aer = mezcla(j, [['defensa', 'duelosAereos', .6], ['fisico', 'salto', .2], ['fisico', 'fuerza', .2]]);
    b.agr = attr(j, 'mental', 'agresividad');
    b.ent = attr(j, 'defensa', 'entradas');
    b.lid = attr(j, 'mental', 'liderazgo');
    b.mot = attr(j, 'mental', 'motivacion');
    b.comp = attr(j, 'mental', 'composturaBajoPresion');
    b.fal = attr(j, 'tiro', 'lanzamientoFaltas');
    b.pen = attr(j, 'tiro', 'lanzamientoPenaltis');
    b.work = (b.res + b.agr + attr(j, 'fisico', 'aceleracion')) / 3;
    // Portero: sin fallback en jugadores de campo (si juegan de portero, son un desastre)
    const g = n => esPOR ? attr(j, 'portero', n) : attrRaw(j, 'portero', n);
    b.gk = Math.max(12, g('reflejos') * .27 + g('paradas') * .27 + g('estirada') * .16 + g('unoContraUno') * .10 + g('blocaje') * .10 + g('juegoAereo') * .10);
    b.gkPen = Math.max(12, g('penales') * .6 + g('reflejos') * .2 + g('estirada') * .2);
    b.gkCom = esPOR ? attr(j, 'portero', 'comunicacion') : 30;
    Object.keys(b).forEach(k => { b[k] = Math.round(b[k] * 10) / 10; });
    return b;
}

// =====================================================================================
//  POSICIONES, FORMACIONES Y ADECUACIÓN
// =====================================================================================
// Aportación de cada posición a cada línea (def / mid / att). Suma ≈ 1 por jugador de campo.
const POS_PESOS = {
    POR: { def: 0, mid: 0, att: 0 },
    DFC: { def: .85, mid: .15, att: 0 },
    LD: { def: .58, mid: .17, att: .25 }, LI: { def: .58, mid: .17, att: .25 },
    CAD: { def: .40, mid: .18, att: .42 }, CAI: { def: .40, mid: .18, att: .42 },
    MCD: { def: .50, mid: .50, att: 0 },
    MC: { def: .20, mid: .60, att: .20 },
    MCO: { def: 0, mid: .40, att: .60 },
    MD: { def: .15, mid: .45, att: .40 }, MI: { def: .15, mid: .45, att: .40 },
    ED: { def: 0, mid: .25, att: .75 }, EI: { def: 0, mid: .25, att: .75 },
    DC: { def: 0, mid: .10, att: .90 },
    SD: { def: 0, mid: .25, att: .75 }
};
const POS_EXTREMOS = new Set(['ED', 'EI', 'MD', 'MI', 'CAD', 'CAI', 'LD', 'LI']);
const POS_ANCHOS_ATAQUE = new Set(['ED', 'EI', 'MD', 'MI', 'CAD', 'CAI']);
// Propensión a rematar según posición (y según tipo de jugada, ver elegirRematador)
const POS_TIRO = { DC: 1, SD: .85, ED: .7, EI: .7, MCO: .6, MD: .4, MI: .4, MC: .22, CAD: .18, CAI: .18, MCD: .08, LD: .10, LI: .10, DFC: .05, POR: 0 };
const POS_CABEZA = { DC: 1, SD: .8, ED: .45, EI: .45, MCO: .35, MD: .3, MI: .3, MC: .2, DFC: .30, CAD: .25, CAI: .25, MCD: .12, LD: .06, LI: .06, POR: 0 };
const POS_FALTA = { DFC: 1.0, MCD: 1.4, MC: 1.1, LD: 1.0, LI: 1.0, CAD: .95, CAI: .95, MD: .9, MI: .9, ED: .55, EI: .55, MCO: .5, DC: .5, SD: .5, POR: .08 };

const REF = (() => {
    const base = ['LD', 'DFC', 'DFC', 'LI', 'MCD', 'MC', 'MC', 'ED', 'DC', 'EI'];
    const r = { def: 0, mid: 0, att: 0 };
    base.forEach(p => { r.def += POS_PESOS[p].def; r.mid += POS_PESOS[p].mid; r.att += POS_PESOS[p].att; });
    return r;
})();

const FORMACIONES_BASE = {
    '4-3-3': ['POR', 'LD', 'DFC', 'DFC', 'LI', 'MC', 'MCD', 'MC', 'ED', 'DC', 'EI'],
    '4-4-2': ['POR', 'LD', 'DFC', 'DFC', 'LI', 'MD', 'MC', 'MC', 'MI', 'DC', 'DC'],
    '4-2-3-1': ['POR', 'LD', 'DFC', 'DFC', 'LI', 'MCD', 'MCD', 'MD', 'MCO', 'MI', 'DC'],
    '4-1-4-1': ['POR', 'LD', 'DFC', 'DFC', 'LI', 'MCD', 'MD', 'MC', 'MC', 'MI', 'DC'],
    '4-5-1': ['POR', 'LD', 'DFC', 'DFC', 'LI', 'MD', 'MC', 'MCO', 'MC', 'MI', 'DC'],
    '3-5-2': ['POR', 'DFC', 'DFC', 'DFC', 'CAD', 'MC', 'MCD', 'MC', 'CAI', 'DC', 'DC'],
    '3-4-3': ['POR', 'DFC', 'DFC', 'DFC', 'CAD', 'MC', 'MC', 'CAI', 'ED', 'DC', 'EI'],
    '5-3-2': ['POR', 'CAD', 'DFC', 'DFC', 'DFC', 'CAI', 'MC', 'MCD', 'MC', 'DC', 'DC'],
    '5-4-1': ['POR', 'CAD', 'DFC', 'DFC', 'DFC', 'CAI', 'MD', 'MC', 'MC', 'MI', 'DC']
};

let _FORM_EXT = null, _FORM_FALLO = false;
function formacionesExternas() {
    if (_FORM_EXT) return _FORM_EXT;
    if (_FORM_FALLO) return null;
    try {
        const ext = require('../service/cargarFormaciones').FORMACIONES; // la misma fuente que usa juego.js
        if (ext && Object.keys(ext).length) { _FORM_EXT = ext; return ext; }
    } catch (e) { _FORM_FALLO = true; } // sin módulo externo: se usa la tabla interna
    return null;
}

function posicionesSlot(equipo) {
    const n = equipo.jugadores.length;
    const ext = formacionesExternas();
    let cfg = (ext && ext[equipo.formacion]) ? ext[equipo.formacion].posiciones : null;
    if (!cfg && FORMACIONES_BASE[equipo.formacion]) cfg = FORMACIONES_BASE[equipo.formacion];
    return (cfg && cfg.length === n) ? cfg : null;
}

// Cercanía entre posiciones (cuando el jugador no tiene familiaridad ni posición secundaria declarada)
const VECINAS = (() => {
    const m = {};
    const par = (a, b, v) => { m[a + '|' + b] = v; m[b + '|' + a] = v; };
    par('LD', 'CAD', .92); par('LI', 'CAI', .92); par('LD', 'LI', .80); par('CAD', 'CAI', .78);
    par('DFC', 'MCD', .84); par('MCD', 'MC', .93); par('MC', 'MCO', .90); par('MC', 'MD', .86); par('MC', 'MI', .86);
    par('MD', 'ED', .90); par('MI', 'EI', .90); par('ED', 'EI', .78); par('ED', 'DC', .80); par('EI', 'DC', .80);
    par('DC', 'SD', .93); par('SD', 'MCO', .88); par('MCO', 'ED', .86); par('MCO', 'EI', .86);
    par('LD', 'MD', .84); par('LI', 'MI', .84); par('CAD', 'MD', .90); par('CAI', 'MI', .90);
    par('CAD', 'ED', .86); par('CAI', 'EI', .86); par('DFC', 'LD', .72); par('DFC', 'LI', .72);
    par('MD', 'MI', .80); par('MCO', 'DC', .86); par('MCD', 'LD', .70); par('MCD', 'LI', .70);
    return m;
})();

// Adecuación 0.2-1.0 del jugador a la posición que ocupa en el esquema
function encajePosicion(j, pos) {
    if (!pos || j.posicionPrincipal === pos) return 1;
    if (pos === 'POR') return 0.22;
    if (j.posicionPrincipal === 'POR') return 0.35;
    let fit;
    const fam = j.familiaridadPosiciones && j.familiaridadPosiciones[pos];
    if (Number.isFinite(fam)) {
        fit = 0.55 + 0.45 * Math.pow(clamp(fam, 0, 20) / 20, 1.5);
    } else {
        fit = VECINAS[j.posicionPrincipal + '|' + pos] ?? 0.62;
        if ((j.posicionesSecundarias || []).includes(pos)) fit = Math.max(fit, 0.93);
    }
    const vers = clamp(j.versatilidad || 0, 0, 5);
    return clamp(fit + (1 - fit) * vers * 0.06, 0.2, 1);
}

// =====================================================================================
//  TÁCTICA: ESTILOS, MENTALIDADES Y MATRIZ "PIEDRA-PAPEL-TIJERA"
// =====================================================================================
// pos  : sesgo de posesión          atk: multiplicador de ocasiones propias
// def  : multiplicador de las ocasiones del RIVAL (menor = mejor defensa)
// cal  : calidad de las ocasiones   fat: consumo físico      h: cuánto depende su ataque de tener el balón
// alta : altura de la línea defensiva (0 = bloque bajo, 1 = presión alta)
// build: cuánto construye desde atrás (lo que la presión puede robar)
const ESTILOS = {
    'ESTÁNDAR':         { pos: 1.00, atk: 1.00, def: 1.00, cal: 1.00, fat: 1.00, h: .60, alta: .30, build: .50 },
    'TIKI-TAKA':        { pos: 1.04, atk: 1.00, def: .99,  cal: 1.00, fat: 1.08, h: .80, alta: .45, build: 1.0 },
    'CONTRAATAQUE':     { pos: .92,  atk: .92,  def: .96,  cal: 1.00, fat: .96,  h: .25, alta: .10, build: .15 },
    'AUTOBÚS':          { pos: .88,  atk: .68,  def: .72,  cal: .95,  fat: .92,  h: .30, alta: 0,   build: .10 },
    'BALÓN LARGO':      { pos: .90,  atk: 1.00, def: 1.00, cal: .96,  fat: .95,  h: .35, alta: .25, build: 0 },
    'PRESIÓN ALTA':     { pos: 1.05, atk: 1.05, def: 1.02, cal: 1.00, fat: 1.40, h: .70, alta: .90, build: .50 },
    'JUEGO POR BANDAS': { pos: 1.00, atk: 1.04, def: 1.02, cal: .98,  fat: 1.10, h: .60, alta: .40, build: .50 },
    'PONER CENTROS':    { pos: .97,  atk: 1.04, def: 1.02, cal: .96,  fat: 1.00, h: .50, alta: .35, build: .35 }
};
const MENTALIDADES = {
    'MUY_DEFENSIVA': { pos: .92, atk: .72, def: .78, fat: .90, alta: -.25, disc: 1.08 },
    'DEFENSIVA':     { pos: .96, atk: .88, def: .90, fat: .95, alta: -.12, disc: 1.04 },
    'EQUILIBRADA':   { pos: 1.00, atk: 1.00, def: 1.00, fat: 1.00, alta: 0, disc: 1.00 },
    'OFENSIVA':      { pos: 1.04, atk: 1.12, def: 1.10, fat: 1.10, alta: .12, disc: 1.06 },
    'ULTRA_OFENSIVA': { pos: 1.08, atk: 1.25, def: 1.28, fat: 1.25, alta: .28, disc: 1.15 }
};
const normEstilo = s => (ESTILOS[s] ? s : 'ESTÁNDAR');
const normMent = s => (MENTALIDADES[s] ? s : 'EQUILIBRADA');
const lineaAlta = (est, ment) => clamp(ESTILOS[est].alta + MENTALIDADES[ment].alta, 0, 1);

// Bonos/penalizaciones dinámicos entre el estilo del atacante (A) y el del defensor (D).
// Devuelve multiplicadores sobre la tasa de ocasiones (rate) y su calidad (cal).
function matrizTactica(estA, mentA, sA, estD, mentD, sD) {
    let rate = 1, cal = 1;
    const altaD = lineaAlta(estD, mentD);
    const bloqueBajoD = clamp(1 - altaD * 1.6, 0, 1);

    // CONTRAATAQUE / BALÓN LARGO castigan la espalda de líneas adelantadas (PRESIÓN ALTA, ULTRA_OFENSIVA...)
    if (estA === 'CONTRAATAQUE') {
        const velF = clamp(Math.pow(sA.velAtq / Math.max(30, sD.velDef), 1.5), 0.7, 1.3);
        const aD = Math.pow(altaD, 1.8);
        rate *= 1 + 0.55 * aD * velF;
        cal *= 1 + 0.10 * aD * velF;
    } else if (estA === 'BALÓN LARGO') {
        const q = clamp(0.75 + (sA.larg - 60) / 80, 0.75, 1.2);
        const aD = Math.pow(altaD, 1.8);
        rate *= 1 + 0.38 * aD * q;
        cal *= 1 + 0.05 * aD * q;
    }
    // TIKI-TAKA: desgasta y supera al bloque bajo SOLO si tiene mucha calidad de pase/visión (si no, se atasca)
    if (estA === 'TIKI-TAKA') {
        const q = clamp((sA.pasQ - 62) / 22, 0, 1);
        const bb = Math.pow(bloqueBajoD, 1.6);
        rate *= 1 + (q - 0.35) * 0.50 * bb;
        cal *= 1 + (q - 0.35) * 0.10 * bb;
    }
    // PRESIÓN ALTA: roba la salida de balón rival (proporcional a su físico/intensidad) y sufre contra quien salta la presión
    if (estA === 'PRESIÓN ALTA') {
        const wq = clamp(0.85 + (sA.work - 60) / 80, 0.8, 1.2);
        rate *= 1 + 0.22 * ESTILOS[estD].build * wq;
    }
    if (estD === 'PRESIÓN ALTA') {
        const wq = clamp(0.85 + (sD.work - 60) / 80, 0.8, 1.2);
        rate *= 1 - 0.14 * ESTILOS[estA].build * wq;
    }
    // JUEGO POR BANDAS / CENTROS: estiran un bloque bajo; su calidad real depende de los extremos y del juego aéreo
    if (estA === 'JUEGO POR BANDAS') {
        const wq = clamp(0.85 + (sA.ancho - 60) / 70, 0.8, 1.25);
        rate *= 1 + 0.10 * bloqueBajoD * wq;
        cal *= 0.95 + 0.07 * wq;
    } else if (estA === 'PONER CENTROS') {
        const wq = clamp(0.85 + (sA.ancho - 60) / 80, 0.8, 1.2);
        rate *= 1 + 0.05 * bloqueBajoD * wq;
    }
    // Un bloque bajo sin espacio anula el contragolpe
    if (estA === 'CONTRAATAQUE' && estD === 'AUTOBÚS') rate *= 0.90;
    // Quien se encierra concede balón: el rival con calidad de pase aprovecha cualquier estilo con balón
    return { rate: clamp(rate, 0.6, 1.6), cal: clamp(cal, 0.85, 1.2) };
}

// =====================================================================================
//  ESTADO DEL PARTIDO (persistente, JSON-safe) Y ESTADO POR JUGADOR
// =====================================================================================
function nuevoMotor() {
    return {
        v: 2, min: 0, lastMin: 0, sumPos: 0, neutral: false, init: false,
        relax: { local: 0, visitante: 0 }, diaEquipo: { local: 0, visitante: 0 },
        cambios: { local: 0, visitante: 0 }, adapt: { local: 0, visitante: 0 }, firma: { local: '', visitante: '' },
        stats: { local: nuevasStats(), visitante: nuevasStats() },
        goles: [], jug: {}
    };
}
const nuevasStats = () => ({ tiros: 0, aPuerta: 0, fuera: 0, bloqueados: 0, paradas: 0, faltas: 0, amarillas: 0, rojas: 0, lesiones: 0, penaltis: 0 });

function normalizarEquipo(eq) {
    if (!eq) return;
    if (!eq.jugadores) eq.jugadores = eq.titulares || (Array.isArray(eq) ? eq : []);
    if (!eq.suplentes) eq.suplentes = [];
    eq.estiloJuego = normEstilo(eq.estiloJuego);
    eq.mentalidad = normMent(eq.mentalidad);
    if (!eq.formacion) eq.formacion = '4-3-3';
}

function obtenerMotor(local) {
    if (!local.motor || local.motor.v !== 2) local.motor = nuevoMotor();
    return local.motor;
}

function estadoJugador(M, j) {
    const id = idDe(j);
    let st = M.jug[id];
    if (!st) {
        const consist = Number.isFinite(j.consistencia) ? j.consistencia : 50;
        st = M.jug[id] = {
            id, nombre: j.nombre, nota: 6.0, forma: clamp(j.estado && Number.isFinite(j.estado.forma) ? j.estado.forma : 100, 0, 100),
            dia: gauss() * (0.012 + (100 - consist) / 100 * 0.04), // forma del día: los poco consistentes oscilan más
            amar: 0, roja: false, les: null, lesTocado: false, goles: 0, asis: 0, tiros: 0, puerta: 0, paradas: 0,
            ent: M.min, sal: null, mins: 0, b: calcularBase(j)
        };
    }
    return st;
}

function factorJugador(j, st, pos) {
    const f = st.forma;
    const cond = 1 - 0.36 * Math.pow((100 - f) / 100, 1.25);
    const moral = j.estado && Number.isFinite(j.estado.moral) ? j.estado.moral : 100;
    const rend = j.estado && Number.isFinite(j.estado.rendimiento) ? j.estado.rendimiento : 80;
    const moralF = 1 + (moral - 75) / 100 * 0.14;
    const rendF = 1 + (rend - 80) / 500;
    const lesF = st.lesTocado ? 0.55 : 1;
    const fit = encajePosicion(j, pos);
    return clamp(fit * cond * moralF * rendF * lesF * (1 + st.dia), 0.15, 1.2);
}

// Jugadores en el campo (no expulsados) con su posición en el esquema y su factor de rendimiento
function activos(eq, M) {
    const slots = posicionesSlot(eq);
    const out = [];
    eq.jugadores.forEach((j, idx) => {
        if (!j) return;
        const st = estadoJugador(M, j);
        if (st.roja) return;
        const pos = slots ? slots[idx] : j.posicionPrincipal;
        out.push({ j, st, idx, pos, b: st.b, F: factorJugador(j, st, pos), id: st.id });
    });
    return out;
}

// =====================================================================================
//  SNAPSHOT DE EQUIPO: fuerza por líneas con el estado real del momento
// =====================================================================================
function snapshot(eq, M, lado) {
    const est = eq.estiloJuego, ment = eq.mentalidad;
    const act = activos(eq, M);
    const s = { act, est, ment, men: act.length };
    let sD = 0, wD = 0, sM = 0, wM = 0, sA = 0, wA = 0;
    let sPas = 0, wPas = 0, sVelA = 0, wVelA = 0, sVelD = 0, wVelD = 0, sLarg = 0, wLarg = 0, sAncho = 0, wAncho = 0;
    let sWork = 0, sAgr = 0, sEnt = 0, sMot = 0, sMor = 0, sFam = 0, nCampo = 0;
    let lider = 0, gk = null;

    act.forEach(a => {
        const { b, F, pos, j } = a;
        if (pos === 'POR' || (!pos && j.posicionPrincipal === 'POR')) { if (!gk || a.b.gk > gk.b.gk) gk = a; }
        const w = POS_PESOS[pos] || POS_PESOS.MC;
        if (pos !== 'POR') {
            nCampo++;
            const wa = (est === 'JUEGO POR BANDAS' && POS_ANCHOS_ATAQUE.has(pos)) ? w.att * 1.25 : w.att;
            sD += w.def * b.def * F; wD += w.def;
            sM += w.mid * b.mid * F; wM += w.mid;
            sA += wa * b.att * F; wA += wa;
            if (w.mid + w.att > 0.2) { sPas += b.pase * F * (w.mid + w.att); wPas += (w.mid + w.att); }
            if (w.att >= 0.4) { sVelA += b.vel * F; wVelA++; sLarg += b.larg * F; wLarg++; }
            if (w.def >= 0.4) { sVelD += b.vel * F; wVelD++; }
            if (POS_EXTREMOS.has(pos)) { sAncho += b.ala * F; wAncho++; }
            sWork += b.work * a.st.forma / 100; sAgr += b.agr; sEnt += b.ent;
        }
        sMot += b.mot; sMor += (j.estado && Number.isFinite(j.estado.moral)) ? j.estado.moral : 100;
        sFam += (j.estado && Number.isFinite(j.estado.familiaridadTactica)) ? j.estado.familiaridadTactica : 50;
        lider = Math.max(lider, b.lid);
    });
    if (eq.capitan) { const c = act.find(a => a.id === String(eq.capitan)); if (c) lider = Math.max(lider, c.b.lid); }

    const n = Math.max(1, act.length), nc = Math.max(1, nCampo);
    const presD = wD / REF.def, presM = wM / REF.mid, presA = wA / REF.att;
    const cohesion = 0.97 + 0.06 * (sFam / n / 100) + (lider - 60) / 100 * 0.03;
    const hombres = Math.pow(Math.min(1, act.length / 11), 0.9); // jugar con 10 pesa en todas las líneas
    const linea = (suma, peso, pres) => (peso > 0 ? (suma / peso) * clamp(0.62 + 0.38 * pres, 0.70, 1.10) : 25) * cohesion * hombres;
    s.def = linea(sD, wD, presD);
    s.mid = linea(sM, wM, presM);
    s.att = linea(sA, wA, presA);
    s.pasQ = wPas ? sPas / wPas : 50;
    s.velAtq = wVelA ? sVelA / wVelA : 50;
    s.velDef = wVelD ? sVelD / wVelD : 50;
    s.larg = wLarg ? sLarg / wLarg : 50;
    s.ancho = wAncho ? sAncho / wAncho : 50;
    s.work = sWork / nc; s.agr = sAgr / nc; s.entr = sEnt / nc;
    s.forma = act.reduce((t, a) => t + a.st.forma, 0) / n;
    s.motiv = sMot / n; s.moral = sMor / n; s.lider = lider;
    s.gk = gk ? gk.b.gk * clamp(gk.F / Math.max(0.5, encajePosicion(gk.j, gk.pos)), 0.3, 1.2) * (1 + (gk.b.gkCom - 50) / 800) : 14;
    s.gkAct = gk;
    s.gkPen = gk ? gk.b.gkPen : 12;
    return s;
}

// Calidad rápida del once (valoración media) para decisiones de IA y relajación del favorito
function ratingRapido(eq) {
    const js = (eq.jugadores || []).filter(Boolean);
    if (!js.length) return 50;
    return js.reduce((s, j) => s + (Number.isFinite(j.valoracion) && j.valoracion > 0 ? j.valoracion : (calcularBase(j).att + calcularBase(j).def) / 2), 0) / js.length;
}

// =====================================================================================
//  PARÁMETROS DE CALIBRADO
// =====================================================================================
const CAL = {
    LAMBDA0: 0.117,     // ocasiones por minuto y equipo en un duelo igualado (≈11.5 por equipo y partido)
    K_POSESION: 2.0,    // sensibilidad de la posesión a la diferencia de centro del campo
    G: 0.85,            // sensibilidad de las ocasiones a (ataque propio / defensa rival)
    CAMPO_ATQ: 1.07,    // ventaja local: multiplicador de ocasiones del local (el visitante recibe 1/valor)
    CAMPO_POS: 1.03,
    FUERA_BASE: 0.40,   // probabilidad base de que una ocasión acabe en tiro a puerta (tras bloqueo)
    P_AMARILLA: 0.0186, // por equipo y minuto (~1.7 por equipo y partido)
    P_ROJA: 0.00012,    // roja directa por equipo y minuto
    P_LESION: 0.00009   // por jugador y minuto (base, antes de modificadores)
};

// =====================================================================================
//  FATIGA
// =====================================================================================
const POS_FATIGA = { POR: .25, DFC: .9, LD: 1.1, LI: 1.1, CAD: 1.18, CAI: 1.18, MCD: 1.0, MC: 1.1, MCO: 1.05, MD: 1.15, MI: 1.15, ED: 1.12, EI: 1.12, DC: .95, SD: 1.0 };

/**
 * Reduce la forma (energía en vivo) de los jugadores en el campo.
 * Coste = base(resistencia, motivación) × estilo × mentalidad × posición × esfuerzo defensivo.
 * PRESIÓN ALTA y ULTRA_OFENSIVA multiplican el consumo: sin resistencia o sin cambios, el equipo se hunde al final.
 */
function aplicarCansancio(equipo, ctx) {
    if (!equipo) return;
    normalizarEquipo(equipo);
    const M = ctx && ctx.M ? ctx.M : obtenerMotor(equipo);
    const est = ESTILOS[equipo.estiloJuego], men = MENTALIDADES[equipo.mentalidad];
    const share = ctx && Number.isFinite(ctx.share) ? ctx.share : 0.5;
    const rivalEst = ctx && ctx.rivalEstilo;
    let mult = est.fat * men.fat;
    mult *= 1 + clamp(0.5 - share, -0.2, 0.3) * 0.5;               // defender mucho tiempo desgasta (correr tras el balón)
    if (rivalEst === 'TIKI-TAKA' && share < 0.5) mult *= 1 + (0.5 - share) * 0.9; // el tiki-taka "cansa" al que persigue
    if (ctx && ctx.minuto > 75) mult *= 1.06;
    mult = Math.min(mult, 1.85);

    equipo.jugadores.forEach(j => {
        if (!j) return;
        const st = estadoJugador(M, j);
        if (st.roja) return;
        const res = st.b.res, mot = st.b.mot;
        const pos = (ctx && ctx.slots) ? ctx.slots[equipo.jugadores.indexOf(j)] : j.posicionPrincipal;
        const factorMente = 1 - (mot - 50) / 500;
        const perdida = Math.max(0.08, (0.62 - res * 0.0042)) * factorMente * (POS_FATIGA[pos] || 1) * mult;
        st.forma = Math.max(0, st.forma - perdida);
        try { if (j.estado) j.estado.forma = st.forma; } catch (e) { /* documento Mongoose de solo lectura */ }
    });
}

// =====================================================================================
//  TEXTOS
// =====================================================================================
const TXT = {
    combinada: [
        (d) => `${d.crea} combina con ${d.tir} en la frontal y este define por dentro del área.`,
        (d) => `Jugada asociativa del ${d.eq}: pared entre ${d.crea} y ${d.tir}, que se planta ante el portero.`,
        (d) => `${d.crea} filtra un pase al hueco y ${d.tir} remata dentro del área.`
    ],
    centro: [
        (d) => `Centro de ${d.crea} al área y ${d.tir} se eleva para cabecear.`,
        (d) => `Balón colgado de ${d.crea}; ${d.tir} gana la posición y remata de cabeza.`,
        (d) => `${d.crea} bota la falta/corner al segundo palo y ${d.tir} conecta un cabezazo.`
    ],
    lejano: [
        (d) => `${d.tir} se atreve desde fuera del área y dispara con potencia.`,
        (d) => `Zapatazo de ${d.tir} desde la frontal tras un rechace.`
    ],
    profundo: [
        (d) => `¡Pase en profundidad de ${d.crea}! ${d.tir} gana la espalda a la defensa y encara al portero.`,
        (d) => `${d.tir} se escapa en carrera tras un pase largo de ${d.crea} y queda mano a mano.`
    ],
    contra: [
        (d) => `¡Contragolpe fulminante del ${d.eq}! ${d.crea} conduce y asiste a ${d.tir}, que se queda solo.`,
        (d) => `El ${d.eq} roba y salta al espacio: ${d.tir} corre con ventaja hacia la portería.`
    ],
    falta: [
        (d) => `Falta directa colocada para ${d.tir}, que lanza por encima de la barrera.`,
        (d) => `${d.tir} se perfila para lanzar una falta frontal.`
    ]
};
const FIN = {
    gol: [
        (d) => ` ¡GOOOL de ${d.eq}! ${d.tir} bate a ${d.por}.`,
        (d) => ` ¡Gol! ${d.tir} no perdona y pone el ${d.marc} para el ${d.eq}.`,
        (d) => ` ¡Golazo de ${d.tir}! ${d.por} no puede evitarlo.`
    ],
    parada: [
        (d) => ` ¡Gran parada de ${d.por}!`,
        (d) => ` ${d.por} se estira y desvía el balón a córner.`,
        (d) => ` ${d.por} atrapa el disparo sin problemas.`
    ],
    fuera: [
        (d) => ` El disparo se marcha fuera por poco.`,
        (d) => ` Se va rozando el palo.`,
        (d) => ` Sin dirección: ${d.tir} manda el balón a la grada.`,
        (d) => ` Al larguero, ¡qué cerca estuvo!`
    ],
    bloqueo: [
        (d) => ` ${d.def} se interpone y bloquea el remate.`,
        (d) => ` ${d.def} llega a tiempo y despeja el peligro.`,
        (d) => ` ${d.def} corta la jugada en el último momento.`
    ]
};
const PRIORIDAD = { GOL: 100, ROJA: 90, LESION: 70, AMARILLA: 60, SUSTITUCION: 55, PARADA: 50, TIRO_FUERA: 40, OCASION: 30, INFO: 10 };

// =====================================================================================
//  RESOLUCIÓN DE OCASIONES
// =====================================================================================
const WIDE = new Set(['ED', 'EI', 'MD', 'MI', 'CAD', 'CAI', 'LD', 'LI']);

function elegirTipo(est, altaRival) {
    const w = { combinada: .34, centro: .17, lejano: .13, profundo: .12, contra: .04 + altaRival * .12, falta: .045, penalti: .014 };
    switch (est) {
        case 'TIKI-TAKA': w.combinada *= 1.5; w.lejano *= .8; w.centro *= .6; break;
        case 'CONTRAATAQUE': w.contra *= 1.9; w.profundo *= 1.4; w.combinada *= .8; break;
        case 'BALÓN LARGO': w.profundo *= 1.4; w.centro *= 1.4; w.combinada *= .6; break;
        case 'JUEGO POR BANDAS': w.centro *= 2.0; w.combinada *= .9; break;
        case 'PONER CENTROS': w.centro *= 2.7; w.combinada *= .7; break;
        case 'PRESIÓN ALTA': w.profundo *= 1.15; w.lejano *= 1.1; break;
        case 'AUTOBÚS': w.lejano *= 1.3; w.contra *= 1.4; break;
        default: break;
    }
    const tipos = Object.keys(w);
    return eligePonderado(tipos, t => w[t]);
}

function resolverOcasion(ctx, lado) {
    const { M, minuto } = ctx;
    const A = ctx.snap[lado], D = ctx.snap[otro(lado)];
    const eqA = ctx.eq[lado], eqD = ctx.eq[otro(lado)];
    const calEst = ESTILOS[A.est].cal * ctx.mat[lado].cal;
    const tipo = elegirTipo(A.est, lineaAlta(D.est, D.ment));
    const outfield = A.act.filter(a => a.pos !== 'POR');
    if (!outfield.length) return null;
    const defs = D.act.filter(a => a.pos !== 'POR');

    // ---- PENALTI ----
    if (tipo === 'penalti') {
        const provocador = eligePonderado(outfield, a => a.b.vel * (POS_TIRO[a.pos] || .1));
        const cand = outfield.filter(a => a !== provocador);
        let lanzador = null;
        if (eqA.lanzadorPenaltis) lanzador = cand.find(a => a.id === String(eqA.lanzadorPenaltis));
        if (!lanzador) lanzador = (cand.length ? cand : outfield).reduce((m, a) => (a.b.pen * a.F > m.b.pen * m.F ? a : m));
        const por = D.gkAct;
        const p = sig(logit(0.76) + ((lanzador.b.pen * lanzador.F) - D.gkPen) / 75 + (lanzador.b.comp - 60) / 400);
        M.stats[lado].tiros++; M.stats[lado].aPuerta++; M.stats[lado].penaltis++;
        lanzador.st.tiros++; lanzador.st.puerta++;
        const nomPor = por ? por.j.nombre : 'el portero';
        let texto = `¡PENALTI a favor del ${eqA.nombre}! ${provocador.j.nombre} cae derribado en el área. ${lanzador.j.nombre} se encarga del lanzamiento.`;
        if (R() < p) {
            return gol(ctx, lado, lanzador, null, texto + ` ¡GOL! ${lanzador.j.nombre} lo transforma con frialdad.`, true);
        }
        if (R() < 0.72 && por) {
            M.stats[otro(lado)].paradas++; por.st.paradas++; por.st.nota += 1.0; lanzador.st.nota -= 0.9;
            return { minuto, tipo: 'PARADA', equipo: lado, texto: texto + ` ¡${nomPor} adivina el lado y detiene el penalti!`, jugador: lanzador.j.nombre };
        }
        lanzador.st.nota -= 1.0;
        return { minuto, tipo: 'TIRO_FUERA', equipo: lado, texto: texto + ` ¡${lanzador.j.nombre} lo manda fuera!`, jugador: lanzador.j.nombre };
    }

    // ---- ELECCIÓN DE ACTORES ----
    let crea = null, tir;
    if (tipo === 'centro') {
        const anchos = outfield.filter(a => WIDE.has(a.pos));
        crea = eligePonderado(anchos.length ? anchos : outfield, a => Math.pow(a.b.cen * a.F, 2) * (A.est === 'JUEGO POR BANDAS' && POS_ANCHOS_ATAQUE.has(a.pos) ? 1.25 : 1));
        tir = eligePonderado(outfield.filter(a => a !== crea), a => Math.pow(a.b.cab * a.F, 2.5) * (POS_CABEZA[a.pos] || .1));
    } else if (tipo === 'combinada') {
        crea = eligePonderado(outfield.filter(a => (POS_PESOS[a.pos] || {}).mid > .15), a => Math.pow(a.b.crea * a.F, 2));
        tir = eligePonderado(outfield.filter(a => a !== crea), a => Math.pow(a.b.fin * a.F, 2.5) * (POS_TIRO[a.pos] || .1));
    } else if (tipo === 'profundo' || tipo === 'contra') {
        crea = eligePonderado(outfield.filter(a => (POS_PESOS[a.pos] || {}).mid > .15), a => Math.pow((a.b.larg * .6 + a.b.crea * .4) * a.F, 2));
        tir = eligePonderado(outfield.filter(a => a !== crea), a => Math.pow(a.b.vel * a.F, 2) * Math.pow(a.b.fin, 1.5) / 100 * (POS_TIRO[a.pos] || .1));
    } else if (tipo === 'lejano') {
        tir = eligePonderado(outfield, a => Math.pow(a.b.lej * a.F, 2.5) * ((POS_TIRO[a.pos] || .1) * 0.6 + (WIDE.has(a.pos) || a.pos.startsWith('MC') ? .3 : 0)));
    } else { // falta
        tir = eligePonderado(outfield, a => Math.pow(a.b.fal * a.F, 5) * (a.pos === 'DFC' ? .3 : 1));
    }
    if (!tir) tir = elige(outfield);
    if (crea === tir) crea = null;

    const stopper = eligePonderado(defs.length ? defs : D.act, a =>
        Math.pow((tipo === 'centro' ? a.b.aer : a.b.def) * a.F, 2) * (['DFC', 'MCD', 'LD', 'LI', 'CAD', 'CAI'].includes(a.pos) ? 1 : .35));
    const por = D.gkAct;
    const nomPor = por ? por.j.nombre : 'el portero';
    const nomDef = stopper ? stopper.j.nombre : 'un defensa';

    // ---- HABILIDADES EFECTIVAS ----
    const habTiro = ({
        combinada: tir.b.fin, centro: tir.b.cab, lejano: tir.b.lej, falta: tir.b.fal,
        profundo: tir.b.fin * .75 + tir.b.comp * .25, contra: tir.b.fin * .75 + tir.b.comp * .25
    })[tipo] * tir.F;
    const habCrea = crea ? crea.b.crea * crea.F : habTiro;
    const habDef = stopper ? (tipo === 'centro' ? stopper.b.aer : stopper.b.def) * stopper.F : 40;
    // Presión de partido: con el resultado en el aire, la compostura marca la diferencia
    const tenso = minuto >= 70 && Math.abs(ctx.goles.local - ctx.goles.visitante) <= 1;
    const compF = tenso ? 1 + (tir.b.comp - 60) / 700 : 1;

    // ---- BLOQUEO / CORTE DEFENSIVO ----
    const baseBloq = { combinada: .20, centro: .18, lejano: .30, profundo: .12, contra: .10, falta: .20 }[tipo];
    const extraBloq = D.est === 'AUTOBÚS' ? 0.18 : 0;
    const pBloq = sig(logit(baseBloq) + (habDef - (habCrea * .5 + habTiro * .5)) / 90 + extraBloq);
    M.stats[lado].tiros++; tir.st.tiros++;
    const d = { eq: eqA.nombre, crea: crea ? crea.j.nombre : '', tir: tir.j.nombre, por: nomPor, def: nomDef, marc: `${ctx.goles.local + (lado === 'local' ? 1 : 0)}-${ctx.goles.visitante + (lado === 'visitante' ? 1 : 0)}` };
    const intro = elige(TXT[tipo])(d);

    if (R() < pBloq) {
        M.stats[lado].bloqueados++;
        if (stopper) stopper.st.nota += 0.18;
        tir.st.nota -= 0.04;
        return { minuto, tipo: 'OCASION', equipo: lado, texto: intro + elige(FIN.bloqueo)(d), jugador: tir.j.nombre };
    }

    // ---- ¿A PUERTA? ----
    const pPuerta = sig(logit(CAL.FUERA_BASE + 0.06) + (habTiro * compF - 62) / 80 + (calEst - 1) * 1.5);
    if (R() >= pPuerta) {
        M.stats[lado].fuera++;
        tir.st.nota -= 0.06;
        return { minuto, tipo: 'TIRO_FUERA', equipo: lado, texto: intro + elige(FIN.fuera)(d), jugador: tir.j.nombre };
    }
    M.stats[lado].aPuerta++; tir.st.puerta++; tir.st.nota += 0.10;

    // ---- ¿GOL O PARADA? ----
    const baseGol = { combinada: .31, centro: .27, lejano: .20, profundo: .47, contra: .40, falta: .17 }[tipo];
    const gkEf = D.gk;
    const pGol = sig(logit(baseGol) + (habTiro * compF - gkEf) / 95 + (calEst - 1) * 2.2 + (habCrea - habDef) / 400);
    if (R() < pGol) {
        return gol(ctx, lado, tir, crea, intro + elige(FIN.gol)(d), false);
    }
    M.stats[otro(lado)].paradas++;
    if (por) { por.st.paradas++; por.st.nota += 0.28; }
    tir.st.nota -= 0.03;
    return { minuto, tipo: 'PARADA', equipo: lado, texto: intro + elige(FIN.parada)(d), jugador: tir.j.nombre };
}

function gol(ctx, lado, tir, crea, texto, penalti) {
    const { M, minuto } = ctx;
    ctx.goles[lado]++;
    tir.st.goles++; tir.st.nota += 1.0;
    if (crea) { crea.st.asis++; crea.st.nota += 0.6; }
    // Reacción colectiva: el que marca sube, el que encaja baja (el liderazgo amortigua)
    const rival = otro(lado);
    ctx.mom[lado] = clamp(ctx.mom[lado] + 0.05, -0.12, 0.12);
    ctx.mom[rival] = clamp(ctx.mom[rival] - 0.04 * (1 - ctx.snap[rival].lider / 220), -0.12, 0.12);
    M.relax[rival] = 0;                                   // el favorito se despierta al encajar
    M.relax[lado] *= 0.5;
    ctx.snap[rival].act.forEach(a => { a.st.nota -= (a.pos === 'POR' ? 0.2 : a.pos === 'DFC' ? 0.15 : 0.06); });
    ctx.snap[lado].act.forEach(a => { if (a !== tir) a.st.nota += 0.05; });
    M.goles.push({ minuto, equipo: lado, jugador: tir.j.nombre, jugadorId: tir.id, asistente: crea ? crea.j.nombre : null, penalti: !!penalti });
    return { minuto, tipo: 'GOL', equipo: lado, texto, jugador: tir.j.nombre, jugadorId: tir.id, asistente: crea ? crea.j.nombre : null };
}

// =====================================================================================
//  DISCIPLINA Y LESIONES
// =====================================================================================
function revisarDisciplina(ctx, lado, rateRival) {
    const { M, minuto } = ctx;
    const S = ctx.snap[lado], eq = ctx.eq[lado];
    const men = MENTALIDADES[S.ment];
    let f = 1 + (S.agr - 55) / 120 + (S.entr - 60) / 300;                       // agresividad y entradas del equipo
    f *= men.disc * (S.est === 'PRESIÓN ALTA' ? 1.25 : S.est === 'AUTOBÚS' ? 1.05 : S.est === 'BALÓN LARGO' ? .95 : 1);
    f *= clamp(Math.sqrt(rateRival / 0.115), 0.75, 1.35);                       // sufrir ataques provoca faltas
    const dif = ctx.goles[lado] - ctx.goles[otro(lado)];
    if (dif < 0 && minuto > 60) f *= 1.15;                                      // la frustración y las prisas
    f = clamp(f, 0.5, 2.2);

    if (R() < 0.13 * f) M.stats[lado].faltas++;                                  // faltas "silenciosas" para las estadísticas

    const pesoJug = a => {
        let w = Math.pow(clamp((a.b.agr + a.b.ent) / 2, 10, 100), 1.5) * (POS_FALTA[a.pos] ?? .6) * (1 + (100 - a.st.forma) / 150);
        if (a.st.amar >= 1) w *= .18;
        return w;
    };
    const jugables = S.act;
    if (!jugables.length) return null;

    // Roja directa
    if (R() < CAL.P_ROJA * f) {
        const a = eligePonderado(jugables, pesoJug);
        return expulsar(ctx, lado, a, `${a.j.nombre} ve la roja directa por una entrada muy dura.`);
    }
    // Amarilla (y posible doble amarilla)
    if (R() < CAL.P_AMARILLA * f) {
        const a = eligePonderado(jugables, pesoJug);
        a.st.amar++; M.stats[lado].amarillas++; a.st.nota -= 0.25;
        if (a.st.amar >= 2) return expulsar(ctx, lado, a, `${a.j.nombre} ve la segunda amarilla y es expulsado.`, true);
        return { minuto, tipo: 'AMARILLA', equipo: lado, texto: `🟨 Tarjeta amarilla para ${a.j.nombre} (${eq.nombre}).`, jugador: a.j.nombre, jugadorId: a.id };
    }
    return null;
}

function expulsar(ctx, lado, a, texto, doble) {
    const { M, minuto } = ctx;
    a.st.roja = true; a.st.sal = minuto; M.stats[lado].rojas++;
    a.st.nota -= doble ? 1.6 : 2.2;
    ctx.snap[lado].act.forEach(x => { if (x !== a) x.st.nota -= 0.05; });
    const quedan = ctx.snap[lado].act.length - 1;
    return { minuto, tipo: 'ROJA', equipo: lado, texto: `🟥 ${texto} El ${ctx.eq[lado].nombre} se queda con ${quedan}.`, jugador: a.j.nombre, jugadorId: a.id };
}

function revisarLesiones(ctx, lado) {
    const { M, minuto } = ctx;
    const S = ctx.snap[lado], eq = ctx.eq[lado];
    const estiloMult = S.est === 'PRESIÓN ALTA' ? 1.15 : 1;
    for (const a of S.act) {
        if (a.st.les) continue;
        const prop = (a.j.lesiones && Number.isFinite(a.j.lesiones.propension)) ? a.j.lesiones.propension : 45;
        const f = a.st.forma;
        const fatiga = f < 40 ? 1 + (40 - f) / 8 : 1;                     // por debajo del 40% de forma el riesgo se dispara
        if (R() < CAL.P_LESION * (prop / 45) * fatiga * estiloMult) {
            const gr = R();
            const gravedad = gr < .6 ? 'leve' : gr < .9 ? 'media' : 'grave';
            a.st.les = { minuto, gravedad };
            a.st.lesTocado = true;
            M.stats[lado].lesiones++;
            const necesitaCambio = (gravedad !== 'leve');
            const texto = `🚑 ${a.j.nombre} (${eq.nombre}) se duele ${gravedad === 'grave' ? 'y pide el cambio entre gestos de dolor' : 'tras una acción y queda tocado'}.`;
            const evs = [{ minuto, tipo: 'LESION', equipo: lado, texto, jugador: a.j.nombre, jugadorId: a.id, gravedad }];
            if (!necesitaCambio) a.st.lesTocado = R() < 0.5;               // las leves se pueden "correr"
            return evs;
        }
    }
    return null;
}

// =====================================================================================
//  CAMBIOS AUTOMÁTICOS DE LA IA (solo si equipo.cambiosAutomaticos !== false en simulación completa,
//  o === true en el modo minuto a minuto, para no pisar los cambios del usuario)
// =====================================================================================
const VENTANAS_CAMBIO = new Set([58, 66, 72, 78, 84, 88, 106]);

function hacerCambioIA(ctx, lado, forzarIdx = null) {
    const { M, minuto } = ctx;
    const eq = ctx.eq[lado];
    if (M.cambios[lado] >= 5) return null;
    const banca = eq.suplentes.map((s, i) => ({ s, i })).filter(x => x.s && !(x.s.estado && x.s.estado.lesion) && !M.jug[idDe(x.s)]?.roja);
    if (!banca.length) return null;
    const slots = posicionesSlot(eq);

    let idx = forzarIdx;
    if (idx === null) {
        let mejor = null, mejorN = 0;
        eq.jugadores.forEach((j, i) => {
            if (!j) return;
            const st = estadoJugador(M, j);
            if (st.roja) return;
            const pos = slots ? slots[i] : j.posicionPrincipal;
            if (pos === 'POR') return;
            let n = (100 - st.forma) * 0.8 + (st.nota < 5.6 ? 9 : 0) + (st.amar >= 1 && ['DFC', 'MCD', 'LD', 'LI'].includes(pos) ? 7 : 0) + (st.lesTocado ? 80 : 0) + R() * 6;
            if (n > mejorN) { mejorN = n; mejor = i; }
        });
        if (mejor === null || mejorN < 36) return null;
        idx = mejor;
    }
    const sale = eq.jugadores[idx];
    if (!sale) return null;
    const pos = slots ? slots[idx] : sale.posicionPrincipal;
    const esPOR = pos === 'POR';
    const cand = banca.filter(x => esPOR ? x.s.posicionPrincipal === 'POR' : x.s.posicionPrincipal !== 'POR');
    if (!cand.length) return null;
    const elegido = cand.reduce((m, x) => {
        const v = (x.s.valoracion || 50) * encajePosicion(x.s, pos) * (0.7 + 0.3 * ((x.s.estado && x.s.estado.forma) || 100) / 100);
        return (!m || v > m.v) ? { x, v } : m;
    }, null).x;
    const entra = elegido.s;
    const stSale = estadoJugador(M, sale); stSale.sal = minuto;
    eq.jugadores[idx] = entra; eq.suplentes[elegido.i] = sale;
    const stEntra = estadoJugador(M, entra); stEntra.ent = minuto; stEntra.sal = null;
    M.cambios[lado]++;
    return { minuto, tipo: 'SUSTITUCION', equipo: lado, texto: `🔄 Cambio en el ${eq.nombre}: Entra ${entra.nombre} sustituyendo a ${sale.nombre}.` };
}

function ajusteTacticoIA(ctx, lado) {
    const eq = ctx.eq[lado];
    if (!eq.tacticaAuto) return null;
    const { minuto } = ctx;
    const dif = ctx.goles[lado] - ctx.goles[otro(lado)];
    const orden = ['MUY_DEFENSIVA', 'DEFENSIVA', 'EQUILIBRADA', 'OFENSIVA', 'ULTRA_OFENSIVA'];
    let i = orden.indexOf(eq.mentalidad);
    const base = eq._mentBase || (eq._mentBase = eq.mentalidad);
    const iBase = orden.indexOf(base);
    let ni = i;
    if (dif < 0 && minuto >= 60 && ni < Math.min(4, iBase + 2)) ni++;
    else if (dif > 0 && minuto >= 75 && ni > Math.max(0, iBase - 1)) ni--;
    if (ni !== i && (minuto === 60 || minuto === 75 || minuto === 82)) {
        eq.mentalidad = orden[ni];
        return { minuto, tipo: 'INFO', equipo: lado, texto: ni > i ? `📣 El banquillo del ${eq.nombre} adelanta líneas y pasa a jugar más ofensivo.` : `📣 El ${eq.nombre} se recoge atrás para defender la ventaja.` };
    }
    return null;
}

// =====================================================================================
//  IA TÁCTICA: elige estilo/mentalidad según plantilla, rival y diferencia de nivel
// =====================================================================================
function sugerirTacticaIA(equipo, rival, esLocal = true) {
    normalizarEquipo(equipo); normalizarEquipo(rival);
    const M = nuevoMotor();
    M.init = true;
    const fake = { local: equipo, visitante: rival };
    const sE = snapshot(equipo, M, 'local'), sR = snapshot(rival, M, 'visitante');
    const gap = ratingRapido(equipo) - ratingRapido(rival) + (esLocal ? 2 : -2);
    const rEst = rival.estiloJuego, rMent = rival.mentalidad;
    const altaR = lineaAlta(rEst, rMent);
    const acierta = R() < 0.78; // no todos los entrenadores leen bien el partido

    let estilo = 'ESTÁNDAR', mentalidad = 'EQUILIBRADA';
    if (gap <= -16) { estilo = 'AUTOBÚS'; mentalidad = 'DEFENSIVA'; if (gap <= -26) mentalidad = 'MUY_DEFENSIVA'; }
    else if (gap <= -7) { estilo = (sE.velAtq >= 62 || altaR > .5) ? 'CONTRAATAQUE' : 'AUTOBÚS'; mentalidad = 'DEFENSIVA'; }
    else if (gap >= 12) {
        mentalidad = 'OFENSIVA';
        if (rEst === 'AUTOBÚS' || rMent === 'MUY_DEFENSIVA') estilo = sE.pasQ >= 70 ? 'TIKI-TAKA' : 'JUEGO POR BANDAS';
        else if (altaR > .6) estilo = 'BALÓN LARGO';
        else estilo = sE.pasQ >= 70 ? 'TIKI-TAKA' : 'ESTÁNDAR';
    } else {
        if (altaR > .7) estilo = 'CONTRAATAQUE';
        else if (rEst === 'AUTOBÚS') estilo = sE.ancho >= 62 ? 'JUEGO POR BANDAS' : 'ESTÁNDAR';
        else if (rEst === 'TIKI-TAKA' && sE.work >= 62) estilo = 'PRESIÓN ALTA';
        else if (sE.pasQ >= 72) estilo = 'TIKI-TAKA';
        else estilo = 'ESTÁNDAR';
    }
    if (!acierta) { estilo = 'ESTÁNDAR'; mentalidad = (gap <= -10) ? 'DEFENSIVA' : 'EQUILIBRADA'; }
    return { estiloJuego: estilo, mentalidad };
}

// =====================================================================================
//  SUB-MOTOR: UN MINUTO
// =====================================================================================
function simularMinuto(local, visitante, minuto, estado, M, auto) {
    const eq = { local, visitante };
    const ctx = { M, minuto, eq, autoCambios: auto === true, goles: { local: estado.golesLocal, visitante: estado.golesVisitante }, mom: { local: estado.momentumLocal, visitante: estado.momentumVisitante } };
    const evs = [];

    // Contabilidad de minutos jugados (los minutos de descuento repiten número: no cuentan dos veces)
    const nuevoMinuto = minuto !== M.lastMin;
    if (nuevoMinuto) { M.min++; M.lastMin = minuto; }

    // 0. Tácticas efectivas y transición (cambiar el plan a mitad de partido cuesta unos minutos de adaptación)
    ['local', 'visitante'].forEach(l => {
        const firma = `${eq[l].formacion}|${eq[l].estiloJuego}|${eq[l].mentalidad}`;
        if (M.firma[l] && M.firma[l] !== firma && !eq[l]._ajusteIA) M.adapt[l] = 6;
        M.firma[l] = firma; eq[l]._ajusteIA = false;
        if (M.adapt[l] > 0 && nuevoMinuto) M.adapt[l]--;
    });
    ['local', 'visitante'].forEach(l => { if (eq[l].tacticaAuto && nuevoMinuto) { const e = ajusteTacticoIA(ctx, l); if (e) { eq[l]._ajusteIA = true; evs.push(e); } } });

    // 1. Fotografía de ambos equipos con su estado real (forma, moral, posición, expulsados, lesionados)
    const snap = { local: snapshot(local, M, 'local'), visitante: snapshot(visitante, M, 'visitante') };
    ctx.snap = snap;
    if (!M.init) {
        M.init = true;
        const gap = ratingRapido(local) - ratingRapido(visitante);
        ['local', 'visitante'].forEach(l => {
            const g = l === 'local' ? gap : -gap, S = snap[l];
            M.diaEquipo[l] = gauss() * 0.012;
            if (g > 8) { // el favorito puede relajarse: depende de su moral y motivación
                const drive = (S.moral + S.motiv) / 2;
                const k = clamp(1.3 - (drive - 55) / 40 * 0.9, 0.4, 1.5);
                M.relax[l] = clamp((g - 8) * 0.004, 0, 0.06) * k;
            }
        });
    }

    // 2. Perfil táctico de cada equipo
    const P = { local: ESTILOS[local.estiloJuego], visitante: ESTILOS[visitante.estiloJuego] };
    const MT = { local: MENTALIDADES[local.mentalidad], visitante: MENTALIDADES[visitante.mentalidad] };
    ctx.mat = {
        local: matrizTactica(local.estiloJuego, local.mentalidad, snap.local, visitante.estiloJuego, visitante.mentalidad, snap.visitante),
        visitante: matrizTactica(visitante.estiloJuego, visitante.mentalidad, snap.visitante, local.estiloJuego, local.mentalidad, snap.local)
    };

    // 3. Estado del marcador: urgencia del que pierde, conservadurismo del que gana
    const dif = { local: ctx.goles.local - ctx.goles.visitante, visitante: ctx.goles.visitante - ctx.goles.local };
    const avance = clamp(minuto / 90, 0, 1.3);
    const urg = l => (dif[l] < 0 ? clamp(-dif[l], 0, 3) * 0.09 * avance : -clamp(dif[l], 0, 3) * 0.045 * avance);

    // 4. POSESIÓN (centro del campo ponderado por estilo, mentalidad, campo, urgencia y momentum)
    const campoPos = M.neutral ? { local: 1, visitante: 1 } : { local: CAL.CAMPO_POS, visitante: 1 / CAL.CAMPO_POS };
    const ctrl = l => snap[l].mid * P[l].pos * MT[l].pos * campoPos[l] * (1 + urg(l) * 0.35) * (1 + ctx.mom[l] * 0.5) * (1 + M.diaEquipo[l]) * (M.adapt[l] > 0 ? 0.97 : 1) * (1 - M.relax[l] * 0.5);
    const cL = Math.pow(ctrl('local'), CAL.K_POSESION), cV = Math.pow(ctrl('visitante'), CAL.K_POSESION);
    const share = { local: cL / (cL + cV) };
    share.visitante = 1 - share.local;
    if (nuevoMinuto) M.sumPos += share.local;

    // 5. TASA DE OCASIONES por equipo
    const campoAtq = M.neutral ? { local: 1, visitante: 1 } : { local: CAL.CAMPO_ATQ, visitante: 1 / CAL.CAMPO_ATQ };
    const lambda = {};
    ['local', 'visitante'].forEach(l => {
        const r = otro(l);
        const A = snap[l].att * 0.6 + snap[l].mid * 0.4;
        const Dd = snap[r].def * 0.65 + snap[r].mid * 0.35;
        let lam = CAL.LAMBDA0 * Math.pow(A / Dd, CAL.G);
        lam *= Math.pow(share[l] / 0.5, P[l].h);
        // La intensidad (presión, ultra-ofensiva) solo rinde mientras hay piernas: con poca forma el plus se evapora
        const bonoAtk = (P[l].atk * MT[l].atk);
        const intens = clamp((snap[l].forma - 35) / 50, 0.2, 1);
        const atkEf = bonoAtk > 1 ? 1 + (bonoAtk - 1) * intens : bonoAtk;
        lam *= atkEf * P[r].def * MT[r].def * ctx.mat[l].rate;
        lam *= (1 + urg(l)) * (1 + ctx.mom[l]) * (1 - M.relax[l]) * campoAtq[l] * (1 + M.diaEquipo[l]) * (M.adapt[l] > 0 ? 0.96 : 1);
        lambda[l] = clamp(lam, 0.015, 0.45);
    });

    // 6. OCASIONES
    ['local', 'visitante'].sort(() => R() - 0.5).forEach(l => {
        if (R() < lambda[l]) { const ev = resolverOcasion(ctx, l); if (ev) evs.push(ev); }
    });

    // 7. DISCIPLINA Y LESIONES (sobre el estado tras las ocasiones; los expulsados ya no cuentan)
    ['local', 'visitante'].forEach(l => {
        const sn = { ...snap[l], act: snap[l].act.filter(a => !a.st.roja) };
        ctx.snap[l] = sn;
        const ev = revisarDisciplina(ctx, l, lambda[otro(l)]);
        if (ev) evs.push(ev);
        const les = revisarLesiones(ctx, l);
        if (les) les.forEach(e => evs.push(e));
    });

    // 8. FATIGA (tras el minuto) y minutos jugados
    const slotsL = posicionesSlot(local), slotsV = posicionesSlot(visitante);
    aplicarCansancio(local, { M, share: share.local, minuto, rivalEstilo: visitante.estiloJuego, slots: slotsL });
    aplicarCansancio(visitante, { M, share: share.visitante, minuto, rivalEstilo: local.estiloJuego, slots: slotsV });
    if (nuevoMinuto) {
        ['local', 'visitante'].forEach(l => snap[l].act.forEach(a => { if (!a.st.roja) a.st.mins++; }));
    }

    // 9. NOTA: deriva suave según dominio y marcador (la nota no depende solo de los goles)
    ['local', 'visitante'].forEach(l => {
        const deriva = (share[l] - 0.5) * 0.012 + clamp(dif[l], -3, 3) * 0.0012;
        snap[l].act.forEach(a => { a.st.nota += deriva * (a.pos === 'POR' ? 0.3 : 1) + gauss() * 0.004; });
    });

    // 10. CAMBIOS (IA) tras el minuto
    ['local', 'visitante'].forEach(l => {
        const e = eq[l];
        const auto = (e.cambiosAutomaticos === true) || (e.cambiosAutomaticos !== false && ctx.autoCambios);
        if (!auto || !nuevoMinuto) return;
        // Lesionado que necesita cambio: inmediato
        const idxLes = e.jugadores.findIndex(j => j && M.jug[idDe(j)] && M.jug[idDe(j)].lesTocado);
        let c = null;
        if (idxLes >= 0) c = hacerCambioIA(ctx, l, idxLes);
        else if (VENTANAS_CAMBIO.has(minuto)) c = hacerCambioIA(ctx, l);
        if (c) evs.push(c);
    });

    // 11. Momentum decae; relajación del favorito se disipa si no gana
    ['local', 'visitante'].forEach(l => {
        ctx.mom[l] *= 0.92;
        if (dif[l] <= 0 && minuto > 35) M.relax[l] *= 0.9;
    });

    // Notas acotadas y espejo en el modelo (si el documento lo permite)
    Object.values(M.jug).forEach(st => { st.nota = clamp(st.nota, 3, 10); });

    evs.sort((a, b) => (PRIORIDAD[b.tipo] || 0) - (PRIORIDAD[a.tipo] || 0));
    return { golesLocal: ctx.goles.local, golesVisitante: ctx.goles.visitante, momentumLocal: ctx.mom.local, momentumVisitante: ctx.mom.visitante, eventos: evs };
}

/**
 * SUB-MOTOR: simula un tramo de minutos. Es la función que llama el endpoint /tick (un minuto por llamada).
 */
function simularTramoMinutos(local, visitante, minutoInicio, minutoFin, estadoPartido) {
    normalizarEquipo(local); normalizarEquipo(visitante);
    const M = obtenerMotor(local);
    estadoPartido = estadoPartido || {};
    const estado = {
        golesLocal: estadoPartido.golesLocal || 0, golesVisitante: estadoPartido.golesVisitante || 0,
        momentumLocal: estadoPartido.momentumLocal || 0, momentumVisitante: estadoPartido.momentumVisitante || 0
    };
    const eventos = estadoPartido.eventos || [];
    const out = [];
    for (let minuto = minutoInicio; minuto <= minutoFin; minuto++) {
        const r = simularMinuto(local, visitante, minuto, estado, M);
        estado.golesLocal = r.golesLocal; estado.golesVisitante = r.golesVisitante;
        estado.momentumLocal = r.momentumLocal; estado.momentumVisitante = r.momentumVisitante;
        r.eventos.forEach(e => { eventos.push(e); out.push(e); });
    }
    return {
        golesLocal: estado.golesLocal, golesVisitante: estado.golesVisitante,
        posesionLocal: posesionActual(M),
        momentumLocal: estado.momentumLocal, momentumVisitante: estado.momentumVisitante,
        eventos
    };
}
const posesionActual = M => 100 * (M.sumPos + 1.5) / (M.min + 3);

// =====================================================================================
//  VISTA DE JUGADORES (misma forma que espera partidoEnVivo.js) + estadísticas
// =====================================================================================
function vistaEquipo(equipo, M) {
    return (equipo.jugadores || []).map(j => {
        if (!j) return { _id: null, nombre: '', posicionPrincipal: '', estado: { forma: 100, notaPartido: 6.0 } };
        const st = M.jug[idDe(j)];
        return {
            _id: j._id, nombre: j.nombre, posicionPrincipal: j.posicionPrincipal,
            estado: {
                forma: st ? st.forma : ((j.estado && j.estado.forma) ?? 100),
                notaPartido: st ? Math.round(st.nota * 10) / 10 : 6.0,
                amarillas: st ? st.amar : 0, expulsado: st ? st.roja : false,
                lesionado: st ? !!st.les : false, goles: st ? st.goles : 0, asistencias: st ? st.asis : 0
            }
        };
    });
}

/** Para el endpoint /tick: { jugadoresLocal, jugadoresVisitante } con la misma forma que antes + nota, tarjetas y lesión. */
function construirVistas(local, visitante) {
    const M = obtenerMotor(local);
    return { jugadoresLocal: vistaEquipo(local, M), jugadoresVisitante: vistaEquipo(visitante, M) };
}

function participantes(equipo, M) {
    const vistos = new Set(), lista = [];
    [...(equipo.jugadores || []), ...(equipo.suplentes || [])].forEach(j => {
        if (!j) return;
        const st = M.jug[idDe(j)];
        if (!st || vistos.has(st.id) || st.mins === 0) return;
        vistos.add(st.id);
        lista.push({
            _id: j._id, nombre: j.nombre, posicionPrincipal: j.posicionPrincipal, minutos: st.mins, nota: Math.round(st.nota * 10) / 10,
            goles: st.goles, asistencias: st.asis, tiros: st.tiros, tirosPuerta: st.puerta, paradas: st.paradas,
            amarillas: st.amar, roja: st.roja, lesion: st.les
        });
    });
    return lista;
}

// =====================================================================================
//  TANDA DE PENALTIS
// =====================================================================================
function simularTandaPenaltis(local, visitante, eventos) {
    normalizarEquipo(local); normalizarEquipo(visitante);
    const M = obtenerMotor(local);
    eventos.push({ minuto: 120, tipo: 'INFO', texto: '¡Final del partido! El ganador se decidirá en la tanda de penaltis.' });

    const preparar = eq => {
        const act = activos(eq, M).filter(a => a.pos !== 'POR');
        const orden = act.sort((a, b) => (b.b.pen * .7 + b.b.comp * .3) * b.F - (a.b.pen * .7 + a.b.comp * .3) * a.F);
        return { orden: orden.length ? orden : eq.jugadores.filter(Boolean).map(j => ({ j, b: calcularBase(j), F: 1 })), por: snapshot(eq, M, 'local').gkAct };
    };
    const L = preparar(local), V = preparar(visitante);
    let gl = 0, gv = 0, ronda = 0, ganador = null;

    const lanzar = (t, rival) => {
        const nivelT = (t.b.pen * .7 + t.b.comp * .3) * t.F;
        const nivelP = rival.por ? rival.por.b.gkPen : 25;
        const p = clamp(sig(logit(0.76) + (nivelT - nivelP) / 70), 0.45, 0.93);
        return R() < p;
    };
    while (!ganador) {
        ronda++;
        const tl = L.orden[(ronda - 1) % L.orden.length], tv = V.orden[(ronda - 1) % V.orden.length];
        const okL = lanzar(tl, V);
        if (okL) gl++;
        eventos.push({ minuto: 120, tipo: 'PENALTI_TANDA', equipo: 'local', texto: okL ? `✅ Gol de ${tl.j.nombre} para el equipo local.` : `❌ ${tl.j.nombre} falla su lanzamiento.` });
        const okV = lanzar(tv, L);
        if (okV) gv++;
        eventos.push({ minuto: 120, tipo: 'PENALTI_TANDA', equipo: 'visitante', texto: okV ? `✅ Gol de ${tv.j.nombre} para el equipo visitante.` : `❌ ${tv.j.nombre} falla su lanzamiento.` });
        if (ronda >= 5) { if (gl > gv) ganador = 'local'; else if (gv > gl) ganador = 'visitante'; }
        if (ronda > 40) ganador = R() < 0.5 ? 'local' : 'visitante'; // salvaguarda
    }
    return { ganadorId: ganador === 'local' ? local.id : visitante.id, marcadorTanda: { local: gl, visitante: gv } };
}

// =====================================================================================
//  PARTIDO COMPLETO
// =====================================================================================
function simularPartido(local, visitante, tipoPartido = 'LIGA', opcionesEliminatoria = null) {
    if (local && !local.jugadores) local.jugadores = local.titulares || (Array.isArray(local) ? local : []);
    if (visitante && !visitante.jugadores) visitante.jugadores = visitante.titulares || (Array.isArray(visitante) ? visitante : []);
    if (!local || !local.jugadores || local.jugadores.filter(Boolean).length === 0) throw new Error('El equipo local no tiene jugadores disponibles para simular.');
    if (!visitante || !visitante.jugadores || visitante.jugadores.filter(Boolean).length === 0) throw new Error('El equipo visitante no tiene jugadores disponibles para simular.');

    normalizarEquipo(local); normalizarEquipo(visitante);
    const M = local.motor = nuevoMotor(); // partido nuevo: estado limpio
    M.neutral = (tipoPartido === 'FINAL') || !!(opcionesEliminatoria && opcionesEliminatoria.neutral);

    // La IA elige táctica si se le pide (equipo.tacticaAuto = true) leyendo al rival, salvo que su técnico tenga plan fijo (equipo.tacticaFija)
    if (local.tacticaAuto && !local.tacticaFija) { const t = sugerirTacticaIA(local, visitante, true); local.estiloJuego = t.estiloJuego; local.mentalidad = t.mentalidad; }
    if (visitante.tacticaAuto && !visitante.tacticaFija) { const t = sugerirTacticaIA(visitante, local, false); visitante.estiloJuego = t.estiloJuego; visitante.mentalidad = t.mentalidad; }

    const estado = { golesLocal: 0, golesVisitante: 0, momentumLocal: 0, momentumVisitante: 0, eventos: [] };

    const tramo = (a, b) => {
        for (let m = a; m <= b; m++) {
            const r = simularMinuto(local, visitante, m, estado, M, true);
            estado.golesLocal = r.golesLocal; estado.golesVisitante = r.golesVisitante;
            estado.momentumLocal = r.momentumLocal; estado.momentumVisitante = r.momentumVisitante;
            r.eventos.forEach(e => estado.eventos.push(e));
        }
    };

    tramo(1, 90);

    let ganadorPenaltis = null, marcadorTanda = null;
    const eliminatoria = tipoPartido === 'ELIMINATORIA';
    const opc = opcionesEliminatoria || {};
    const globalDe = () => ({
        l: estado.golesLocal + (opc.golesIdaVisitante || 0),
        v: estado.golesVisitante + (opc.golesIdaLocal || 0)
    });
    const prorrogaYPenaltis = () => {
        tramo(91, 120);
    };

    if (tipoPartido === 'FINAL') {
        if (estado.golesLocal === estado.golesVisitante) {
            estado.eventos.push({ minuto: 90, tipo: 'INFO', texto: `Empate ${estado.golesLocal}-${estado.golesVisitante}. ¡Nos vamos a la prórroga!` });
            prorrogaYPenaltis();
            if (estado.golesLocal === estado.golesVisitante) { const t = simularTandaPenaltis(local, visitante, estado.eventos); ganadorPenaltis = t.ganadorId; marcadorTanda = t.marcadorTanda; }
        }
    } else if (eliminatoria) {
        if (opc.esVuelta) {
            const g = globalDe();
            if (g.l === g.v) {
                estado.eventos.push({ minuto: 90, tipo: 'INFO', texto: `Marcador de hoy: ${estado.golesLocal}-${estado.golesVisitante}. ¡Empate global ${g.l}-${g.v}! Nos vamos a la prórroga.` });
                prorrogaYPenaltis();
                const g2 = globalDe();
                if (g2.l === g2.v) { const t = simularTandaPenaltis(local, visitante, estado.eventos); ganadorPenaltis = t.ganadorId; marcadorTanda = t.marcadorTanda; }
            }
        } else if (opc.esIda) {
            if (estado.golesLocal === estado.golesVisitante) estado.eventos.push({ minuto: 90, tipo: 'INFO', texto: 'Final del partido de ida. Todo se decidirá en el partido de vuelta.' });
        } else if (estado.golesLocal === estado.golesVisitante) {
            estado.eventos.push({ minuto: 90, tipo: 'INFO', texto: `Empate ${estado.golesLocal}-${estado.golesVisitante} en partido único de Copa. ¡Nos vamos a la prórroga!` });
            prorrogaYPenaltis();
            if (estado.golesLocal === estado.golesVisitante) { const t = simularTandaPenaltis(local, visitante, estado.eventos); ganadorPenaltis = t.ganadorId; marcadorTanda = t.marcadorTanda; }
        }
    }

    // Cierre: portería a cero y resultado influyen en las notas finales
    const cierre = (lado, gc, gf) => {
        const eq = lado === 'local' ? local : visitante;
        const res = gf > gc ? 0.25 : gf < gc ? -0.2 : 0;
        [...eq.jugadores, ...eq.suplentes].forEach(j => {
            if (!j) return; const st = M.jug[idDe(j)]; if (!st || st.mins === 0) return;
            st.nota += res;
            if (gc === 0 && (j.posicionPrincipal === 'POR' || j.posicionPrincipal === 'DFC' || ['LD', 'LI', 'CAD', 'CAI'].includes(j.posicionPrincipal))) st.nota += 0.35;
            st.nota = clamp(st.nota, 3, 10);
        });
    };
    cierre('local', estado.golesVisitante, estado.golesLocal);
    cierre('visitante', estado.golesLocal, estado.golesVisitante);

    const posL = Math.floor(clamp(posesionActual(M), 1, 99));
    const S = M.stats;
    return {
        marcador: { local: estado.golesLocal, visitante: estado.golesVisitante },
        posesion: { local: posL, visitante: 100 - posL },
        eventos: estado.eventos,
        ganadorPenaltis, marcadorTanda,
        jugadoresLocal: vistaEquipo(local, M),
        jugadoresVisitante: vistaEquipo(visitante, M),
        // --- extras (opcionales para el llamador) ---
        goles: M.goles,                                    // cronograma de goles (lo usa resultadoIA.goles en juego.js)
        estadisticas: { local: S.local, visitante: S.visitante },
        participantesLocal: participantes(local, M),
        participantesVisitante: participantes(visitante, M),
        tacticas: { local: { estiloJuego: local.estiloJuego, mentalidad: local.mentalidad }, visitante: { estiloJuego: visitante.estiloJuego, mentalidad: visitante.mentalidad } }
    };
}

module.exports = {
    simularPartido, simularTramoMinutos, simularTandaPenaltis, aplicarCansancio,
    sugerirTacticaIA, construirVistas, fijarAleatorio,
    ESTILOS, MENTALIDADES, matrizTactica, CAL
};
