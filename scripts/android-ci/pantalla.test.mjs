import assert from "node:assert/strict";
import { test } from "node:test";
import { botonAnadir, buscar, buscarTexto, campo, fallosDeLaApp, iconosDeCabecera, leerPantalla, lineasDeLista, listaDeEquipaje, pestana, porId, puntoDePulsacion, tapado, unirListas } from "./pantalla.mjs";

const nodo = (a, dentro = "") => {
  const todo = { text: "", "resource-id": "", class: "android.view.View", "content-desc": "", clickable: "false", enabled: "true", ...a };
  const atributos = Object.entries(todo).map(([k, v]) => `${k}="${v}"`).join(" ");
  return dentro ? `<node ${atributos}>${dentro}</node>` : `<node ${atributos} />`;
};
const pantalla = (...nodos) =>
  leerPantalla(`<?xml version='1.0'?><hierarchy rotation="0">${nodo({ bounds: "[0,0][1080,2400]" }, nodos.join(""))}</hierarchy>`);

test("lee entidades, posición y descendientes", () => {
  const p = pantalla(nodo({ bounds: "[10,20][30,60]", clickable: "true" }, nodo({ text: "Más &amp; m&#225;s", bounds: "[10,20][30,60]" })));
  assert.equal(p.length, 3);
  assert.deepEqual([p[1].x, p[1].y, p[1].pulsable], [20, 40, true]);
  assert.equal(p[1].dentro[0].texto, "Más & más");
  assert.equal(p[0].dentro.length, 2);
});

test("lee un valor entre comillas simples, que lleva comillas dobles", () => {
  const p = leerPantalla(`<hierarchy><node text='{&#10; "a": [1]}' class="android.widget.EditText" bounds="[1,2][30,40]" hint='"a"' /></hierarchy>`);
  assert.equal(p.length, 1);
  assert.deepEqual([p[0].texto, p[0].clase, p[0].x2], ['{\n "a": [1]}', "android.widget.EditText", 30]);
});

test("busca el texto entero sin mayúsculas y no una parte", () => {
  const p = pantalla(
    nodo({ text: "Importar copia", bounds: "[0,0][10,10]" }),
    nodo({ text: "IMPORTAR", bounds: "[0,20][10,30]" }),
    nodo({ text: "LIS  →  MAD", bounds: "[0,40][10,50]" }),
    nodo({ text: "Oculto", bounds: "[0,0][0,0]" }),
    nodo({ "resource-id": "android:id/button1", bounds: "[0,60][10,70]" }));
  assert.equal(buscar(p, "Importar").texto, "IMPORTAR");
  assert.ok(buscar(p, /LIS\s+→\s+MAD/));
  assert.equal(buscar(p, "Oculto"), undefined);
  assert.equal(porId(p, "android:id/button1").y, 65);
});

test("el texto de una tarjeta que se llama como él es el de dentro", () => {
  const p = pantalla(nodo({ "content-desc": "Viaje", clickable: "true", bounds: "[42,445][1038,732]" },
    nodo({ text: "Viaje", bounds: "[95,498][985,566]" })));
  assert.equal(buscar(p, "Viaje").x1, 42);
  const titulo = buscarTexto(p, "Viaje");
  assert.deepEqual([titulo.x1, titulo.boton.x1], [95, 42]);
});

test("el campo es el de su columna, debajo de la etiqueta", () => {
  const editar = "android.widget.EditText";
  const p = pantalla(
    nodo({ text: "Origen *", bounds: "[50,100][200,140]" }),
    nodo({ text: "MAD", class: editar, bounds: "[50,150][500,250]" }),
    nodo({ text: "Destino *", bounds: "[550,100][700,140]" }),
    nodo({ text: "NRT", class: editar, bounds: "[550,150][1000,250]" }),
    nodo({ text: "Ref. reserva", bounds: "[50,300][200,340]" }),
    nodo({ text: "ABC123", class: editar, bounds: "[50,350][500,450]" }));
  assert.equal(campo(p, "Destino *").texto, "NRT");
  assert.equal(campo(p, "Ref. reserva").texto, "ABC123");
  assert.equal(campo(p, "Otra"), undefined);
});

test("el botón de añadir no se confunde con una pestaña ni con la cabecera", () => {
  const icono = (b) => nodo({ text: "\uf103", bounds: b });
  const p = pantalla(
    nodo({ clickable: "true", bounds: "[980,100][1060,180]" }, icono("[980,100][1060,180]")),
    nodo({ clickable: "true", bounds: "[900,2050][1047,2197]" }, icono("[930,2080][1000,2150]")),
    nodo({ clickable: "true", bounds: "[864,2230][1080,2400]" }, icono("[940,2240][1000,2300]") + nodo({ text: "Más", bounds: "[940,2310][1000,2350]" })));
  assert.deepEqual([botonAnadir(p).x1, botonAnadir(p).y1], [900, 2050]);
});

test("no se pulsa debajo de la barra de navegación", () => {
  const p = pantalla(nodo({ clickable: "true", bounds: "[40,2204][1040,2374]" }, nodo({ text: "Buceo", bounds: "[193,2265][297,2320]" })));
  assert.deepEqual(puntoDePulsacion(buscar(p, "Buceo"), 2274), { x: 245, y: 2239 });
  assert.deepEqual(puntoDePulsacion(buscar(p, "Buceo"), 2400), { x: 245, y: 2293 });
  assert.equal(puntoDePulsacion(buscar(p, "Buceo"), 2200), undefined);
});

test("tapado aunque solo lo esté una parte del botón", () => {
  const p = pantalla(nodo({ clickable: "true", bounds: "[40,2104][1040,2274]" }, nodo({ text: "Buceo", bounds: "[193,2165][297,2220]" })));
  assert.equal(tapado(buscar(p, "Buceo"), 2274), false);
  assert.equal(tapado(buscar(p, "Buceo"), 2273), true);
});

test("la pestaña es la de la barra, no el título", () => {
  const p = pantalla(nodo({ text: "Vuelos", bounds: "[0,500][200,560]" }), nodo({ text: "Vuelos", bounds: "[216,2310][432,2350]" }));
  assert.equal(pestana(p, "Vuelos").y1, 2310);
  assert.equal(pestana(pantalla(nodo({ text: "Vuelos", bounds: "[0,500][200,560]" })), "Vuelos"), undefined);
});

test("logcat: solo cuentan los fallos de la app", () => {
  const linea = (nivel, etiqueta, mensaje) => `12-31 17:00:00.000  1234  1250 ${nivel} ${etiqueta}: ${mensaje}`;
  const app = "com.aacienfuegos.sub";
  const cierre = (proceso) => [linea("E", "AndroidRuntime", "FATAL EXCEPTION: main"), linea("E", "AndroidRuntime", `Process: ${proceso}, PID: 1234`)].join("\n");
  assert.equal(fallosDeLaApp(cierre(app), app).length, 1);
  assert.equal(fallosDeLaApp(cierre("com.android.systemui"), app).length, 0);
  assert.equal(fallosDeLaApp(linea("E", "ReactNativeJS", "TypeError: undefined is not a function"), app).length, 1);
  assert.equal(fallosDeLaApp(linea("W", "ReactNativeJS", "aviso"), app).length, 0);
  assert.equal(fallosDeLaApp(linea("F", "DEBUG   ", `pid: 1, tid: 2, name: x  >>> ${app} <<<`), app).length, 1);
  assert.equal(fallosDeLaApp(linea("E", "ActivityManager", `ANR in ${app} (${app}/.MainActivity)`), app).length, 1);
});

test("ordena los iconos de la cabecera y deja fuera los botones con texto", () => {
  const icono = (bounds) => nodo({ bounds, clickable: "true" }, nodo({ text: "\uf123", bounds }));
  const p = pantalla(
    icono("[20,100][80,160]"),
    icono("[980,100][1040,160]"),
    icono("[780,100][840,160]"),
    icono("[880,100][940,160]"),
    nodo({ text: "Ajustes", bounds: "[700,100][760,160]", clickable: "true" }),
    icono("[900,2000][1040,2140]"));
  assert.deepEqual(iconosDeCabecera(p).map((n) => n.x), [810, 910, 1010]);
});

// Filas como las de packing.tsx: la casilla solo lleva el icono si está metido.
const fila = (y, nombre, { metido, maleta } = {}) => nodo({ clickable: "true", bounds: `[42,${y}][1038,${y + 130}]` },
  nodo({ clickable: "true", bounds: `[90,${y + 40}][142,${y + 92}]` }, metido ? nodo({ text: "\uf121", bounds: `[100,${y + 50}][130,${y + 80}]` }) : "") +
  nodo({ text: nombre, bounds: `[170,${y + 20}][900,${y + 70}]` }) +
  (maleta ? nodo({ text: maleta, bounds: `[170,${y + 75}][900,${y + 110}]` }) : ""));
const maletaVista = (y, nombre, detalle, progreso) =>
  nodo({ text: "\uf122", bounds: `[50,${y}][90,${y + 42}]` }) +
  nodo({ text: nombre, bounds: `[110,${y}][900,${y + 60}]` }) +
  nodo({ text: progreso, bounds: `[960,${y + 5}][1030,${y + 50}]` }) +
  nodo({ text: detalle, bounds: `[50,${y + 65}][500,${y + 105}]` }) +
  nodo({ "content-desc": "Eliminar", clickable: "true", bounds: `[980,${y + 65}][1030,${y + 110}]` });

test("lee la lista del equipaje por maletas", () => {
  const p = pantalla(
    nodo({ text: "Viaje", bounds: "[100,130][400,180]" }),
    nodo({ text: "Maleta preparada", bounds: "[80,260][500,300]" }),
    nodo({ text: "1/3  ·  33%", bounds: "[800,260][1000,300]" }),
    nodo({ text: "Buscar", class: "android.widget.EditText", clickable: "true", bounds: "[60,400][1030,500]" }),
    maletaVista(600, "AZUL", "Facturada  ·  10,0 kg", "1/2"),
    fila(720, "Camisa ×2", { metido: true }),
    fila(860, "Jersey"),
    nodo({ text: "SIN MALETA", bounds: "[50,1050][400,1090]" }),
    fila(1100, "Libro"));
  assert.deepEqual(lineasDeLista(listaDeEquipaje(p)),
    ["# AZUL | Facturada · 10,0 kg | 1/2", "[x] Camisa ×2", "[ ] Jersey", "# SIN MALETA", "[ ] Libro"]);
});

test("une dos pantallas de la lista y completa la fila cortada", () => {
  const primera = listaDeEquipaje(pantalla(nodo({ text: "ROPA", bounds: "[50,600][400,640]" }), fila(700, "Camisa", { maleta: "Azul" }), fila(840, "Jersey")));
  const segunda = listaDeEquipaje(pantalla(fila(300, "Jersey", { metido: true, maleta: "Roja" }), fila(440, "Toalla")));
  assert.deepEqual(lineasDeLista(unirListas(primera, segunda)),
    ["# ROPA", "[ ] Camisa (Azul)", "[x] Jersey (Roja)", "[ ] Toalla"]);
});
