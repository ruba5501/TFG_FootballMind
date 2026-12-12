'use strict';
/**
 * Canteras virtuales: TODO club no filial que no tenga ya una filial en los datos recibe una "cantera" propia.
 *
 * Es un club con esFilial=true y esCanteraVirtual=true: no tiene liga ni competiciones, solo existe para alojar
 * canteranos que el primer equipo puede subir a la plantilla (mismo flujo que una filial real de segunda división).
 * Su calidad sale de generarFilial(), es decir de infraestructuras.cantera del club matriz (tabla reputacionFilialPorCantera).
 *
 * Usa el estadio de la matriz (ciudad deportiva) para que el cargador pueda resolver `estadio` como con cualquier club.
 */
function crearCanterasVirtuales(todos, generarFilial) {
  const conFilial = new Set(todos.filter((c) => c.esFilial).map((c) => c.clubMatriz));
  const ids = new Set(todos.map((c) => c.id));
  const nombres = new Set(todos.map((c) => c.nombre));
  const salida = [];

  for (const m of todos) {
    if (m.esFilial || conFilial.has(m.nombre)) continue;
    const id = `${m.id}-cantera`;
    const nombre = `${m.nombre} Cantera`;
    if (ids.has(id) || nombres.has(nombre)) throw new Error(`Cantera virtual de "${m.nombre}": ya existe un club con id "${id}" o nombre "${nombre}"`);
    ids.add(id); nombres.add(nombre);

    const cantera = generarFilial({
      id, nombre, ciudad: m.ciudad, pais: m.pais, federacion: m.federacion, estadio: m.estadio,
      esFilial: true, clubMatriz: m.nombre, esCanteraVirtual: true,
      ligaId: null, rangoLiga: null, competiciones: [], escudo: null, tactica: {}
    }, m);
    cantera.aficion = { ocupacionMedia: 0, asistenciaMedia: 0, abonados: 0, socios: 0 };   // no juega: sin público
    salida.push({ matriz: m, cantera });
  }
  return salida;
}

module.exports = { crearCanterasVirtuales };
