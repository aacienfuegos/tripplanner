// Prueba de la app en el emulador: crea datos con la APK de la base, instala
// encima la de la cabeza y recorre las pantallas.
//
//   node prueba.mjs <full|dive-public> <directorio de las APK> <directorio de resultados>
//
// Los datos son inventados y no salen del emulador: el vuelo va entre códigos
// IATA, que la app resuelve sin preguntar a Nominatim.
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { botonAnadir, buscar, pestana, porId } from "./pantalla.mjs";
import { Movil, esperar } from "./movil.mjs";

const VARIANTES = {
  full: { paquete: "com.aacienfuegos.tripplanner", esquema: "tripplanner" },
  "dive-public": { paquete: "com.aacienfuegos.sub", esquema: "sub" },
};
const [variante, apks, resultados] = process.argv.slice(2);
const config = VARIANTES[variante];
if (!config || !apks || !resultados) {
  console.error("Uso: prueba.mjs <full|dive-public> <APK> <resultados>");
  process.exit(2);
}
const esSub = variante === "dive-public";

const VIAJE = "Viaje E2E";
// Solo sale dentro del viaje, no en la lista.
const DESCRIPCION = "Datos inventados";
const RUTA = /LIS\s+→\s+MAD/;
const REFERENCIA = "E2EREF42";
const CONTRASENA = "clavee2e2650";
// Con la A delante sale la primera en el selector de ficheros.
const CARPETA = "A-E2E-copias";
const BOTON_ACEPTAR = "android:id/button1";

const movil = new Movil(config.paquete, resultados);
const hechos = [];
const fallos = [];

const nombreDeFichero = (nombre) =>
  nombre.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

async function paso(nombre, hacer) {
  const inicio = Date.now();
  console.log(`· ${nombre}`);
  await hacer();
  movil.comprobarSalud();
  movil.capturar(nombreDeFichero(nombre));
  hechos.push(`${nombre} (${Math.round((Date.now() - inicio) / 1000)} s)`);
}

function anotarFallo(nombre, error) {
  fallos.push(nombre);
  console.error(`::error title=${nombre}::${String(error.message).split("\n").slice(0, 3).join("%0A")}`);
  console.error(error);
  // Que no se pierda el error original si el emulador ya no responde.
  try {
    writeFileSync(`${movil.capturar(`fallo-${nombreDeFichero(nombre)}`)}.xml`, movil.volcado());
  } catch (otro) {
    console.error("Sin captura del fallo:", otro.message);
  }
}

// Para lo que abre la app desde cero: si falla, el job acaba en rojo, pero los
// demás pasos se prueban igual. Devuelve si ha pasado.
async function pasoIndependiente(nombre, hacer) {
  try {
    await paso(nombre, hacer);
    return true;
  } catch (error) {
    anotarFallo(nombre, error);
    movil.olvidarLog();
    return false;
  }
}

const aceptar = (segundos) => movil.pulsarSi("el botón de aceptar", (p) => porId(p, BOTON_ACEPTAR), segundos);
const irAPestana = (nombre) => movil.pulsarSi(`la pestaña ${nombre}`, (p) => pestana(p, nombre));
const anadir = () => movil.pulsarSi("el botón de añadir", botonAnadir);

async function irAViajes() {
  await movil.abrir();
  if (!esSub) return;
  await movil.ver("Sin inmersiones", 90);
  await movil.pulsar("Buceo");
  await movil.pulsar("Viajes");
}

async function abrirViaje() {
  await irAViajes();
  await movil.pulsar(VIAJE, 90);
  await movil.ver(DESCRIPCION);
}

// El día 15 del mes en curso, o el 16 si hoy es 15: que no valga el de hoy.
let fechaElegida;
async function elegirFecha() {
  const [mes, hoy] = movil.shell("date +%Y-%m,%d").split(",");
  const dia = hoy === "15" ? "16" : "15";
  await movil.pulsar("Seleccionar fecha y hora");
  await movil.hasta("el selector de fecha", (p) => porId(p, "android:id/datePicker"));
  await movil.pulsar(dia);
  await aceptar();
  await movil.hasta("el selector de hora", (p) => !porId(p, "android:id/datePicker") && porId(p, BOTON_ACEPTAR));
  await aceptar();
  fechaElegida = `${mes}-${dia}`;
  await movil.ver(new RegExp(`^${fechaElegida} \\d\\d:\\d\\d$`));
}

async function crearDatos() {
  await irAViajes();
  await movil.ver("Sin viajes", 90);
  await anadir();
  await movil.escribir("Nombre del viaje *", VIAJE);
  await movil.escribir("Descripción", DESCRIPCION);
  await movil.pulsar("Crear viaje");
  await movil.pulsar(VIAJE);
  await irAPestana("Vuelos");
  await movil.ver("Sin vuelos añadidos");
  await anadir();
  await movil.escribir("Origen *", "LIS");
  await movil.escribir("Destino *", "MAD");
  await elegirFecha();
  await movil.bajarHasta("Asiento");
  await movil.escribir("Ref. reserva", REFERENCIA);
  // Para comparar: lo mismo se captura después con la cabeza.
  movil.capturar("base-formulario");
  await movil.pulsar("Guardar vuelo");
  await movil.ver(RUTA);
  await movil.pulsar("Más secciones");
  await movil.ver("Maleta de viaje");
  movil.capturar("base-hoja-mas");
  movil.atras();
  await movil.ver(RUTA);
}

// Después de cerrar y abrir la app. Que se lea la referencia ya exige
// descifrarla; en el formulario se ve también la fecha entera.
async function comprobarDatos() {
  await abrirViaje();
  await irAPestana("Vuelos");
  await movil.ver(`Ref: ${REFERENCIA}`);
  await movil.pulsar(RUTA);
  await movil.ver("Editar vuelo");
  await movil.ver(new RegExp(`^${fechaElegida} `));
  await movil.bajarHasta("Asiento");
  await movil.ver(REFERENCIA);
  movil.atras();
  await movil.ver(RUTA);
}

function comprobarCifrado() {
  movil.parar();
  const origen = `/data/data/${config.paquete}/files/SQLite`;
  const copia = join(process.env.RUNNER_TEMP ?? "/tmp", `android-ci-${variante}.db`);
  movil.adb(["pull", `${origen}/tripplanner.db`, copia]);
  // Lo último escrito puede seguir en el WAL.
  if (movil.shell(`ls ${origen}`).split("\n").includes("tripplanner.db-wal")) {
    movil.adb(["pull", `${origen}/tripplanner.db-wal`, `${copia}-wal`]);
  }
  const base = new DatabaseSync(copia);
  const filas = base.prepare("SELECT booking_ref FROM flights").all();
  base.close();
  if (filas.length !== 1 || !/^v1:[^:]+:[^:]+:[^:]+$/.test(filas[0].booking_ref)) {
    throw new Error("La referencia de reserva no está cifrada en la base");
  }
}

const SECCIONES = [
  ["Gastos del viaje", "Sin gastos registrados"],
  ["Maleta de viaje", "Lista de maleta vacía"],
  ["Documentos", "Sin documentos"],
  ["Tareas del viaje", "Sin tareas añadidas"],
  ["Buceo", "Sin inmersiones vinculadas a este viaje"],
];

// Lo que se apoya en el borde inferior no puede quedar bajo la barra del sistema.
async function comprobarBordes(navegacion) {
  await irAViajes();
  await movil.ver(VIAJE, 90);
  movil.comprobarALaVista("el botón de añadir viaje", await movil.hasta("el botón de añadir", botonAnadir));
  movil.capturar(`viajes-${navegacion}`);
  await movil.pulsar(VIAJE);
  await movil.ver(DESCRIPCION);
  await movil.pulsar("Más secciones");
  await movil.ver("Maleta de viaje");
  movil.capturar(`hoja-mas-${navegacion}`);
  for (const [seccion] of SECCIONES) movil.comprobarALaVista(`"${seccion}"`, await movil.ver(seccion));
  movil.atras();
  await irAPestana("Vuelos");
  await movil.ver(RUTA);
  await anadir();
  const guardar = await movil.ver("Guardar vuelo");
  movil.capturar(`formulario-${navegacion}`);
  movil.comprobarALaVista('"Guardar vuelo"', guardar);
  movil.atras();
  await movil.ver(RUTA);
}

async function recorrerSecciones() {
  for (const [seccion, texto] of SECCIONES) {
    await movil.pulsar("Más secciones");
    await movil.ver("Maleta de viaje");
    await movil.pulsar(seccion);
    await movil.ver(texto);
  }
}

async function probarConGestos() {
  await movil.ponerNavegacion("gestos");
  try {
    await comprobarBordes("gestos");
    await recorrerSecciones();
  } catch (error) {
    // Antes de volver a los botones: anotarFallo ya no vería esta pantalla.
    movil.capturar("fallo-con-gestos");
    throw error;
  } finally {
    await movil.ponerNavegacion("botones");
    await movil.abrir();
  }
}

async function recorrerViaje() {
  await abrirViaje();
  for (const [nombre, texto] of [["Vuelos", RUTA], ["Alojam.", "Sin alojamientos"], ["Actividades", "Sin actividades"], ["Inicio", DESCRIPCION]]) {
    await irAPestana(nombre);
    await movil.ver(texto);
  }
  await recorrerSecciones();
}

// El mapa baja Leaflet de unpkg. Si unpkg no responde tampoco al runner, el
// mapa vacío no es un fallo de la app: se avisa y se sigue.
async function abrirMapa() {
  await movil.abrir(`${config.esquema}://trips/1/map`);
  await movil.hasta("el mapa", (p) => p.find((n) => n.clase === "android.webkit.WebView"), 90);
  try {
    await movil.ver("Zoom in", 60);
  } catch (error) {
    movil.comprobarSalud();
    const responde = await fetch("https://unpkg.com/leaflet@1.9.4/dist/leaflet.js", { signal: AbortSignal.timeout(20_000) })
      .then((r) => r.ok, () => false);
    if (responde) throw error;
    console.log("::warning::unpkg.com no responde: el mapa se ha abierto, pero no se ha comprobado su contenido.");
  }
}

async function abrirEnlaces() {
  for (const enlace of [`${config.esquema}://settings`, `${config.esquema}://settings?x=%20`]) {
    await movil.abrir(enlace);
    await movil.ver("Sistema de unidades", 90);
  }
}

async function recorrerBuceo() {
  await movil.abrir();
  await movil.ver("Sin inmersiones", 90);
  for (const [nombre, texto] of [
    ["Puntos", "Sin puntos de inmersión"],
    ["Equipo", "Sin equipo registrado"],
    ["Certificaciones", "Sin certificaciones"],
    ["Estadísticas", "Las estadísticas son Pro"],
    ["Registro", "Sin inmersiones"],
  ]) {
    await irAPestana(nombre);
    await movil.ver(texto);
    movil.capturar(`buceo-${nombreDeFichero(nombre)}`);
  }
}

async function abrirAjustes() {
  await irAViajes();
  await movil.pulsar("Ajustes", 90);
  await movil.ver("Sistema de unidades");
}

async function abrirPro() {
  await abrirAjustes();
  await movil.pulsar("Actualizar a Pro");
  await movil.ver("Reintentar", 90);
  await movil.pulsar("Reintentar");
  await esperar(3000);
  await movil.ver("Reintentar", 90);
}

async function crearCopia() {
  await abrirAjustes();
  movil.pulsarNodo(await movil.bajarHasta("Exportar copia"));
  await movil.escribir("Contraseña", CONTRASENA);
  await movil.escribir("Repite la contraseña", CONTRASENA);
  await movil.pulsar("Crear copia");
  // Derivar la clave con scrypt en Hermes tarda.
  await movil.ver("Copia creada", 600);
}

// Lleva el selector del sistema hasta la carpeta de la prueba. Los nombres de
// sus elementos llevan el id android:id/title; los de la ruta de arriba, no.
async function entrarEnLaCarpeta() {
  const enLista = (p, nombre) => p.find((n) => n.id === "android:id/title" && n.texto.toLowerCase() === nombre.toLowerCase());
  const almacenes = [
    movil.shell("settings get global device_name"),
    movil.shell("getprop ro.product.model"),
    "Downloads",
  ];
  for (let i = 0; i < 20; i += 1) {
    const p = movil.pantalla();
    const carpeta = enLista(p, CARPETA);
    if (carpeta) {
      movil.pulsarNodo(carpeta);
      await movil.hasta("la carpeta abierta", (q) => !enLista(q, CARPETA) && q.length > 0);
      return;
    }
    const almacen = almacenes.find((nombre) => enLista(p, nombre));
    const cajon = buscar(p, "Show roots");
    if (almacen) {
      movil.pulsarNodo(enLista(p, almacen));
      almacenes.splice(almacenes.indexOf(almacen), 1);
    } else if (cajon) {
      movil.pulsarNodo(cajon);
    }
    await esperar(1500);
  }
  throw new Error("No se ha llegado a la carpeta en el selector de ficheros");
}

async function guardarCopia() {
  // En las dos ubicaciones que puede enseñar el selector.
  movil.shell(`mkdir -p /sdcard/${CARPETA} /sdcard/Download/${CARPETA}`);
  await crearCopia();
  await movil.pulsar("Guardar en una carpeta");
  await entrarEnLaCarpeta();
  await aceptar();
  await movil.hasta("el permiso de la carpeta", (p) => porId(p, "android:id/message") && porId(p, BOTON_ACEPTAR));
  await aceptar();
  await movil.ver("Copia de seguridad", 60);
  const orden = `find /sdcard/${CARPETA} /sdcard/Download/${CARPETA} -name '*.tpcopia' -size +0`;
  for (let i = 0; i < 20 && !movil.shell(orden); i += 1) await esperar(500);
  if (movil.shell(orden).split("\n").filter(Boolean).length !== 1) throw new Error("No se ha guardado la copia, o está vacía");
}

async function recuperarCopia() {
  movil.parar();
  movil.shell(`pm clear ${config.paquete}`);
  movil.ponerEnEspanol();
  await movil.abrir();
  await movil.ver("Sin viajes", 90);
  movil.capturar("datos-borrados");
  await movil.pulsar("Ajustes");
  movil.pulsarNodo(await movil.bajarHasta("Importar copia"));
  await entrarEnLaCarpeta();
  await movil.pulsar(/^tripplanner-copia-[\d-]+\.tpcopia$/);
  await movil.escribir("Contraseña", CONTRASENA);
  await movil.pulsar("Importar");
  await movil.ver("Copia importada", 600);
  await aceptar();
  await comprobarDatos();
}

// Lo que recibe la hoja de compartir es este fichero, que la app borra al
// cerrarla: se mira con la hoja abierta.
async function compartirCopia() {
  await crearCopia();
  await movil.pulsar(/^compartir \(/i);
  await movil.hasta("la hoja de compartir", (p) => p.length > 0 && p.every((n) => n.paquete !== config.paquete), 60);
  const carpeta = `/data/data/${config.paquete}/cache/backup-share`;
  const tamano = Number(movil.shell(`stat -c %s ${carpeta}/*.tpcopia`));
  const inicio = movil.shell(`head -c 7 ${carpeta}/*.tpcopia`);
  if (!(tamano > 0) || inicio !== "TPCOPIA") throw new Error(`El fichero que se comparte no es una copia (${tamano} bytes)`);
  movil.capturar("hoja-de-compartir");
  movil.atras();
  await movil.ver("Copia de seguridad");
}

async function prueba() {
  await movil.preparar();
  await paso("Base: arranque", async () => {
    movil.instalar(join(apks, "base.apk"));
    movil.ponerEnEspanol();
    await movil.abrir();
    await movil.ver(esSub ? "Sin inmersiones" : "Sin viajes", 120);
  });
  await paso("Base: crear viaje y vuelo", crearDatos);
  await paso("Base: siguen al cerrar y abrir", comprobarDatos);
  await paso("Base: referencia cifrada", async () => {
    comprobarCifrado();
    await movil.abrir();
    await movil.ver(esSub ? "Sin inmersiones" : VIAJE, 90);
  });
  await paso("Cabeza: arranque encima de la base", async () => {
    movil.parar();
    movil.instalar(join(apks, "cabeza.apk"));
    await movil.abrir();
    await movil.ver(esSub ? "Sin inmersiones" : VIAJE, 120);
  });
  await paso("Cabeza: siguen los datos", comprobarDatos);
  await pasoIndependiente("Pestañas del viaje y hoja Más", recorrerViaje);
  await pasoIndependiente("Nada bajo la barra con botones", () => comprobarBordes("botones"));
  await pasoIndependiente("Nada bajo la barra con gestos", probarConGestos);
  await pasoIndependiente("Mapa", abrirMapa);
  await pasoIndependiente("Ajustes", abrirAjustes);
  await pasoIndependiente("Enlaces a ajustes", abrirEnlaces);
  if (esSub) {
    await pasoIndependiente("Pestañas de buceo", recorrerBuceo);
    await pasoIndependiente("Pro sin Google Play", abrirPro);
  } else {
    await pasoIndependiente("Copia: compartir", compartirCopia);
    // Importar borra antes los datos: solo si hay una copia de la que volver.
    if (await pasoIndependiente("Copia: guardar en una carpeta", guardarCopia)) {
      await pasoIndependiente("Copia: importar tras borrar los datos", recuperarCopia);
    }
  }
}

try {
  await prueba();
} catch (error) {
  anotarFallo("Sin terminar", error);
} finally {
  movil.cerrar();
}

const resumen = [
  `### Android en el emulador: ${variante}`,
  ...hechos.map((h) => `- ${h}`),
  ...fallos.map((f) => `- **FALLO**: ${f}`),
  fallos.length ? "" : "\nTodo pasa.\n",
].join("\n");
console.log(resumen);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, resumen);
process.exitCode = fallos.length ? 1 : 0;
