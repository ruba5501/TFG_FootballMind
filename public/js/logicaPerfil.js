document.addEventListener("DOMContentLoaded", () => {
    const selNacionalidad = document.getElementById("nacionalidad");
    const inputEdad = document.getElementById("edad");
    const etiquetaNativo = document.getElementById("idiomaNativo");
    const grupoIdiomas = document.getElementById("grupoIdiomas");
    const checks = Array.from(document.querySelectorAll(".idioma-check"));
    const radios = Array.from(document.querySelectorAll(".trasfondo-radio"));
    const aviso = document.getElementById("avisoEdad");
    const MAX = parseInt(grupoIdiomas.dataset.max, 10) || 4;

    // Idioma nativo: se muestra y se bloquea en la lista de idiomas adicionales
    function actualizarNativo() {
        const opt = selNacionalidad.selectedOptions[0];
        const nativo = opt && opt.dataset.idioma ? opt.dataset.idioma : "";
        etiquetaNativo.textContent = nativo || "según tu nacionalidad";
        checks.forEach(c => {
            const esNativo = nativo !== "" && c.value === nativo;
            if (esNativo) c.checked = false;
            c.disabled = esNativo;
        });
    }

    // Máximo de idiomas adicionales
    checks.forEach(c => c.addEventListener("change", () => {
        if (checks.filter(x => x.checked).length > MAX) c.checked = false;
    }));

    // Edad mínima según trayectoria (el servidor lo vuelve a comprobar)
    function comprobarEdad() {
        const sel = radios.find(r => r.checked);
        const edad = parseInt(inputEdad.value, 10);
        const min = sel ? parseInt(sel.dataset.minEdad, 10) : 0;
        if (sel && Number.isFinite(edad) && edad < min) {
            aviso.textContent = `«${sel.dataset.nombre}» requiere al menos ${min} años. Sube tu edad o elige otra trayectoria.`;
            aviso.classList.remove("d-none");
            inputEdad.setCustomValidity(`Mínimo ${min} años para esta trayectoria`);
        } else {
            aviso.classList.add("d-none");
            inputEdad.setCustomValidity("");
        }
    }

    selNacionalidad.addEventListener("change", actualizarNativo);
    inputEdad.addEventListener("input", comprobarEdad);
    radios.forEach(r => r.addEventListener("change", comprobarEdad));

    actualizarNativo();
    comprobarEdad();
});
