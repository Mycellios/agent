// X replies: reads a page the person already has open and never touches it. These are pure functions
// over a document, shared by the content script and its tests. They click, type and post nothing.
(() => {
  const ns = (globalThis.__mycelliosX ??= {});
  const { selectors, limits } = ns;
  const TWITTER_EPOCH = 1288834974657n;

  const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const MENTION = () =>
    new RegExp(`(^|[^\\w@])${escape(ns.HANDLE)}(?![\\w])`, "gi");

  /** Whether the reply text names the configured handle as a word of its own. */
  ns.mentionsHandle = (value) => typeof value === "string" && MENTION().test(value);
  /** The reply without the mention, whitespace collapsed to what the person wrote. */
  ns.stripMention = (value) =>
    String(value ?? "")
      .replace(MENTION(), "$1")
      .replace(/[ \t ]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

  /** An ISO time from a post's status id: the id is a snowflake whose high bits are milliseconds. */
  ns.snowflakeTime = (id) => {
    try {
      if (!/^\d{1,24}$/.test(id)) return undefined;
      return new Date(Number((BigInt(id) >> 22n) + TWITTER_EPOCH)).toISOString();
    } catch {
      return undefined;
    }
  };

  /** One accepted capture per message, page and post for five minutes. */
  ns.createDedupe = (now = Date.now, ttl = limits.dedupeMs) => {
    const seen = new Map();
    return {
      /** True when this capture repeats a recent one; otherwise records it. */
      repeated(key) {
        const at = now();
        for (const [entry, until] of seen) if (until <= at) seen.delete(entry);
        if (seen.has(key)) return true;
        seen.set(key, at + ttl);
        return false;
      },
    };
  };

  function plain(node) {
    let out = "";
    for (const child of node.childNodes) {
      if (child.nodeType === 3) out += child.data;
      else if (child.nodeType === 1) {
        const tag = child.tagName;
        if (tag === "IMG") out += child.getAttribute("alt") ?? "";
        else if (tag === "BR") out += "\n";
        else out += plain(child);
      }
    }
    return out;
  }
  const clean = (value) => value.replace(/ /g, " ").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const ownedBy = (element, article) => element.closest(selectors.post) === article && !element.closest(selectors.quoteCard);

  function statusOf(article, base) {
    for (const link of article.querySelectorAll(selectors.statusLink)) {
      if (!link.querySelector(selectors.time) || link.closest(selectors.quoteCard)) continue;
      const match = /^\/([^/]+)\/status\/(\d+)/.exec(new URL(link.getAttribute("href") ?? "", base).pathname);
      if (match) return { handle: match[1], id: match[2], link };
    }
    return null;
  }

  function pictureUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== "https:" || url.hostname !== "pbs.twimg.com") return null;
      if (/^\/(profile_images|emoji|profile_banners)\//.test(url.pathname)) return null;
      return url.toString();
    } catch {
      return null;
    }
  }

  /** One post: author, time, address, text and picture addresses. Null when it has none of them. */
  ns.readPost = (article, base = "https://x.com/") => {
    const status = statusOf(article, base);
    const author = [...article.querySelectorAll(selectors.author)].find((node) => ownedBy(node, article));
    let handle = status?.handle ?? "";
    let name = "";
    if (author) {
      for (const link of author.querySelectorAll("a")) {
        const label = clean(plain(link));
        if (label.startsWith("@")) handle ||= label.slice(1);
        else if (!name && label) name = label;
      }
      const spans = clean(plain(author));
      handle ||= /@(\w{1,15})/.exec(spans)?.[1] ?? "";
      name ||= spans.split("@")[0]?.trim() ?? "";
    }
    const body = [...article.querySelectorAll(selectors.postText)].find((node) => ownedBy(node, article));
    const text = body ? clean(plain(body)) : "";
    const media = [];
    for (const node of article.querySelectorAll(selectors.picture)) {
      if (!ownedBy(node, article)) continue;
      const url = pictureUrl(node.getAttribute("src") ?? node.getAttribute("poster") ?? "");
      if (url && !media.includes(url)) media.push(url);
    }
    if (!text && !media.length && !status) return null;
    const datetime = status?.link.querySelector(selectors.time)?.getAttribute("datetime");
    const time = datetime && !Number.isNaN(Date.parse(datetime))
      ? new Date(datetime).toISOString()
      : status ? ns.snowflakeTime(status.id) : undefined;
    const origin = new URL(base).origin;
    return {
      ...(status ? { id: status.id } : {}),
      name: name.slice(0, 200),
      handle: handle.slice(0, 15),
      ...(time ? { time } : {}),
      ...(status ? { url: `${origin}/${status.handle}/status/${status.id}` } : {}),
      text,
      media,
    };
  };

  /** The text of a long-form article on the page, when the page is one. */
  ns.readArticle = (doc) => {
    const title = doc.querySelector(selectors.articleTitle);
    const body = doc.querySelector(selectors.articleBody);
    if (!body) return "";
    return clean([title ? plain(title) : "", plain(body)].filter(Boolean).join("\n\n"));
  };

  /**
   * The post a composer answers and the posts around it. In a reply dialog the answered post is the
   * last one in the dialog; on a status page it is the post the address names.
   */
  ns.findAnswered = (composer, doc, base) => {
    const dialog = composer.closest(selectors.dialog);
    const everyPost = [...doc.querySelectorAll(selectors.post)];
    const pagePosts = everyPost.filter((article) => !article.closest(selectors.dialog));
    const pageId = /\/status\/(\d+)/.exec(new URL(base).pathname)?.[1];
    const idOf = (article) => statusOf(article, base)?.id;
    if (dialog) {
      const inside = [...dialog.querySelectorAll(selectors.post)];
      const answered = inside.at(-1);
      if (!answered) return null;
      const onPage = pagePosts.findIndex((article) => idOf(article) && idOf(article) === idOf(answered));
      if (onPage >= 0) return { answered: pagePosts[onPage], before: pagePosts.slice(0, onPage), after: pagePosts.slice(onPage + 1) };
      return { answered, before: inside.slice(0, -1), after: [] };
    }
    const index = pageId ? pagePosts.findIndex((article) => idOf(article) === pageId) : -1;
    if (index < 0) return null;
    return { answered: pagePosts[index], before: pagePosts.slice(0, index), after: pagePosts.slice(index + 1) };
  };

  function capPayload(payload) {
    let chars = limits.chars;
    const take = (item, allowance) => {
      const text = item.text.length > allowance ? item.text.slice(0, Math.max(0, allowance)) : item.text;
      chars -= text.length;
      return { ...item, text };
    };
    const post = take(payload.post, chars);
    let article = payload.article ? payload.article.slice(0, Math.floor(chars)) : undefined;
    if (article) chars -= article.length;
    let slots = limits.posts - 1;
    const following = [];
    for (const item of payload.following) {
      if (slots <= 0 || chars <= 0) break;
      following.push(take(item, chars));
      slots -= 1;
    }
    const earlier = [];
    // The posts nearest the answered one matter most; the oldest are the first to go.
    for (const item of [...payload.earlier].reverse()) {
      if (slots <= 0 || chars <= 0) break;
      earlier.unshift(take(item, chars));
      slots -= 1;
    }
    let pictures = limits.media;
    const media = (item) => {
      const kept = item.media.slice(0, Math.max(0, pictures));
      pictures -= kept.length;
      return { ...item, media: kept };
    };
    const capped = { post: media(post), following: following.map(media), earlier: earlier.map(media) };
    if (article === "") article = undefined;
    return { ...payload, ...capped, ...(article ? { article } : {}) };
  }

  /** Everything the extension sends for one reply, or null when the composer answers no post. */
  ns.readPayload = ({ composer, document: doc, location: where, text }) => {
    const base = where.href;
    const found = ns.findAnswered(composer, doc, base);
    if (!found) return null;
    const post = ns.readPost(found.answered, base);
    if (!post) return null;
    const readAll = (articles) => articles.map((article) => ns.readPost(article, base)).filter(Boolean);
    const sameAuthor = [];
    for (const item of readAll(found.after)) {
      if (!post.handle || item.handle.toLowerCase() !== post.handle.toLowerCase()) break;
      sameAuthor.push(item);
    }
    const article = ns.readArticle(doc);
    const page = new URL(base);
    return capPayload({
      message: ns.stripMention(text).slice(0, limits.message),
      url: `${page.origin}${page.pathname}`,
      post,
      earlier: readAll(found.before),
      following: sameAuthor,
      ...(article ? { article } : {}),
    });
  };

  /** The key one capture is deduplicated by: what was written, where, and which post it answers. */
  ns.dedupeKey = (payload) => [payload.message, payload.url, payload.post.id ?? payload.post.url ?? ""].join("\u0000");
})();
