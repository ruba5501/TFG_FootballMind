const mongoose = require('mongoose');

const competicionSchema = new mongoose.Schema({
  partidaId: { type: mongoose.Schema.Types.ObjectId, ref: 'Partida', required: true, index: true },
  nombre: { type: String, required: true },
  pais: { type: String, default: null }, // null si es internacional
  tipo: {
    type: String,
    enum: ['liga', 'copa', 'internacional_europa', 'internacional_america', 'supercopa'],
    required: true
  },
  temporada: { type: Number, default: 2026 },
  logo: { type: String, trim: true, default: null },
  clubes: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Club' }],

  // ---- formato declarativo (sustituye a adivinar por el nombre) ----
  config: {
    formato: { type: String, default: null },          // 'liga' | 'copa' | 'ucl' | 'uel' | 'uecl' | 'libertadores' | 'sudamericana'
    vueltas: { type: mongoose.Schema.Types.Mixed, default: null },   // 1 | 2 | 'auto' (liga)
    simulacion: { type: String, enum: ['completa', 'ligera'], default: 'completa' },
    spec: { type: mongoose.Schema.Types.Mixed, default: null }       // CupSpec (copas): legsPorTamano, cabezas, finalNeutral...
  },
  // Estado de la máquina de fases (sin la lista de partidos, que vive en la colección Partido)
  estadoFases: { type: mongoose.Schema.Types.Mixed, default: null },

  // DATOS DE LIGA (se mantienen por compatibilidad)
  tabla: [{
        club: { type: mongoose.Schema.Types.ObjectId, ref: 'Club' },
        pj: { type: Number, default: 0 },
        pg: { type: Number, default: 0 },
        pe: { type: Number, default: 0 },
        pp: { type: Number, default: 0 },
        gf: { type: Number, default: 0 },
        gc: { type: Number, default: 0 },
        puntos: { type: Number, default: 0 },
        grupo: { type: String, default: null }
    }],
    eliminatorias: [{
        ronda: { type: String },
        enfrentamientos: [{
            local: { type: mongoose.Schema.Types.ObjectId, ref: 'Club' },
            visitante: { type: mongoose.Schema.Types.ObjectId, ref: 'Club' },
            golesLocal: { type: Number, default: 0 },
            golesVisitante: { type: Number, default: 0 },
            penaltisLocal: { type: Number, default: 0 },
            penaltisVisitante: { type: Number, default: 0 },
            completado: { type: Boolean, default: false }
        }]
    }],
    faseActual: { type: String, default: 'regular' },
    actualCampeon: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', default: null }
}, { collection: 'competiciones' });

module.exports = mongoose.model('Competicion', competicionSchema);
