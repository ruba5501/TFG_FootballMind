// backend/models/staffIA.js
// Modelos de apoyo de la Fase 4: control de cadencias, noticias/avisos y ofertas por el staff del usuario.
const mongoose = require('mongoose');

// Una fila por partida: cuándo se revisó cada cosa por última vez (hace de "calendario" mensual/semanal
// sin necesidad de tocar el esquema de Partida) y qué clubes están en proceso de cambio de técnico.
const staffIAEstadoSchema = new mongoose.Schema({
  partidaId: { type: mongoose.Schema.Types.ObjectId, ref: 'Partida', required: true, unique: true },
  ultimaRevisionBanquillos: { type: Date, default: null },   // mensual
  ultimaRevisionSemanal: { type: Date, default: null },      // semanal: vacantes + fuga de cerebros
  ultimoCambioPorClub: { type: mongoose.Schema.Types.Mixed, default: {} },   // { clubId: timestamp } (enfriamiento)
  vacantes: { type: mongoose.Schema.Types.Mixed, default: {} }                // { clubId: { desde, intentos } }
}, { collection: 'staffIAEstado', minimize: false });

const notificacionStaffSchema = new mongoose.Schema({
  partidaId: { type: mongoose.Schema.Types.ObjectId, ref: 'Partida', required: true, index: true },
  tipo: { type: String, enum: ['noticia', 'oferta', 'alerta'], default: 'noticia' },
  titulo: { type: String, required: true },
  texto: { type: String, default: '' },
  fecha: { type: Date, required: true },
  leida: { type: Boolean, default: false },
  esDelUsuario: { type: Boolean, default: false },     // true = avisos al usuario; false = noticias del mundo
  ofertaId: { type: mongoose.Schema.Types.ObjectId, ref: 'OfertaStaff', default: null }
}, { collection: 'notificacionesStaff' });
notificacionStaffSchema.index({ partidaId: 1, esDelUsuario: 1, fecha: -1 });

const ofertaStaffSchema = new mongoose.Schema({
  partidaId: { type: mongoose.Schema.Types.ObjectId, ref: 'Partida', required: true, index: true },
  empleado: { type: mongoose.Schema.Types.ObjectId, ref: 'Empleado', required: true },
  clubOrigen: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', required: true },      // club del usuario
  clubOfertante: { type: mongoose.Schema.Types.ObjectId, ref: 'Club', required: true },
  salarioActual: { type: Number, default: 0 },
  salarioOfertado: { type: Number, required: true },
  anios: { type: Number, default: 3 },
  fechaCreacion: { type: Date, required: true },
  fechaLimite: { type: Date, required: true },
  estado: { type: String, enum: ['pendiente', 'renovada', 'aceptada', 'vencida'], default: 'pendiente' }
  // renovada = el usuario subió el sueldo y se queda · aceptada = se marcha (el usuario lo dejó ir) · vencida = se marcha por falta de respuesta
}, { collection: 'ofertasStaff' });
ofertaStaffSchema.index({ partidaId: 1, estado: 1, fechaLimite: 1 });

module.exports = {
  StaffIAEstado: mongoose.model('StaffIAEstado', staffIAEstadoSchema),
  NotificacionStaff: mongoose.model('NotificacionStaff', notificacionStaffSchema),
  OfertaStaff: mongoose.model('OfertaStaff', ofertaStaffSchema)
};
