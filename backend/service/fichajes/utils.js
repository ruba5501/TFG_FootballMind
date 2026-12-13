const idDe = x => (x && x._id ? x._id : x);
const str = x => (x ? String(idDe(x)) : '');
const clamp = (n, min, max) => Math.max(min, Math.min(max, n));
const azar = (min, max) => min + Math.random() * (max - min);
const elegir = arr => arr[Math.floor(Math.random() * arr.length)];
const sumarDias = (f, d) => { const r = new Date(f); r.setDate(r.getDate() + d); return r; };

/** Redondea a 3 cifras significativas (precios "de mercado"). */
const redondear = n => {
    if (!n || n <= 0) return 0;
    const m = 10 ** Math.max(0, Math.floor(Math.log10(n)) - 2);
    return Math.round(n / m) * m;
};

/** Interpolación lineal sobre una curva [[x, y], ...]. */
const interpolar = (curva, x) => {
    if (x <= curva[0][0]) return curva[0][1];
    for (let i = 1; i < curva.length; i++) {
        const [x1, y1] = curva[i - 1], [x2, y2] = curva[i];
        if (x <= x2) return y1 + (y2 - y1) * (x - x1) / (x2 - x1);
    }
    return curva[curva.length - 1][1];
};

module.exports = { idDe, str, clamp, azar, elegir, sumarDias, redondear, interpolar };
