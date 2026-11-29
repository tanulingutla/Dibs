/**
 * Plain-language cleanup for AI-written resume bullets. It only replaces or removes wording, never adds
 * facts, so it can run after generation without weakening the honesty checks.
 */

/** Filler verbs/phrases -> plain equivalents. Order matters (longer phrases first). */
const REPLACE: [RegExp, string][] = [
  [/\bplayed a (key|pivotal|crucial|critical|vital) role in\b/gi, "helped with"],
  [/\bwas (instrumental|responsible) (in|for)\b/gi, "worked on"],
  [/\bin order to\b/gi, "to"],
  [/\ba (wide|broad|diverse) (range|variety|array) of\b/gi, "many"],
  [/\bleverag(ed|ing)\b/gi, "used"],
  [/\butiliz(ed|ing)\b/gi, "used"],
  [/\bspearhead(ed|ing)\b/gi, "led"],
  [/\borchestrat(ed|ing)\b/gi, "coordinated"],
  [/\bharness(ed|ing)\b/gi, "used"],
  [/\bfoster(ed|ing)\b/gi, "built"],
  [/\bempower(ed|ing)\b/gi, "helped"],
  [/\bendeavou?r(ed|ing)?\b/gi, "worked"],
];

/** Words that add nothing in a bullet. */
const DROP =
  /\b(successfully|effectively|efficiently|seamlessly|seamless|robust|cutting[- ]edge|state[- ]of[- ]the[- ]art|innovative|dynamic|passionate|results[- ]driven|world[- ]class|best[- ]in[- ]class|highly|various|meticulously|strategically|proactively)\s+/gi;

/** Trailing result clauses models tack on: ", ensuring reliability" / ", enabling faster X". */
const TAIL = /,\s+(ensuring|enabling|resulting in|leading to|driving|improving|enhancing|boosting|streamlining|fostering|showcasing|demonstrating)\b[^,.;]*/gi;

/**
 * Clean one bullet. `source` is the user's own line it was written from: a trailing result clause is kept
 * only if its key words appear in the source (so a real outcome stays, an invented one goes).
 */
export function deslop(text: string, source = ""): string {
  let t = text.replace(/\s*[—–]\s*/g, ", ").replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]️?/gu, "");
  for (const [re, to] of REPLACE) t = t.replace(re, (m) => matchCase(m, to));
  t = t.replace(DROP, "");
  const src = source.toLowerCase();
  t = t.replace(TAIL, (clause) => {
    const words = clause.toLowerCase().match(/[a-z0-9%$]{4,}/g) ?? [];
    const content = words.slice(1); // skip the -ing verb itself
    const supported = content.length > 0 && content.filter((w) => src.includes(w)).length / content.length >= 0.6;
    return supported ? clause : "";
  });
  t = t.replace(/\s{2,}/g, " ").replace(/\s+([,.;])/g, "$1").replace(/,\s*([.;]|$)/g, "$1").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

function matchCase(found: string, to: string): string {
  return found[0] === found[0].toUpperCase() ? to.charAt(0).toUpperCase() + to.slice(1) : to;
}

/** Words that mark text as generic AI phrasing (used by tests and the UI copy check). */
export const SLOP_WORDS = /\b(leverag|utiliz|spearhead|orchestrat|harness|synerg|cutting[- ]edge|state[- ]of[- ]the[- ]art|seamless|robust|innovative|passionate|results[- ]driven|world[- ]class|delve|tapestry|elevate|unlock|supercharge|game[- ]chang)/i;
