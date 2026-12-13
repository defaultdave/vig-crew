/** The number of whitespace-separated words in `text`; 0 for an empty or all-whitespace string. */
export function countWords(text) {
  const trimmed = text.trim();
  return trimmed === '' ? 0 : trimmed.split(/\s+/).length;
}
