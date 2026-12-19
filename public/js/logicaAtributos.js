document.addEventListener("DOMContentLoaded", () => {
    const panel = document.getElementById("panelPuntos");
    const restanteLabel = document.getElementById("puntosRestantes");
    const btnFinalizar = document.getElementById("btnFinalizar");
    if (!panel || !restanteLabel) return;

    // El presupuesto lo fija el trasfondo elegido en el paso 1 (llega desde el servidor en data-*)
    const TOTAL_DISPONIBLE = parseInt(panel.dataset.total, 10) || 0;
    const MIN = parseInt(panel.dataset.min, 10) || 0;
    const MAX = parseInt(panel.dataset.max, 10) || 100;

    const filas = Array.from(document.querySelectorAll("[data-atributo]")).map(fila => ({
        slider: fila.querySelector(".atributo-slider"),
        input: fila.querySelector(".atributo-input"),
        etiqueta: fila.querySelector(".value-indicator")
    }));

    const acotar = v => Math.min(MAX, Math.max(MIN, v));
    // Valor efectivo de un input aunque esté vacío o a medio escribir
    const valorDe = input => {
        const n = parseInt(input.value, 10);
        return Number.isFinite(n) ? acotar(n) : MIN;
    };

    function actualizarPuntos() {
        const suma = filas.reduce((s, f) => s + valorDe(f.input), 0);
        const saldo = TOTAL_DISPONIBLE - suma;
        restanteLabel.textContent = saldo;

        restanteLabel.classList.remove("bg-dark", "bg-danger", "bg-success");
        restanteLabel.classList.add(saldo < 0 ? "bg-danger" : saldo === 0 ? "bg-success" : "bg-dark");
        btnFinalizar.disabled = saldo < 0;
    }

    filas.forEach(({ slider, input, etiqueta }) => {
        slider.addEventListener("input", () => {
            input.value = slider.value;
            etiqueta.textContent = slider.value;
            actualizarPuntos();
        });

        // Mientras se escribe no reescribimos el campo (permite borrar y teclear); al salir se acota
        input.addEventListener("input", () => {
            const v = valorDe(input);
            slider.value = v;
            etiqueta.textContent = v;
            actualizarPuntos();
        });

        input.addEventListener("change", () => {
            const v = valorDe(input);
            input.value = v;
            slider.value = v;
            etiqueta.textContent = v;
            actualizarPuntos();
        });
    });

    actualizarPuntos();
});
