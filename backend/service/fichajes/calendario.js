const { VENTANAS, DIAS_CIERRE } = require('./config');

const limites = (v, anio) => [
    new Date(anio, v.inicio[0], v.inicio[1]),
    new Date(anio, v.fin[0], v.fin[1], 23, 59, 59)
];

/** Ventana abierta en esa fecha, o null. */
function ventana(fecha) {
    for (const [tipo, v] of Object.entries(VENTANAS)) {
        const [ini, fin] = limites(v, fecha.getFullYear());
        if (fecha >= ini && fecha <= fin) {
            const diasRestantes = Math.floor((fin - fecha) / 864e5);
            return { tipo, ...v, diasRestantes, esCierre: diasRestantes < DIAS_CIERRE, esApertura: fecha.getDate() === 1 };
        }
    }
    return null;
}

function proximaApertura(fecha) {
    const fechas = [];
    for (const anio of [fecha.getFullYear(), fecha.getFullYear() + 1]) {
        for (const v of Object.values(VENTANAS)) fechas.push(limites(v, anio)[0]);
    }
    return fechas.filter(f => f > fecha).sort((a, b) => a - b)[0];
}

/** Próximo 30 de junio (fin de temporada) posterior a la fecha. */
function finTemporada(fecha) {
    const f = new Date(fecha.getFullYear(), 5, 30);
    if (f <= fecha) f.setFullYear(f.getFullYear() + 1);
    return f;
}

const mesesHasta = (desde, hasta) => (new Date(hasta) - desde) / (864e5 * 30.44);

/** Los contratos nuevos vencen siempre un 30 de junio. */
function finContratoNuevo(fechaInscripcion, anios) {
    const f = finTemporada(fechaInscripcion);
    f.setFullYear(f.getFullYear() + Math.max(1, anios) - 1);
    return f;
}

module.exports = { ventana, proximaApertura, finTemporada, mesesHasta, finContratoNuevo };
