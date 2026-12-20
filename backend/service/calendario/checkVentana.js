const { ventanaTemporada, ventanaLigaCorta, inicioDia, DIA, H } = require('./core/reglas');
const { ventanaSupercopas } = require('./scheduler/supercopaScheduler');   // ajusta la ruta

const anio = Number(process.argv[2]) || new Date().getFullYear();


const lunesDe = (ms) => inicioDia(ms) - ((new Date(ms).getUTCDay() + 6) % 7) * DIA;
const iso = (ms) => new Date(ms).toISOString();

const vT = ventanaTemporada(anio), vL = ventanaLigaCorta(anio);
const lunes = lunesDe(+vL.inicio);
const candidatas = {
    'Supercopa de Europa (mié)': lunes + 2 * DIA + 21 * H,
    'Nacional verano (dom previo)': lunes - 1 * DIA + 15 * H,
    'Nacional verano (sáb previo)': lunes - 2 * DIA + 17 * H,
};
const vS = ventanaSupercopas(anio, vT);
console.log('ventanaSupercopas.inicio:', iso(+vS.inicio));
console.log('ventanaTemporada.inicio :', iso(+vT.inicio));
console.log('ventanaLigaCorta.inicio :', iso(+vL.inicio), '(lunes de esa semana:', iso(lunes) + ')');
for (const [n, t] of Object.entries(candidatas))
    console.log(`${n.padEnd(30)} ${iso(t)}  ${t >= +vS.inicio && t <= +vS.fin ? 'OK dentro de ventana' : 'FUERA de ventana'}`);