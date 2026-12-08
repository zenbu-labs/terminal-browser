import { requireBinding } from "./binding";
import { type Color, parseColor } from "./styles";

export type ShaderParamType = "num" | "vec2" | "color";

export interface Shader {
  readonly program: number;
  readonly source: string;
  readonly params: readonly { name: string; type: ShaderParamType }[];
}

export type ShaderParam = number | [number, number] | Color;

export interface ShaderUse {
  program: Shader;
  id: string;
  params?: Record<string, ShaderParam>;
  time?: number;
  overflow?: "clip" | "visible";
  // fixme: placeholder copy
  /** What a span shader reads: "ink" is the span's glyphs alone, "cells" is everything drawn in its cells (background, selection, glyphs), and its output replaces those cells. */
  source?: "ink" | "cells";
  // fixme: placeholder copy
  /** Device pixels added to every side of a span shader's region, so the program has blocks there to draw into. */
  margin?: number;
}

export class ShaderError extends Error {
  readonly kind: string;
  readonly line: number;
  readonly column: number;

  constructor(kind: string, line: number, column: number, message: string) {
    super(`${line}:${column}: ${message}`);
    this.name = "ShaderError";
    this.kind = kind;
    this.line = line;
    this.column = column;
  }
}

const compiled = new Map<string, Shader>();

export function shader(source: string): Shader {
  const known = compiled.get(source);
  if (known) return known;
  const compile = requireBinding().compileShader;
  // fixme: placeholder copy
  if (!compile) throw new Error("this engine can't run shaders");
  const result = compile(source);
  if (result.error) throw new ShaderError(result.error.kind, result.error.line, result.error.column, result.error.message);
  const made: Shader = Object.freeze({
    program: result.program!,
    source,
    params: Object.freeze(result.params.map((p) => ({ name: p.name, type: p.kind as ShaderParamType }))),
  });
  compiled.set(source, made);
  return made;
}

function paramValue(name: string, type: ShaderParamType, value: ShaderParam): unknown {
  const fail = (wanted: string) => {
    // fixme: placeholder copy
    throw new TypeError(`shader param "${name}" must be ${wanted}`);
  };
  if (type === "num") return typeof value === "number" ? value : fail("a number");
  if (type === "vec2") return Array.isArray(value) && value.length === 2 && value.every((v) => typeof v === "number") ? value : fail("[x, y]");
  return parseColor(value as Color);
}

export function serializeShader(use: ShaderUse) {
  const { program } = use;
  const given = use.params ?? {};
  for (const name of Object.keys(given)) {
    // fixme: placeholder copy
    if (!program.params.some((p) => p.name === name)) throw new TypeError(`shader has no param "${name}"`);
  }
  return {
    id: use.id,
    program: program.program,
    params: program.params.map((p) => (p.name in given ? paramValue(p.name, p.type, given[p.name]) : null)),
    time: use.time,
    overflow: use.overflow,
    source: use.source,
    margin: use.margin,
  };
}
