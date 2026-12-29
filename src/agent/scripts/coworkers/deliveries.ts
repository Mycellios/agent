import type { Job } from "./pilot.js";

type For<P extends Job["perfil"]> = Extract<Job, { perfil: P }>;

function commercial({ hechos, criterios }: For<"comercial">) {
  const { servicio, personas, plazo_dias, decide } = hechos;
  const { servicios, minimo_personas, maximo_dias } = criterios;
  const questions = {
    servicio: "¿Qué actividad les interesa?",
    personas: "¿Cuántas personas participarían?",
    plazo_dias: "¿Dentro de cuántos días sería?",
    decide: "¿Quién toma la decisión?",
  };
  const faltan = (Object.keys(questions) as (keyof typeof questions)[]).filter(
    (key) => hechos[key] === null,
  );
  const base = { perfil: "comercial", faltan, borrador: null } as const;
  if (servicio && !servicios.includes(servicio)) {
    return {
      ...base,
      clasificacion: "fuera_de_alcance",
      motivo: "El servicio solicitado no figura en el catálogo de la empresa.",
      siguiente_paso: "Revisar el encaje antes de archivar. No preparar una oferta.",
    };
  }
  if (!servicio || personas === null || plazo_dias === null || decide === null) {
    return {
      ...base,
      clasificacion: "completar",
      motivo: "Faltan datos para decidir la prioridad.",
      siguiente_paso: faltan.map((field) => questions[field]).join(" "),
    };
  }
  const priority = decide && personas >= minimo_personas && plazo_dias <= maximo_dias;
  const reason = [
    `Solicitud de ${servicio.replaceAll("_", " ")} para ${personas} personas (mínimo ${minimo_personas}).`,
    `Plazo de ${plazo_dias} días (máximo ${maximo_dias}).`,
    decide ? "Quien consulta puede decidir." : "La decisión corresponde a otra persona.",
  ];
  return {
    ...base,
    clasificacion: priority ? "priorizar" : "seguimiento",
    motivo: reason.join(" "),
    siguiente_paso: priority
      ? "Revisar el formato con dirección comercial antes de preparar una propuesta."
      : "Revisar el criterio que queda fuera del objetivo y decidir si conviene retomar el caso.",
  };
}

const destinations = {
  habitacion: [
    "alojamiento.solicitud_habitacion",
    "recepcion",
    "Revisar la petición de alojamiento con recepción.",
  ],
  factura: [
    "administracion.factura",
    "facturacion",
    "Contrastar la factura con el documento original antes de proponer cambios.",
  ],
  otra: ["revision.manual", "supervision", "Separar o aclarar las peticiones antes de asignarlas."],
} as const;

function admin({ hechos }: For<"administracion">) {
  const { peticiones, comensales, hora_local, fecha } = hechos;
  const request = peticiones.length === 1 ? peticiones[0] : undefined;
  const base = {
    perfil: "administracion",
    disponibilidad: null,
    precio: null,
    reserva: null,
  } as const;
  if (request !== "mesa") {
    const [categoria, destino_propuesto, siguiente_paso] = destinations[request ?? "otra"];
    return {
      ...base,
      categoria,
      destino_propuesto,
      siguiente_paso,
      motivo: "Esta solicitud requiere revisión fuera del circuito de mesas.",
      comensales: null,
      hora_local: null,
      fecha: null,
      faltan: [],
      borrador: null,
    };
  }
  const questions = {
    fecha: "¿Para qué día les gustaría venir?",
    hora_local: "¿A qué hora?",
    comensales: "¿Cuántas personas serán?",
  };
  const faltan = (Object.keys(questions) as (keyof typeof questions)[]).filter(
    (key) => hechos[key] === null,
  );
  const details = [
    comensales && (comensales === 1 ? "para una persona" : `para ${comensales} personas`),
    fecha && `el ${fecha.split("-").reverse().join("/")}`,
    hora_local && `a las ${hora_local}`,
  ]
    .filter(Boolean)
    .join(" ");
  const question = faltan.map((field) => questions[field]).join(" ");
  const borrador = [
    `Gracias por su solicitud de mesa${details ? ` ${details}` : ""}.`,
    question,
    "El equipo del restaurante tendrá que comprobar la disponibilidad.",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    ...base,
    categoria: "restaurante.solicitud_mesa",
    comensales,
    hora_local,
    fecha,
    destino_propuesto: "responsable_restaurante",
    faltan,
    borrador,
    motivo: "La petición se refiere a una mesa del restaurante.",
    siguiente_paso: faltan.length
      ? "Revisar el borrador y esperar los datos que faltan antes de proponer el traslado."
      : "Revisar la solicitud completa y decidir si se traslada al restaurante.",
  };
}

function social({ caso, canal, canales, ficha }: For<"redes">) {
  const allowed = canales.includes(canal);
  const faltan = [...(allowed ? [] : ["canal_permitido"]), ...(ficha ? [] : ["ficha_aprobada"])];
  const base = { perfil: "redes", canal, faltan } as const;
  if (!ficha || !allowed) {
    return {
      ...base,
      decision: "revisar",
      fuentes: [caso],
      borrador: null,
      visual: null,
      motivo: "La petición no cumple los requisitos para preparar una publicación.",
      siguiente_paso: [
        !allowed && "Elegir un canal permitido.",
        !ficha && "Solicitar una ficha de marca aprobada.",
      ]
        .filter(Boolean)
        .join(" "),
    };
  }
  return {
    ...base,
    decision: "proponer",
    fuentes: [caso, ficha.id],
    motivo: `Presentar una actividad o espacio para ${ficha.publico} en ${canal}.`,
    borrador: `${ficha.hecho}\n\n${ficha.invitacion}`,
    visual: ficha.imagen,
    siguiente_paso:
      "Revisar texto, derechos de la imagen y canal con la persona responsable de marca.",
  };
}

/** A reproducible baseline over operator-annotated facts. It does not interpret prose. */
export function draft(job: Job) {
  const header = {
    empresa: job.empresa,
    caso: job.caso,
    responsable: job.responsable,
    estado: "pendiente_revision_humana",
    fuentes: [job.caso],
  } as const;
  switch (job.perfil) {
    case "comercial":
      return { ...header, ...commercial(job) };
    case "administracion":
      return { ...header, ...admin(job) };
    case "redes":
      return { ...header, ...social(job) };
  }
}

export type Delivery = ReturnType<typeof draft>;
