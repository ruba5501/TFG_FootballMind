(function () {
  function aviso(texto, tipo) {
    const caja = document.getElementById('avisos');
    if (!caja) return;
    caja.innerHTML = '';
    const a = document.createElement('div');
    a.className = 'alert alert-' + tipo;
    a.textContent = texto;
    caja.appendChild(a);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function post(url, cuerpo) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cuerpo || {})
      });
      const d = await r.json();
      if (!d.success) return aviso(d.mensaje || 'No se pudo completar la operación', 'danger');
      aviso(d.mensaje, 'success');
      setTimeout(() => location.reload(), 900);
    } catch (e) {
      aviso('Error de conexión', 'danger');
    }
  }

  function guardarTarifas() {
    const cuerpo = {};
    const e = document.getElementById('precio-entradas');
    const m = document.getElementById('precio-merch');

    if (e && !e.disabled) {
      const inicialE = Number(e.dataset.nivelInicial);
      if (Number(e.value) !== inicialE) cuerpo.entradas = Number(e.value);
    }
    if (m && !m.disabled) {
      const inicialM = Number(m.dataset.nivelInicial);
      if (Number(m.value) !== inicialM) cuerpo.merchandising = Number(m.value);
    }
    post('/economia/tarifas', cuerpo);
  }

  window.economiaPost = post;
  window.guardarTarifas = guardarTarifas;

  document.addEventListener('DOMContentLoaded', () => {
    document.querySelectorAll('[data-accion-post]').forEach(el => {
      el.addEventListener('click', () => {
        const url = el.dataset.url;
        let cuerpo = {};
        const campo = el.dataset.campo;
        const origenId = el.dataset.origen;
        if (campo && origenId) {
          const input = document.getElementById(origenId);
          cuerpo[campo] = input ? input.value : '';
        }
        if (el.dataset.extraSelect) {
          const selDesde = document.getElementById(el.dataset.extraSelect);
          if (selDesde) cuerpo.desde = selDesde.value;
        }
        if (el.dataset.payload) {
          try {
            cuerpo = { ...cuerpo, ...JSON.parse(el.dataset.payload) };
          } catch (_) {}
        }
        post(url, cuerpo);
      });
    });

    const btnTarifas = document.getElementById('btn-guardar-tarifas');
    if (btnTarifas) btnTarifas.addEventListener('click', guardarTarifas);

    document.querySelectorAll('[data-cambio-post]').forEach(sel => {
      sel.addEventListener('change', () => {
        let cuerpo = { [sel.dataset.campo || 'nivel']: sel.value };
        if (sel.dataset.extra) {
          try { cuerpo = { ...cuerpo, ...JSON.parse(sel.dataset.extra) }; } catch (_) {}
        }
        post(sel.dataset.url, cuerpo);
      });
    });

    document.querySelectorAll('[data-progress]').forEach(bar => {
        const val = Math.max(0, Math.min(100, Number(bar.dataset.progress) || 0));
        bar.style.width = val + '%';
    });

  });
})();
