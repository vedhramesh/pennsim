# Writes shared/chatFilter.ts (the chat filter for the game and the multiplayer server).
# Edit the lists here, run python3 tools/chatFilterGen.py, then redeploy the server (server/).
import codecs, json
def plus(stem):  # each letter may repeat
    return ''.join(c + '+' for c in stem)
# ---- caught anywhere in the message, with the words run together (long or unmistakable)
ANY = [
  'n+[iyl]+[gq][gq]+(?:e+r|a+|u+h|a+h|r+|u+r|a+z|l+e+t|e+t+t+e|u+z)',
  'n+[iyl]+[gq]+l+e+t', 'n+[iyl]+[gq]+n+o+[gq]', 'k+n+e+e+[gq]+r+o+w', 'j+[iy]+[gq]+a+b+o+o',
  'f+a+[gq]+o+t', 'f+a+[gq]+[gq]+i+t', 'f+a+[gq]+e+t+t+e',
]
ANY += [plus(s) for s in [
  'wetback', 'towelhead', 'raghead', 'zipperhead', 'ziperhead', 'porchmonkey', 'junglebunny', 'mooncricket',
  'pickaninny', 'piccaninny', 'golliwog', 'spearchucker', 'cameljockey', 'currymuncher', 'slanteye', 'chingchong',
  'shemale', 'redskin', 'mongoloid', 'ovendodger', 'sandmonkey', 'tarbaby', 'beaneater', 'coonass',
  'heilhitler', 'siegheil', 'seigheil', 'gasthejews', 'whitepower', 'hitlerwasright', 'killalljews',
  'killallblacks', 'killallgays', 'killallmuslims', 'killalltrans', 'sixmillionwasntenough', 'holohoax',
  'killyourself', 'killurself', 'killyoself', 'gokillyourself', 'hangyourself', 'necklyourself',
  'trannie', 'trannys', 'tranny',
]]
# ---- caught only as a whole word (+ common endings): short ones that hide inside innocent words
SUF = '(?:s|z|es|y|ie|ies|ey|ed|ing|o|os|a|as|er|ers)?'
WORD = [plus(s) for s in [
  'spic', 'spick', 'spik', 'chink', 'chinky', 'gook', 'jap', 'coon', 'paki', 'wop', 'dago', 'honky', 'honkie',
  'gyppo', 'gypo', 'dyke', 'fag', 'fagg', 'kike', 'kyke', 'hebe', 'yid', 'sheeny', 'injun', 'squaw', 'kaffir',
  'kafir', 'mong', 'spaz', 'spazz', 'sambo', 'boong', 'beaner', 'wigger', 'wigga', 'nibba', 'niga', 'nigah',
  'niguh', 'nigr', 'nigs', 'retard', 'retarded', 'tard', 'troon', 'kys', 'abbo', 'gyp', 'dothead', 'chinaman',
]]
ALLOW = ['snigger', 'sniggers', 'sniggered', 'sniggering', 'niggard', 'niggards', 'niggardly', 'niggle', 'niggles',
         'niggled', 'niggling', 'nigeria', 'nigerian', 'nigerians', 'niger', 'nigerien', 'scunthorpe', 'shitake', 'spicy', 'spicey', 'spicier', 'spiciest', 'tardy', 'tardier', 'tardies', 'mongo', 'mongos', 'mongodb', 'japes', 'japer', 'japery', 'dyker', 'spiker', 'spike', 'spiky']
r13 = lambda s: codecs.encode(s, 'rot13')
out = f"""// Chat filter, shared by the game and the multiplayer server (the server enforces it too, so
// editing the game in your browser doesn't get round it). Anything it catches locks chat for that
// browser. It undoes the usual dodges before matching: leetspeak (n1gg3r, f@g), look-alike letters
// from other alphabets, accents and zalgo, zero-width characters, spacing or punctuation between
// the letters (n i g g e r, n.i.g), stretched letters (niiiggga) and q for g. Long or unmistakable
// slurs and hate phrases are caught anywhere, even run together with other words; short ones that
// hide inside innocent words (spic, coon, jap, retard) only as whole words, and a few innocent words
// that contain one (sniggering, Nigeria) are let through, so raccoon, Japan and fire retardant are
// fine. The lists are ROT13 so they aren't sitting in the bundle in plain text: edit them in
// tools/chatFilterGen.py (python3 tools/chatFilterGen.py writes this file), not here.

const rot13 = (s: string) => s.replace(/[a-z]/gi, (c) => {{
  const b = c <= 'Z' ? 65 : 97;
  return String.fromCharCode(((c.charCodeAt(0) - b + 13) % 26) + b);
}});
/** regex sources matched anywhere in the letters-only text (rot13) */
const ANY = {json.dumps([r13(x) for x in ANY])}.map((s) => new RegExp(rot13(s)));
/** whole words, with common endings (rot13) */
const WORD = {json.dumps([r13(x) for x in WORD])}.map((s) => new RegExp('^' + rot13(s) + '{SUF}$'));
const ALLOW = new Set({json.dumps(ALLOW)});
const HOMOGLYPH: Record<string, string> = {{
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', ɡ: 'g', һ: 'h', к: 'k', м: 'm',
  н: 'h', т: 't', в: 'b', г: 'r', и: 'u', ν: 'v', κ: 'k', ο: 'o', ρ: 'p', τ: 't', α: 'a', ι: 'i', ε: 'e', η: 'n',
  ı: 'i', ł: 'l', ø: 'o', đ: 'd', ß: 'ss', æ: 'ae', œ: 'oe', ŋ: 'n', ʀ: 'r', ɢ: 'g', ɪ: 'i', ɴ: 'n', ᴀ: 'a', ᴇ: 'e',
}};
const LEET: Record<string, string> = {{
  '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's', '6': 'g', '7': 't', '8': 'b', '9': 'g', '@': 'a', '$': 's',
  '!': 'i', '|': 'i', '+': 't', '€': 'e', '£': 'l', '¡': 'i', '(': 'c', '<': 'c', '{{': 'c', '[': 'c', '¢': 'c',
}};

/** Letters only, the way a reader would see them (see the comment above). */
export function chatTokens(text: string): string[] {{
  let s = text.normalize('NFKC').normalize('NFKD').replace(/\\p{{M}}+/gu, '').toLowerCase();
  s = s.replace(/[\\u00ad\\u034f\\u061c\\u115f\\u1160\\u17b4\\u17b5\\u180b-\\u180e\\u200b-\\u200f\\u202a-\\u202e\\u2060-\\u206f\\ufe00-\\ufe0f\\ufeff]/g, '');
  s = Array.from(s, (c) => HOMOGLYPH[c] ?? LEET[c] ?? c).join('');
  const raw = s.split(/[^a-z]+/).filter(Boolean);
  // runs of single letters (n i g g e r, n.i.g.g.e.r) are one word
  const out: string[] = [];
  let run = '';
  for (const t of raw) {{
    if (t.length === 1) run += t;
    else {{
      if (run) out.push(run);
      run = '';
      out.push(t);
    }}
  }}
  if (run) out.push(run);
  return out;
}}

/** Would this chat line get you locked out? */
export function isBlocked(text: string): boolean {{
  // 14/88 (a white-supremacist number), however it's spaced
  if (text.replace(/[^0-9]/g, '').includes('1488')) return true;
  const toks = chatTokens(text).filter((t) => !ALLOW.has(t));
  const letters = toks.join('');
  if (ANY.some((re) => re.test(letters))) return true;
  // whole words, and short fragments joined up (sp ic, co on)
  const cands = [...toks];
  for (let i = 0; i + 1 < toks.length; i++) {{
    if (toks[i]!.length <= 3 && toks[i + 1]!.length <= 3) cands.push(toks[i]! + toks[i + 1]!);
    if (i + 2 < toks.length && toks[i]!.length <= 2 && toks[i + 1]!.length <= 2 && toks[i + 2]!.length <= 2) cands.push(toks[i]! + toks[i + 1]! + toks[i + 2]!);
  }}
  return cands.some((t) => WORD.some((re) => re.test(t)));
}}

/** The text that's actually sent: no control characters, single spaces, at most `max` characters. */
export function cleanChat(text: string, max = 120): string {{
  return Array.from(text.replace(/[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]/g, ' ').replace(/\\s+/g, ' ').trim()).slice(0, max).join('');
}}
"""
open(__import__('os').path.join(__import__('os').path.dirname(__file__), '..', 'shared', 'chatFilter.ts'), 'w').write(out)
