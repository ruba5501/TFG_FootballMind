'use strict';
/**
 * Configuración de supercopas. Se resuelve por NOMBRE (internacionales) y luego por PAÍS (nacionales).
 * Una Competicion puede sobrescribir cualquier campo con `c.config.supercopa` (p. ej. { formato:'final' }).
 *
 * Reglas de fecha (todo en UTC, como el resto del motor). Un campo de fecha puede ser una regla o una LISTA de
 * candidatas: gana la primera válida (dentro de ventana, fuera de bloqueos, sin fijos a < 72 h de sus clubes).
 *   { tipo:'inicio_liga', dow, semanas, h }  lunes de la semana de ventanaLigaCorta(anio).inicio (+ semanas) y ese día (1=lun..7=dom)
 *   { tipo:'dow_desde',   mes, dia, dow, h } primer `dow` en/después de mes/día   (mes < 7 => año natural siguiente)
 *   { tipo:'dow_hasta',   mes, dia, dow, h } último `dow` en/antes de mes/día
 *
 * prioridad: 1 = internacional (se inserta primero) · 2 = nacional. Después vienen copas y ligas (que ceden).
 * formato:   'final' | 'semis_final' | 'auto' (2 clubes -> final, 4 -> semis_final)
 * semis:     [fechaSF1, fechaSF2]  (solo semis_final; cruces 1º-4º y 2º-3º por reputación)
 * fecha:     fecha de la FINAL (o del partido único)
 */
const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

const MIERCOLES_3A_SEMANA_AGOSTO = { tipo: 'inicio_liga', dow: 3, semanas: 0, h: 21 };

const INTERNACIONAL = { ambito: 'internacional', prioridad: 1, formato: 'final', neutral: true };

const POR_NOMBRE = [
    { re: /supercopa de europa/, ...INTERNACIONAL, fecha: MIERCOLES_3A_SEMANA_AGOSTO },
    { re: /recopa sudamericana/, ...INTERNACIONAL, fecha: MIERCOLES_3A_SEMANA_AGOSTO },
    // Antes del parón navideño (24-31 dic): miércoles <= 21 dic; alternativas: sábado, y una/dos semanas antes
    { re: /intercontinental/, ...INTERNACIONAL, fecha: [
        { tipo: 'dow_hasta', mes: 12, dia: 21, dow: 3, h: 20 }, { tipo: 'dow_hasta', mes: 12, dia: 21, dow: 6, h: 20 },
        { tipo: 'dow_hasta', mes: 12, dia: 14, dow: 3, h: 20 }, { tipo: 'dow_hasta', mes: 12, dia: 14, dow: 6, h: 20 }] }
];

// Verano: fin de semana previo a la J1 (domingo; sábado como alternativa)
const VERANO = { ambito: 'nacional_verano', prioridad: 2, formato: 'final', neutral: true,
    fecha: [{ tipo: 'inicio_liga', dow: 7, semanas: -1, h: 15 }, { tipo: 'inicio_liga', dow: 6, semanas: -1, h: 17 }] };

// Invierno: ventana explícita en enero (fuera del bloqueo 24-31 dic)
const invierno = (semis, final) => ({ ambito: 'nacional_invierno', prioridad: 2, formato: 'auto', neutral: true, semis, fecha: final });

const d = (dow, mes, dia, h = 20) => ({ tipo: 'dow_desde', mes, dia, dow, h });   // 1=lun..7=dom
// Listas por orden de preferencia; el planificador elige la primera COMBINACIÓN válida (semis >= 72 h antes de la final).
const POR_PAIS = {
    inglaterra: VERANO,
    alemania: VERANO,
    espana: invierno(
        [[d(3, 1, 6), d(2, 1, 6), d(1, 1, 5), d(6, 1, 3)], [d(4, 1, 6), d(3, 1, 6), d(2, 1, 6), d(1, 1, 5), d(7, 1, 4)]],
        [d(7, 1, 9), d(6, 1, 9), d(5, 1, 9), d(6, 1, 9, 15), d(6, 1, 9, 13)]),
    italia: invierno(
        [[d(4, 1, 7), d(3, 1, 7), d(2, 1, 6), d(1, 1, 5)], [d(5, 1, 7), d(4, 1, 7), d(3, 1, 7), d(2, 1, 6), d(1, 1, 5)]],
        [d(1, 1, 10), d(7, 1, 10), d(6, 1, 10), d(5, 1, 9), d(6, 1, 10, 15), d(6, 1, 10, 13)])
};
const ALIAS = { inglaterra: 'inglaterra', england: 'inglaterra', eng: 'inglaterra', alemania: 'alemania', germany: 'alemania', ger: 'alemania', deu: 'alemania',
    espana: 'espana', spain: 'espana', esp: 'espana', italia: 'italia', italy: 'italia', ita: 'italia' };

/** @returns { spec, origen:'nombre'|'pais'|'defecto', advertencia:string|null } */
function especDe(c) {
    const nombre = norm(c.nombre);
    let base = POR_NOMBRE.find(x => x.re.test(nombre)), origen = 'nombre', advertencia = null;
    if (!base) { const k = ALIAS[norm(c.pais)]; base = k ? POR_PAIS[k] : null; origen = 'pais'; }
    if (!base) {
        base = VERANO; origen = 'defecto';
        advertencia = `${c.nombre}: supercopa sin configuración propia (pais "${c.pais}"); se usa el formato de verano por defecto. Añádela a config/supercopas.js.`;
    }
    const spec = { ...base, ...((c.config && c.config.supercopa) || {}) };
    delete spec.re;
    return { spec, origen, advertencia };
}

module.exports = { especDe, POR_NOMBRE, POR_PAIS };