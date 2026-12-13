/**
 * Small text helpers. The testbed scenarios ask agents to add functions here.
 */

/**
 * Collapses runs of whitespace to one space and trims the ends.
 * @param {string} text
 * @returns {string}
 */
export function squish(text) {
  return text.replace(/\s+/g, ' ').trim();
}
