// Lo que no necesita un móvil: leer el volcado de uiautomator, buscar en él y
// decidir si un logcat tiene un fallo de la app. Se prueba en pantalla.test.mjs.

const ENTIDADES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodificar(texto) {
  return texto.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (todo, hex, dec, nombre) => {
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    if (dec) return String.fromCodePoint(Number(dec));
    return ENTIDADES[nombre] ?? todo;
  });
}

// Lista de nodos en orden de documento. Cada uno lleva sus descendientes.
export function leerPantalla(xml) {
  const nodos = [];
  const abiertos = [];
  for (const [, cierre, atributos, solo] of xml.matchAll(/<(\/?)node((?:\s+[\w:-]+="[^"]*")*)\s*(\/?)>/g)) {
    if (cierre) {
      abiertos.pop();
      continue;
    }
    const a = {};
    for (const [, clave, valor] of atributos.matchAll(/([\w:-]+)="([^"]*)"/g)) a[clave] = decodificar(valor);
    const [x1, y1, x2, y2] = (a.bounds?.match(/-?\d+/g) ?? [0, 0, 0, 0]).map(Number);
    const nodo = {
      texto: a.text ?? "",
      desc: a["content-desc"] ?? "",
      id: a["resource-id"] ?? "",
      clase: a.class ?? "",
      paquete: a.package ?? "",
      pulsable: a.clickable === "true",
      activo: a.enabled !== "false",
      x1, y1, x2, y2,
      x: Math.round((x1 + x2) / 2),
      y: Math.round((y1 + y2) / 2),
      dentro: [],
      boton: null,
    };
    // Lo que recibe la pulsación: el propio nodo o lo pulsable que lo contiene.
    nodo.boton = nodo.pulsable ? nodo : abiertos.findLast((n) => n.pulsable) ?? null;
    for (const padre of abiertos) padre.dentro.push(nodo);
    nodos.push(nodo);
    if (!solo) abiertos.push(nodo);
  }
  return nodos;
}

const visible = (n) => n.x2 > n.x1 && n.y2 > n.y1;
const normal = (s) => s.trim().replace(/\s+/g, " ").toLowerCase();

// Un texto se compara entero y sin mayúsculas (los botones de Android pueden
// salir en mayúsculas); para una parte, una expresión regular.
function coincide(nodo, patron) {
  return [nodo.texto, nodo.desc].some((valor) =>
    patron instanceof RegExp ? patron.test(valor) : valor !== "" && normal(valor) === normal(patron));
}

export const buscarTodos = (nodos, patron) => nodos.filter((n) => visible(n) && coincide(n, patron));
export const buscar = (nodos, patron) => buscarTodos(nodos, patron)[0];
export const porId = (nodos, id) => nodos.find((n) => visible(n) && n.id === id);

// El campo de texto que va debajo de su etiqueta, en la misma columna.
export function campo(nodos, etiqueta) {
  const e = buscar(nodos.filter((n) => !n.clase.endsWith("EditText")), etiqueta);
  if (!e) return undefined;
  return nodos
    .filter((n) => visible(n) && n.clase.endsWith("EditText") && n.y1 >= e.y1 && n.x1 < e.x2 && n.x2 > e.x1)
    .sort((a, b) => a.y1 - b.y1)[0];
}

const conLetras = (n) => [n, ...n.dentro].some((d) => /[\p{L}\p{N}]/u.test(d.texto + d.desc));

// El botón redondo de añadir no tiene texto ni etiqueta de accesibilidad: es lo
// único pulsable, cuadrado y sin letras de la esquina inferior derecha. El
// icono es un carácter de uso privado, no una letra.
export function botonAnadir(nodos) {
  const ancho = Math.max(0, ...nodos.map((n) => n.x2));
  const alto = Math.max(0, ...nodos.map((n) => n.y2));
  return nodos
    .filter((n) => visible(n) && n.pulsable && !conLetras(n) && n.x > ancho * 0.7 && n.y > alto * 0.55)
    .filter((n) => {
      const proporcion = (n.x2 - n.x1) / (n.y2 - n.y1);
      return proporcion > 0.8 && proporcion < 1.25;
    })
    .sort((a, b) => b.y - a.y)[0];
}

// Los iconos de la derecha de la cabecera, de izquierda a derecha. Tampoco
// tienen texto ni etiqueta.
export function iconosDeCabecera(nodos) {
  const ancho = Math.max(0, ...nodos.map((n) => n.x2));
  const alto = Math.max(0, ...nodos.map((n) => n.y2));
  return nodos
    .filter((n) => visible(n) && n.pulsable && !conLetras(n) && n.x > ancho * 0.5 && n.y < alto * 0.15)
    .sort((a, b) => a.x - b.x);
}

// Dónde pulsar un nodo. La barra de navegación del sistema va por encima de la
// app y se queda con lo que caiga en ella: si tapa el centro, se pulsa la parte
// del botón que queda a la vista. undefined si no queda nada.
export function puntoDePulsacion(nodo, inicioBarra) {
  if (nodo.y < inicioBarra) return { x: nodo.x, y: nodo.y };
  const arriba = (nodo.boton ?? nodo).y1;
  if (arriba >= inicioBarra) return undefined;
  return { x: nodo.x, y: Math.floor((arriba + inicioBarra) / 2) };
}

// Si la barra tapa el nodo, o el botón que lo contiene, aunque sea en parte.
export const tapado = (nodo, inicioBarra) => Math.max(nodo.y2, nodo.boton?.y2 ?? 0) > inicioBarra;

// Una pestaña se llama como el título o como una tarjeta de la pantalla: es la
// coincidencia de más abajo, y tiene que estar en la barra.
export function pestana(nodos, patron) {
  const alto = Math.max(0, ...nodos.map((n) => n.y2));
  return buscarTodos(nodos, patron)
    .filter((n) => n.y > alto * 0.85)
    .sort((a, b) => b.y - a.y)[0];
}

// Fallos de la app en un logcat con formato threadtime. Los de otros procesos
// del emulador no cuentan.
export function fallosDeLaApp(log, paquete) {
  const fallos = [];
  const lineas = log.split(/\r?\n/);
  lineas.forEach((linea, i) => {
    const [, nivel, etiqueta, mensaje] = linea.match(/^\S+\s+\S+\s+\d+\s+\d+\s+([VDIWEF])\s+(.*?)\s*: (.*)$/) ?? [];
    if (!nivel) return;
    if (etiqueta === "AndroidRuntime" && mensaje.startsWith("FATAL EXCEPTION")) {
      const siguientes = lineas.slice(i + 1, i + 12).join("\n");
      if (siguientes.includes(`Process: ${paquete},`)) fallos.push([linea, ...lineas.slice(i + 1, i + 12)].join("\n"));
    } else if (etiqueta === "ReactNativeJS" && (nivel === "E" || nivel === "F")) {
      fallos.push(linea);
    } else if (etiqueta === "DEBUG" && nivel === "F" && (mensaje.includes(`>>> ${paquete} <<<`) || mensaje.trim() === `Cmdline: ${paquete}`)) {
      fallos.push(linea);
    } else if (etiqueta === "ActivityManager" && mensaje.startsWith(`ANR in ${paquete}`)) {
      fallos.push(linea);
    }
  });
  return fallos;
}
