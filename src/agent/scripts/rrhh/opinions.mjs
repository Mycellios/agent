import { digest, lastWeek } from "./review.mjs";
import { summary } from "./summary.mjs";

const areas = ["costes", "resultados", "organizacion"];
const fields = (row, keys) => row && typeof row === "object" && !Array.isArray(row) &&
  Object.keys(row).length === keys.length && keys.every(key => Object.hasOwn(row,key));

// The operator checks provenance separately. A matching report ID binds content, not authorship.
export function teamReview(report, opinions, now = new Date()) {
  const { reportId, ...body } = report;
  if (digest(body)!==reportId || digest(report.week)!==digest(lastWeek(now)))
    throw Error("Informe alterado o fuera de plazo");
  const seen = new Set();
  const concerns = [];
  for (const item of opinions) {
    if (!fields(item,["reportId","area","checks"]) || item.reportId!==reportId ||
        !areas.includes(item.area) || seen.has(item.area) || !Array.isArray(item.checks) ||
        item.checks.length!==report.proposals.length)
      throw Error("Dictamen incompatible o duplicado");
    seen.add(item.area);
    const indices = new Set();
    for (const check of item.checks) {
      if (!fields(check,["index","finding"]) || !Number.isSafeInteger(check.index) ||
          check.index<0 || check.index>=report.proposals.length || indices.has(check.index) ||
          !["sin_objecion","faltan_datos","revisar"].includes(check.finding))
        throw Error("Comprobación inválida o repetida");
      indices.add(check.index);
      if (check.finding!=="sin_objecion")
        concerns.push({area:item.area,index:check.index,finding:check.finding});
    }
  }
  const missing = areas.filter(area=>!seen.has(area));
  const result = {reportId,missing,concerns,authorshipVerified:false,authorizesExecution:false};
  if (missing.length || concerns.length) return result;
  return {...result, draft:summary(report,now)};
}
