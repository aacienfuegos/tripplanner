import assert from "node:assert/strict";
import { test } from "node:test";
import { Movil } from "./movil.mjs";

// Un campo de texto de mentira. `perder` recorta lo que llega en cada pulsación.
function conCampo(perder = (texto) => texto) {
  const movil = new Movil("com.ejemplo", "/tmp");
  const campo = { texto: "", ordenes: [] };
  movil.pulsarNodo = () => {};
  movil.hasta = async () => ({ texto: campo.texto });
  movil.shell = (orden) => {
    campo.ordenes.push(orden);
    const [, escrito] = orden.match(/^input text '(.*)'$/) ?? [];
    if (escrito !== undefined) campo.texto += perder(escrito.replaceAll("%s", " "));
    else if (orden.startsWith("input keyevent")) campo.texto = "";
  };
  return { movil, campo };
}

test("escribe entero un texto largo aunque de una vez se pierda el final", async () => {
  const { movil, campo } = conCampo((t) => t.slice(0, 30));
  const json = '{"packing":[{"name":"Camisa","category":"Ropa","suitcase":"Mochila roja"}]}';
  await movil.escribirEn("el campo", null, json);
  assert.equal(campo.texto, json);
});

test("si se pierde una tecla, borra y vuelve a escribir", async () => {
  let veces = 0;
  const { movil, campo } = conCampo((t) => (veces++ === 0 ? t.slice(1) : t));
  await movil.escribirEn("el campo", null, "Viaje E2E");
  assert.equal(campo.texto, "Viaje E2E");
  assert.ok(campo.ordenes.some((o) => o.includes("KEYCODE_DEL")));
});

test("no admite lo que el shell del móvil interpretaría", async () => {
  const { movil, campo } = conCampo();
  for (const texto of ["a'b", "$(id)", "a%sb", "a\nb"]) await assert.rejects(movil.escribirEn("el campo", null, texto), /Texto no admitido/);
  assert.deepEqual(campo.ordenes, []);
});
