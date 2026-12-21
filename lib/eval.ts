// Safe numeric evaluator for school maths, physics and chemistry. No eval(), no AI.
// The model writes an expression; this file works it out and matches the options, including units.

export type Quantity = { value: number; unit: string | null; dim: string | null };

type UnitDef = { dim: string; toSi: number; names: string[] };

const UNITS: UnitDef[] = [
  { dim: "length", toSi: 0.001, names: ["mm", "millimetre", "millimeter", "millimetres", "millimeters"] },
  { dim: "length", toSi: 0.01, names: ["cm", "centimetre", "centimeter", "centimetres", "centimeters"] },
  { dim: "length", toSi: 1, names: ["m", "metre", "meter", "metres", "meters"] },
  { dim: "length", toSi: 1000, names: ["km", "kilometre", "kilometer", "kilometres", "kilometers"] },
  { dim: "mass", toSi: 0.001, names: ["g", "gram", "grams"] },
  { dim: "mass", toSi: 1, names: ["kg", "kilogram", "kilograms"] },
  { dim: "mass", toSi: 0.000001, names: ["mg", "milligram", "milligrams"] },
  { dim: "time", toSi: 1, names: ["s", "sec", "secs", "second", "seconds"] },
  { dim: "time", toSi: 60, names: ["min", "mins", "minute", "minutes"] },
  { dim: "time", toSi: 3600, names: ["h", "hr", "hrs", "hour", "hours"] },
  { dim: "speed", toSi: 1, names: ["m/s", "ms-1", "mps"] },
  { dim: "speed", toSi: 1000 / 3600, names: ["km/h", "kmph", "km/hr", "kmh"] },
  { dim: "speed", toSi: 0.01, names: ["cm/s"] },
  { dim: "accel", toSi: 1, names: ["m/s^2", "m/s2", "ms-2"] },
  { dim: "force", toSi: 1, names: ["n", "newton", "newtons"] },
  { dim: "energy", toSi: 1, names: ["j", "joule", "joules"] },
  { dim: "energy", toSi: 1000, names: ["kj", "kilojoule", "kilojoules"] },
  { dim: "power", toSi: 1, names: ["w", "watt", "watts"] },
  { dim: "power", toSi: 1000, names: ["kw", "kilowatt", "kilowatts"] },
  { dim: "pressure", toSi: 1, names: ["pa", "pascal", "pascals", "n/m^2", "n/m2"] },
  { dim: "pressure", toSi: 100000, names: ["bar"] },
  { dim: "current", toSi: 1, names: ["a", "amp", "ampere", "amperes", "amps"] },
  { dim: "voltage", toSi: 1, names: ["v", "volt", "volts"] },
  { dim: "resistance", toSi: 1, names: ["ohm", "ohms", "ω"] },
  { dim: "charge", toSi: 1, names: ["c", "coulomb", "coulombs"] },
  { dim: "frequency", toSi: 1, names: ["hz", "hertz"] },
  { dim: "angle", toSi: 1, names: ["deg", "degree", "degrees", "°"] },
  { dim: "temp", toSi: 1, names: ["celsius", "°c", "degc"] },
  { dim: "tempk", toSi: 1, names: ["k", "kelvin"] },
  { dim: "volume", toSi: 0.001, names: ["l", "litre", "liter", "litres", "liters"] },
  { dim: "volume", toSi: 0.000001, names: ["ml", "millilitre", "milliliter"] },
  { dim: "volume", toSi: 1, names: ["m^3", "m3"] },
  { dim: "volume", toSi: 0.000001, names: ["cm^3", "cm3", "cc"] },
  { dim: "area", toSi: 1, names: ["m^2", "m2"] },
  { dim: "area", toSi: 0.0001, names: ["cm^2", "cm2"] },
  { dim: "amount", toSi: 1, names: ["mol", "mole", "moles"] },
  { dim: "percent", toSi: 1, names: ["%", "percent", "pct"] },
];

const UNIT_BY_NAME = new Map<string, UnitDef>();
for (const unit of UNITS) {
  for (const name of unit.names) UNIT_BY_NAME.set(name, unit);
}

const UNIT_NAMES = [...UNIT_BY_NAME.keys()].sort((a, b) => b.length - a.length);

function tidyExpr(raw: string): string {
  return raw
    .trim()
    .replace(/[×xX]/g, "*")
    .replace(/÷/g, "/")
    .replace(/−/g, "-")
    .replace(/π/g, "pi")
    .replace(/√\s*\(/g, "sqrt(")
    .replace(/√\s*([0-9.]+)/g, "sqrt($1)")
    .replace(/(\d),(\d{3})\b/g, "$1$2")
    .replace(/(\d+(?:\.\d+)?)\s*\*\s*10\s*\^\s*([+-]?\d+)/g, "$1e$2")
    .replace(/(\d+(?:\.\d+)?)\s*10\s*\^\s*([+-]?\d+)/g, "$1e$2");
}

class Parser {
  i = 0;
  s: string;
  constructor(s: string) {
    this.s = s;
  }
  peek() {
    return this.s[this.i] ?? "";
  }
  eat(ch?: string) {
    if (ch && this.peek() !== ch) throw new Error(`expected ${ch}`);
    return this.s[this.i++] ?? "";
  }
  skip() {
    while (this.peek() === " ") this.i++;
  }
}

function parseNumber(p: Parser): number {
  p.skip();
  const start = p.i;
  if (p.peek() === "+" || p.peek() === "-") p.i++;
  while (/[0-9.]/.test(p.peek())) p.i++;
  if (p.peek() === "e" || p.peek() === "E") {
    p.i++;
    if (p.peek() === "+" || p.peek() === "-") p.i++;
    while (/[0-9]/.test(p.peek())) p.i++;
  }
  const n = Number(p.s.slice(start, p.i));
  if (!Number.isFinite(n)) throw new Error("bad number");
  return n;
}

function parseIdent(p: Parser): string {
  p.skip();
  const start = p.i;
  while (/[a-z]/i.test(p.peek())) p.i++;
  return p.s.slice(start, p.i).toLowerCase();
}

function parsePrimary(p: Parser): number {
  p.skip();
  if (p.peek() === "(") {
    p.eat("(");
    const v = parseAdd(p);
    p.skip();
    p.eat(")");
    return v;
  }
  if (p.peek() === "+" ) {
    p.eat("+");
    return parsePrimary(p);
  }
  if (p.peek() === "-") {
    p.eat("-");
    return -parsePrimary(p);
  }
  if (/[0-9.]/.test(p.peek())) return parseNumber(p);
  const id = parseIdent(p);
  if (id === "pi") return Math.PI;
  if (id === "sqrt" || id === "sin" || id === "cos" || id === "tan" || id === "abs") {
    p.skip();
    p.eat("(");
    const v = parseAdd(p);
    p.skip();
    p.eat(")");
    if (id === "sqrt") return Math.sqrt(v);
    if (id === "abs") return Math.abs(v);
    const rad = (v * Math.PI) / 180;
    if (id === "sin") return Math.sin(rad);
    if (id === "cos") return Math.cos(rad);
    return Math.tan(rad);
  }
  throw new Error("bad expression");
}

function parsePow(p: Parser): number {
  const base = parsePrimary(p);
  p.skip();
  if (p.peek() === "^") {
    p.eat("^");
    return base ** parsePow(p);
  }
  return base;
}

function parseMul(p: Parser): number {
  let v = parsePow(p);
  for (;;) {
    p.skip();
    if (p.peek() === "*") {
      p.eat("*");
      v *= parsePow(p);
    } else if (p.peek() === "/") {
      p.eat("/");
      const d = parsePow(p);
      if (d === 0) throw new Error("divide by zero");
      v /= d;
    } else break;
  }
  return v;
}

function parseAdd(p: Parser): number {
  let v = parseMul(p);
  for (;;) {
    p.skip();
    if (p.peek() === "+") {
      p.eat("+");
      v += parseMul(p);
    } else if (p.peek() === "-") {
      p.eat("-");
      v -= parseMul(p);
    } else break;
  }
  return v;
}

export function evaluateExpression(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const expr = tidyExpr(raw);
  if (!expr || /[^0-9+\-*/^().\se]|sqrt|sin|cos|tan|abs|pi/i.test(expr.replace(/sqrt|sin|cos|tan|abs|pi/gi, ""))) {
    // After stripping known names, leftover letters mean this is not a pure expression.
    const stripped = expr.replace(/sqrt|sin|cos|tan|abs|pi/gi, "");
    if (/[a-z]/i.test(stripped)) return null;
  }
  try {
    const p = new Parser(expr);
    const v = parseAdd(p);
    p.skip();
    if (p.i !== p.s.length) return null;
    return Number.isFinite(v) ? v : null;
  } catch {
    return null;
  }
}

function findUnit(text: string): { unit: UnitDef; name: string } | null {
  const lower = text.toLowerCase().replace(/\s+/g, "");
  for (const name of UNIT_NAMES) {
    if (lower === name || lower.endsWith(name)) return { unit: UNIT_BY_NAME.get(name)!, name };
  }
  return null;
}

export function parseQuantity(raw: string | null | undefined): Quantity | null {
  if (!raw) return null;
  const text = raw.trim().replace(/,/g, "");
  if (!text) return null;
  const compact = text.replace(/\s+/g, "");
  const unitHit = findUnit(compact);
  let numberPart = text;
  if (unitHit) {
    const lower = compact.toLowerCase();
    const cut = lower.lastIndexOf(unitHit.name);
    numberPart = compact.slice(0, cut);
  }
  const value = numberPart ? evaluateExpression(numberPart) ?? (Number.isFinite(Number(numberPart)) ? Number(numberPart) : null) : evaluateExpression(text);
  if (value === null || !Number.isFinite(value)) {
    const only = evaluateExpression(text);
    if (only === null) return null;
    return { value: only, unit: null, dim: null };
  }
  return { value, unit: unitHit?.name ?? null, dim: unitHit?.unit.dim ?? null };
}

export function toSi(q: Quantity): Quantity {
  if (!q.unit) return q;
  const def = UNIT_BY_NAME.get(q.unit);
  if (!def) return q;
  return { value: q.value * def.toSi, unit: def.dim, dim: def.dim };
}

export function nearlyEqual(a: number, b: number, rel = 0.02, abs = 1e-6): boolean {
  const diff = Math.abs(a - b);
  if (diff <= abs) return true;
  const scale = Math.max(Math.abs(a), Math.abs(b), abs);
  return diff / scale <= rel;
}

export function quantitiesMatch(a: Quantity, b: Quantity): boolean {
  if (a.dim && b.dim && a.dim !== b.dim) return false;
  const left = a.dim && b.dim ? toSi(a) : a;
  const right = a.dim && b.dim ? toSi(b) : b;
  return nearlyEqual(left.value, right.value);
}

export type OptionLike = { label: string; text: string };

export function matchNumericOptions(value: number, unit: string | null, options: OptionLike[]): string[] {
  const target: Quantity = { value, unit: unit ? unit.toLowerCase().replace(/\s+/g, "") : null, dim: unit ? UNIT_BY_NAME.get(unit.toLowerCase().replace(/\s+/g, ""))?.dim ?? null : null };
  const hits: string[] = [];
  for (const option of options) {
    const q = parseQuantity(option.text);
    if (!q) continue;
    if (quantitiesMatch(target, q)) hits.push(option.label);
  }
  return hits;
}

export function evaluateAndMatch(expression: string | null, unit: string | null, computed: string | null, options: OptionLike[]): { value: number; unit: string | null; labels: string[] } | null {
  const fromExpr = evaluateExpression(expression);
  const parsedComputed = parseQuantity(computed);
  const value = fromExpr ?? parsedComputed?.value ?? null;
  if (value === null) return null;
  const usedUnit = unit || parsedComputed?.unit || null;
  const labels = matchNumericOptions(value, usedUnit, options);
  return { value, unit: usedUnit, labels };
}
