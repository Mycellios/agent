// X replies (specs/composio-x-extension-parity): the only place that knows X's page markup. A
// content script is a classic script, so the three x-*.js files share one namespace in the
// extension's own isolated world. Nothing here is visible to the page.
(() => {
  const ns = (globalThis.__mycelliosX ??= {});
  /** The handle a reply must mention. One constant; the server mirrors it (src/contracts/browser-x.ts). */
  ns.HANDLE = "@mycellios";
  ns.limits = { posts: 25, chars: 25_000, message: 2_000, media: 8, dedupeMs: 5 * 60_000 };
  ns.selectors = {
    // Replying: the editable box and the button that posts it, inline or inside the reply dialog.
    composer: '[data-testid="tweetTextarea_0"], [data-testid^="tweetTextarea_"][contenteditable="true"]',
    replyButton: '[data-testid="tweetButton"], [data-testid="tweetButtonInline"]',
    dialog: '[role="dialog"]',
    // Reading: one post, its text, author, time, pictures and a long-form article.
    post: 'article[data-testid="tweet"]',
    postText: '[data-testid="tweetText"]',
    quoteCard: '[data-testid="quoteTweet"], div[role="link"]',
    author: '[data-testid="User-Name"]',
    statusLink: 'a[href*="/status/"]',
    time: "time[datetime]",
    picture: '[data-testid="tweetPhoto"] img, [data-testid="videoPlayer"] video[poster]',
    articleBody: '[data-testid="twitterArticleRichTextView"], [data-testid="longformRichTextComponent"], [data-testid="twitterArticleReadView"]',
    articleTitle: '[data-testid="twitter-article-title"]',
  };
  // The attribute and values that mark the reply button for the person.
  ns.attribute = "data-mycellios-x";
})();
