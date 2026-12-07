// sql-inline.js – the fixed-point helpers written out where they're called, as game.sql loads.
//
// fx32, fx_mul and fx_of are one-line PSQL functions the simulation calls hundreds of times a tic
// (16.16 arithmetic, DOOM's FixedMul and the like). In Firebird a function call costs far more than
// the arithmetic in it: point_on_line_side took 12.3 µs a call, and 5.2 with these written out in
// its body. So createSchema expands each call into the same expression before Firebird compiles the
// file: game.sql stays as it reads, and the functions stay defined for anything else that calls
// them. Each argument is cast to the parameter's type, as the call did, so the arithmetic – and the
// game – is bit for bit the same (the .lmp and attract tests hold it to that). fx_div is left a
// call: it branches, and would evaluate its arguments more than once.

const BIGINT = (a) => `CAST((${a}) AS BIGINT)`;
const fx32 = (a) => `(BIN_AND(${a} + 2147483648, 4294967295) - 2147483648)`;
const MACROS = {
  // fx32 (a BIGINT): the 32-bit wrap
  fx32: { n: 1, body: ([a]) => fx32(BIGINT(a)) },
  // fx_mul (a BIGINT, b BIGINT): fx32(BIN_SHR(a * b, 16))
  fx_mul: { n: 2, body: ([a, b]) => fx32(`BIN_SHR(${BIGINT(a)} * ${BIGINT(b)}, 16)`) },
  // fx_of (d DOUBLE PRECISION): CAST(ROUND(d * 65536) AS BIGINT)
  fx_of: { n: 1, body: ([d]) => `CAST(ROUND(CAST((${d}) AS DOUBLE PRECISION) * 65536) AS BIGINT)` },
};
const NAMES = Object.keys(MACROS);
const word = (c) => /[A-Za-z0-9_$]/.test(c ?? '');

/** TEXT with every call of the helpers above expanded (strings, comments and definitions left alone). */
export function inlineFixedPoint(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    // (a string, a line comment, a block comment: copied as they are)
    if (c === "'") {
      const j = endOfString(text, i);
      out += text.slice(i, j);
      i = j;
      continue;
    }
    if (c === '-' && text[i + 1] === '-') {
      const j = text.indexOf('\n', i);
      const end = j < 0 ? text.length : j;
      out += text.slice(i, end);
      i = end;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const j = text.indexOf('*/', i + 2);
      const end = j < 0 ? text.length : j + 2;
      out += text.slice(i, end);
      i = end;
      continue;
    }
    const name = !word(text[i - 1]) && NAMES.find((nm) => text.startsWith(nm, i) && !word(text[i + nm.length]));
    if (name) {
      let k = i + name.length;
      while (/\s/.test(text[k] ?? '')) k++;
      // (a call, not the function's own definition: CREATE OR ALTER FUNCTION fx32 (…))
      if (text[k] === '(' && !/FUNCTION\s+$/i.test(text.slice(Math.max(0, i - 40), i))) {
        const { args, end } = callArgs(text, k);
        if (args.length !== MACROS[name].n) throw new Error(`${name}: ${args.length} arguments at ${lineOf(text, i)}`);
        out += MACROS[name].body(args.map((a) => inlineFixedPoint(a)));
        i = end;
        continue;
      }
    }
    out += c;
    i++;
  }
  return out;
}

function endOfString(text, i) {
  let j = i + 1;
  while (j < text.length) {
    if (text[j] === "'") {
      if (text[j + 1] === "'") { j += 2; continue; }   // ('' inside a string)
      return j + 1;
    }
    j++;
  }
  return j;
}

/** the arguments of the call whose '(' is at OPEN, split at its own commas, and the index past its ')' */
function callArgs(text, open) {
  const args = [];
  let depth = 0;
  let start = open + 1;
  for (let j = open; j < text.length; j++) {
    const c = text[j];
    if (c === "'") { j = endOfString(text, j) - 1; continue; }
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) {
        args.push(text.slice(start, j).trim());
        return { args: args.filter((a, n) => a !== '' || n > 0), end: j + 1 };
      }
    } else if (c === ',' && depth === 1) {
      args.push(text.slice(start, j).trim());
      start = j + 1;
    }
  }
  throw new Error(`an unclosed call at ${lineOf(text, open)}`);
}

const lineOf = (text, i) => `line ${text.slice(0, i).split('\n').length}`;
