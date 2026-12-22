/**
 * Public X/Twitter links in the person's own message (NOD-12215). A turn that brings one always
 * carries the x-content skill, so the Mico reads the post instead of an x.com page that only shows
 * a sign-in wall. This module never touches the network: it recognizes the links and names the
 * addresses web_fetch may read, through that tool's ordinary site approval.
 */

const X_HOSTS = new Set([
  "x.com",
  "www.x.com",
  "mobile.x.com",
  "twitter.com",
  "www.twitter.com",
  "mobile.twitter.com",
]);
const API = "https://api.fxtwitter.com/2";
/** Links read for one message; the rest are only counted, so a pasted newsletter stays bounded. */
export const MAX_X_CONTENT_TARGETS = 5;

export interface XContentTarget {
  kind: "post" | "article" | "profile";
  /** Rebuilt from the id or handle alone: a link's query, fragment and credentials never travel. */
  url: string;
  fetchUrls: string[];
  /** Set for a direct article link. X numbers articles apart from posts, so it is never a post id. */
  articleId?: string;
}

/** First path segments that are X's own pages (several of them private), never a person's handle. */
const RESERVED = new Set([
  "about", "account", "bookmarks", "compose", "download", "explore", "following", "hashtag", "help",
  "home", "i", "intent", "jobs", "lists", "login", "logout", "messages", "notifications", "oauth",
  "privacy", "search", "settings", "share", "signup", "tos",
]);
const PROFILE_TABS = new Set(["with_replies", "media", "highlights"]);
const HANDLE = /^[A-Za-z0-9_]{1,15}$/;
const ID = /^\d{1,20}$/;

// A whole address is taken at once, so an X link inside another site's query is never picked up.
// Without a scheme only a standalone x.com/… or twitter.com/… counts, never notx.com or an email.
const LINK =
  /(?<![\p{L}\p{N}_=/%&?#@])https?:\/\/[^\s<>"'`()[\]{}|\\^,;«»“”‘’]+|(?<![\p{L}\p{N}_=/%&?#@.:-])(?:www\.|mobile\.)?(?:x|twitter)\.com\/[^\s<>"'`()[\]{}|\\^,;«»“”‘’]+/giu;

function targetFor(link: string): XContentTarget | undefined {
  let url: URL;
  try {
    const address = link.replace(/[.!?:…*~]+$/u, "");
    url = new URL(/^https?:/i.test(address) ? address : `https://${address}`);
  } catch {
    return undefined;
  }
  if (!X_HOSTS.has(url.hostname) || url.port || url.username || url.password) return undefined;
  const path = url.pathname.split("/").filter(Boolean);
  const [first = "", second = "", third = ""] = path;
  const section = second.toLowerCase();

  // x.com/i/status/ID, x.com/i/web/status/ID and x.com/i/article/ID name no author.
  if (first.toLowerCase() === "i") {
    const [kind, id = ""] = section === "web" ? [third.toLowerCase(), path[3]] : [section, third];
    if (!ID.test(id)) return undefined;
    if (kind === "status") return post("i", id);
    return kind === "article"
      ? { kind: "article", url: `https://x.com/i/article/${id}`, articleId: id, fetchUrls: [] }
      : undefined;
  }
  if (!HANDLE.test(first) || RESERVED.has(first.toLowerCase())) return undefined;
  if (section === "status" || section === "statuses") return ID.test(third) ? post(first, third) : undefined;
  if (section === "article" && ID.test(third)) {
    return {
      kind: "article",
      url: `https://x.com/${first}/article/${third}`,
      articleId: third,
      fetchUrls: [`${API}/profile/${first}/articles?count=20`],
    };
  }
  if (section === "articles") {
    return {
      kind: "profile",
      url: `https://x.com/${first}/articles`,
      fetchUrls: [`${API}/profile/${first}/articles?count=20`],
    };
  }
  if (section && !PROFILE_TABS.has(section)) return undefined;
  return {
    kind: "profile",
    url: `https://x.com/${first}`,
    fetchUrls: [`${API}/profile/${first}`, `${API}/profile/${first}/statuses`],
  };
}

function post(handle: string, id: string): XContentTarget {
  return { kind: "post", url: `https://x.com/${handle}/status/${id}`, fetchUrls: [`${API}/status/${id}`] };
}

/** The distinct public posts, articles and profiles linked in a text, in order. */
export function xContentTargets(text: string): XContentTarget[] {
  // A pasted code sample (a footer with a social link) is not a request to read X.
  const prose = text.replace(/```[\s\S]*?(?:```|$)/g, " ");
  const targets = new Map<string, XContentTarget>();
  for (const [link] of prose.matchAll(LINK)) {
    const target = targetFor(link);
    // One post keeps one entry whatever handle or host its links use.
    const key = target?.kind === "post" ? target.fetchUrls[0]! : target?.url.toLowerCase();
    if (target && key && !targets.has(key)) targets.set(key, target);
  }
  return [...targets.values()];
}

const EN_OBJECT =
  String.raw`(?:anything(?!\s+(?:else|more|but|except|other|besides|apart))|links?|urls?|posts?|tweets?|threads?|articles?|profiles?|pages?|it|them|this|that|these|those|x|twitter|fxtwitter|(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com)`;
const EN_VERB = "(?:open|read|fetch|visit|follow|click|check|load|access|browse|use|look at|look up|go to)";
const ES_OBJECT =
  String.raw`(?:nada(?!\s+(?:m[aá]s|salvo|excepto|menos|que no sea))|enlaces?|links?|urls?|posts?|publicaci[oó]n(?:es)?|tuits?|tweets?|hilos?|art[ií]culos?|perfil(?:es)?|p[aá]ginas?|est[aeo]s?|es[aeo]s?|x|twitter|fxtwitter|(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com)`;
const ES_VERB =
  "(?:abr(?:as|a|áis|an|ir)|le(?:as|a|áis|an|er)|consult(?:es|e|éis|en|ar)|visit(?:es|e|éis|en|ar)|sig(?:as|a|áis|an)|seguir|entr(?:es|e|éis|en|ar)|cargu(?:es|e|éis|en)|cargar|mir(?:es|e|éis|en|ar)|acced(?:as|a|áis|an|er)|descargu(?:es|e|éis|en)|descargar|us(?:es|e|éis|en|ar))";
// "Just save the link" asks for its address, unless the same request goes on to need the content.
const EN_KEEP = "(?:save|store|keep|bookmark|note(?: down)?|write down|copy|forward|send|share)";
const EN_ADDRESS = String.raw`(?:(?:the|this|that|these|those|my)\s+)?(?:x\s+|twitter\s+)?(?:links?|urls?|address(?:es)?)`;
const EN_THEN_READ = String.raw`(?!\s*,?\s*(?:if|(?:and|then|but)\s+(?:then\s+)?(?:read|open|summari[sz]e|tell|explain|translate|check|analy[sz]e|review|describe))(?![\p{L}\p{N}_]))`;
const ES_KEEP =
  "(?:gu[aá]rd(?:a|as|e|es|ar|en)|ap[uú]nt(?:a|as|e|es|ar|en)|an[oó]t(?:a|as|e|es|ar|en)|c[oó]pi(?:a|as|e|es|ar|en)|almac[eé]n(?:a|as|e|es|ar|en)|reenv[ií](?:a|as|e|es|ar|en)|env[ií](?:a|as|e|es|ar|en)|m[aá]nd(?:a|as|e|es|ar|en)|p[aá]s(?:a|as|e|es|ar|en))(?:me|le|les|nos)?";
const ES_ADDRESS = String.raw`(?:(?:el|la|los|las|est[aeo]s?|es[aeo]s?|mi|mis)\s+)?(?:enlaces?|links?|urls?|direcci[oó]n(?:es)?)`;
const ES_ONLY = String.raw`(?:s[oó]lo|solamente|[uú]nicamente|(?:lim[ií]tate|limitarte)\s+a)`;
const ES_THEN_READ = String.raw`(?!\s*,?\s*(?:si|cuando|(?:y|pero|e)\s+(?:luego\s+|despu[eé]s\s+)?(?:l[eé]e|[aá]bre|res[uú]me|dime|expl[ií]ca|trad[uú]ce|anal[ií]za|rev[ií]sa|cu[eé]nta|descr[ií]be)\p{L}*)(?![\p{L}\p{N}_]))`;
// Only instructions to the Mico count: "I can't open the link", "no puedo abrir el enlace" and
// "no quiero leer el hilo, resúmelo" are the most ordinary reasons to ask for the content.
const OPT_OUTS = [
  new RegExp(
    String.raw`(?<!\b(?:i|we|they)\s)\b(?:do not|don't|dont|never|no need to|please avoid)\s+(?:(?:need|have|try|bother) to\s+)?${EN_VERB}\s+(?:(?:the|my|any|either|up|on|in|to)\s+){0,2}${EN_OBJECT}(?![\p{L}\p{N}_])`,
    "iu",
  ),
  new RegExp(
    String.raw`\b(?:i|we)\s+(?:do not|don't|dont)\s+(?:want|need)\s+you\s+to\s+${EN_VERB}(?![\p{L}\p{N}_])`,
    "iu",
  ),
  new RegExp(
    String.raw`\bwithout\s+(?:opening|reading|fetching|visiting|following|clicking|loading|accessing|using)\s+(?:(?:the|my|any|on)\s+){0,2}${EN_OBJECT}(?![\p{L}\p{N}_])`,
    "iu",
  ),
  new RegExp(
    String.raw`(?<![\p{L}\p{N}_])(?:no|nunca|sin|evita)\s+(?:(?:hace falta|es necesario|necesitas|tienes|hay|debes|quiero|necesito)\s+que\s+)?(?:(?:lo|la|los|las)\s+${ES_VERB}|(?<!(?:quiero|necesito)\s)${ES_VERB}(?:l[ao]s?(?![\p{L}])|\s+(?:(?:el|la|los|las|mi|mis|en|a|al|ning[uú]n|ninguna)\s+){0,2}${ES_OBJECT}))(?![\p{L}\p{N}_])`,
    "iu",
  ),
  new RegExp(
    String.raw`(?<![\p{L}\p{N}_])no\s+(?:hace falta|es necesario|necesitas|debes)\s+${ES_VERB}(?:l[ao]s?)?(?![\p{L}\p{N}_])`,
    "iu",
  ),
  /(?<![\p{L}\p{N}_])(?:open|read|fetch|visit|load)\s+nothing(?!\s+(?:else|more|but|except|other|besides|apart))(?![\p{L}\p{N}_])/iu,
  new RegExp(
    String.raw`(?<!\b(?:not|don't|dont)\s)\b(?:just|only)\s+${EN_KEEP}\s+(?:${EN_ADDRESS}|it|them|this|these)(?![\p{L}\p{N}_])${EN_THEN_READ}`,
    "iu",
  ),
  new RegExp(
    String.raw`\b${EN_KEEP}\s+(?:(?:just|only)\s+${EN_ADDRESS}(?![\p{L}\p{N}_])${EN_THEN_READ}|${EN_ADDRESS}\s+(?:only|and nothing else)(?![\p{L}\p{N}_]))`,
    "iu",
  ),
  new RegExp(
    String.raw`(?<!(?<![\p{L}\p{N}_])no\s)(?<![\p{L}\p{N}_])${ES_ONLY}\s+(?:quiero que\s+)?${ES_KEEP}(?:l[ao]s?|\s+${ES_ADDRESS})(?![\p{L}\p{N}_])${ES_THEN_READ}`,
    "iu",
  ),
  new RegExp(
    String.raw`(?<![\p{L}\p{N}_])(?<!(?<![\p{L}\p{N}_])no\s)${ES_KEEP}\s+(?:${ES_ONLY}\s+${ES_ADDRESS}(?![\p{L}\p{N}_])${ES_THEN_READ}|${ES_ADDRESS}(?:\s*,|\s+y)?\s+(?:nada m[aá]s|solamente|[uú]nicamente)(?![\p{L}\p{N}_]))`,
    "iu",
  ),
];

/** Whether the person told the Mico not to open what they linked. */
export function declinesXContent(text: string): boolean {
  const plain = text.replace(/[’‘]/g, "'");
  return OPT_OUTS.some((pattern) => pattern.test(plain));
}

function targetLine({ kind, url, articleId, fetchUrls }: XContentTarget): string {
  if (articleId) {
    const listed = fetchUrls[0];
    return listed
      ? `- article ${url} (article id ${articleId}, not a post id: never use it in a /status/ address) → ${listed} ; use only the entry whose article id is ${articleId}. If its text is incomplete, read ${API}/status/POST_ID with that entry's own post id. If no entry matches, say the article could not be verified and is unavailable here`
      : `- article ${url} (article id ${articleId}, not a post id: never use it in a /status/ address) → no address, because the link names no author. Unless another link in this message is a post whose article id is ${articleId}, say the article could not be verified and ask for its author or the post that shares it`;
  }
  const line = `- ${kind} ${url} → ${fetchUrls.join(" , ")}`;
  if (kind !== "post") return line;
  const id = fetchUrls[0]!.split("/").at(-1);
  return `${line} ; only when the request needs the whole thread: ${API}/thread/${id} ; only when it needs the replies: ${API}/conversation/${id}`;
}

/**
 * The x-content steps for one message the person wrote, or undefined when it links nothing public
 * on X or asks to leave the link closed. Only addresses rebuilt from ids and handles are added.
 */
export function xContentProcedure(text: string, skillContent: string | undefined): string | undefined {
  if (!skillContent?.trim()) return undefined;
  const targets = xContentTargets(text);
  if (targets.length === 0 || declinesXContent(text)) return undefined;
  const extra = targets.length - MAX_X_CONTENT_TARGETS;
  return [
    "Use skill: x-content",
    "The person's message links public X/Twitter content. Read it with web_fetch before you answer about it, following the skill below. These are the only addresses to use for these links:",
    ...targets
      .slice(0, MAX_X_CONTENT_TARGETS)
      .map(targetLine),
    ...(extra > 0 ? [`${extra} more X links are not listed. Say so if you leave any of them unread.`] : []),
    "",
    skillContent.trim(),
  ].join("\n");
}
