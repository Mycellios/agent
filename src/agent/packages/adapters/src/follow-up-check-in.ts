import { localClock } from "@mycellios/core";

type Plan = { title: string; due: Date; source: string };

const spanish = /¿|\b(?:tengo que|debo|necesito|me toca|voy a|hoy|mañana|a las)\b/iu;
const portuguese = /\b(?:preciso|tenho que|amanhã|hoje)\b/iu;
const spanishPlan = /^(?:tengo que|debo|necesito|me toca|voy a)\s+(.+)$/iu;
const portuguesePlan = /^(?:preciso|tenho que)\s+(.+)$/iu;
const englishPlan = /^i (?:must|need to|have to|will)\s+(.+)$/iu;
const timeSuffix =
  /\s+(?:(?:el|on|by)\s+)?(?:(?:hoy|mañana|today|tomorrow|hoje|amanhã|\d{4}-\d\d-\d\d)\s+)?(?:a las?|at|às|as)\s+\d{1,2}(?::\d\d)?(?:\s*[ap]m)?[.! ]*$/iu;

function proposal(title: string) {
  // Reviewed questions are already concrete proposals. Local plans have the
  // owner's first-person wording, so adapt those into an offer of help.
  const task = title.replace(timeSuffix, "").replace(/[.! ]+$/u, "");
  const es = spanishPlan.exec(task)?.[1];
  if (es) {
    const delivery = /^(?:enviar|mandar)\s+(.+)$/iu.exec(es)?.[1];
    return delivery ? `¿Revisamos ${delivery} antes del envío?` : `¿Te ayudo a ${es}?`;
  }
  const pt = portuguesePlan.exec(task)?.[1];
  if (pt) return `Quer ajuda para ${pt}?`;
  const en = englishPlan.exec(task)?.[1];
  if (en) {
    const delivery = /^send\s+(.+)$/iu.exec(en)?.[1];
    return delivery
      ? `Shall we review ${delivery} before you send it?`
      : `Would you like help to ${en}?`;
  }
  return title;
}

/** Compose from already-reviewed private plans, without any model or tool call. */
export function followUpCheckIn(plans: Plan[], now: Date, zone: string) {
  const day = localClock(now, zone)?.date;
  const context = plans[0] ? plans[0].title + " " + plans[0].source : "";
  const intro = spanish.test(context)
    ? "Te propongo cómo avanzar con lo que tienes pendiente."
    : portuguese.test(context)
      ? "Tenho uma sugestão para o que ficou pendente."
      : "I have a suggestion for what’s coming up.";
  const lines = plans.map(({ title, due }) => {
    const clock = localClock(due, zone);
    if (!clock) return `- ${proposal(title)}`;
    const hours = String(Math.floor(clock.minutes / 60)).padStart(2, "0");
    const minutes = String(clock.minutes % 60).padStart(2, "0");
    const date = clock.date === day ? "" : clock.date + " ";
    return `- ${date}${hours}:${minutes} · ${proposal(title)}`;
  });
  return [intro, lines.join("\n")].join("\n\n");
}
