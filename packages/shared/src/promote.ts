// Rules shared by the API and the web app for links that earn money and for words that trigger a reply.
/** True when a reader is told that the writer earns from the post. */
export const hasAdLabel = (text: string) => /#(ad|ads|advert|affiliate|sponsored)(?![\p{L}\p{N}_])|\b(affiliate link|paid partnership|sponsored|advertisement)\b/iu.test(text);

/** Longer comments are conversation, not a request for the link. */
export const KEYWORD_MAX_WORDS = 8;
/** The word on its own or in a short comment: "AI", "ai please!", never the "ai" in "said". */
export function asksFor(word: string, comment: string): boolean {
  const words: string[] = comment.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return words.length <= KEYWORD_MAX_WORDS && words.includes(word.toLowerCase());
}
