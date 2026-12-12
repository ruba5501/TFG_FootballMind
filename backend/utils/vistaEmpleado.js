const CARGOS = {
  entrenadorPrincipal: 'Entrenador principal', segundoEntrenador: 'Segundo entrenador', preparadorFisico: 'Preparador físico',
  preparadorTecnico: 'Preparador técnico', preparadorTactico: 'Preparador táctico', preparadorPorteros: 'Preparador de porteros',
  psicologo: 'Psicólogo', medico: 'Médico', fisio: 'Fisio', ojeador: 'Ojeador', jefeOjeadores: 'Jefe de ojeadores',
  ojeadorCantera: 'Ojeador de cantera', entrenadorCantera: 'Entrenador de cantera',
  directorDeportivo: 'Director deportivo', directorFinanciero: 'Director financiero'
};
const fecha = d => d ? new Date(d).toLocaleDateString('es-ES', { timeZone: 'UTC' }) : '—';
const euros = n => n == null ? '—' : new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', notation: 'compact', maximumFractionDigits: 1 }).format(n);

function prepararEmpleado(doc, fechaActual) {
  const e = doc.toObject ? doc.toObject() : doc;
  const dias = e.finContrato ? Math.ceil((new Date(e.finContrato) - new Date(fechaActual || Date.now())) / 864e5) : null;
  const niveles = Object.entries(e.atributos || {}).filter(([k, v]) => k.startsWith('nivel') && v > 0).map(([, v]) => v);
  const n = e.negociacionActiva;
  return {
    id: String(e._id), nombre: e.nombre, tipo: e.tipo, cargo: CARGOS[e.tipo] || e.tipo,
    nacionalidad: e.nacionalidad || '', edad: e.edad ?? null,
    calidad: e.ficha?.calidad ?? (niveles.length ? Math.max(...niveles) : null),
    reputacion: e.reputacion ?? null, licencia: e.licencia === 'sinLicencia' || !e.licencia ? '—' : e.licencia,
    salario: e.salario ?? null, salarioTxt: euros(e.salario), dias, finTxt: fecha(e.finContrato),
    mision: e.estado === 'enMision' ? `${e.paisDestino || 'En misión'} hasta ${fecha(e.fechaRegreso)}` : null,
    negociando: Boolean(n),
    // mismos argumentos y orden que espera NegociarContrato()
    negociacion: n ? [n.ofertaSueldo, n.contraofertaSueldo, n.contraofertaAños, n.contraofertaRol, n.contraofertaPrima,
      n.ofertaAnios, n.rolPrometido, n.clausulaRescision, n.PrimaContrato].map(x => String(x || '')) : []
  };
}
module.exports = { prepararEmpleado, CARGOS, fecha, euros };
