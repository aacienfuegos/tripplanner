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

// El volcado pone entre comillas simples los valores que llevan comillas dobles.
const VALOR = `(?:"[^"]*"|'[^']*')`;
const NODO = new RegExp(`<(/?)node((?:\\s+[\\w:-]+=${VALOR})*)\\s*(/?)>`, "g");
const ATRIBUTO = new RegExp(`([\\w:-]+)=(${VALOR})`, "g");

// Lista de nodos en orden de documento. Cada uno lleva sus descendientes.
export function leerPantalla(xml) {
  const nodos = [];
  const abiertos = [];
  for (const [, cierre, atributos, solo] of xml.matchAll(NODO)) {
    if (cierre) {
      abiertos.pop();
      continue;
    }
    const a = {};
    for (const [, clave, valor] of atributos.matchAll(ATRIBUTO)) a[clave] = decodificar(valor.slice(1, -1));
    const [x1, y1, x2, y2] = (a.bounds?.match(/-?\d+/g) ?? [0, 0, 0, 0]).map(Number);
    const nodo = {
      texto: a.text ?? "",
      desc: a["content-desc"] ?? "",
      id: a["resource-id"] ?? "",
      clase: a.class ?? "",
      paquete: a.package ?? "",
      pulsable: a.clickable === "true",
      activo: a.enabled !== "false",
      activado: a.checked === "true",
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
// Solo el texto propio. Lo pulsable lleva como etiqueta los textos que contiene:
// con uno solo, `buscar` da el botón o la tarjeta, que va antes en el volcado.
export const buscarTexto = (nodos, texto) => nodos.find((n) => visible(n) && n.texto === texto);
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

const tieneLetras = (texto) => /\p{L}/u.test(texto);
const unEspacio = (s) => s.trim().replace(/\s+/g, " ");

// Lo que se ve de la lista del equipaje, de arriba abajo: grupos (una maleta,
// con su progreso, o un título en mayúsculas) y objetos. Una marca, de metido o
// de seleccionado, es un icono: un carácter de uso privado dentro de la fila.
export function listaDeEquipaje(nodos) {
  const ancho = Math.max(0, ...nodos.map((n) => n.x2));
  const entradas = [];
  const textos = nodos.filter((n) => visible(n) && !n.boton && tieneLetras(n.texto));
  const deMaleta = new Set();

  for (const progreso of nodos.filter((n) => visible(n) && /^\d+\/\d+$/.test(n.texto))) {
    const titulo = textos.find((n) => n.x2 <= progreso.x1 + 5 && n.y1 < progreso.y2 && n.y2 > progreso.y1);
    if (!titulo) continue;
    const detalle = textos
      .filter((n) => n !== titulo && n.y1 >= titulo.y2 - 5 && n.y1 < titulo.y2 + 60 && n.x1 < ancho * 0.5)
      .sort((a, b) => a.y1 - b.y1)[0];
    deMaleta.add(titulo).add(detalle);
    entradas.push({ grupo: titulo.texto, progreso: progreso.texto, detalle: detalle && unEspacio(detalle.texto), nodo: titulo });
  }
  for (const n of textos) {
    if (!deMaleta.has(n) && n.texto === n.texto.toUpperCase()) entradas.push({ grupo: n.texto, nodo: n });
  }
  for (const fila of nodos.filter((n) => visible(n) && n.pulsable && !n.clase.endsWith("EditText") && n.x2 - n.x1 > ancho * 0.8)) {
    const [nombre, maleta] = fila.dentro.filter((n) => visible(n) && tieneLetras(n.texto));
    if (!nombre) continue;
    entradas.push({
      objeto: unEspacio(nombre.texto),
      maleta: maleta?.texto,
      marcado: fila.dentro.some((n) => visible(n) && n.texto !== "" && !conLetras(n)),
      casilla: fila.dentro.find((n) => visible(n) && n.pulsable),
      nodo: fila,
    });
  }
  return entradas.sort((a, b) => a.nodo.y1 - b.nodo.y1);
}

// Añade a lo leído lo que enseña la pantalla siguiente, que repite una parte.
// Una fila cortada por el borde se completa cuando se ve entera.
export function unirListas(leidas, nuevas) {
  const clave = (e) => e.grupo !== undefined ? `grupo ${e.grupo}` : `objeto ${e.objeto}`;
  const todas = new Map(leidas.map((e) => [clave(e), e]));
  for (const e of nuevas) {
    const antes = todas.get(clave(e));
    todas.set(clave(e), antes
      ? { ...antes, detalle: antes.detalle ?? e.detalle, maleta: antes.maleta ?? e.maleta, marcado: antes.marcado || e.marcado }
      : e);
  }
  return [...todas.values()];
}

// Una línea por entrada, para comparar y para que el error se entienda.
export const lineasDeLista = (entradas) => entradas.map((e) => e.grupo !== undefined
  ? ["#", e.grupo, e.detalle && `| ${e.detalle}`, e.progreso && `| ${e.progreso}`].filter(Boolean).join(" ")
  : [e.marcado ? "[x]" : "[ ]", e.objeto, e.maleta && `(${e.maleta})`].filter(Boolean).join(" "));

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
