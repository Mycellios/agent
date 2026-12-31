import { readFileSync } from "node:fs";
import { openPilot } from "./pilot.js";

export function example(name: string) {
  if (name !== "hotel" && name !== "taller") throw Error("Empresa ficticia desconocida.");
  const source = new URL(`./clientes/${name}.json`, import.meta.url);
  const desk = openPilot(JSON.parse(readFileSync(source, "utf8")));
  if (desk.orders.some((order) => order.ambito.empresa !== name))
    throw Error("La fuente no corresponde a esta empresa.");
  return desk;
}
