import { describe, expect, it } from "vitest";
import { parseStatementFile, StatementError } from "./index";
import { MAX_OFX_DEPTH, parseOfxTree } from "./ofx";

const utf8 = (s: string) => new TextEncoder().encode(s);
const HEADER = "OFXHEADER:100\nDATA:OFXSGML\n\n<OFX>";

/** Mede o tempo de uma chamada que deve falhar. */
function timeFailure(fn: () => unknown): { ms: number; error: unknown } {
  const t0 = performance.now();
  let error: unknown = null;
  try {
    fn();
  } catch (e) {
    error = e;
  }
  return { ms: performance.now() - t0, error };
}

describe("OFX: entradas adversariais falham rápido (sem O(n²))", () => {
  it("80k aberturas + 80k fechamentos inexistentes: limite de profundidade", () => {
    const text = HEADER + "<A>".repeat(80_000) + "</B>".repeat(80_000);
    const { ms, error } = timeFailure(() => parseOfxTree(text));
    expect(error).toBeInstanceOf(StatementError);
    expect((error as Error).message).toMatch(/aninhamento/i);
    expect(ms).toBeLessThan(1000);
  });

  it("40k comentários sem fechamento: remoção linear", () => {
    const text = HEADER + "<!--".repeat(40_000);
    const t0 = performance.now();
    const tree = parseOfxTree(text);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(tree.children).toHaveLength(1); // só <OFX>; o comentário aberto consome o resto
  });

  it("40k instruções de processamento sem fechamento: remoção linear", () => {
    const text = HEADER + "<?x".repeat(40_000);
    const t0 = performance.now();
    parseOfxTree(text);
    expect(performance.now() - t0).toBeLessThan(1000);
  });

  it("muitas tags (acima do limite) são rejeitadas com StatementError", () => {
    const text = HEADER + "<NAME>x".repeat(250_000);
    const { ms, error } = timeFailure(() => parseOfxTree(text));
    expect(error).toBeInstanceOf(StatementError);
    expect((error as Error).message).toMatch(/tags demais/i);
    expect(ms).toBeLessThan(1000);
  });

  it("via parseStatementFile a mensagem específica chega ao usuário", () => {
    const text = HEADER + "<A>".repeat(5_000);
    expect(() => parseStatementFile(utf8(text))).toThrow(StatementError);
    expect(() => parseStatementFile(utf8(text))).toThrow(/aninhamento/i);
  });

  it("aninhamento até o limite continua aceito", () => {
    const depth = MAX_OFX_DEPTH - 2; // #root + OFX já ocupam dois níveis
    const text = HEADER + "<A>".repeat(depth) + "</A>".repeat(depth) + "</OFX>";
    expect(() => parseOfxTree(text)).not.toThrow();
  });

  it("comentários e PIs bem formados continuam sendo removidos", () => {
    const text = '<?xml version="1.0"?><?OFX OFXHEADER="200"?><OFX><!-- c <X> --><SIGNONMSGSRSV1><SONRS><CODE>0</CODE></SONRS></SIGNONMSGSRSV1></OFX>';
    const tree = parseOfxTree(text);
    const ofx = tree.children[0];
    expect(ofx.name).toBe("OFX");
    expect(ofx.children.map((c) => c.name)).toEqual(["SIGNONMSGSRSV1"]);
  });
});
