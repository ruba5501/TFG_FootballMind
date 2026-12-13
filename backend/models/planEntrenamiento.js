const mongoose = require('mongoose');

const planSchema = new mongoose.Schema({
  partidaId: { type: mongoose.Schema.Types.ObjectId, ref: 'Partida', required: true },
  clubId: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', required: true },
  intensidad: { type: String, enum: ['baja', 'media', 'alta'], default: 'media' },
  // Solo los días que el entrenador cambia: { 'AAAA-MM-DD': sesion }. El resto es automático.
  dias: { type: Map, of: { type: String, enum: Object.keys(require('../config/sesiones')) }, default: {} },
  // Estilo que se entrena. En el club del usuario no hay entrenador principal: la referencia es esta.
  estiloJuego: { type: String, default: null },
  mentalidad: { type: String, default: null }
}, { timestamps: true });

planSchema.index({ partidaId: 1, clubId: 1 }, { unique: true });

module.exports = mongoose.model('PlanEntrenamiento', planSchema);
