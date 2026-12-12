// Filtros, orden y vistas. Las acciones (ficha, dorsal, mercado) siguen en plantilla.js
(() => {
  const tabla = document.getElementById('tablaPlantilla');
  if (!tabla) return;
  const cuerpo = tabla.tBodies[0];
  const filas = [...cuerpo.rows];
  const $ = id => document.getElementById(id);
  const alertas = new Set();
  const normalizar = t => (t || '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

  function filtrar() {
    const nombre = normalizar($('fNombre').value);
    const [min, max] = $('fEdad').value.split('-').map(Number);
    let visibles = 0;
    for (const tr of filas) {
      const d = tr.dataset;
      const ok = normalizar(d.nombre).includes(nombre)
        && (!$('fLinea').value || d.linea === $('fLinea').value)
        && (!$('fRol').value || d.rol === $('fRol').value)
        && (!$('fEdad').value || (+d.edad >= min && +d.edad <= max))
        && +d.media >= +$('fMedia').value
        && [...alertas].every(a => d.alertas.split(' ').includes(a));
      tr.classList.toggle('d-none', !ok);
      if (ok) visibles++;
    }
    $('sinResultados').classList.toggle('d-none', visibles > 0);
  }

  function ordenar(boton) {
    const th = boton.closest('th');
    const clave = boton.dataset.orden;
    const dir = th.getAttribute('aria-sort') === 'ascending' ? -1 : 1;
    tabla.querySelectorAll('th').forEach(h => h.removeAttribute('aria-sort'));
    th.setAttribute('aria-sort', dir === 1 ? 'ascending' : 'descending');
    const valor = tr => tr.dataset[clave] ?? '';
    filas.sort((a, b) => {
      const x = valor(a), y = valor(b);
      if (x === '' || y === '') return (x === '') - (y === ''); // vacíos al final
      return dir * (isNaN(x - y) ? x.localeCompare(y, 'es') : x - y);
    });
    cuerpo.append(...filas);
  }

  ['fNombre', 'fLinea', 'fRol', 'fEdad', 'fMedia'].forEach(id => $(id).addEventListener('input', filtrar));
  document.addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.orden) ordenar(b);
    if (b.dataset.ver) {
      tabla.dataset.vista = b.dataset.ver;
      document.querySelectorAll('[data-ver]').forEach(x => x.classList.toggle('active', x === b));
    }
    if (b.dataset.alerta) {
      const activo = !alertas.delete(b.dataset.alerta);
      if (activo) alertas.add(b.dataset.alerta);
      b.classList.toggle('active', activo);
      b.setAttribute('aria-pressed', activo);
      filtrar();
    }
  });
  cuerpo.addEventListener('keydown', e => { if (e.key === 'Enter') e.target.click(); });
})();
