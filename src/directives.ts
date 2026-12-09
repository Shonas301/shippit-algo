export type Directive =
  | { kind: "action"; line: number }
  | { kind: "step"; line: number; text: string }
  | { kind: "fold"; line: number }
  | { kind: "inline"; line: number }
  | {
      kind: "role" | "region";
      line: number;
      name: string;
      struct: string;
      from: string;
      to?: string;
      closed: boolean;
    };

type Pending = Directive extends infer D ? (D extends Directive ? Omit<D, "line"> : never) : never;

const JSDOC_ACTION = /^\s*\/\*\*\s*@action\b.*\*\/\s*$/;
const FULL = /^\s*\/\/\s*@(\w+)\s*(.*?)\s*$/;
const TRAIL = /^(.*\S)\s*\/\/\s*@(\w+)\s*(.*?)\s*$/;
const BINDING = /^(\w+)\s*=\s*(\w+)\[(.+?)(?:\.\.(.+?))?([\])])$/;

function parse(name: string, rest: string, srcLine: number): Pending {
  const where = `directive @${name} on line ${srcLine + 1}`;
  if (name === "fold") return { kind: "fold" };
  if (name === "inline") return { kind: "inline" };
  if (name === "step") {
    const m = /^"(.*)"$/.exec(rest);
    if (!m) throw new Error(`${where}: expected a quoted caption`);
    return { kind: "step", text: m[1] };
  }
  if (name === "role" || name === "region") {
    const m = BINDING.exec(rest);
    if (!m) throw new Error(`${where}: expected name = struct[expr] or struct[from..to]`);
    const [, bound, struct, from, to, close] = m;
    if (name === "role" && to !== undefined) throw new Error(`${where}: a role names one slot`);
    if (name === "region" && to === undefined) throw new Error(`${where}: a region needs from..to`);
    return { kind: name, name: bound, struct, from, to, closed: close === "]" };
  }
  if (name === "span" || name === "scope") throw new Error(`${where}: not in spike 1`);
  throw new Error(`${where}: unknown directive`);
}

// removes every directive. a directive on its own line attaches to the next
// non-blank display line; a trailing one to its own line. lines are 0-based
// indexes into the display source
export function strip(source: string): { display: string; directives: Directive[] } {
  const out: string[] = [];
  const directives: Directive[] = [];
  let pending: Pending[] = [];

  source.split("\n").forEach((raw, srcLine) => {
    if (JSDOC_ACTION.test(raw)) {
      pending.push({ kind: "action" });
      return;
    }
    const full = FULL.exec(raw);
    if (full) {
      pending.push(parse(full[1], full[2], srcLine));
      return;
    }
    let line = raw;
    const trail = TRAIL.exec(raw);
    if (trail) {
      line = trail[1];
      directives.push({ ...parse(trail[2], trail[3], srcLine), line: out.length } as Directive);
    }
    if (line.trim() !== "") {
      for (const p of pending) directives.push({ ...p, line: out.length } as Directive);
      pending = [];
    }
    out.push(line);
  });

  if (pending.length) throw new Error(`directive @${pending[0].kind} has no code after it`);
  return { display: out.join("\n"), directives };
}

// "{a[j]} < pivot {pivot}?" → a template literal source
export function template(text: string): string {
  const parts = text.split(/\{([^}]*)\}/);
  const body = parts
    .map((part, i) => (i % 2 ? "${" + part + "}" : part.replace(/[\\`]|\$\{/g, (ch) => "\\" + ch)))
    .join("");
  return "`" + body + "`";
}
