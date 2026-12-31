// Corre dentro del contenedor: cada tercero resuelve solo a 127.0.0.1 y su fetch se rechaza.
const { lookup } = require("node:dns/promises");

async function main() {
  // Sin esta pareja, un contenedor en el que ningún fetch funciona daría por cortado todo.
  const salud = await fetch(`http://localhost:${process.env.PORT || 3000}/api/health`);
  if (salud.status !== 200) throw new Error(`/api/health responde ${salud.status}`);

  const hosts = process.argv.slice(2);
  if (hosts.length === 0) throw new Error("falta la lista de terceros");
  for (const host of hosts) {
    const direcciones = (await lookup(host, { all: true })).map((d) => d.address);
    if (direcciones.some((d) => d !== "127.0.0.1")) throw new Error(`${host} resuelve a ${direcciones}`);
    const responde = await fetch(`https://${host}/`).then(() => true, () => false);
    if (responde) throw new Error(`${host} sigue respondiendo`);
    console.log(`${host}: fetch rechazado, como se esperaba`);
  }
}

main().catch((error) => {
  console.error(`::error::${error.message}`);
  process.exit(1);
});
