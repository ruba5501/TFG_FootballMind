'use strict';
/**
 * Quién controla el entrenamiento de qué club.
 *  - Usuario al frente de un club matriz: controla su primer equipo y TODAS sus filiales (reales y virtuales).
 *    Cada club se entrena con su propio staff y su propio plan (PlanEntrenamiento por club).
 *  - Usuario al frente de una cantera jugable (esFilial): controla solo esa cantera; la matriz queda en manos de la CPU.
 * Los jugadores de una cantera tienen clubActual = filial y estadoClub 'cantera'.
 */
const CAMPOS = '_id nombre slug esFilial esCanteraVirtual clubMatriz';

/** Devuelve [{ ...club, rol: 'primerEquipo' | 'cantera' }]; el primero es el club por defecto. Filiales reales antes que virtuales. */
async function clubesControlados(Club, partidaId, clubUsuarioId) {
  const propio = await Club.findOne({ _id: clubUsuarioId, partidaId }).select(CAMPOS).lean();
  if (!propio) return [];
  if (propio.esFilial) return [{ ...propio, rol: 'cantera' }];

  const filiales = await Club.find({ partidaId, clubMatriz: propio._id, esFilial: true }).select(CAMPOS).lean();
  filiales.sort((a, b) => (a.esCanteraVirtual === b.esCanteraVirtual
    ? String(a.nombre).localeCompare(String(b.nombre))
    : (a.esCanteraVirtual ? 1 : -1)));
  return [{ ...propio, rol: 'primerEquipo' }, ...filiales.map((f) => ({ ...f, rol: 'cantera' }))];
}

const controla = (controlados, clubId) => controlados.some((c) => String(c._id) === String(clubId));

module.exports = { clubesControlados, controla };
