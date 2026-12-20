import { createHash } from "node:crypto";
import ts from "typescript";
import type { Build, Range, SpanDef } from "./contract";
import { strip, template, type Directive } from "./directives";

/**
 * Build-time TypeScript AST transform that instruments algorithm source into
 * self-contained traceable code without runtime `eval`.
 *
 * Pipeline:
 * 1. Strip visualization directives into clean `display` source.
 * 2. Parse with the TypeScript compiler API and classify `@action` / `@inline` functions.
 * 3. Emit non-overlapping text edits that insert `$.enter` / `$.exit` spans,
 *    `$.at` step markers, `$.test` / `$.each` wrappers, `$.new` / `$.make` tracking,
 *    and transfer-token hooks (`$.xe`, `$.xv`, `$.xn`, `$.xt`, `$.bind`) for item identity.
 * 4. Verify no directives were left dangling and return the {@link Build}.
 */

type Edit = { pos: number; end?: number; text: string };
type Ctx = { fname: string; n: number; scope: string[][] };
type Anno = Extract<Directive, { kind: "role" | "region" }>;

const UNSUPPORTED = [
  ts.SyntaxKind.ForInStatement,
  ts.SyntaxKind.SwitchStatement,
  ts.SyntaxKind.LabeledStatement,
  ts.SyntaxKind.TryStatement,
  ts.SyntaxKind.WithStatement,
];

/** Applies non-overlapping character-offset edits in ascending position order. */
function applyEdits(text: string, edits: Edit[]): string {
  const sorted = edits.map((e, i) => ({ ...e, i })).sort((x, y) => x.pos - y.pos || x.i - y.i);
  let out = "";
  let cur = 0;
  for (const e of sorted) {
    if (e.pos < cur) throw new Error(`transform: overlapping edits at offset ${e.pos}`);
    out += text.slice(cur, e.pos) + e.text;
    cur = e.end ?? e.pos;
  }
  return out + text.slice(cur);
}

/**
 * Transforms raw algorithm TypeScript source into a {@link Build}.
 *
 * Pass `{ directives: false }` to disable presentation directives (`@step`,
 * `@fold`, `@role`, `@region`) while keeping structural tracing (`@action`,
 * `@inline`, and transfer-token marking) intact.
 */
export function transform(name: string, source: string, opts: { directives?: boolean } = {}): Build {
  const on = opts.directives ?? true;
  const { display, directives } = strip(source);
  const sf = ts.createSourceFile(name, display, ts.ScriptTarget.ESNext, true, ts.ScriptKind.TS);
  const lineOf = (pos: number): number => sf.getLineAndCharacterOfPosition(pos).line;

  const edits: Edit[] = [];
  const ranges: Range[] = [];
  const spans: SpanDef[] = [];
  const actions: string[] = [];
  const claimed = new Set<Directive>();
  const classes = sf.statements.flatMap((s) => (ts.isClassDeclaration(s) && s.name ? [s.name.text] : []));

  // which functions are traced is structure, not presentation: @action and @inline hold with directives off too
  const fnAt = new Map<number, string>();
  for (const s of sf.statements) if (ts.isFunctionDeclaration(s) && s.name) fnAt.set(lineOf(s.getStart(sf)), s.name.text);
  const inlined = new Set(directives.flatMap((d) => (d.kind === "inline" && fnAt.has(d.line) ? [fnAt.get(d.line) as string] : [])));
  const traced = new Set([...fnAt.values()].filter((n) => !inlined.has(n)));

  const ASSIGN = [ts.SyntaxKind.FirstAssignment, ts.SyntaxKind.LastAssignment];
  const isPlace = (e: ts.Expression): boolean => ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e);

  // an inlined function is a pure reader: its reads land on the calling statement's step and it gets no span
  const checkInline = (fn: ts.FunctionDeclaration, fname: string): void => {
    const bad = (n: ts.Node, what: string): never => {
      throw new Error(`transform: @inline ${fname} ${what} on line ${lineOf(n.getStart(sf)) + 1}; only a pure reader can be inlined`);
    };
    const visit = (n: ts.Node): void => {
      if (ts.isBinaryExpression(n) && n.operatorToken.kind >= ASSIGN[0] && n.operatorToken.kind <= ASSIGN[1] && isPlace(n.left)) {
        bad(n, "writes a field");
      }
      if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && isPlace(n.operand)) {
        const op = n.operator;
        if (op === ts.SyntaxKind.PlusPlusToken || op === ts.SyntaxKind.MinusMinusToken) bad(n, "writes a field");
      }
      if (ts.isDeleteExpression(n)) bad(n, "deletes a field");
      if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && classes.includes(n.expression.text)) bad(n, "creates a tracked object");
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression) && traced.has(n.expression.text)) bad(n, `calls traced ${n.expression.text}`);
      ts.forEachChild(n, visit);
    };
    if (fn.body) visit(fn.body);
  };

  const addRange = (start: number, end: number, anchor: string): number => {
    ranges.push({ id: ranges.length, start, end, anchor });
    return ranges.length - 1;
  };

  // directives are claimed whether or not they are honoured, so the dangling check is the same in both modes
  const take = (line: number, kinds: Directive["kind"][]): Directive[] => {
    const got = directives.filter((d) => d.line === line && kinds.includes(d.kind) && !claimed.has(d));
    for (const d of got) claimed.add(d);
    return got;
  };

  const localsOf = (ctx: Ctx, without?: string): string => `{ ${[...new Set(ctx.scope.flat())].filter((n) => n !== without).join(", ")} }`;

  const declared = (list: ts.VariableDeclarationList): string[] =>
    list.declarations.flatMap((d) => (ts.isIdentifier(d.name) ? [d.name.text] : []));

  const at = (ctx: Ctx, start: number, end: number, line: number, allowFold: boolean): string => {
    const id = addRange(start, end, `${ctx.fname}:${ctx.n++}`);
    const ds = take(line, allowFold ? ["step", "fold"] : ["step"]);
    const fold = on && ds.some((d) => d.kind === "fold");
    const step = on ? ds.find((d): d is Extract<Directive, { kind: "step" }> => d.kind === "step") : undefined;
    const tail = step ? `, ${fold}, () => ${template(step.text)}` : fold ? ", true" : "";
    return `$.at(${id}, ${localsOf(ctx)}${tail})`;
  };

  // Wraps `new ClassName(...)` for classes declared in this module so the tracer assigns node ids.
  const rewriteNews = (node: ts.Node): void => {
    const visit = (n: ts.Node): void => {
      if (ts.isNewExpression(n) && ts.isIdentifier(n.expression) && classes.includes(n.expression.text)) {
        const cls = n.expression.text;
        if (n.arguments) {
          const open = display.indexOf("(", n.expression.end);
          edits.push({ pos: n.getStart(sf), end: open + 1, text: `$.new(${cls}, [` });
          edits.push({ pos: n.end - 1, end: n.end, text: "])" });
        } else {
          edits.push({ pos: n.getStart(sf), end: n.end, text: `$.new(${cls}, [])` });
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(node);
  };

  // Wraps a branch/loop condition so its step records `kind: "test"` and the boolean result.
  const wrapTest = (expr: ts.Expression, ctx: Ctx, line: number): void => {
    const start = expr.getStart(sf);
    edits.push({ pos: start, text: `$.test(${at(ctx, start, expr.end, line, false)}, ` });
    rewriteNews(expr);
    edits.push({ pos: expr.end, text: ")" });
  };

  // body: the locals declared at the top level of the function. the thunk sits above them, so it waits for those it names
  const annoThunk = (d: Anno, body: string[]): string => {
    const named = new Set(`${d.struct} ${d.from} ${d.to ?? ""}`.match(/(?<![\w$.])[A-Za-z_$][\w$]*/g));
    const needs = body.filter((n) => named.has(n));
    const get = d.kind === "role" ? `$.slot(${d.struct}, ${d.from})` : `$.range(${d.struct}, ${d.from}, ${d.to}, ${d.closed})`;
    const tail = needs.length ? `, needs: ${JSON.stringify(needs)}` : "";
    return `{ name: ${JSON.stringify(d.name)}, kind: "${d.kind}", get: () => ${get}${tail} }`;
  };

  // a transfer source: an element read, a local, or a ternary or parens over them
  const isSource = (e: ts.Expression, ctx: Ctx): boolean => {
    if (ts.isParenthesizedExpression(e)) return isSource(e.expression, ctx);
    if (ts.isElementAccessExpression(e)) return !e.questionDotToken;
    if (ts.isIdentifier(e)) return ctx.scope.some((names) => names.includes(e.text));
    if (ts.isConditionalExpression(e)) return isSource(e.whenTrue, ctx) || isSource(e.whenFalse, ctx);
    return false;
  };

  // every evaluated source position pushes one token: a leaf its item, anything else null
  const wrapSource = (e: ts.Expression, ctx: Ctx): void => {
    if (ts.isParenthesizedExpression(e)) return wrapSource(e.expression, ctx);
    if (ts.isConditionalExpression(e)) {
      wrapSource(e.whenTrue, ctx);
      wrapSource(e.whenFalse, ctx);
      return;
    }
    const start = e.getStart(sf);
    if (ts.isElementAccessExpression(e) && !e.questionDotToken) {
      edits.push({ pos: start, text: "$.xe(" });
      edits.push({ pos: e.expression.end, end: e.argumentExpression.getStart(sf), text: ", " });
      edits.push({ pos: e.argumentExpression.end, end: e.end, text: ")" });
      return;
    }
    if (ts.isIdentifier(e) && isSource(e, ctx)) {
      edits.push({ pos: start, end: e.end, text: `$.xv(${JSON.stringify(e.text)}, ${e.text})` });
      return;
    }
    edits.push({ pos: start, text: "$.xn(" });
    edits.push({ pos: e.end, text: ")" });
  };

  const bindTo = (name: string, e: ts.Expression, ctx: Ctx): void => {
    edits.push({ pos: e.getStart(sf), text: `$.bind(${JSON.stringify(name)}, ` });
    wrapSource(e, ctx);
    edits.push({ pos: e.end, text: ")" });
  };

  // every binding of a local is marked, transfer or not: a computed value must clear what the local held
  const bindDecls = (list: ts.VariableDeclarationList, ctx: Ctx): void => {
    for (const d of list.declarations) {
      if (ts.isIdentifier(d.name) && d.initializer) bindTo(d.name.text, d.initializer, ctx);
    }
  };

  // a map, a set or an empty array bound at its declaration is a structure the tracer follows, named after the local.
  // an array with elements is data and stays plain
  const isMade = (e: ts.Expression): boolean =>
    (ts.isArrayLiteralExpression(e) && e.elements.length === 0) ||
    (ts.isNewExpression(e) && ts.isIdentifier(e.expression) && (e.expression.text === "Map" || e.expression.text === "Set"));

  // pushed after bindDecls, so $.make sits inside $.bind and the shadow holds the tracked proxy
  const makeDecls = (list: ts.VariableDeclarationList): void => {
    for (const d of list.declarations) {
      if (!ts.isIdentifier(d.name) || !d.initializer || !isMade(d.initializer)) continue;
      edits.push({ pos: d.initializer.getStart(sf), text: `$.make(${JSON.stringify(d.name.text)}, ` });
      edits.push({ pos: d.initializer.end, text: ")" });
    }
  };

  // marks pure transfers so the tracer can carry item identity through them. same with directives on or off
  const markTransfers = (stmt: ts.Statement, ctx: Ctx): void => {
    if (ts.isVariableStatement(stmt)) return bindDecls(stmt.declarationList, ctx);
    if (!ts.isExpressionStatement(stmt)) return;
    const e = stmt.expression;
    if (!ts.isBinaryExpression(e) || e.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
    const { left, right } = e;
    if (ts.isIdentifier(left)) return bindTo(left.text, right, ctx);
    if (ts.isElementAccessExpression(left) && isSource(right, ctx)) return wrapSource(right, ctx);
    if (
      ts.isArrayLiteralExpression(left) &&
      ts.isArrayLiteralExpression(right) &&
      left.elements.length === right.elements.length &&
      left.elements.every((t) => ts.isElementAccessExpression(t)) &&
      right.elements.some((s) => isSource(s, ctx))
    ) {
      for (const s of right.elements) wrapSource(s, ctx);
      // a target off a tracked seq must still use up its token
      for (const t of left.elements) {
        const obj = (t as ts.ElementAccessExpression).expression;
        edits.push({ pos: obj.getStart(sf), text: "$.xt(" });
        edits.push({ pos: obj.end, text: ")" });
      }
    }
  };

  function visitBlock(block: ts.Block, ctx: Ctx): void {
    ctx.scope.push([]);
    for (const s of block.statements) visitStatement(s, ctx, true);
    ctx.scope.pop();
  }

  function visitFunction(fn: ts.FunctionDeclaration): void {
    if (!fn.body || !fn.name) return;
    const fname = fn.name.text;
    const start = fn.getStart(sf);
    const params = fn.parameters.flatMap((p) => (ts.isIdentifier(p.name) ? [p.name.text] : []));
    const isAction = take(lineOf(start), ["action"]).length > 0;
    if (take(lineOf(start), ["inline"]).length > 0) {
      if (isAction) throw new Error(`transform: ${fname} is both @action and @inline`);
      return checkInline(fn, fname);
    }
    const spanId = spans.length;
    spans.push({ id: spanId, name: fname, kind: isAction ? "action" : "call", range: addRange(start, fn.end, fname), params });
    if (isAction) actions.push(fname);

    const first = lineOf(fn.body.getStart(sf));
    const last = lineOf(fn.body.end);
    const annos = directives.filter(
      (d): d is Anno => (d.kind === "role" || d.kind === "region") && !claimed.has(d) && d.line >= first && d.line <= last,
    );
    for (const d of annos) claimed.add(d);

    let head = ` $.enter(${spanId}, { ${params.join(", ")} }); try {`;
    const body = fn.body.statements.flatMap((s) => (ts.isVariableStatement(s) ? declared(s.declarationList) : []));
    if (on && annos.length) head += ` $.anno([${annos.map((d) => annoThunk(d, body)).join(", ")}]);`;
    edits.push({ pos: fn.body.getStart(sf) + 1, text: head });
    visitBlock(fn.body, { fname, n: 0, scope: [params.slice()] });
    edits.push({ pos: fn.body.end - 1, text: ` } finally { $.exit(${spanId}); } ` });
  }

  function visitStatement(stmt: ts.Statement, ctx: Ctx, inBlock: boolean): void {
    const start = stmt.getStart(sf);
    const line = lineOf(start);
    if (UNSUPPORTED.includes(stmt.kind)) {
      throw new Error(`transform: ${ts.SyntaxKind[stmt.kind]} on line ${line + 1} is not in spike 1`);
    }
    if (ts.isBlock(stmt)) return visitBlock(stmt, ctx);
    if (ts.isFunctionDeclaration(stmt)) return visitFunction(stmt);
    if (ts.isIfStatement(stmt)) {
      wrapTest(stmt.expression, ctx, line);
      visitStatement(stmt.thenStatement, ctx, false);
      if (stmt.elseStatement) visitStatement(stmt.elseStatement, ctx, false);
      return;
    }
    if (ts.isWhileStatement(stmt) || ts.isDoStatement(stmt)) {
      wrapTest(stmt.expression, ctx, lineOf(stmt.expression.getStart(sf)));
      visitStatement(stmt.statement, ctx, false);
      return;
    }
    if (ts.isForOfStatement(stmt)) {
      const init = stmt.initializer;
      const decl = ts.isVariableDeclarationList(init) && init.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let) ? init : undefined;
      const one = decl?.declarations.length === 1 ? decl.declarations[0] : undefined;
      if (stmt.awaitModifier || !one || !ts.isIdentifier(one.name)) {
        throw new Error(`transform: for-of on line ${line + 1} needs one declared name, as in "for (const x of xs)"`);
      }
      const name = one.name.text;
      const expr = stmt.expression;
      // a test step per pull. the iterable is a thunk, run inside the first of them; parens keep a leading { a value.
      // the locals are a thunk read at each pull; the loop name is unbound where it is made,
      // and an outer local it shadows is unreachable there, so neither is in it
      const id = addRange(init.getStart(sf), expr.end, `${ctx.fname}:${ctx.n++}`);
      const step = take(line, ["step"]).find((d): d is Extract<Directive, { kind: "step" }> => d.kind === "step");
      const [lp, rp] = display[expr.getStart(sf)] === "{" ? ["(", ")"] : ["", ""];
      edits.push({ pos: expr.getStart(sf), text: `$.each(${id}, () => (${localsOf(ctx, name)}), ${JSON.stringify(name)}, () => ${lp}` });
      rewriteNews(expr);
      // the caption takes the loop name as its argument
      edits.push({ pos: expr.end, text: rp + (on && step ? `, (${name}) => ${template(step.text)})` : ")") });
      ctx.scope.push([name]);
      visitStatement(stmt.statement, ctx, false);
      ctx.scope.pop();
      return;
    }
    if (ts.isForStatement(stmt)) {
      const names: string[] = [];
      let pre = "";
      if (stmt.initializer) {
        const init = stmt.initializer;
        pre = at(ctx, init.getStart(sf), init.end, line, true) + "; ";
        if (ts.isVariableDeclarationList(init)) {
          bindDecls(init, ctx);
          names.push(...declared(init));
        }
      }
      const wrap = !inBlock && pre !== "";
      if (pre) edits.push({ pos: start, text: wrap ? "{ " + pre : pre });
      if (stmt.initializer) rewriteNews(stmt.initializer);
      ctx.scope.push(names);
      if (stmt.condition) wrapTest(stmt.condition, ctx, lineOf(stmt.condition.getStart(sf)));
      if (stmt.incrementor) {
        const inc = stmt.incrementor;
        edits.push({ pos: inc.getStart(sf), text: `(${at(ctx, inc.getStart(sf), inc.end, -1, false)}, ` });
        rewriteNews(inc);
        edits.push({ pos: inc.end, text: ")" });
      }
      visitStatement(stmt.statement, ctx, false);
      ctx.scope.pop();
      if (wrap) edits.push({ pos: stmt.end, text: " }" });
      return;
    }
    // a simple statement
    const marker = at(ctx, start, stmt.end, line, true) + "; ";
    edits.push({ pos: start, text: inBlock ? marker : "{ " + marker });
    markTransfers(stmt, ctx);
    if (ts.isVariableStatement(stmt)) makeDecls(stmt.declarationList);
    rewriteNews(stmt);
    if (!inBlock) edits.push({ pos: stmt.end, text: " }" });
    if (ts.isVariableStatement(stmt)) ctx.scope[ctx.scope.length - 1].push(...declared(stmt.declarationList));
  }

  for (const s of sf.statements) if (ts.isFunctionDeclaration(s)) visitFunction(s);

  const dangling = directives.find((d) => !claimed.has(d));
  if (dangling) throw new Error(`transform: @${dangling.kind} near display line ${dangling.line + 1} attaches to nothing`);

  return {
    name,
    display,
    code: applyEdits(display, edits),
    ranges,
    spans,
    sourceHash: createHash("sha256").update(display).digest("hex"),
    actions,
    classes,
  };
}
