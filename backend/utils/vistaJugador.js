const ORDEN_POS = ['POR','LD','CAD','DFC','LI','CAI','MCD','MC','MCO','MD','MI','ED','EI','SD','DC'];
const UMBRAL = { forma: 70, moral: 60, propension: 65, diasContrato: 365 };

const media = obj => {
  const v = Object.values(obj || {}).filter(n => typeof n === 'number' && n > 0);
  return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
};
const euros = n => n == null ? '—' : new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', notation: 'compact', maximumFractionDigits: 1 }).format(n);
const fecha = d => d ? new Date(d).toLocaleDateString('es-ES', { timeZone: 'UTC' }) : '—';
const nivel = n => n == null ? '—' : n >= 67 ? 'Alta' : n >= 34 ? 'Media' : 'Baja';

function calcularEdad(j, hoy) {
  if (!j.fechaNacimiento) return j.edad ?? null;
  const n = new Date(j.fechaNacimiento);
  const antes = hoy.getUTCMonth() < n.getUTCMonth() ||
    (hoy.getUTCMonth() === n.getUTCMonth() && hoy.getUTCDate() < n.getUTCDate());
  return hoy.getUTCFullYear() - n.getUTCFullYear() - (antes ? 1 : 0);
}

// `propio` = false oculta personalidad, consistencia y riesgo (aún sin ojear)
function prepararJugador(doc, fechaActual, { propio = true } = {}) {
  const j = doc.toObject ? doc.toObject() : doc;
  const hoy = new Date(fechaActual || Date.now());
  const est = j.estado || {}, at = j.atributos || {};
  const forma = est.forma ?? 100, moral = est.moral ?? 100;
  const dias = j.finContrato ? Math.ceil((new Date(j.finContrato) - hoy) / 864e5) : null;
  const sancion = (est.sanciones || []).filter(s => s.partidosRestantes > 0);
  const propension = j.lesiones?.propension ?? null;

  const alertas = [];
  const avisar = (tipo, icono, color, texto) => alertas.push({ tipo, icono, color, texto });
  if (est.lesion) avisar('baja', 'bi-bandaid-fill', 'danger', `Lesionado: ${est.lesion}`);
  if (sancion.length) avisar('baja', 'bi-slash-circle-fill', 'warning', 'Sancionado: ' + sancion.map(s => `${s.competicionId || 'competición'} (${s.partidosRestantes})`).join(', '));
  if (dias != null && dias <= UMBRAL.diasContrato) avisar('contrato', 'bi-hourglass-split', 'warning', dias < 0 ? 'Contrato vencido' : `Contrato expira en ${dias} días`);
  if (forma < UMBRAL.forma) avisar('forma', 'bi-battery-half', 'danger', `Forma baja (${forma})`);
  if (moral < UMBRAL.moral) avisar('moral', 'bi-emoji-frown-fill', 'danger', `Moral baja (${moral})`);
  if (propio && propension >= UMBRAL.propension) avisar('riesgo', 'bi-heart-pulse-fill', 'info', 'Propenso a lesionarse');

  const grupos = {
    Téc: media(at.habilidad), Tiro: media(at.tiro), Pase: media(at.pase), Def: media(at.defensa),
    Fís: media(at.fisico), Men: media(at.mental),
    Por: j.posicionPrincipal === 'POR' ? media(at.portero) : null
  };

  return {
    id: String(j._id), dorsal: j.dorsal ?? null, nombre: j.nombre || 'Sin nombre',
    pos: j.posicionPrincipal || '—', ordenPos: ORDEN_POS.indexOf(j.posicionPrincipal),
    linea: j.posicionPrincipal === 'POR' ? 'POR' : ['LD','LI','DFC','CAD','CAI'].includes(j.posicionPrincipal) ? 'DEF'
      : ['MCD','MC','MCO','MD','MI'].includes(j.posicionPrincipal) ? 'MED' : 'DEL',
    secundarias: j.posicionesSecundarias || [],
    familiaridad: Object.entries(j.familiaridadPosiciones || {}).sort((a, b) => b[1] - a[1]),
    edad: calcularEdad(j, hoy), valoracion: j.valoracion || 0, potencial: j.potencial || 0,
    rol: j.rolEquipo || '—', forma, moral, satisfaccion: est.satisfaccion ?? 100, rendimiento: est.rendimiento ?? null,
    salario: j.salario ?? null, salarioTxt: euros(j.salario),
    valor: j.valorMercado ?? null, valorTxt: euros(j.valorMercado),
    clausula: j.mercado?.clausulaRescision || null,
    clausulaTxt: j.mercado?.clausulaRescision ? euros(j.mercado.clausulaRescision) : 'No tiene',
    dias, finTxt: fecha(j.finContrato),
    mercado: j.estadoClub === 'cedido' ? 'Cedido' : j.mercado?.transferible ? 'Transferible' : j.mercado?.cedible ? 'Cedible' : '—',
    grupos, alertas,
    nacionalidad: j.nacionalidad || '—', bandera: j.bandera || (j.nacionalidad ? `/img/banderas/${j.nacionalidad}.png` : null),
    nacimiento: fecha(j.fechaNacimiento), idiomas: j.idiomas || [], altura: j.altura, peso: j.peso,
    pierna: j.piernaBuena || '—', piernaMala: j.piernaMala ?? 0, versatilidad: j.versatilidad ?? 0,
    perfil: j.perfil ? j.perfil.replace(/_/g, ' ').toLowerCase() : 'Sin definir',
    oculto: propio ? {
      personalidad: j.personalidad || {}, consistencia: nivel(j.consistencia),
      propension: nivel(propension), recuperacion: nivel(j.lesiones?.recuperacion),
      lesionesPrevias: j.lesiones?.historial?.length || 0,
      ritmo: j.desarrollo?.ritmo || 'normal', edadPico: j.desarrollo?.edadPico, edadDeclive: j.desarrollo?.edadDeclive
    } : null
  };
}
module.exports = { prepararJugador };
