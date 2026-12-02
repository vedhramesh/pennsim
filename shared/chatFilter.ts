// Chat filter, shared by the game and the multiplayer server (the server enforces it too, so
// editing the game in your browser doesn't get round it). Anything it catches locks chat for that
// browser. It undoes the usual dodges before matching: leetspeak (n1gg3r, f@g), look-alike letters
// from other alphabets, accents and zalgo, zero-width characters, spacing or punctuation between
// the letters (n i g g e r, n.i.g), stretched letters (niiiggga) and q for g. Long or unmistakable
// slurs and hate phrases are caught anywhere, even run together with other words; short ones that
// hide inside innocent words (spic, coon, jap, retard) only as whole words, and a few innocent words
// that contain one (sniggering, Nigeria) are let through, so raccoon, Japan and fire retardant are
// fine. The lists are ROT13 so they aren't sitting in the bundle in plain text: edit them in
// tools/chatFilterGen.py (python3 tools/chatFilterGen.py writes this file), not here.

const rot13 = (s: string) => s.replace(/[a-z]/gi, (c) => {
  const b = c <= 'Z' ? 65 : 97;
  return String.fromCharCode(((c.charCodeAt(0) - b + 13) % 26) + b);
});
/** regex sources matched anywhere in the letters-only text (rot13) */
const ANY = ["a+[vly]+[td][td]+(?:r+e|n+|h+u|n+u|e+|h+e|n+m|y+r+g|r+g+g+r|h+m)", "a+[vly]+[td]+y+r+g", "a+[vly]+[td]+a+b+[td]", "x+a+r+r+[td]+e+b+j", "w+[vl]+[td]+n+o+b+b", "s+n+[td]+b+g", "s+n+[td]+[td]+v+g", "s+n+[td]+r+g+g+r", "j+r+g+o+n+p+x+", "g+b+j+r+y+u+r+n+q+", "e+n+t+u+r+n+q+", "m+v+c+c+r+e+u+r+n+q+", "m+v+c+r+e+u+r+n+q+", "c+b+e+p+u+z+b+a+x+r+l+", "w+h+a+t+y+r+o+h+a+a+l+", "z+b+b+a+p+e+v+p+x+r+g+", "c+v+p+x+n+a+v+a+a+l+", "c+v+p+p+n+a+v+a+a+l+", "t+b+y+y+v+j+b+t+", "f+c+r+n+e+p+u+h+p+x+r+e+", "p+n+z+r+y+w+b+p+x+r+l+", "p+h+e+e+l+z+h+a+p+u+r+e+", "f+y+n+a+g+r+l+r+", "p+u+v+a+t+p+u+b+a+t+", "f+u+r+z+n+y+r+", "e+r+q+f+x+v+a+", "z+b+a+t+b+y+b+v+q+", "b+i+r+a+q+b+q+t+r+e+", "f+n+a+q+z+b+a+x+r+l+", "g+n+e+o+n+o+l+", "o+r+n+a+r+n+g+r+e+", "p+b+b+a+n+f+f+", "u+r+v+y+u+v+g+y+r+e+", "f+v+r+t+u+r+v+y+", "f+r+v+t+u+r+v+y+", "t+n+f+g+u+r+w+r+j+f+", "j+u+v+g+r+c+b+j+r+e+", "u+v+g+y+r+e+j+n+f+e+v+t+u+g+", "x+v+y+y+n+y+y+w+r+j+f+", "x+v+y+y+n+y+y+o+y+n+p+x+f+", "x+v+y+y+n+y+y+t+n+l+f+", "x+v+y+y+n+y+y+z+h+f+y+v+z+f+", "x+v+y+y+n+y+y+g+e+n+a+f+", "f+v+k+z+v+y+y+v+b+a+j+n+f+a+g+r+a+b+h+t+u+", "u+b+y+b+u+b+n+k+", "x+v+y+y+l+b+h+e+f+r+y+s+", "x+v+y+y+h+e+f+r+y+s+", "x+v+y+y+l+b+f+r+y+s+", "t+b+x+v+y+y+l+b+h+e+f+r+y+s+", "u+n+a+t+l+b+h+e+f+r+y+s+", "a+r+p+x+y+l+b+h+e+f+r+y+s+", "g+e+n+a+a+v+r+", "g+e+n+a+a+l+f+", "g+e+n+a+a+l+"].map((s) => new RegExp(rot13(s)));
/** whole words, with common endings (rot13) */
const WORD = ["f+c+v+p+", "f+c+v+p+x+", "f+c+v+x+", "p+u+v+a+x+", "p+u+v+a+x+l+", "t+b+b+x+", "w+n+c+", "p+b+b+a+", "c+n+x+v+", "j+b+c+", "q+n+t+b+", "u+b+a+x+l+", "u+b+a+x+v+r+", "t+l+c+c+b+", "t+l+c+b+", "q+l+x+r+", "s+n+t+", "s+n+t+t+", "x+v+x+r+", "x+l+x+r+", "u+r+o+r+", "l+v+q+", "f+u+r+r+a+l+", "v+a+w+h+a+", "f+d+h+n+j+", "x+n+s+s+v+e+", "x+n+s+v+e+", "z+b+a+t+", "f+c+n+m+", "f+c+n+m+m+", "f+n+z+o+b+", "o+b+b+a+t+", "o+r+n+a+r+e+", "j+v+t+t+r+e+", "j+v+t+t+n+", "a+v+o+o+n+", "a+v+t+n+", "a+v+t+n+u+", "a+v+t+h+u+", "a+v+t+e+", "a+v+t+f+", "e+r+g+n+e+q+", "e+r+g+n+e+q+r+q+", "g+n+e+q+", "g+e+b+b+a+", "x+l+f+", "n+o+o+b+", "t+l+c+", "q+b+g+u+r+n+q+", "p+u+v+a+n+z+n+a+"].map((s) => new RegExp('^' + rot13(s) + '(?:s|z|es|y|ie|ies|ey|ed|ing|o|os|a|as|er|ers)?$'));
const ALLOW = new Set(["snigger", "sniggers", "sniggered", "sniggering", "niggard", "niggards", "niggardly", "niggle", "niggles", "niggled", "niggling", "nigeria", "nigerian", "nigerians", "niger", "nigerien", "scunthorpe", "shitake", "spicy", "spicey", "spicier", "spiciest", "tardy", "tardier", "tardies", "mongo", "mongos", "mongodb", "japes", "japer", "japery", "dyker", "spiker", "spike", "spiky"]);
const HOMOGLYPH: Record<string, string> = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ɡ: 'g', һ: 'h', к: 'k', м: 'm',
  н: 'h', т: 't', в: 'b', г: 'r', и: 'u', ν: 'v', κ: 'k', ο: 'o', ρ: 'p', τ: 't', α: 'a', ι: 'i', ε: 'e', η: 'n',
  ı: 'i', ł: 'l', ø: 'o', đ: 'd', ß: 'ss', æ: 'ae', œ: 'oe', ŋ: 'n', ʀ: 'r', ɢ: 'g', ɪ: 'i', ɴ: 'n', ᴀ: 'a', ᴇ: 'e',
};
const LEET: Record<string, string> = {
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '6': 'g', '7': 't', '8': 'b', '9': 'g', '@': 'a', '$': 's',
  '!': 'i', '|': 'i', '+': 't', '€': 'e', '£': 'l', '¡': 'i', '(': 'c', '<': 'c', '{': 'c', '[': 'c', '¢': 'c',
};

/** Letters only, the way a reader would see them (see the comment above). */
export function chatTokens(text: string): string[] {
  let s = text.normalize('NFKC').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
  s = s.replace(/[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufe00-\ufe0f\ufeff]/g, '');
  s = Array.from(s, (c) => HOMOGLYPH[c] ?? LEET[c] ?? c).join('');
  const raw = s.split(/[^a-z]+/).filter(Boolean);
  // runs of single letters (n i g g e r, n.i.g.g.e.r) are one word
  const out: string[] = [];
  let run = '';
  for (const t of raw) {
    if (t.length === 1) run += t;
    else {
      if (run) out.push(run);
      run = '';
      out.push(t);
    }
  }
  if (run) out.push(run);
  return out;
}

/** Would this chat line get you locked out? */
export function isBlocked(text: string): boolean {
  // 14/88 (a white-supremacist number), however it's spaced
  if (text.replace(/[^0-9]/g, '').includes('1488')) return true;
  const toks = chatTokens(text).filter((t) => !ALLOW.has(t));
  const letters = toks.join('');
  if (ANY.some((re) => re.test(letters))) return true;
  // whole words, and short fragments joined up (sp ic, co on)
  const cands = [...toks];
  for (let i = 0; i + 1 < toks.length; i++) {
    if (toks[i]!.length <= 3 && toks[i + 1]!.length <= 3) cands.push(toks[i]! + toks[i + 1]!);
    if (i + 2 < toks.length && toks[i]!.length <= 2 && toks[i + 1]!.length <= 2 && toks[i + 2]!.length <= 2) cands.push(toks[i]! + toks[i + 1]! + toks[i + 2]!);
  }
  return cands.some((t) => WORD.some((re) => re.test(t)));
}

/** The text that's actually sent: no control characters, single spaces, at most `max` characters. */
export function cleanChat(text: string, max = 120): string {
  return Array.from(text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, max).join('');
}
