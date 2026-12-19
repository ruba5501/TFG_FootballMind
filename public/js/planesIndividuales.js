(function () {
  var raiz = document.getElementById('planes-individuales');
  var datosEl = document.getElementById('planes-data');
  if (!raiz || !datosEl) return;

  var FAM_MAX = Number(raiz.dataset.famMax) || 100;
  var catalogo = [];
  try {
    catalogo = JSON.parse(datosEl.textContent);
  } catch (_) {
    catalogo = [];
  }

  var porId = {};
  catalogo.forEach(function (p) { porId[p.id] = p; });

  function pintar(fila, sel, id) {
    var plan = porId[id];

    // Chips de la fila
    var celda = fila.querySelector('.js-atributos');
    celda.textContent = '';
    if (!plan) {
      var span = document.createElement('span');
      span.className = 'text-muted small';
      span.textContent = 'Reparto general según el área entrenada';
      celda.appendChild(span);
    } else {
      celda.title = plan.descripcion;
      plan.atributos.forEach(function (a) {
        var chip = document.createElement('span');
        chip.className = 'badge bg-primary-subtle text-primary-emphasis border me-1 mb-1';
        chip.textContent = a.etiqueta;
        celda.appendChild(chip);
      });
    }

    // Resalta esos atributos en el panel de atributos del jugador
    var panel = document.getElementById('attr-' + sel.dataset.id);
    if (!panel) return;
    var rutas = plan ? plan.atributos.map(function (a) { return a.ruta; }) : [];
    panel.querySelectorAll('li[data-ruta]').forEach(function (li) {
      li.classList.toggle('attr-plan', rutas.indexOf(li.dataset.ruta) !== -1);
    });
  }

  // Selector de posición a entrenar + aviso de "otra posición"
  function pintarPosicion(fila, sel, posSel, id, seleccion) {
    var plan = porId[id];
    var opcion = sel.options[sel.selectedIndex];
    var aviso = fila.querySelector('.js-aviso');
    posSel.textContent = '';
    if (!plan) { posSel.classList.add('d-none'); aviso.textContent = ''; return; }

    var fam = {};
    try {
      fam = JSON.parse(fila.dataset.fam || '{}');
    } catch (_) {
      fam = {};
    }

    var ninguna = document.createElement('option');
    ninguna.value = '';
    ninguna.textContent = 'No entrenar ninguna posición';
    posSel.appendChild(ninguna);
    (plan.posiciones || []).forEach(function (p) {
      var o = document.createElement('option');
      o.value = p;
      o.textContent = 'Entrenar posición ' + p + ' (' + Math.floor(fam[p] || 0) + '/' + FAM_MAX + ')';
      posSel.appendChild(o);
    });
    posSel.value = seleccion || '';
    posSel.classList.remove('d-none');
    aviso.textContent = opcion && opcion.dataset.fuera ? 'Otra posición: los atributos del plan mejoran más despacio.' : '';
  }

  function avisar(el, texto, clase, base) {
    el.className = base + ' small ' + clase;
    el.textContent = texto;
    clearTimeout(el._t);
    if (clase !== 'text-danger') el._t = setTimeout(function () { el.textContent = ''; }, 2000);
  }

  function post(url, datos) {
    return fetch(url, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json' },
      body: new URLSearchParams(datos)
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok || !d.ok) throw new Error(d.error || 'No se pudo guardar');
        return d;
      });
    });
  }

  raiz.querySelectorAll('.js-enfoque').forEach(function (sel) {
    var fila = sel.closest('tr');
    var estado = fila.querySelector('.js-estado');
    var posSel = fila.querySelector('.js-posicion');
    var url = '/jugador/' + encodeURIComponent(sel.dataset.id) + '/enfoque-entrenamiento';
    pintar(fila, sel, sel.value);
    pintarPosicion(fila, sel, posSel, sel.value, posSel.dataset.actual);

    // Cambio de plan: el servidor devuelve la posición por defecto del plan
    sel.addEventListener('change', function () {
      var anterior = sel.dataset.actual, nuevo = sel.value;
      pintar(fila, sel, nuevo);
      pintarPosicion(fila, sel, posSel, nuevo, '');
      sel.disabled = posSel.disabled = true;
      avisar(estado, 'Guardando…', 'text-muted', 'js-estado');

      post(url, { enfoqueRol: nuevo })
        .then(function (d) {
          sel.dataset.actual = nuevo;
          posSel.dataset.actual = d.posicionObjetivo || '';
          posSel.value = posSel.dataset.actual;
          avisar(estado, 'Guardado ✓', 'text-success', 'js-estado');
        })
        .catch(function (e) {
          sel.value = anterior;
          pintar(fila, sel, anterior);
          pintarPosicion(fila, sel, posSel, anterior, posSel.dataset.actual);
          avisar(estado, e.message, 'text-danger', 'js-estado');
        })
        .finally(function () { sel.disabled = posSel.disabled = false; });
    });

    // Cambio de posición a entrenar (mismo plan)
    posSel.addEventListener('change', function () {
      var anterior = posSel.dataset.actual, nueva = posSel.value;
      sel.disabled = posSel.disabled = true;
      avisar(estado, 'Guardando…', 'text-muted', 'js-estado');

      post(url, { enfoqueRol: sel.value, posicionObjetivo: nueva })
        .then(function () { posSel.dataset.actual = nueva; avisar(estado, 'Guardado ✓', 'text-success', 'js-estado'); })
        .catch(function (e) { posSel.value = anterior; avisar(estado, e.message, 'text-danger', 'js-estado'); })
        .finally(function () { sel.disabled = posSel.disabled = false; });
    });
  });

  raiz.querySelectorAll('.js-pierna').forEach(function (chk) {
    var estado = chk.closest('.d-flex').querySelector('.js-estado-pm');
    chk.addEventListener('change', function () {
      var nuevo = chk.checked;
      chk.disabled = true;
      avisar(estado, 'Guardando…', 'text-muted', 'js-estado-pm');

      post('/jugador/' + encodeURIComponent(chk.dataset.id) + '/pierna-mala-entrenamiento', { trabajarPiernaMala: nuevo ? '1' : '0' })
        .then(function () { avisar(estado, 'Guardado ✓', 'text-success', 'js-estado-pm'); })
        .catch(function (e) { chk.checked = !nuevo; avisar(estado, e.message, 'text-danger', 'js-estado-pm'); })
        .finally(function () { chk.disabled = false; });
    });
  });
})();
