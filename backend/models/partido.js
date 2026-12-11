// backend/models/partido.js  (versión ampliada: compatible con los documentos existentes)
const mongoose = require('mongoose');

const partidoSchema = new mongoose.Schema({
    partidaId: { type: mongoose.Schema.Types.ObjectId, ref: 'Partida', required: true, index: true },
    competicionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Competicion', required: true },

    tipo: { type: String, enum: ['LIGA', 'ELIMINATORIA', 'FINAL'], default: 'LIGA' },
    jornada: { type: Number, required: true },
    grupo: { type: String },

    equipoLocal: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', required: true },
    equipoVisitante: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', required: true },

    formacionLocal: { type: String, default: '4-3-3' },
    formacionVisitante: { type: String, default: '4-3-3' },

    golesLocal: { type: Number, default: 0 },
    golesVisitante: { type: Number, default: 0 },

    jugado: { type: Boolean, default: false },
    fecha: { type: Date, required: true },

    llave: { type: String, default: null },
    ganadorPenaltis: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', default: null },
    marcadorTanda: {
        golesLocal: { type: Number, default: null },
        golesVisitante: { type: Number, default: null }
    },

    // ---- identidad estable y fase ----
    clave: { type: String, default: null },             // id determinista del motor; único por partida (evita duplicados)
    fase: { type: String, default: null },              // 'liga' | 'grupos' | 'previa' | 'r16' | 'r8' | ...
    leg: { type: Number, default: 1 },                  // 1 = ida / partido único, 2 = vuelta
    vuelta: { type: Number, default: null },            // liga: 1ª o 2ª vuelta
    neutral: { type: Boolean, default: false },

    // ---- aplazamientos y descanso (nada se mueve en silencio) ----
    estado: { type: String, enum: ['programado', 'aplazado', 'jugado', 'conflicto_sin_resolver'], default: 'programado' },
    fechaOriginal: { type: Date, default: null },
    motivoAplazamiento: { type: String, default: null },
    descansoReducido: { type: Boolean, default: false }, // se jugó con 48-72 h de descanso (caso excepcional)
    penaltisSimulados: { type: Boolean, default: false }
});

partidoSchema.index({ partidaId: 1, fecha: 1 });
partidoSchema.index({ partidaId: 1, competicionId: 1, jornada: 1, jugado: 1 });
// Un id de motor solo puede existir una vez por partida (idempotencia real a nivel de base de datos)
partidoSchema.index({ partidaId: 1, clave: 1 }, { unique: true, partialFilterExpression: { clave: { $type: 'string' } } });

module.exports = mongoose.model('Partido', partidoSchema);
