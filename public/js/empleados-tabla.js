(() => {
  const tabla = document.getElementById('tablaEmpleados');
  const $ = id => document.getElementById(id);
  const filas = tabla ? [...tabla.tBodies[0].rows] : [];

  function filtrar() {
    const texto = $('eNombre').value.toLowerCase();
    let visibles = 0;
    for (const tr of filas) {
      const d = tr.dataset;
      const ok = d.nombre.toLowerCase().includes(texto)
        && (!$('eGrupo').value || d.grupo === $('eGrupo').value)
        && (!$('eExpira').checked || (d.fin !== '' && +d.fin <= 365));
      tr.classList.toggle('d-none', !ok);
      if (ok) visibles++;
    }
    $('eVacio').classList.toggle('d-none', visibles > 0);
  }
  ['eNombre', 'eGrupo', 'eExpira'].forEach(id => $(id)?.addEventListener('input', filtrar));

  let ultima = '', dir = 1;
  document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    const d = b.dataset;
    if (d.orden) {
      dir = ultima === d.orden ? -dir : 1;
      ultima = d.orden;
      filas.sort((a, z) => {
        const x = a.dataset[d.orden], y = z.dataset[d.orden];
        if (x === '' || y === '') return (x === '') - (y === '');
        return dir * (isNaN(x - y) ? x.localeCompare(y, 'es') : x - y);
      });
      tabla.tBodies[0].append(...filas);
    }
    if (d.ficha) verAtributosEmpleado(d.ficha, { nombre: d.nombre, nacionalidad: d.nacionalidad, tipo: d.tipo });
    if (d.negociar) NegociarContrato(d.negociar, ...JSON.parse(d.args));
    if (d.cancelar) cancelarMision(d.cancelar);
  });

  window.confirmarDespido ??= async id => {
    if (!confirm('¿Despedir a este empleado? No se puede deshacer.')) return;
    const res = await fetch(`/empleados/despedir/${id}`, { method: 'POST' });
    if (res.ok) location.reload();
    else alert('No se pudo despedir al empleado');
  };
})();
