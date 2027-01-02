// Maneja el emulador con adb: pantalla, pulsaciones, logcat y capturas.
import { execFileSync, spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as esperar } from "node:timers/promises";
import { buscar, campo, fallosDeLaApp, leerPantalla, porId, puntoDePulsacion, tapado } from "./pantalla.mjs";

export { esperar };

// Alto de la barra de navegación en dp y su valor en navigation_mode.
const NAVEGACION = {
  botones: { paquete: "com.android.internal.systemui.navbar.threebutton", modo: "0", alto: 48 },
  gestos: { paquete: "com.android.internal.systemui.navbar.gestural", modo: "2", alto: 24 },
};

export class Movil {
  constructor(paquete, resultados) {
    this.paquete = paquete;
    this.resultados = resultados;
    this.rutaLog = join(resultados, "logcat.txt");
    this.pid = null;
    this.capturas = 0;
    this.logVisto = 0;
  }

  adb(args, { timeout = 60_000 } = {}) {
    return execFileSync("adb", args, { timeout, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  }

  // La orden la interpreta el shell del móvil: aquí solo entran literales de
  // prueba.mjs y equipaje.mjs, nunca texto leído de la pantalla.
  shell(orden, opciones) {
    return this.adb(["shell", orden], opciones).toString().replaceAll("\r", "").trim();
  }

  // Recién arrancado, el emulador puede cortar la conexión de adb unos segundos
  // y "adb root" falla con "closed". Se espera a que adbd responda como root.
  async serRoot() {
    const limite = Date.now() + 60_000;
    for (;;) {
      try {
        this.adb(["root"], { timeout: 10_000 });
        this.adb(["wait-for-device"], { timeout: 10_000 });
        const uid = this.shell("id -u", { timeout: 10_000 });
        if (uid === "0") return;
        throw new Error(`adbd responde con uid ${uid}`);
      } catch (error) {
        if (Date.now() > limite) throw new Error(`adb no llega a root en 60 s: ${error.message}`, { cause: error });
        console.log(`adb todavía no es root: ${error.message.trim().replaceAll("\n", " ")}`);
        await esperar(1000);
      }
    }
  }

  async preparar() {
    await this.serRoot();
    for (const escala of ["window_animation_scale", "transition_animation_scale", "animator_duration_scale"]) {
      this.shell(`settings put global ${escala} 0`);
    }
    // Un aviso de otra app ("System UI no responde") taparía la nuestra.
    this.shell("settings put global hide_error_dialogs 1");
    this.shell("settings put secure show_ime_with_hard_keyboard 0");
    this.shell("svc power stayon true");
    this.shell("input keyevent KEYCODE_WAKEUP");
    this.shell("wm dismiss-keyguard");
    this.medirBarra(NAVEGACION.botones);
    this.shell("logcat -G 16M");
    this.shell("logcat -c");
    const salida = openSync(this.rutaLog, "w");
    this.logcat = spawn("adb", ["logcat", "-v", "threadtime", "-b", "main,system,crash"], { stdio: ["ignore", salida, "ignore"] });
    closeSync(salida);
  }

  medirBarra(navegacion) {
    const alto = Number(this.shell("wm size").match(/x(\d+)\s*$/)[1]);
    const densidad = Number(this.shell("wm density").match(/(\d+)\s*$/)[1]);
    this.densidad = densidad;
    this.inicioBarra = Math.floor(alto - (navegacion.alto * densidad) / 160);
  }

  // Cambia la configuración del sistema: después hay que abrir la app de nuevo.
  async ponerNavegacion(nombre) {
    const navegacion = NAVEGACION[nombre];
    this.parar();
    this.shell(`cmd overlay enable-exclusive --category ${navegacion.paquete}`);
    for (let i = 0; this.shell("settings get secure navigation_mode") !== navegacion.modo; i += 1) {
      if (i === 20) throw new Error(`El emulador no pasa a la navegación con ${nombre}`);
      await esperar(500);
    }
    this.medirBarra(navegacion);
  }

  cerrar() {
    this.logcat?.kill();
  }

  instalar(apk) {
    this.adb(["install", "-r", apk], { timeout: 300_000 });
  }

  // La app sigue el idioma del sistema, y borrar sus datos lo devuelve al del
  // emulador, que está en inglés.
  ponerEnEspanol() {
    this.shell(`cmd locale set-app-locales ${this.paquete} --user 0 --locales es-ES`);
  }

  pidActual() {
    try {
      return this.shell(`pidof ${this.paquete}`) || null;
    } catch {
      return null;
    }
  }

  parar() {
    this.pid = null;
    this.shell(`am force-stop ${this.paquete}`);
  }

  // Siempre en frío. Con un enlace, como si lo abriera otra app.
  async abrir(enlace) {
    this.parar();
    const destino = enlace
      ? `-a android.intent.action.VIEW -c android.intent.category.BROWSABLE -d '${enlace}' ${this.paquete}`
      : `-a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n ${this.paquete}/.MainActivity`;
    const salida = this.shell(`am start -W ${destino}`, { timeout: 120_000 });
    if (/^Error/m.test(salida)) throw new Error(`No se ha podido abrir la app: ${salida}`);
    this.pid = this.pidActual();
    if (!this.pid) {
      // Si la causa está en logcat, el error la dice.
      await esperar(1000);
      this.comprobarSalud();
      throw new Error("La app se ha cerrado al arrancar");
    }
  }

  comprobarSalud() {
    const fallos = fallosDeLaApp(readFileSync(this.rutaLog, "utf8").slice(this.logVisto), this.paquete);
    if (fallos.length > 0) throw new Error(`Fallo de la app en logcat:\n${fallos.slice(0, 5).join("\n")}`);
    if (this.pid && this.pidActual() !== this.pid) throw new Error("La app se ha cerrado");
  }

  // Después de un fallo ya anotado, para no volver a contarlo en otro paso.
  olvidarLog() {
    this.logVisto = readFileSync(this.rutaLog, "utf8").length;
  }

  // uiautomator falla mientras algo se mueve en la pantalla: se da por vacía y
  // quien espera un texto vuelve a mirar.
  volcado() {
    try {
      const xml = this.adb(["exec-out", "uiautomator", "dump", "/dev/tty"], { timeout: 30_000 }).toString();
      return xml.includes("</hierarchy>") ? xml.slice(0, xml.indexOf("</hierarchy>") + 12) : "";
    } catch {
      return "";
    }
  }

  pantalla() {
    return leerPantalla(this.volcado());
  }

  // Mira la pantalla hasta que `condicion` devuelve algo.
  async hasta(descripcion, condicion, segundos = 30) {
    const limite = Date.now() + segundos * 1000;
    for (;;) {
      const p = this.pantalla();
      const encontrado = condicion(p);
      if (encontrado) return encontrado;
      this.comprobarSalud();
      // Un aviso de "no responde" que saliera antes de desactivarlos tapa la
      // app. Si fuera el de la app, comprobarSalud lo habría visto en logcat.
      const esperarAviso = porId(p, "android:id/aerr_wait");
      if (esperarAviso) {
        console.log(`Aviso del sistema cerrado: ${porId(p, "android:id/alertTitle")?.texto}`);
        this.pulsarNodo(esperarAviso);
      }
      if (Date.now() > limite) throw new Error(`No aparece en ${segundos} s: ${descripcion}`);
      await esperar(500);
    }
  }

  ver(patron, segundos) {
    return this.hasta(String(patron), (p) => buscar(p, patron), segundos);
  }

  comprobarALaVista(descripcion, nodo) {
    if (tapado(nodo, this.inicioBarra)) {
      throw new Error(`La barra de navegación tapa ${descripcion}: acaba en y=${nodo.boton?.y2 ?? nodo.y2} y la barra empieza en y=${this.inicioBarra}`);
    }
  }

  pulsarNodo(nodo) {
    const punto = puntoDePulsacion(nodo, this.inicioBarra);
    if (!punto) throw new Error(`Tapado por la barra de navegación: ${nodo.texto || nodo.desc || nodo.id}`);
    this.shell(`input tap ${punto.x} ${punto.y}`);
  }

  async pulsar(patron, segundos) {
    this.pulsarNodo(await this.ver(patron, segundos));
  }

  async pulsarSi(descripcion, condicion, segundos) {
    this.pulsarNodo(await this.hasta(descripcion, condicion, segundos));
  }

  atras() {
    this.shell("input keyevent KEYCODE_BACK");
  }

  async bajarHasta(patron) {
    for (let i = 0; i < 8; i += 1) {
      const p = this.pantalla();
      const alto = Math.max(0, ...p.map((n) => n.y2));
      const nodo = buscar(p, patron);
      if (nodo && nodo.y < alto * 0.9) return nodo;
      const ancho = Math.max(0, ...p.map((n) => n.x2));
      if (alto) this.shell(`input swipe ${ancho >> 1} ${Math.round(alto * 0.7)} ${ancho >> 1} ${Math.round(alto * 0.4)} 500`);
      await esperar(700);
    }
    throw new Error(`No aparece al bajar: ${patron}`);
  }

  // Desliza el dedo en vertical por el centro. Las alturas, de 0 a 1.
  async deslizar(p, desde, hasta) {
    const [ancho, alto] = [Math.max(...p.map((n) => n.x2)), Math.max(...p.map((n) => n.y2))];
    this.shell(`input swipe ${ancho >> 1} ${Math.round(alto * desde)} ${ancho >> 1} ${Math.round(alto * hasta)} 700`);
    await esperar(700);
  }

  async mantenerPulsado(patron, segundos) {
    const punto = puntoDePulsacion(await this.ver(patron, segundos), this.inicioBarra);
    if (!punto) throw new Error(`Tapado por la barra de navegación: ${patron}`);
    this.shell(`input swipe ${punto.x} ${punto.y} ${punto.x} ${punto.y} 1200`);
  }

  // Escribe y comprueba lo que ha quedado: con campos controlados, React Native
  // puede perder una tecla si el emulador va justo.
  escribir(etiqueta, texto, opciones) {
    return this.escribirEn(`el campo "${etiqueta}"`, (p) => campo(p, etiqueta), texto, opciones);
  }

  // Con borrar, sustituye lo que hubiera en el campo. Un texto largo va en
  // trozos, y cada uno espera a que se vea el anterior: de una vez, un emulador
  // lento pierde el final.
  async escribirEn(descripcion, localizar, texto, { borrar = false } = {}) {
    // Va entre comillas simples en el shell del móvil: ni comillas simples ni %.
    if (!/^[A-Za-z0-9 .,:{}[\]"-]+$/.test(texto)) throw new Error(`Texto no admitido: ${texto}`);
    const mirar = () => this.hasta(descripcion, localizar);
    let leido;
    const quedaEscrito = async (esperado) => {
      for (let i = 0; i < 6; i += 1) {
        await esperar(500);
        leido = (await mirar()).texto;
        // Una contraseña se ve con puntos.
        if (leido === esperado || /^[•*]+$/.test(leido) && leido.length === esperado.length) return true;
      }
      return false;
    };
    for (let intento = 0; intento < 3; intento += 1) {
      const antes = await mirar();
      this.pulsarNodo(antes);
      await esperar(500);
      if (borrar || intento > 0) {
        // Hacia los dos lados: en un campo de varias líneas, el cursor puede
        // quedar en medio.
        const teclas = Math.max(texto.length, antes.texto.length) + 5;
        for (const tecla of ["KEYCODE_DEL", "KEYCODE_FORWARD_DEL"]) {
          this.shell(`input keyevent ${Array(teclas).fill(tecla).join(" ")}`);
        }
      }
      let escrito = "";
      for (const trozo of texto.match(/.{1,20}/g)) {
        this.shell(`input text '${trozo.replaceAll(" ", "%s")}'`);
        if (!await quedaEscrito(escrito + trozo)) break;
        escrito += trozo;
      }
      if (escrito === texto) return;
      console.log(`Intento ${intento + 1} de escribir en ${descripcion}: queda ${JSON.stringify(leido)}`);
    }
    throw new Error(`No se ha podido escribir en ${descripcion}`);
  }

  // Copia la base de la app, con lo último escrito, que puede seguir en el WAL.
  // Devuelve la ruta de la copia.
  traerBase() {
    const origen = `/data/data/${this.paquete}/files/SQLite`;
    const copia = join(process.env.RUNNER_TEMP ?? "/tmp", `android-ci-${this.paquete}.db`);
    for (const sufijo of ["", "-wal", "-shm"]) rmSync(`${copia}${sufijo}`, { force: true });
    this.adb(["pull", `${origen}/tripplanner.db`, copia]);
    if (this.shell(`ls ${origen}`).split("\n").includes("tripplanner.db-wal")) {
      this.adb(["pull", `${origen}/tripplanner.db-wal`, `${copia}-wal`]);
    }
    return copia;
  }

  // Da a `hacer` una copia de la base abierta, y su ruta.
  conLaBase(hacer) {
    const copia = this.traerBase();
    const base = new DatabaseSync(copia);
    try {
      return hacer(base, copia);
    } finally {
      base.close();
    }
  }

  // Con la app parada. Se escribe dentro del fichero que ya hay, para que
  // conserve su dueño y su etiqueta de SELinux.
  llevarBase(copia) {
    const destino = `/data/data/${this.paquete}/files/SQLite/tripplanner.db`;
    const temporal = "/data/local/tmp/android-ci.db";
    this.adb(["push", copia, temporal]);
    this.shell(`cat ${temporal} > ${destino} && rm -f ${destino}-wal ${destino}-shm ${temporal}`);
  }

  // Sin animación de por medio: hay que abrir la app después.
  ponerTema(tema) {
    this.parar();
    this.shell(`cmd uimode night ${tema === "oscuro" ? "yes" : "no"}`);
  }

  // La misma pantalla en las dos versiones, con nombres que se emparejan solos.
  capturarPareja(pantalla, tema, version) {
    const carpeta = join(this.resultados, "comparar");
    mkdirSync(carpeta, { recursive: true });
    writeFileSync(join(carpeta, `${pantalla}-${tema}-${version}.png`), this.adb(["exec-out", "screencap", "-p"]));
  }

  capturar(nombre) {
    this.capturas += 1;
    const base = join(this.resultados, `${String(this.capturas).padStart(2, "0")}-${nombre}`);
    writeFileSync(`${base}.png`, this.adb(["exec-out", "screencap", "-p"]));
    return base;
  }
}
