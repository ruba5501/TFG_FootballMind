document.addEventListener('DOMContentLoaded', () => {
  const rawSesiones = document.getElementById('vista-entrenamientos')?.dataset.sesiones;
  const SESIONES = rawSesiones ? JSON.parse(rawSesiones) : {};

  const pintar = (sel) => {
    const claveSesion = sel.selectedOptions[0]?.dataset.sesion;
    const cansancio = SESIONES[claveSesion]?.cansancio ?? 0;
    const dia = sel.closest('.dia');
    if (dia) {
      dia.dataset.carga = cansancio >= 6 ? 'alta' : cansancio >= 3 ? 'media' : 'baja';
    }
  };

  document.querySelectorAll('.sesion').forEach((s) => {
    pintar(s);
    s.addEventListener('change', () => pintar(s));
  });

  document.querySelectorAll('[data-fijo]').forEach((e) => {
    const dia = e.closest('.dia');
    if (dia) dia.dataset.carga = 'partido';
  });
});