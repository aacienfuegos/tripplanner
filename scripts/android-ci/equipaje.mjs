// Las maletas del equipaje (CIE-1299), con la APK de la cabeza. Entre
// paréntesis, los criterios de sus requisitos.
//
// Cada paso parte de sus propios viajes, escritos en la base con la app parada:
// si uno falla, los demás se prueban igual. En Sub, sin Pro, solo se puede
// editar el viaje más reciente, así que el que se prueba va siempre el último.
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_PACKING_ITEMS } from "../../packages/shared/packing.ts";
import { esperar } from "./movil.mjs";
import { buscar, buscarTodos, lineasDeLista, listaDeEquipaje, porId, unirListas } from "./pantalla.mjs";

const TIPOS = { CABIN: "Cabina", CHECKED: "Facturada", BACKPACK: "Mochila", OTHER: "Otro" };
const ACCIONES = ["Nueva maleta", "Lista predeterminada", "Copiar de otro viaje", "Seleccionar", "Desmarcar todo"];
const PREFIJO = "Equipaje ";

// ─── Lo que tiene que haber ───────────────────────────────────────────────────
// Un estado es { maletas, objetos }. La pantalla y la base se comparan con él.

const maleta = (nombre, tipo = "OTHER", gramos = null) => ({ nombre, tipo, gramos });
const objeto = (nombre, categoria, suMaleta = null, { metido = false, cantidad = 1 } = {}) =>
  ({ nombre, categoria, maleta: suMaleta, metido, cantidad });
const METIDO = { metido: true };

const cambiar = (estado, nombres, cambios) => {
  for (const n of nombres) if (!estado.objetos.some((o) => o.nombre === n)) throw new Error(`No hay ningún "${n}" en el estado`);
  return { ...estado, objetos: estado.objetos.map((o) => nombres.includes(o.nombre) ? { ...o, ...cambios } : o) };
};
const quitar = (estado, nombres) => ({ ...estado, objetos: estado.objetos.filter((o) => !nombres.includes(o.nombre)) });
const anadirA = (estado, { maletas = [], objetos = [] }) =>
  ({ maletas: [...estado.maletas, ...maletas], objetos: [...estado.objetos, ...objetos] });

// El orden de la app: por categoría y nombre, como los compara SQLite.
const comparar = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const ordenar = (objetos) => [...objetos].sort((a, b) => comparar(a.categoria, b.categoria) || comparar(a.nombre, b.nombre));
const progreso = (objetos) => `${objetos.filter((o) => o.metido).length}/${objetos.length}`;

// `ve` dice qué objetos deja la búsqueda o el filtro. El progreso los cuenta todos.
function lineasEsperadas({ maletas, objetos }, vista, { ve = () => true, conBusqueda = false, peso = pesoEnKg } = {}) {
  const linea = (o, conMaleta) =>
    `${o.metido ? "[x]" : "[ ]"} ${o.nombre}${o.cantidad > 1 ? ` ×${o.cantidad}` : ""}${conMaleta && o.maleta ? ` (${o.maleta})` : ""}`;
  const vistos = ordenar(objetos).filter(ve);
  if (vista === "Por categoría") {
    return [...new Set(vistos.map((o) => o.categoria))]
      .flatMap((c) => [`# ${c.toUpperCase()}`, ...vistos.filter((o) => o.categoria === c).map((o) => linea(o, true))]);
  }
  const grupos = maletas.flatMap((m) => {
    const dentro = vistos.filter((o) => o.maleta === m.nombre);
    if (conBusqueda && dentro.length === 0) return [];
    const detalle = [TIPOS[m.tipo], m.gramos !== null && peso(m.gramos)].filter(Boolean).join(" · ");
    return [`# ${m.nombre} | ${detalle} | ${progreso(objetos.filter((o) => o.maleta === m.nombre))}`, ...dentro.map((o) => linea(o))];
  });
  const sueltos = vistos.filter((o) => o.maleta === null);
  return [...grupos, ...(sueltos.length ? ["# SIN MALETA", ...sueltos.map((o) => linea(o))] : [])];
}

const conDecimal = (n) => n.toFixed(1).replace(".", ",");
const pesoEnKg = (gramos) => `${conDecimal(gramos / 1000)} kg`;

const comoTexto = ({ maletas, objetos }) => JSON.stringify({
  maletas: maletas.map((m) => [m.nombre, m.tipo, m.gramos]),
  objetos: ordenar(objetos).map((o) => [o.nombre, o.categoria, o.maleta, o.metido, o.cantidad]),
});

function exigir(condicion, mensaje) {
  if (!condicion) throw new Error(mensaje);
}

// ─── Pasos ────────────────────────────────────────────────────────────────────

export async function probarEquipaje({ movil, pasoIndependiente, irAViajes, irAPestana, anadir, aceptar, abrirImportarConIA, esquema }) {
  // ─── Base ───

  function conLaBase(hacer) {
    const copia = movil.traerBase();
    const base = new DatabaseSync(copia);
    try {
      return hacer(base, copia);
    } finally {
      base.close();
    }
  }

  // Sustituye los viajes de esta prueba por otros y devuelve sus ids.
  function sembrar(...viajes) {
    movil.parar();
    let copia;
    const ids = conLaBase((base, ruta) => {
      copia = ruta;
      base.exec("PRAGMA foreign_keys = ON");
      base.prepare("DELETE FROM trips WHERE name LIKE ?").run(`${PREFIJO}%`);
      return viajes.map(({ nombre, maletas, objetos }) => {
        const viaje = Number(base.prepare("INSERT INTO trips (name) VALUES (?)").run(PREFIJO + nombre).lastInsertRowid);
        const idDeMaleta = new Map(maletas.map((m) => [m.nombre, base
          .prepare("INSERT INTO suitcases (trip_id, name, type, weight_grams) VALUES (?, ?, ?, ?)")
          .run(viaje, m.nombre, m.tipo, m.gramos).lastInsertRowid]));
        for (const o of objetos) {
          base.prepare("INSERT INTO packing_items (trip_id, suitcase_id, name, category, quantity, packed) VALUES (?, ?, ?, ?, ?, ?)")
            .run(viaje, o.maleta === null ? null : idDeMaleta.get(o.maleta), o.nombre, o.categoria, o.cantidad, o.metido ? 1 : 0);
        }
        return viaje;
      });
    });
    // Al cerrarla, SQLite ya ha pasado el WAL al fichero.
    movil.llevarBase(copia);
    return ids;
  }

  const enLaBase = (viaje) => conLaBase((base) => ({
    maletas: base.prepare("SELECT name, type, weight_grams FROM suitcases WHERE trip_id = ? ORDER BY id").all(viaje)
      .map((m) => maleta(m.name, m.type, m.weight_grams)),
    objetos: base.prepare(`SELECT i.name, i.category, i.packed, i.quantity, s.name AS suitcase
      FROM packing_items i LEFT JOIN suitcases s ON s.id = i.suitcase_id WHERE i.trip_id = ?`).all(viaje)
      .map((o) => objeto(o.name, o.category, o.suitcase, { metido: o.packed === 1, cantidad: o.quantity })),
  }));

  function comprobarBase(viaje, estado) {
    const [hay, esperado] = [comoTexto(enLaBase(viaje)), comoTexto(estado)];
    exigir(hay === esperado, `La base no tiene lo esperado.\nEsperado: ${esperado}\nHay: ${hay}`);
  }

  // ─── Lista ───

  const campoDeBusqueda = (p) => p.find((n) => n.clase.endsWith("EditText"));
  const pantallaLeida = () => movil.hasta("la pantalla", (p) => p.length > 0 && p);
  const alto = (p) => Math.max(...p.map((n) => n.y2));
  const firma = (p) => p.map((n) => `${n.texto}@${n.y1}`).join("|");

  async function abrirEquipaje(viaje) {
    await movil.abrir(`${esquema}://trips/${viaje}/packing`);
    await movil.hasta("la sección de equipaje", campoDeBusqueda, 90);
  }

  async function subir() {
    let p = await pantallaLeida();
    for (let i = 0; i < 12 && !buscar(p, "Maleta preparada"); i += 1) {
      const antes = firma(p);
      await movil.deslizar(p, 0.5, 0.85);
      p = await pantallaLeida();
      if (firma(p) === antes) break;
    }
    return p;
  }

  async function leerLista() {
    let p = await subir();
    const total = p.find((n) => /^\d+\/\d+\s+·\s+\d+%$/.test(n.texto))?.texto.split(/\s/)[0];
    let lista = listaDeEquipaje(p);
    for (let i = 0; i < 12; i += 1) {
      // Si lo último acaba lejos del borde, no hay nada más abajo.
      const final = Math.max(0, ...listaDeEquipaje(p).map((e) => e.nodo.y2));
      if (final > 0 && final < alto(p) * 0.78) break;
      const antes = firma(p);
      await movil.deslizar(p, 0.75, 0.45);
      p = await pantallaLeida();
      if (firma(p) === antes) break;
      lista = unirListas(lista, listaDeEquipaje(p));
    }
    return { total, lineas: lineasDeLista(lista) };
  }

  // La pantalla y la base. Se mira varias veces: lo pulsado puede tardar en verse.
  async function verEquipaje(viaje, estado, vista, opciones) {
    const esperado = [`Total ${estado.objetos.length ? progreso(estado.objetos) : "ninguno"}`, ...lineasEsperadas(estado, vista, opciones)].join("\n");
    let hay;
    for (let i = 0; i < 4; i += 1) {
      const { total, lineas } = await leerLista();
      hay = [`Total ${total ?? "ninguno"}`, ...lineas].join("\n");
      if (hay === esperado) break;
      movil.comprobarSalud();
      await esperar(700);
    }
    if (hay !== esperado) {
      console.error(`Esperado (${vista}):\n${esperado}\n\nEn la pantalla:\n${hay}`);
      const [e, h] = [esperado.split("\n"), hay.split("\n")];
      const i = Array.from({ length: Math.max(e.length, h.length) }).findIndex((_, j) => e[j] !== h[j]);
      throw new Error(`La lista ${vista.toLowerCase()} no es la esperada: "${h[i] ?? "nada"}" en lugar de "${e[i] ?? "nada"}"`);
    }
    comprobarBase(viaje, estado);
  }

  // Lleva una entrada a una zona en la que no la tapan ni el botón de añadir ni
  // la barra de selección, y la devuelve.
  async function traer(descripcion, condicion) {
    const aMano = (p) => listaDeEquipaje(p).find((e) => condicion(e) && e.nodo.y > alto(p) * 0.13 && e.nodo.y < alto(p) * 0.765);
    let p = await pantallaLeida();
    if (!aMano(p)) p = await subir();
    for (let i = 0; i < 12 && !aMano(p); i += 1) {
      await movil.deslizar(p, 0.7, 0.5);
      p = await pantallaLeida();
    }
    const entrada = aMano(p);
    exigir(entrada, `No se llega a ${descripcion} en la lista`);
    return { p, entrada };
  }

  const traerObjeto = (nombre) => traer(`"${nombre}"`, (e) => e.objeto?.split(" ×")[0] === nombre);

  async function pulsarObjeto(nombre) {
    movil.pulsarNodo((await traerObjeto(nombre)).entrada.nodo);
  }

  async function tachar(nombre) {
    const { entrada } = await traerObjeto(nombre);
    exigir(entrada.casilla, `"${nombre}" no tiene casilla`);
    movil.pulsarNodo(entrada.casilla);
  }

  // Los iconos de la cabecera de una maleta, por su etiqueta de accesibilidad.
  async function pulsarEnMaleta(nombre, etiqueta) {
    const { p, entrada } = await traer(`la maleta "${nombre}"`, (e) => e.grupo === nombre);
    const icono = buscarTodos(p, etiqueta)
      .filter((n) => n.texto === "" && n.pulsable && n.y1 >= entrada.nodo.y1)
      .sort((a, b) => a.y1 - b.y1)[0];
    exigir(icono, `La maleta "${nombre}" no tiene el botón "${etiqueta}"`);
    movil.pulsarNodo(icono);
  }

  async function elegirVista(nombre) {
    await subir();
    await movil.pulsar(nombre);
  }

  // La fila de acciones se desliza en horizontal: se busca a un lado y al otro.
  async function accion(nombre) {
    await subir();
    for (let i = 0; i < 9; i += 1) {
      const p = await pantallaLeida();
      const ancho = Math.max(...p.map((n) => n.x2));
      const visibles = p.filter((n) => n.boton && n.x2 > n.x1 && ACCIONES.includes(n.texto));
      const boton = visibles.find((n) => n.texto === nombre && n.x > 60 && n.x < ancho - 60);
      if (boton) return movil.pulsarNodo(boton);
      if (visibles.length) {
        const [desde, hasta] = i % 6 < 3 ? [0.8, 0.3] : [0.3, 0.8];
        movil.shell(`input swipe ${Math.round(ancho * desde)} ${visibles[0].y} ${Math.round(ancho * hasta)} ${visibles[0].y} 500`);
      }
      await esperar(700);
    }
    throw new Error(`No aparece la acción "${nombre}"`);
  }

  async function buscarObjeto(texto) {
    await subir();
    await movil.escribirEn("el campo de búsqueda", campoDeBusqueda, texto, { borrar: true });
  }

  async function borrarBusqueda() {
    await subir();
    await movil.pulsarSi("el botón de borrar la búsqueda", (p) => {
      const campo = campoDeBusqueda(p);
      return campo && p.find((n) => n.pulsable && n !== campo && n.x1 >= campo.x2 - 5 && n.y > campo.y1 && n.y < campo.y2);
    });
    await movil.hasta("la búsqueda vacía", (p) => campoDeBusqueda(p)?.texto === "Buscar");
  }

  const interruptor = (p) => p.find((n) => n.clase.endsWith("Switch"));
  async function soloLoQueFalta(activado) {
    await subir();
    await movil.pulsarSi('el interruptor de "Solo lo que falta por meter"', interruptor);
    await movil.hasta("el interruptor cambiado", (p) => interruptor(p)?.activado === activado);
  }

  async function seleccionar(...nombres) {
    await accion("Seleccionar");
    await movil.ver("0 seleccionados");
    for (const nombre of nombres) await pulsarObjeto(nombre);
    if (nombres.length) await movil.ver(`${nombres.length} seleccionado${nombres.length === 1 ? "" : "s"}`);
  }

  // Comprueba lo que dice un aviso y pulsa uno de sus botones.
  async function responder(textos, boton) {
    for (const texto of textos) await movil.ver(texto);
    await movil.pulsar(boton);
    await movil.hasta("el aviso cerrado", (p) => p.length > 0 && !porId(p, "android:id/button1"));
  }

  async function elegirMaleta(nombre) {
    await movil.ver("¿A qué maleta?");
    await movil.pulsar(nombre);
  }

  async function guardarMaleta(nombre, tipo, peso, opciones) {
    await movil.escribir("Nombre de la maleta *", nombre, opciones);
    await movil.pulsar(tipo);
    if (peso) await movil.escribir("Peso (kg)", peso, opciones);
    await movil.pulsar("Guardar");
  }

  async function importar(json, ...revisar) {
    await abrirImportarConIA();
    await movil.pulsar("Ya tengo el JSON →");
    await movil.ver("2 · Pegar resultado");
    await movil.escribirEn("el campo del JSON", campoDeBusqueda, JSON.stringify(json));
    await movil.pulsar("Validar y continuar");
    await movil.ver("3 · Revisar e importar");
    for (const texto of revisar) await movil.ver(texto);
    await movil.pulsar(/^Importar \d+ ítems?$/);
    await movil.ver("¡Importado!");
    await movil.pulsar("Listo");
    await movil.hasta("la sección de equipaje", (p) => buscar(p, "Por maleta"));
  }

  const PASOS = {
    // La primera vez sale "Por categoría" (CA10).
    "crear maletas (CA1, CA2)": async () => {
      let estado = { maletas: [], objetos: [objeto("Linterna", "Otros")] };
      const [viaje] = sembrar({ nombre: "crear", ...estado });
      await abrirEquipaje(viaje);
      await verEquipaje(viaje, estado, "Por categoría");

      await accion("Nueva maleta");
      await movil.ver("Nombre de la maleta *");
      await movil.pulsar("Guardar");
      await movil.ver("El nombre es obligatorio");
      movil.capturar("equipaje-sin-nombre");
      await movil.escribir("Nombre de la maleta *", "Grande");
      for (const peso of ["abc", "-5"]) {
        await movil.escribir("Peso (kg)", peso, { borrar: true });
        await movil.pulsar("Guardar");
        await movil.ver("El peso tiene que ser un número positivo");
      }
      movil.capturar("equipaje-peso-no-valido");
      comprobarBase(viaje, estado);
      await guardarMaleta("Grande", "Facturada", "10", { borrar: true });

      await accion("Nueva maleta");
      await guardarMaleta("Azul", "Mochila");
      estado = anadirA(estado, { maletas: [maleta("Grande", "CHECKED", 10000), maleta("Azul", "BACKPACK")] });
      await elegirVista("Por maleta");
      await verEquipaje(viaje, estado, "Por maleta");
      await abrirEquipaje(viaje);
      await elegirVista("Por maleta");
      await verEquipaje(viaje, estado, "Por maleta");
    },

    "editar maletas y objetos (CA3 a CA6)": async () => {
      const ajeno = { maletas: [maleta("Ajena")], objetos: [objeto("Paraguas", "Otros", "Ajena")] };
      let estado = {
        maletas: [maleta("Grande", "CHECKED", 10000), maleta("Azul", "BACKPACK")],
        objetos: [objeto("Camisa", "Ropa", "Grande", METIDO)],
      };
      const [otro, viaje] = sembrar({ nombre: "ajeno", ...ajeno }, { nombre: "editar", ...estado });
      const sinLaAjena = async (donde) => {
        const p = await movil.hasta(donde, (q) => buscar(q, "Sin maleta") && buscar(q, "Azul") && q);
        exigir(!buscar(p, "Ajena"), `La maleta de otro viaje sale en ${donde}`);
      };
      await abrirEquipaje(viaje);
      await elegirVista("Por maleta");
      await verEquipaje(viaje, estado, "Por maleta");

      await pulsarEnMaleta("Grande", "Editar maleta");
      await guardarMaleta("Enorme", "Cabina", "12", { borrar: true });
      estado = cambiar({ ...estado, maletas: [maleta("Enorme", "CABIN", 12000), estado.maletas[1]] }, ["Camisa"], { maleta: "Enorme" });
      await verEquipaje(viaje, estado, "Por maleta");
      movil.capturar("equipaje-maleta-editada");

      await anadir();
      await movil.escribir("Nombre *", "Toalla");
      await sinLaAjena("el formulario de objeto");
      await movil.pulsar("Ropa");
      await movil.pulsar("Azul");
      movil.capturar("equipaje-objeto-nuevo");
      await movil.pulsar("Añadir a la maleta");
      await movil.hasta("la lista", (p) => buscar(p, "Por maleta"));
      await anadir();
      await movil.escribir("Nombre *", "Libro");
      await movil.pulsar("Añadir a la maleta");
      estado = anadirA(estado, { objetos: [objeto("Toalla", "Ropa", "Azul"), objeto("Libro", "Otros")] });
      await verEquipaje(viaje, estado, "Por maleta");

      await pulsarObjeto("Camisa");
      await movil.ver("Editar ítem");
      await movil.pulsar("Azul");
      await movil.pulsar("Guardar cambios");
      estado = cambiar(estado, ["Camisa"], { maleta: "Azul", metido: false });
      await verEquipaje(viaje, estado, "Por maleta");

      await seleccionar("Libro");
      await movil.pulsar("Mover a una maleta");
      await movil.ver("¿A qué maleta?");
      await sinLaAjena("el selector de maleta");
      movil.atras();
      await movil.pulsar("Salir");
      await verEquipaje(viaje, estado, "Por maleta");
      comprobarBase(otro, ajeno);
    },

    "vistas y tachar (CA7 a CA10)": async () => {
      let estado = {
        maletas: [maleta("Grande", "CHECKED", 10000), maleta("Azul", "BACKPACK"), maleta("Vacia")],
        objetos: [
          objeto("Camisa", "Ropa", "Grande", { metido: true, cantidad: 2 }), objeto("Jersey", "Ropa", "Grande"),
          objeto("Pantalon", "Ropa", "Grande"), objeto("Cargador", "Electrónica", "Azul"), objeto("Libro", "Otros"),
        ],
      };
      const [viaje] = sembrar({ nombre: "vistas", ...estado });
      await abrirEquipaje(viaje);
      await elegirVista("Por categoría");
      await verEquipaje(viaje, estado, "Por categoría");
      await subir();
      movil.capturar("equipaje-por-categoria");
      await elegirVista("Por maleta");
      await verEquipaje(viaje, estado, "Por maleta");
      await subir();
      movil.capturar("equipaje-por-maleta");

      await tachar("Pantalon");
      estado = cambiar(estado, ["Pantalon"], METIDO);
      await verEquipaje(viaje, estado, "Por maleta");
      await elegirVista("Por categoría");
      await verEquipaje(viaje, estado, "Por categoría");
      await tachar("Cargador");
      estado = cambiar(estado, ["Cargador"], METIDO);
      await verEquipaje(viaje, estado, "Por categoría");

      // La vista se recuerda, las dos veces sin tocar el selector.
      for (const vista of ["Por maleta", "Por categoría"]) {
        await elegirVista(vista);
        await esperar(1500);
        await abrirEquipaje(viaje);
        await verEquipaje(viaje, estado, vista);
      }
    },

    "borrar maletas (CA11 a CA13)": async () => {
      let estado = {
        maletas: [maleta("Grande"), maleta("Azul"), maleta("Vacia")],
        objetos: [
          objeto("Camisa", "Ropa", "Grande", METIDO), objeto("Jersey", "Ropa", "Grande"),
          objeto("Cargador", "Electrónica", "Azul", METIDO), objeto("Gafas", "Otros", "Azul"), objeto("Libro", "Otros", null, METIDO),
        ],
      };
      const sinMaleta = (nombre) => ({ ...estado, maletas: estado.maletas.filter((m) => m.nombre !== nombre) });
      const [viaje] = sembrar({ nombre: "borrar", ...estado });
      await abrirEquipaje(viaje);
      await elegirVista("Por maleta");

      await pulsarEnMaleta("Grande", "Eliminar");
      await movil.ver("Borrarlos también");
      movil.capturar("equipaje-borrar-maleta");
      await responder(["¿Borrar la maleta?", /Tiene 2 objetos/], "Cancelar");
      await verEquipaje(viaje, estado, "Por maleta");

      await pulsarEnMaleta("Grande", "Eliminar");
      await responder(["¿Borrar la maleta?"], "Sacarlos de la maleta");
      estado = cambiar(sinMaleta("Grande"), ["Camisa", "Jersey"], { maleta: null, metido: false });
      await verEquipaje(viaje, estado, "Por maleta");

      await pulsarEnMaleta("Azul", "Eliminar");
      await responder([/Tiene 2 objetos/], "Borrarlos también");
      estado = quitar(sinMaleta("Azul"), ["Cargador", "Gafas"]);
      await verEquipaje(viaje, estado, "Por maleta");

      await pulsarEnMaleta("Vacia", "Eliminar");
      const aviso = await movil.hasta("la confirmación", (p) => buscar(p, "¿Borrar la maleta?") && p);
      exigir(!buscar(aviso, "Sacarlos de la maleta"), "Una maleta vacía pregunta qué hacer con sus objetos");
      await responder([], "Eliminar");
      estado = sinMaleta("Vacia");
      await verEquipaje(viaje, estado, "Por maleta");
    },

    "lista predeterminada (CA16)": async () => {
      for (const [nombre, destino] of [["Sin maleta", null], ["Grande", "Grande"]]) {
        const estado = { maletas: [maleta("Grande"), maleta("Azul")], objetos: [] };
        const [viaje] = sembrar({ nombre: "lista", ...estado });
        await abrirEquipaje(viaje);
        await elegirVista("Por maleta");
        await accion("Lista predeterminada");
        await elegirMaleta(nombre);
        await verEquipaje(viaje, anadirA(estado, {
          objetos: DEFAULT_PACKING_ITEMS.map((i) => objeto(i.name, i.category, destino)),
        }), "Por maleta");
      }
    },

    "importar con IA (CA17 a CA19)": async () => {
      let estado = { maletas: [maleta("Baúl", "CHECKED", 10000)], objetos: [objeto("Linterna", "Otros")] };
      const [viaje] = sembrar({ nombre: "importar", ...estado });
      await abrirEquipaje(viaje);
      await elegirVista("Por maleta");

      await importar({ packing: [{ name: "Toalla", category: "Ropa", suitcase: "BAUL" }] }, "Toalla (Ropa) · BAUL");
      estado = anadirA(estado, { objetos: [objeto("Toalla", "Ropa", "Baúl")] });
      await verEquipaje(viaje, estado, "Por maleta");

      await importar({ packing: ["Camisa", "Gorra"].map((name) => ({ name, category: "Ropa", suitcase: "Mochila roja" })) });
      estado = anadirA(estado, {
        maletas: [maleta("Mochila roja")],
        objetos: [objeto("Camisa", "Ropa", "Mochila roja"), objeto("Gorra", "Ropa", "Mochila roja")],
      });
      await verEquipaje(viaje, estado, "Por maleta");

      await importar({ packing: [{ name: "Libro", category: "Otros" }] }, "Libro (Otros)");
      estado = anadirA(estado, { objetos: [objeto("Libro", "Otros")] });
      await verEquipaje(viaje, estado, "Por maleta");
    },

    "selección múltiple (CA25 a CA27, CA30, CA35, CA36)": async () => {
      let estado = {
        maletas: [maleta("Grande"), maleta("Azul")],
        objetos: [
          objeto("Camisa", "Ropa", "Grande", METIDO), objeto("Jersey", "Ropa", "Grande"),
          objeto("Cargador", "Electrónica", "Azul", METIDO), objeto("Gafas", "Otros", "Azul"),
          objeto("Cargador solar", "Electrónica"), objeto("Libro", "Otros", null, METIDO),
        ],
      };
      const [viaje] = sembrar({ nombre: "seleccion", ...estado });
      await abrirEquipaje(viaje);
      await elegirVista("Por maleta");

      // Salir no cambia nada, y al volver a entrar no queda nada seleccionado.
      await seleccionar("Camisa", "Cargador", "Libro");
      movil.capturar("equipaje-seleccion");
      await movil.pulsar("Salir");
      await verEquipaje(viaje, estado, "Por maleta");

      // El que ya estaba en la maleta de destino sigue metido.
      await seleccionar("Camisa", "Cargador", "Libro");
      await movil.pulsar("Mover a una maleta");
      await elegirMaleta("Azul");
      estado = cambiar(estado, ["Camisa", "Libro"], { maleta: "Azul", metido: false });
      await verEquipaje(viaje, estado, "Por maleta");

      await elegirVista("Por categoría");
      await seleccionar("Cargador", "Gafas", "Jersey");
      await movil.pulsar("Mover a una maleta");
      await elegirMaleta("Sin maleta");
      estado = cambiar(estado, ["Cargador", "Gafas", "Jersey"], { maleta: null, metido: false });
      await verEquipaje(viaje, estado, "Por categoría");

      await seleccionar("Camisa", "Jersey", "Gafas");
      await movil.pulsar("Marcar como metidos");
      estado = cambiar(estado, ["Camisa", "Jersey", "Gafas"], METIDO);
      await verEquipaje(viaje, estado, "Por categoría");
      await seleccionar("Camisa", "Gafas");
      await movil.pulsar("Desmarcar");
      estado = cambiar(estado, ["Camisa", "Gafas"], { metido: false });
      await verEquipaje(viaje, estado, "Por categoría");

      // Con una búsqueda, "Seleccionar todo" solo toca lo que se ve, y otra vez
      // lo deselecciona.
      await buscarObjeto("cargador");
      await seleccionar();
      for (const cuantos of ["2 seleccionados", "0 seleccionados", "2 seleccionados"]) {
        await movil.pulsar("Seleccionar todo");
        await movil.ver(cuantos);
      }
      movil.capturar("equipaje-seleccionar-todo-con-busqueda");
      await movil.pulsar("Mover a una maleta");
      await elegirMaleta("Grande");
      await movil.hasta("el fin de la selección", (p) => buscar(p, "Por maleta") && !buscar(p, "Salir"));
      await borrarBusqueda();
      estado = cambiar(estado, ["Cargador", "Cargador solar"], { maleta: "Grande", metido: false });
      await verEquipaje(viaje, estado, "Por categoría");

      // Con el filtro, solo los cinco pendientes de los seis.
      await soloLoQueFalta(true);
      await seleccionar();
      await movil.pulsar("Seleccionar todo");
      await movil.ver("5 seleccionados");
      await movil.pulsar("Salir");
      await soloLoQueFalta(false);

      const borrados = ["Camisa", "Jersey", "Cargador"];
      await seleccionar(...borrados);
      await movil.pulsar("Eliminar");
      await movil.ver("¿Borrar 3 objetos?");
      movil.capturar("equipaje-borrar-seleccion");
      await responder([], "Cancelar");
      await movil.pulsar("Salir");
      await verEquipaje(viaje, estado, "Por categoría");
      await seleccionar(...borrados);
      await movil.pulsar("Eliminar");
      await responder(["¿Borrar 3 objetos?"], "Eliminar");
      estado = quitar(estado, borrados);
      await verEquipaje(viaje, estado, "Por categoría");
    },

    "búsqueda y solo lo que falta (CA28 a CA30, CA33)": async () => {
      let estado = {
        maletas: [maleta("Grande"), maleta("Azul"), maleta("Vacia")],
        objetos: [
          objeto("Camisa", "Ropa", "Grande", METIDO), objeto("Jersey", "Ropa", "Grande", METIDO),
          objeto("Cargador", "Electrónica", "Azul"), objeto("Cargador solar", "Electrónica", "Azul", METIDO),
          objeto("Cepillo", "Aseo", "Azul"), objeto("Cámara", "Electrónica"), objeto("Libro", "Otros", null, METIDO),
          objeto("Gafas", "Otros"), objeto("Gorra", "Ropa"), objeto("Toalla", "Ropa"),
        ],
      };
      const [viaje] = sembrar({ nombre: "busqueda", ...estado });
      const quedan = (...nombres) => ({ conBusqueda: true, ve: (o) => nombres.includes(o.nombre) });
      const pendientes = { ve: (o) => !o.metido };
      await abrirEquipaje(viaje);

      for (const vista of ["Por categoría", "Por maleta"]) {
        await elegirVista(vista);
        await buscarObjeto("camara");
        await verEquipaje(viaje, estado, vista, quedan("Cámara"));
        await buscarObjeto("CARGADOR");
        await verEquipaje(viaje, estado, vista, quedan("Cargador", "Cargador solar"));
      }
      movil.capturar("equipaje-busqueda");
      await tachar("Cargador");
      estado = cambiar(estado, ["Cargador"], METIDO);
      await verEquipaje(viaje, estado, "Por maleta", quedan("Cargador", "Cargador solar"));
      await buscarObjeto("zzz");
      await movil.ver("No hay objetos que coincidan");
      await verEquipaje(viaje, estado, "Por maleta", quedan());
      await borrarBusqueda();
      await verEquipaje(viaje, estado, "Por maleta");

      await soloLoQueFalta(true);
      await verEquipaje(viaje, estado, "Por maleta", pendientes);
      await subir();
      movil.capturar("equipaje-solo-lo-que-falta");
      await elegirVista("Por categoría");
      await verEquipaje(viaje, estado, "Por categoría", pendientes);
      await tachar("Gafas");
      estado = cambiar(estado, ["Gafas"], METIDO);
      await verEquipaje(viaje, estado, "Por categoría", pendientes);
      // "Cargador" también lleva una "a" y una "r", pero está metido.
      await buscarObjeto("ar");
      await verEquipaje(viaje, estado, "Por categoría", quedan("Cámara"));
      await borrarBusqueda();

      // Sale de la sección y vuelve sin cerrar la app.
      await irAPestana("Inicio");
      await movil.pulsar("Más secciones");
      await movil.pulsar("Maleta de viaje");
      await movil.hasta("el interruptor quitado", (p) => interruptor(p)?.activado === false);
      await verEquipaje(viaje, estado, "Por categoría");

      await seleccionar();
      await movil.pulsar("Seleccionar todo");
      await movil.ver("10 seleccionados");
      await movil.pulsar("Marcar como metidos");
      await soloLoQueFalta(true);
      estado = cambiar(estado, estado.objetos.map((o) => o.nombre), METIDO);
      await movil.ver("No queda nada por meter");
      await verEquipaje(viaje, estado, "Por categoría", pendientes);
    },

    "desmarcar todo (CA34)": async () => {
      let estado = {
        maletas: [maleta("Grande"), maleta("Azul")],
        objetos: [
          ...["Camisa", "Jersey", "Gorra"].map((n) => objeto(n, "Ropa", "Grande", METIDO)), objeto("Toalla", "Ropa", "Grande"),
          objeto("Cargador", "Electrónica", "Azul", METIDO), objeto("Libro", "Otros", null, METIDO),
        ],
      };
      const [viaje] = sembrar({ nombre: "desmarcar", ...estado });
      await abrirEquipaje(viaje);
      await elegirVista("Por maleta");
      await pulsarEnMaleta("Grande", "Desmarcar todo");
      await movil.ver("¿Desmarcar 3 objetos?");
      movil.capturar("equipaje-desmarcar-maleta");
      await responder([], "Cancelar");
      await verEquipaje(viaje, estado, "Por maleta");
      await pulsarEnMaleta("Grande", "Desmarcar todo");
      await responder(["¿Desmarcar 3 objetos?"], "Desmarcar");
      estado = cambiar(estado, ["Camisa", "Jersey", "Gorra"], { metido: false });
      await verEquipaje(viaje, estado, "Por maleta");
      await accion("Desmarcar todo");
      await responder(["¿Desmarcar 2 objetos?"], "Desmarcar");
      estado = cambiar(estado, ["Cargador", "Libro"], { metido: false });
      await verEquipaje(viaje, estado, "Por maleta");
    },

    "copiar de otro viaje (CA37)": async () => {
      const origen = {
        maletas: [maleta("Azul", "CHECKED", 10000), maleta("Roja", "CABIN", 8000)],
        objetos: [
          objeto("Camisa", "Ropa", "Azul", { metido: true, cantidad: 2 }), objeto("Toalla", "Ropa", "Roja", METIDO),
          objeto("Libro", "Otros", null, METIDO),
        ],
      };
      const destino = { maletas: [maleta("AZUL", "BACKPACK", 5000)], objetos: [objeto("Jersey", "Ropa", "AZUL", METIDO)] };
      const [deDonde, viaje] = sembrar({ nombre: "origen", ...origen }, { nombre: "destino", ...destino });
      await abrirEquipaje(viaje);
      await elegirVista("Por maleta");
      await accion("Copiar de otro viaje");
      await movil.pulsar(`${PREFIJO}origen`);
      await movil.ver("Copiadas 1 maleta y 3 objetos");
      movil.capturar("equipaje-copiado");
      await aceptar();
      await verEquipaje(viaje, anadirA(destino, {
        maletas: [maleta("Roja", "CABIN")],
        objetos: [objeto("Camisa", "Ropa", "AZUL", { cantidad: 2 }), objeto("Toalla", "Ropa", "Roja"), objeto("Libro", "Otros")],
      }), "Por maleta");
      await abrirEquipaje(deDonde);
      await verEquipaje(deDonde, origen, "Por maleta");
    },

    "compartir una maleta (CA38)": async () => {
      const estado = {
        maletas: [maleta("Azul"), maleta("Grande")],
        objetos: [
          objeto("Camisa", "Ropa", "Azul", METIDO), objeto("Toalla", "Ropa", "Azul"),
          objeto("Cargador", "Electrónica", "Azul", { cantidad: 2 }), objeto("Jersey", "Ropa", "Grande"),
        ],
      };
      const [viaje] = sembrar({ nombre: "compartir", ...estado });
      await abrirEquipaje(viaje);
      await elegirVista("Por maleta");
      await pulsarEnMaleta("Azul", "Compartir");
      const hoja = await movil.hasta("la hoja de compartir", (p) => p.length > 0 && p.every((n) => n.paquete !== movil.paquete) && p, 60);
      movil.capturar("equipaje-hoja-de-compartir");
      console.log(`Textos de la hoja de compartir: ${JSON.stringify(hoja.map((n) => n.texto).filter(Boolean))}`);
      const esperado = "Azul Electrónica - [ ] Cargador ×2 Ropa - [x] Camisa - [ ] Toalla";
      const unaLinea = (texto) => texto.replace(/\s+/g, " ").trim();
      await movil.hasta("el texto de la maleta en la hoja de compartir", (p) => p.find((n) => unaLinea(n.texto) === esperado));
      movil.atras();
      await verEquipaje(viaje, estado, "Por maleta");
    },

    "peso en kg y en lb (CA31)": async () => {
      const estado = { maletas: [maleta("Grande", "CHECKED", 10000)], objetos: [objeto("Camisa", "Ropa", "Grande")] };
      const [viaje] = sembrar({ nombre: "unidades", ...estado });
      const elegirUnidades = async (nombre) => {
        await movil.abrir(`${esquema}://settings`);
        await movil.ver("Sistema de unidades", 90);
        movil.pulsarNodo(await movil.bajarHasta(nombre));
        await esperar(1500);
        movil.capturar(`equipaje-ajustes-${nombre.slice(0, 1).toLowerCase() === "i" ? "imperial" : "metrico"}`);
      };
      await abrirEquipaje(viaje);
      await elegirVista("Por maleta");
      await verEquipaje(viaje, estado, "Por maleta");
      await elegirUnidades("Imperial (lb)");
      try {
        // Dos veces: cada una abre la app desde cero.
        for (let i = 0; i < 2; i += 1) {
          await abrirEquipaje(viaje);
          await verEquipaje(viaje, estado, "Por maleta", { peso: () => "22,0 lb" });
        }
        movil.capturar("equipaje-en-libras");
      } finally {
        await elegirUnidades("Métrico (kg)");
      }
      await abrirEquipaje(viaje);
      await verEquipaje(viaje, estado, "Por maleta");
    },

    "borrar el viaje (CA14)": async () => {
      const estado = { maletas: [maleta("Grande"), maleta("Azul")], objetos: [objeto("Camisa", "Ropa", "Grande"), objeto("Libro", "Otros")] };
      const [viaje] = sembrar({ nombre: "sobrante", ...estado });
      await irAViajes();
      await movil.mantenerPulsado(`${PREFIJO}sobrante`, 90);
      await responder(["Eliminar viaje"], "Eliminar");
      await movil.hasta("la lista sin el viaje", (p) => p.length > 0 && !buscar(p, `${PREFIJO}sobrante`));
      comprobarBase(viaje, { maletas: [], objetos: [] });
      const sueltas = conLaBase((base) => base.prepare("SELECT count(*) AS n FROM suitcases WHERE trip_id NOT IN (SELECT id FROM trips)").get().n);
      exigir(sueltas === 0, `Quedan ${sueltas} maletas sin viaje`);
    },
  };

  for (const [nombre, hacer] of Object.entries(PASOS)) await pasoIndependiente(`Equipaje: ${nombre}`, hacer);
}
