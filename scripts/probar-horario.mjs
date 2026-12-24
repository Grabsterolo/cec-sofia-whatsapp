// Comprueba el horario del equipo: días hábiles, domingos y FERIADOS.
//
// Se corre a mano antes de desplegar, sobre todo después de tocar
// EQUIPO_FERIADOS_CR:
//
//     node scripts/probar-horario.mjs
//
// Existe porque este código no se puede probar de otra forma antes de salir a
// producción —el error aparece el día del feriado, y ese día ya es tarde— y
// porque la lista de feriados hay que editarla cada año a mano.
//
// Extrae las funciones del index.js REAL y las corre contra fechas concretas:
// no es una copia, así que si el código cambia, la prueba cambia con él.
import { readFileSync } from "node:fs";
const src = readFileSync("src/index.js", "utf8");

function trozo(desde, hasta) {
  const i = src.indexOf(desde);
  if (i === -1) throw new Error(`no se encontró: ${desde}`);
  const j = src.indexOf(hasta, i);
  if (j === -1) throw new Error(`no se encontró el final: ${hasta}`);
  return src.slice(i, j + hasta.length);
}

const codigo = [
  trozo("const EQUIPO_HORARIO_CR = {", "};"),
  trozo("const EQUIPO_FERIADOS_CR = new Set([", "]);"),
  trozo("function esFeriadoCR(cr) {", "\n}"),
  trozo("function equipoDisponible(ahora = new Date()) {", "\n}"),
  trozo('const DIAS_CR = [', "];"),
  trozo("function proximaApertura(ahora = new Date()) {", "\n}"),
  "const FOLLOWUP_HOUR_START_CR = 9, FOLLOWUP_HOUR_END_CR = 19;",
  trozo("function estaEnHorarioDeSeguimiento(ahora = new Date()) {", "\n}"),
  "return { equipoDisponible, proximaApertura, estaEnHorarioDeSeguimiento };",
].join("\n\n");

const { equipoDisponible, proximaApertura, estaEnHorarioDeSeguimiento } =
  new Function(codigo)();

// Una hora de Costa Rica como instante UTC.
const cr = (fecha, hora) => new Date(`${fecha}T${String(hora).padStart(2, "0")}:00:00Z`).getTime() + 6 * 3600_000;
const D = (f, h) => new Date(cr(f, h));

let fallos = 0;
function debe(desc, real, esperado) {
  const ok = JSON.stringify(real) === JSON.stringify(esperado);
  if (!ok) fallos++;
  console.log(`${ok ? "✓" : "✗ FALLA"}  ${desc}`);
  if (!ok) console.log(`       esperaba ${JSON.stringify(esperado)}, dio ${JSON.stringify(real)}`);
}

console.log("--- ¿hay equipo? ---");
debe("jue 24 dic, 10am (hábil)", equipoDisponible(D("2026-12-24", 10)), true);
debe("jue 24 dic, 7pm (cerró)", equipoDisponible(D("2026-12-24", 19)), false);
debe("VIE 25 dic, 10am (Navidad)", equipoDisponible(D("2026-12-25", 10)), false);
debe("vie 25 dic, 3pm (Navidad)", equipoDisponible(D("2026-12-25", 15)), false);
debe("sáb 26 dic, 10am (hábil)", equipoDisponible(D("2026-12-26", 10)), true);
debe("sáb 26 dic, 5pm (cerró 4pm)", equipoDisponible(D("2026-12-26", 17)), false);
debe("dom 27 dic, 10am (domingo)", equipoDisponible(D("2026-12-27", 10)), false);
debe("jue 31 dic, 10am (hábil)", equipoDisponible(D("2026-12-31", 10)), true);
debe("VIE 1 ene, 10am (año nuevo)", equipoDisponible(D("2027-01-01", 10)), false);
debe("sáb 2 ene, 10am (hábil)", equipoDisponible(D("2027-01-02", 10)), true);
debe("vie 8 ene, 10am (viernes normal)", equipoDisponible(D("2027-01-08", 10)), true);

console.log("\n--- ¿cuándo abren? (lo que se le promete a la paciente) ---");
debe("jue 24 dic 7pm → salta el 25, cae sábado",
  proximaApertura(D("2026-12-24", 19)), { cuando: "el sábado", horario: "de 8 de la mañana a 4 de la tarde" });
debe("vie 25 dic 10am → mismo, el sábado",
  proximaApertura(D("2026-12-25", 10)), { cuando: "mañana", horario: "de 8 de la mañana a 4 de la tarde" });
debe("jue 31 dic 7pm → salta el 1, cae sábado",
  proximaApertura(D("2026-12-31", 19)), { cuando: "el sábado", horario: "de 8 de la mañana a 4 de la tarde" });
debe("vie 1 ene 10am → mañana, sábado",
  proximaApertura(D("2027-01-01", 10)), { cuando: "mañana", horario: "de 8 de la mañana a 4 de la tarde" });
debe("jue 7 ene 7pm → mañana (viernes normal, sin tocar)",
  proximaApertura(D("2027-01-07", 19)), { cuando: "mañana", horario: "de 8 de la mañana a 6 de la tarde" });
debe("vie 8 ene 6am → hoy (abre en dos horas)",
  proximaApertura(D("2027-01-08", 6)), { cuando: "hoy", horario: "de 8 de la mañana a 6 de la tarde" });
debe("sáb 26 dic 5pm → mañana es domingo, cae el lunes",
  proximaApertura(D("2026-12-26", 17)), { cuando: "el lunes", horario: "de 8 de la mañana a 6 de la tarde" });

console.log("\n--- ¿sale el seguimiento proactivo? ---");
debe("jue 24 dic, 11am", estaEnHorarioDeSeguimiento(D("2026-12-24", 11)), true);
debe("VIE 25 dic, 11am", estaEnHorarioDeSeguimiento(D("2026-12-25", 11)), false);
debe("VIE 1 ene, 11am", estaEnHorarioDeSeguimiento(D("2027-01-01", 11)), false);
debe("sáb 26 dic, 11am", estaEnHorarioDeSeguimiento(D("2026-12-26", 11)), true);
debe("jue 24 dic, 11pm (fuera de ventana)", estaEnHorarioDeSeguimiento(D("2026-12-24", 23)), false);

console.log(fallos === 0 ? "\n✓ todo pasa" : `\n✗ ${fallos} fallas`);
process.exit(fallos === 0 ? 0 : 1);
