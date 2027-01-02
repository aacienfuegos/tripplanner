// La lista de viajes y el límite gratuito (CIE-2730), con la APK de la cabeza.
//
// Cada paso sustituye todos los viajes por los suyos, escritos en la base con la
// app parada. En Sub, sin Pro, solo se puede editar el más reciente.
import { buscar, buscarTexto, buscarTodos } from "./pantalla.mjs";

const ANTIGUO = "Viaje antiguo con un nombre bastante largo";
const RECIENTE = "Viaje reciente";
const NUEVO = "Viaje del enlace";
const AVISO = /^Solo lectura/;

function exigir(condicion, mensaje) {
  if (!condicion) throw new Error(mensaje);
}

export async function probarViajes({ movil, pasoIndependiente, irAViajes, esquema, esSub }) {
  const dp = (n) => (n * movil.densidad) / 160;

  // Deja solo estos viajes, del más antiguo al más reciente, y devuelve sus ids.
  function sembrar(...nombres) {
    movil.parar();
    let copia;
    const ids = movil.conLaBase((base, ruta) => {
      copia = ruta;
      base.exec("PRAGMA foreign_keys = ON; DELETE FROM trips");
      return nombres.map((n) => Number(base.prepare("INSERT INTO trips (name) VALUES (?)").run(n).lastInsertRowid));
    });
    // Al cerrarla, SQLite ya ha pasado el WAL al fichero.
    movil.llevarBase(copia);
    return ids;
  }

  function comprobarViajes(...esperados) {
    const hay = movil.conLaBase((base) => base.prepare("SELECT name FROM trips ORDER BY id").all().map((v) => v.name));
    exigir(JSON.stringify(hay) === JSON.stringify(esperados), `En la base hay ${JSON.stringify(hay)} en lugar de ${JSON.stringify(esperados)}`);
  }

  // Lo mismo en claro y en oscuro. Al acabar, el móvil queda en claro.
  async function enLosDosTemas(hacer) {
    try {
      for (const tema of ["claro", "oscuro"]) {
        movil.ponerTema(tema);
        await hacer(tema);
      }
    } finally {
      movil.ponerTema("claro");
    }
  }

  function comprobarTarjeta(p, nombre, bloqueado) {
    const titulo = buscarTexto(p, nombre);
    const tarjeta = titulo?.boton;
    exigir(tarjeta, `"${nombre}" no está en una tarjeta`);
    const margen = dp(12);
    exigir(titulo.x1 - tarjeta.x1 >= margen && titulo.y1 - tarjeta.y1 >= margen, `"${nombre}" está pegado al borde de la tarjeta`);
    const etiqueta = tarjeta.dentro.find((n) => n.texto === "Bloqueado");
    exigir(Boolean(etiqueta) === bloqueado, `"${nombre}" ${bloqueado ? "no sale" : "sale"} como bloqueado`);
    if (!etiqueta) return;
    exigir(tarjeta.x2 - etiqueta.x2 >= margen && etiqueta.y1 - tarjeta.y1 >= margen, '"Bloqueado" está pegado al borde de la tarjeta');
    exigir(etiqueta.y2 - etiqueta.y1 >= dp(12), '"Bloqueado" sale cortado');
    exigir(titulo.x2 <= etiqueta.x1, `"Bloqueado" tapa "${nombre}"`);
  }

  const verLista = (...nombres) =>
    movil.hasta(`la lista con ${nombres.join(" y ")}`, (p) => nombres.every((n) => buscar(p, n)) && p, 90);

  // Alto de la barra de estado, en píxeles, según el sistema.
  function barraDeEstado() {
    const alto = Number(movil.shell("dumpsys window").match(/type=statusBars frame=\[0,0\]\[\d+,(\d+)\]/)?.[1]);
    exigir(alto > 0, "No se encuentra el alto de la barra de estado en dumpsys window");
    return alto;
  }

  // El título de la cabecera: el nombre del viaje que sale más arriba.
  const enLaCabecera = (p, nombre) => buscarTodos(p, nombre).sort((a, b) => a.y1 - b.y1)[0];

  async function crearDesdeElEnlace() {
    await movil.abrir(`${esquema}://trips/new`);
    await movil.ver("Nombre del viaje *", 90);
    await movil.escribir("Nombre del viaje *", NUEVO);
    await movil.pulsar("Crear viaje");
  }

  const PASOS = {
    "márgenes de la tarjeta": async () => {
      sembrar(ANTIGUO, RECIENTE);
      await enLosDosTemas(async (tema) => {
        await irAViajes();
        const p = await verLista(ANTIGUO, RECIENTE);
        movil.capturar(`viajes-tarjeta-${tema}`);
        comprobarTarjeta(p, ANTIGUO, esSub);
        comprobarTarjeta(p, RECIENTE, false);
      });
    },

    "el enlace crea un viaje": async () => {
      // TripPlanner no tiene límite: también con un viaje ya creado.
      for (const previos of esSub ? [[]] : [[], [ANTIGUO]]) {
        sembrar(...previos);
        await crearDesdeElEnlace();
        await movil.hasta("la lista con el viaje creado", (p) => buscar(p, NUEVO) && !buscar(p, "Nombre del viaje *"));
        comprobarViajes(...previos, NUEVO);
      }
    },
  };

  const PASOS_DE_SUB = {
    "borrar el más reciente desbloquea el otro": async () => {
      sembrar(ANTIGUO, RECIENTE);
      await irAViajes();
      comprobarTarjeta(await verLista(ANTIGUO, RECIENTE), ANTIGUO, true);
      await movil.mantenerPulsado(RECIENTE);
      await movil.ver("Eliminar viaje");
      await movil.pulsar("Eliminar");
      // Sin salir de la lista.
      await movil.hasta("el viaje que queda, sin bloquear", (p) => buscar(p, ANTIGUO) && !buscar(p, RECIENTE) && !buscar(p, "Bloqueado"));
      comprobarViajes(ANTIGUO);
    },

    "franja de solo lectura": async () => {
      const [antiguo, reciente] = sembrar(ANTIGUO, RECIENTE);
      const barra = barraDeEstado();
      await enLosDosTemas(async (tema) => {
        await movil.abrir(`${esquema}://trips/${reciente}`);
        const libre = await movil.hasta("el viaje sin bloquear", (p) => enLaCabecera(p, RECIENTE), 90);
        await movil.abrir(`${esquema}://trips/${antiguo}`);
        const [aviso, titulo] = await movil.hasta("el viaje bloqueado", (p) => {
          const encontrados = [buscar(p, AVISO), enLaCabecera(p, ANTIGUO)];
          return encontrados.every(Boolean) && encontrados;
        }, 90);
        movil.capturar(`viajes-solo-lectura-${tema}`);
        exigir(aviso.y1 >= barra, `El aviso empieza en y=${aviso.y1}, bajo la barra de estado, que acaba en y=${barra}`);
        // Del final de la franja (8 dp bajo el texto) al título, lo mismo que de
        // la barra de estado al título en un viaje sin bloquear.
        const [hueco, normal] = [titulo.y - aviso.y2 - dp(8), libre.y - barra];
        exigir(Math.abs(hueco - normal) <= dp(6), `Del aviso al título hay ${Math.round(hueco)} px, y sin aviso serían ${normal}`);
      });
    },

    "el enlace respeta el límite": async () => {
      sembrar(ANTIGUO);
      await crearDesdeElEnlace();
      await movil.ver("Límite del plan gratuito");
      await movil.ver("Ver Pro");
      movil.capturar("viajes-limite-del-enlace");
      await movil.pulsar("Entendido");
      await movil.hasta("el aviso cerrado", (p) => p.length > 0 && !buscar(p, "Límite del plan gratuito"));
      comprobarViajes(ANTIGUO);
    },
  };

  for (const [nombre, hacer] of Object.entries({ ...PASOS, ...(esSub && PASOS_DE_SUB) })) {
    await pasoIndependiente(`Viajes: ${nombre}`, hacer);
  }
}
