'use strict';
/** Conversión motor <-> documento Partido, y estado ligero de la máquina de fases. */

function aPartidoDoc(p, partidaId) {
    return {
        partidaId, competicionId: p.competicionId, tipo: p.tipo || 'LIGA', jornada: p.jornada, grupo: p.grupo || undefined,
        equipoLocal: p.local, equipoVisitante: p.visitante, fecha: p.fecha,
        llave: p.llave || null, clave: p.id, fase: p.fase || 'liga', leg: p.leg || 1, vuelta: p.vuelta || null, neutral: !!p.neutral,
        estado: p.estado || 'programado', fechaOriginal: p.fechaOriginal || null, motivoAplazamiento: p.motivoAplazamiento || null,
        descansoReducido: !!p.descansoReducido, jugado: !!p.jugado, golesLocal: p.golesLocal || 0, golesVisitante: p.golesVisitante || 0,
        ganadorPenaltis: p.ganadorPenaltis || null, penaltisSimulados: !!p.penaltisSimulados
    };
}

function partidoDocAMotor(d) {
    return {
        id: d.clave || String(d._id), competicionId: String(d.competicionId), tipo: d.tipo, jornada: d.jornada, grupo: d.grupo, fase: d.fase, leg: d.leg,
        llave: d.llave, neutral: d.neutral, local: String(d.equipoLocal), visitante: String(d.equipoVisitante), fecha: d.fecha,
        estado: d.estado, jugado: d.jugado, golesLocal: d.golesLocal, golesVisitante: d.golesVisitante,
        ganadorPenaltis: d.ganadorPenaltis ? String(d.ganadorPenaltis) : null, fechaOriginal: d.fechaOriginal, descansoReducido: d.descansoReducido,
        fijo: d.fase !== 'liga' || d.tipo !== 'LIGA' ? true : false
    };
}

/** Estado sin la tabla de partidos (esos viven en la colección Partido). */
function aligerar(estado) { const { partidos, ...resto } = estado; return JSON.parse(JSON.stringify(resto)); }

/** Reconstruye el estado completo del motor a partir del estado ligero y los documentos Partido de esa competición. */
function hidratar(ligero, docsPartido) {
    const estado = JSON.parse(JSON.stringify(ligero));
    estado.partidos = Object.fromEntries(docsPartido.map(d => { const m = partidoDocAMotor(d); return [m.id, m]; }));
    return estado;
}

module.exports = { aPartidoDoc, partidoDocAMotor, aligerar, hidratar };
