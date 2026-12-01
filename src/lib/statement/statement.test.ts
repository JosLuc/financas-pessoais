import { describe, expect, it } from "vitest";
import { decodeBytes, parseAmountCents, parseOfxDate } from "./common";
import { detectDelimiter, parseCsvDate, parseCsvText } from "./csv";
import {
  INTER_CSV,
  INTER_OFX_COMMA,
  ITAU_CSV,
  ITAU_OFX_SGML,
  MERCADO_PAGO_CSV,
  NUBANK_ACCOUNT_CSV,
  NUBANK_CARD_CSV,
  NUBANK_CARD_OFX_XML,
  SPLIT_COLUMNS_CSV,
} from "./fixtures";
import { hasAllowedExtension, maskAccount, parseStatementFile, statementPeriod, StatementError } from "./index";
import { ofxDescription } from "./ofx";

const utf8 = (s: string) => new TextEncoder().encode(s);
const latin1 = (s: string) => new Uint8Array(Buffer.from(s, "latin1"));

describe("parseAmountCents", () => {
  it.each([
    ["-89.90", ".", -8990],
    ["5000.00", ".", 500000],
    ["-1.234,56", ",", -123456],
    ["-45,00", ",", -4500],
    ["1,234.56", ",", 123456], // os dois separadores: o último é o decimal
    ["R$ 1.000,00", ",", 100000],
    ["(50,00)", ",", -5000],
    ["50,00-", ",", -5000],
    ["50,00 D", ",", -5000],
    ["50,00 C", ",", 5000],
    ["+12", ".", 1200],
  ])("%s (%s) → %i", (raw, dec, cents) => {
    expect(parseAmountCents(raw, dec as "," | ".")).toBe(cents);
  });

  it("rejeita lixo", () => {
    expect(parseAmountCents("abc", ".")).toBeNull();
    expect(parseAmountCents("", ".")).toBeNull();
    expect(parseAmountCents("1.2.3,4,5", ",")).toBeNull();
  });
});

describe("parseOfxDate", () => {
  it("com hora e fuso converte para a data no fuso do app (padrão São Paulo, UTC-3)", () => {
    // 01:00 em Brasília (-3) = 01:00 no fuso do app: mesmo dia
    expect(parseOfxDate("20261102010000[-03:EST]")).toBe("2026-11-02");
    // 23:30 em UTC-4 = 00:30 do dia seguinte em São Paulo
    expect(parseOfxDate("20261101233000[-4:AMT]")).toBe("2026-11-02");
    // UTC 02:00 = 23:00 do dia anterior em São Paulo
    expect(parseOfxDate("20261125020000[0:GMT]")).toBe("2026-11-24");
  });

  it("meia-noite, só data ou sem fuso: usa o dia como veio", () => {
    expect(parseOfxDate("20261125000000[-3:BRT]")).toBe("2026-11-25");
    expect(parseOfxDate("20261125")).toBe("2026-11-25");
    expect(parseOfxDate("20261125120000")).toBe("2026-11-25");
    expect(parseOfxDate("20261125120000.000[-3]")).toBe("2026-11-25");
  });

  it("rejeita data inválida", () => {
    expect(parseOfxDate("20260230")).toBeNull();
    expect(parseOfxDate("abc")).toBeNull();
  });
});

describe("decodeBytes", () => {
  it("UTF-8 com BOM", () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8("Descrição")]);
    const d = decodeBytes(bytes);
    expect(d.encoding).toBe("utf-8");
    expect(d.text).toBe("Descrição");
  });

  it("windows-1252 declarado no cabeçalho OFX", () => {
    const d = decodeBytes(latin1(ITAU_OFX_SGML));
    expect(d.declared).toBe("1252");
    expect(d.encoding).toBe("windows-1252");
    expect(d.text).toContain("PADARIA PÃO QUENTE");
  });

  it("declara 1252 mas manda UTF-8 válido: UTF-8 vence (sem mojibake)", () => {
    const d = decodeBytes(utf8(ITAU_OFX_SGML));
    expect(d.encoding).toBe("utf-8");
    expect(d.text).toContain("FARMÁCIA SAÚDE");
  });

  it("CSV latin-1 sem declaração cai para windows-1252", () => {
    const d = decodeBytes(latin1("Data;Descrição\n"));
    expect(d.encoding).toBe("windows-1252");
    expect(d.text).toContain("Descrição");
  });

  it("ISO-8859-1 declarado em XML", () => {
    const d = decodeBytes(latin1(`<?xml version="1.0" encoding="ISO-8859-1"?><OFX><MEMO>Pão</MEMO></OFX>`));
    expect(d.declared).toBe("ISO-8859-1");
    expect(d.encoding).toBe("iso-8859-1");
    expect(d.text).toContain("Pão");
  });
});

describe("OFX", () => {
  it("Itaú SGML 1252: conta, transações, saldo e fuso", () => {
    const st = parseStatementFile(latin1(ITAU_OFX_SGML));
    expect(st.format).toBe("ofx");
    expect(st.encoding).toBe("windows-1252");
    expect(st.accounts).toEqual([
      {
        bankId: "0341",
        acctId: "1234567890",
        acctType: "CHECKING",
        type: "BANK",
        ledgerBalanceCents: 474760,
        balanceDate: "2026-11-25",
      },
    ]);
    expect(st.rows).toHaveLength(4);
    expect(st.rows[0]).toEqual({
      externalId: "ofx:1234567890:20261103001",
      date: "2026-11-03",
      amountCents: 8990,
      direction: "debit",
      description: "PADARIA PÃO QUENTE",
      accountHint: "1234567890",
    });
    // <NAME> vazio não engole o <MEMO> seguinte
    expect(st.rows[1]).toMatchObject({ direction: "credit", amountCents: 500000, description: "SALARIO EMPRESA FICTICIA LTDA" });
    expect(st.rows[3]).toMatchObject({ date: "2026-11-02", description: "FARMÁCIA SAÚDE", amountCents: 1250 });
    expect(statementPeriod(st.rows)).toEqual({ from: "2026-11-02", to: "2026-11-10" });
  });

  it("Inter: vírgula decimal, NAME+MEMO, FITID repetido (duplicata e reaproveitado) e valor zero", () => {
    const st = parseStatementFile(utf8(INTER_OFX_COMMA));
    expect(st.accounts[0]).toMatchObject({ bankId: "077", acctId: "99887766", ledgerBalanceCents: 250010, balanceDate: "2026-11-22" });
    expect(st.rows.map((r) => [r.date, r.amountCents, r.description])).toEqual([
      ["2026-11-20", 123456, "Pagamento efetuado - Boleto Escola Fictícia"],
      ["2026-11-21", 4500, "Compra no débito Mercado Bom Preço"],
      ["2026-11-22", 1990, "Assinatura - Streaming Fictício"],
    ]);
    expect(st.rows[1].externalId).toBe("ofx:99887766:INTER-2");
    expect(st.rows[2].externalId).toMatch(/^ofx:99887766:INTER-2\.[0-9a-f]{10}$/);
    expect(st.skipped).toBe(2); // duplicata exata + valor zero
    expect(st.warnings[0]).toMatch(/FITID/);
  });

  it("Nubank cartão OFX 2 (XML): CCACCTFROM vira CREDIT, entidades decodificadas", () => {
    const st = parseStatementFile(utf8(NUBANK_CARD_OFX_XML));
    expect(st.accounts[0]).toMatchObject({ type: "CREDIT", acctType: "CREDITCARD", ledgerBalanceCents: -9330 });
    expect(st.rows.map((r) => [r.direction, r.amountCents, r.description])).toEqual([
      ["debit", 6340, "Restaurante Sabor & Arte"],
      ["debit", 2990, "Uber *Trip"],
      ["credit", 80000, "Pagamento recebido"],
    ]);
    expect(st.rows[0].externalId).toBe("ofx:a1b2c3d4-0000-1111-2222-333344445555:6720aa01-0000-4000-8000-000000000001");
  });

  it("mesmo FITID em contas diferentes gera external_ids diferentes", () => {
    const other = ITAU_OFX_SGML.replace("<ACCTID>1234567890", "<ACCTID>5555");
    const a = parseStatementFile(utf8(ITAU_OFX_SGML)).rows[0].externalId;
    const b = parseStatementFile(utf8(other)).rows[0].externalId;
    expect(a).not.toBe(b);
  });

  it("reimportar o mesmo arquivo gera exatamente os mesmos external_ids", () => {
    const ids = () => parseStatementFile(utf8(INTER_OFX_COMMA)).rows.map((r) => r.externalId);
    expect(ids()).toEqual(ids());
    // Mesmo conteúdo baixado de novo em 1252 gera os mesmos ids.
    expect(parseStatementFile(latin1(INTER_OFX_COMMA)).rows.map((r) => r.externalId)).toEqual(ids());
  });

  it("ofxDescription não repete NAME contido no MEMO", () => {
    expect(ofxDescription("PIX", "PIX ENVIADO FULANO")).toBe("PIX ENVIADO FULANO");
    expect(ofxDescription("COMPRA CARTAO MERCADO BOM PRECO", "MERCADO")).toBe("COMPRA CARTAO MERCADO BOM PRECO");
    expect(ofxDescription(null, "  Só   memo ")).toBe("Só memo");
  });
});

describe("CSV", () => {
  it("detecta delimitador e respeita aspas", () => {
    expect(detectDelimiter(NUBANK_ACCOUNT_CSV)).toBe(",");
    expect(detectDelimiter(ITAU_CSV)).toBe(";");
    expect(parseCsvText('a;"b;c";"d ""e"""\n1;2;3', ";")).toEqual([
      ["a", "b;c", 'd "e"'],
      ["1", "2", "3"],
    ]);
  });

  it("datas dd/mm/yyyy, dd-mm-yyyy, yyyy-mm-dd e ISO com fuso", () => {
    expect(parseCsvDate("05/11/2026", "dmy")).toBe("2026-11-05");
    expect(parseCsvDate("05-11-26", "dmy")).toBe("2026-11-05");
    expect(parseCsvDate("2026-11-05", "ymd")).toBe("2026-11-05");
    expect(parseCsvDate("2026-11-05T01:30:00.000-03:00", "iso-datetime")).toBe("2026-11-05");
    // 00:30 em UTC-4 = 01:30 em São Paulo (fuso padrão do app); 23:30 em UTC-4 = 00:30 do dia seguinte
    expect(parseCsvDate("2026-11-05T00:30:00.000-04:00", "iso-datetime")).toBe("2026-11-05");
    expect(parseCsvDate("2026-11-04T23:30:00.000-04:00", "iso-datetime")).toBe("2026-11-05");
    expect(parseCsvDate("2026-11-05T02:30:00.000Z", "iso-datetime")).toBe("2026-11-04");
    expect(parseCsvDate("31/02/2026", "dmy")).toBeNull();
  });

  it("Nubank conta: vírgula, ponto decimal, Identificador vira external_id", () => {
    const st = parseStatementFile(utf8(NUBANK_ACCOUNT_CSV));
    expect(st.format).toBe("csv");
    expect(st.csv?.delimiter).toBe(",");
    expect(st.csv?.decimal).toBe(".");
    expect(st.csv?.mapping).toMatchObject({ date: 0, amount: 1, id: 2, description: [3], invertSign: false });
    expect(st.rows.map((r) => [r.date, r.direction, r.amountCents])).toEqual([
      ["2026-11-01", "debit", 2550],
      ["2026-11-03", "credit", 320000],
      ["2026-11-05", "debit", 120000],
    ]);
    expect(st.rows[1].description).toContain("EMPRESA EXEMPLO LTDA");
    expect(st.rows.every((r) => /^csv:[0-9a-f]{24}$/.test(r.externalId))).toBe(true);
  });

  it("Nubank fatura (date,title,amount): inverte o sinal", () => {
    const st = parseStatementFile(utf8(NUBANK_CARD_CSV));
    expect(st.csv?.mapping.invertSign).toBe(true);
    expect(st.rows.map((r) => [r.direction, r.amountCents])).toEqual([
      ["debit", 6340],
      ["debit", 2990],
      ["credit", 80000],
    ]);
  });

  it("Itaú: ignora linhas de SALDO e pega o saldo mais recente", () => {
    const st = parseStatementFile(latin1(ITAU_CSV));
    expect(st.encoding).toBe("windows-1252");
    expect(st.csv?.mapping).toMatchObject({ date: 0, description: [1], amount: 3, balance: 4 });
    expect(st.rows.map((r) => r.description)).toEqual(["PADARIA PAO QUENTE", "SALARIO EMPRESA FICTICIA", "PIX TRANSF MARIA SOUZA"]);
    expect(st.rows[1].amountCents).toBe(500000);
    expect(st.skipped).toBe(2);
    expect(st.accounts[0]).toMatchObject({ ledgerBalanceCents: 576010, balanceDate: "2026-11-10" });
  });

  it("Inter: pula preâmbulo, junta Histórico + Descrição, saldo em ordem decrescente", () => {
    const st = parseStatementFile(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8(INTER_CSV)]));
    expect(st.csv?.headerRow).toBe(4);
    expect(st.csv?.mapping.description).toEqual([1, 2]);
    expect(st.rows[0]).toMatchObject({ date: "2026-11-22", amountCents: 3000, description: "Pix enviado - Fulano de Tal" });
    expect(st.rows[2].amountCents).toBe(123456);
    expect(st.accounts[0]).toMatchObject({ ledgerBalanceCents: 250010, balanceDate: "2026-11-22" });
  });

  it("Mercado Pago: pula o resumo, dd-mm-yyyy, REFERENCE_ID", () => {
    const st = parseStatementFile(utf8(MERCADO_PAGO_CSV));
    expect(st.csv?.mapping).toMatchObject({ date: 0, description: [1], id: 2, amount: 3, balance: 4 });
    expect(st.rows.map((r) => [r.date, r.direction, r.amountCents])).toEqual([
      ["2026-11-02", "credit", 35],
      ["2026-11-04", "debit", 8000],
      ["2026-11-07", "credit", 24965],
    ]);
    expect(st.accounts[0].ledgerBalanceCents).toBe(27000);
  });

  it("colunas separadas de Entrada/Saída", () => {
    const st = parseStatementFile(utf8(SPLIT_COLUMNS_CSV));
    expect(st.csv?.mapping).toMatchObject({ amount: null, credit: 2, debit: 3 });
    expect(st.rows.map((r) => [r.direction, r.amountCents])).toEqual([
      ["credit", 35000],
      ["debit", 12035],
    ]);
  });

  it("linhas idênticas no mesmo arquivo viram external_ids diferentes e estáveis", () => {
    const csv = "Data;Descrição;Valor\n01/11/2026;Café;-5,00\n01/11/2026;Café;-5,00\n";
    const a = parseStatementFile(utf8(csv)).rows.map((r) => r.externalId);
    const b = parseStatementFile(utf8(csv)).rows.map((r) => r.externalId);
    expect(new Set(a).size).toBe(2);
    expect(a).toEqual(b);
  });

  it("mapeamento do usuário substitui o detectado", () => {
    const csv = "quando;o que;quanto\n01/11/2026;Feira;-30,00\n";
    const auto = parseStatementFile(utf8(csv));
    expect(auto.rows).toHaveLength(1); // sem cabeçalho reconhecido: inferido pelo conteúdo
    const manual = parseStatementFile(utf8(csv), { date: 0, description: [1], amount: 2 });
    expect(manual.rows[0]).toMatchObject({ date: "2026-11-01", amountCents: 3000, description: "Feira", direction: "debit" });
    const inverted = parseStatementFile(utf8(csv), { invertSign: true });
    expect(inverted.rows[0].direction).toBe("credit");
  });

  it("sem colunas utilizáveis: devolve preview com aviso, sem linhas", () => {
    const st = parseStatementFile(utf8("a;b\nx;y\n"));
    expect(st.rows).toHaveLength(0);
    expect(st.warnings[0]).toMatch(/data e valor/);
    expect(st.csv?.headers).toHaveLength(2);
  });
});

describe("validação do arquivo", () => {
  it("rejeita binário, vazio e grande demais", () => {
    expect(() => parseStatementFile(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0x01]))).toThrow(StatementError);
    expect(() => parseStatementFile(new Uint8Array())).toThrow(/vazio/);
    expect(() => parseStatementFile(new Uint8Array(2 * 1024 * 1024 + 1).fill(65))).toThrow(/2 MB/);
  });

  it("extensões aceitas e máscara da conta", () => {
    expect(hasAllowedExtension("extrato.OFX")).toBe(true);
    expect(hasAllowedExtension("extrato.csv")).toBe(true);
    expect(hasAllowedExtension("extrato.pdf")).toBe(false);
    expect(maskAccount("1234567890")).toBe("•••• 7890");
    expect(maskAccount("csv")).toBe("—");
  });
});
