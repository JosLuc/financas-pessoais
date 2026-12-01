import { describe, expect, it } from "vitest";
import { parseBRLToCents } from "./money";
import { categorize, normalizeMerchant } from "./categorize";
import { decodeAccessKey, extractAccessKey, isAllowedSefazUrl, isValidAccessKey, parseNfceHtml, readBodyCapped } from "./nfce";
import { findLikelyDuplicate } from "./dedupe";
import { futureValue, summarizeMonth, type Tx } from "./insights";

const KEY = "35261112345678000190650010000012341123456785";

describe("money", () => {
  it.each([
    ["1.234,56", 123456],
    ["R$ 9,90", 990],
    ["12", 1200],
    ["12.34", 1234],
    ["1.234", 123400],
    ["1,234.56", 123456],
    ["abc", null],
  ])("parse %s", (input, expected) => {
    expect(parseBRLToCents(input)).toBe(expected);
  });
});

describe("categorize: Jogos e lanches", () => {
  it.each([
    "STEAMGAMES.COM 4259522985",
    "STEAM PURCHASE",
    "EPIC GAMES STORE",
    "PLAYSTATION NETWORK",
    "SONY PSN*STORE",
    "PS PLUS ESSENTIAL",
    "MICROSOFT*XBOX",
    "XBOX GAME PASS ULTIMATE",
    "NINTENDO ESHOP",
    "NUUVEM LTDA",
    "RIOT GAMES",
    "GARENA FREE FIRE",
    "100 DIAMANTES FF",
    "BLIZZARD ENT BATTLE.NET",
    "ELECTRONIC ARTS",
    "EA PLAY",
    "UBISOFT STORE",
    "GOG.COM",
    "GREEN MAN GAMING",
    "ROBLOX CORPORATION",
    "TWITCH INTERACTIVE",
  ])("%s → Jogos", (desc) => {
    expect(categorize(desc)).toBe("Jogos");
  });

  it.each([
    "LANCHONETE DO ZE",
    "LANCHE DA ESQUINA",
    "SALGADOS E CIA",
    "PASTELARIA CENTRAL",
    "CACHORRO QUENTE DO BAIRRO",
    "HAMBURGUERIA ARTESANAL",
    "X-TUDO DO NEGO",
  ])("%s → Restaurantes", (desc) => {
    expect(categorize(desc)).toBe("Restaurantes");
  });

  it("não confunde Jogos com outras categorias", () => {
    expect(categorize("MICROSOFT 365")).toBe("Assinaturas");
    expect(categorize("IOF COMPRA INTERNACIONAL STEAM")).toBe("Tarifas e juros");
    expect(categorize("CINEMARK CURITIBA")).toBe("Lazer");
    expect(categorize("DIAMANTES JOALHERIA")).toBe("Outros");
    expect(categorize("IFOOD LANCHES")).toBe("Delivery");
  });
});

describe("categorize", () => {
  it("reconhece comerciantes comuns", () => {
    expect(categorize("IFD*IFOOD DELIVERY")).toBe("Delivery");
    expect(categorize("NETFLIX.COM")).toBe("Assinaturas");
    expect(categorize("UBER *TRIP")).toBe("Transporte");
    expect(categorize("SUPERMERCADOS BOM DIA LTDA")).toBe("Mercado");
    expect(categorize("DROGARIA SAO PAULO")).toBe("Saúde");
    expect(categorize("XYZ QUALQUER")).toBe("Outros");
  });
  it("normaliza descrição", () => {
    expect(normalizeMerchant("IFD*IFOOD 123456")).toBe("IFOOD");
    expect(normalizeMerchant("MAGALU PARC 02/10")).toBe("MAGALU");
    expect(normalizeMerchant("COMPRA CARTAO - NETFLIX.COM")).toBe("NETFLIX.COM");
  });
  it("reconhece redes nacionais e regionais", () => {
    expect(categorize("ZAFFARI")).toBe("Mercado");
    expect(categorize("GUANABARA")).toBe("Mercado");
    expect(categorize("ASSAI ATACADISTA")).toBe("Mercado");
    expect(categorize("PAGUE MENOS")).toBe("Saúde");
    expect(categorize("AMERICANAS FARMA")).toBe("Saúde");
    expect(categorize("AMERICANAS S/A")).toBe("Compras");
    expect(categorize("ENEL DISTRIBUICAO")).toBe("Moradia");
    expect(categorize("AGUAS DE JOINVILLE")).toBe("Moradia");
    expect(categorize("COMGAS")).toBe("Moradia");
    expect(categorize("BILHETE UNICO")).toBe("Transporte");
  });
  it("trata movimentações que não são gasto", () => {
    expect(categorize("PAGAMENTO FATURA CARTAO EXEMPLO")).toBe("Transferências");
    expect(categorize("Pagamento de fatura")).toBe("Transferências");
    expect(categorize("PAGAMENTO RECEBIDO")).toBe("Transferências");
    expect(categorize("TRANSFERENCIA ENTRE CONTAS")).toBe("Transferências");
    expect(categorize("RENDIMENTO CONTA")).toBe("Investimentos");
    expect(categorize("Rendimentos Caixinha")).toBe("Investimentos");
    expect(categorize("APLICACAO CDB")).toBe("Investimentos");
    expect(categorize("DIVIDENDOS ITSA4")).toBe("Investimentos");
    expect(categorize("CREDITO DE SALARIO")).toBe("Salário");
    expect(categorize("Salário Empresa X")).toBe("Salário");
  });
  it("identifica juros, tarifas e dívidas", () => {
    expect(categorize("JUROS ROTATIVO")).toBe("Tarifas e juros");
    expect(categorize("JUROS CHEQUE ESPECIAL")).toBe("Tarifas e juros");
    expect(categorize("IOF COMPRA INTERNACIONAL")).toBe("Tarifas e juros");
    expect(categorize("ANUIDADE CARTAO")).toBe("Tarifas e juros");
    expect(categorize("PARCELA EMPRESTIMO PESSOAL")).toBe("Dívidas");
  });
  it("evita falsos positivos conhecidos", () => {
    expect(categorize("IMPOSTO DE RENDA DARF")).toBe("Impostos"); // "imPOSTO" não é posto de gasolina
    expect(categorize("PIX ENVIADO GASPAR SILVA")).toBe("Outros"); // "GASpar" não é gás
    expect(categorize("ESTIMATIVA TIMBRE")).toBe("Outros"); // "tim" só como palavra
    expect(categorize("RESIDENCIAL MORADA DO SOL")).toBe("Outros"); // "MORAda" não é juros de mora
    expect(categorize("MATERIAL ELETRICO")).toBe("Outros"); // "eletRICO" não é corretora Rico
    expect(categorize("ASSINATURA REVISTA")).toBe("Outros"); // "assiNATURA" não é Natura
    expect(categorize("FAMILIA SOUZA")).toBe("Outros"); // "fAMILia" não é Amil
    expect(categorize("MERCADOLIVRE*LOJA")).toBe("Compras"); // não é supermercado
    expect(categorize("UBER EATS")).toBe("Delivery");
    expect(categorize("AMAZON MARKETPLACE")).toBe("Compras");
    expect(categorize("CORRETORA DE SEGUROS XYZ")).toBe("Outros");
    expect(categorize("NATURA COSMETICOS")).toBe("Cuidados pessoais");
    expect(categorize("TIM S.A.")).toBe("Moradia");
    expect(categorize("AUTO POSTO SHELL")).toBe("Transporte");
  });
});

describe("nfce", () => {
  it("valida dígito verificador", () => {
    expect(isValidAccessKey(KEY)).toBe(true);
    expect(isValidAccessKey(KEY.slice(0, 43) + "0")).toBe(false);
  });
  it("decodifica a chave", () => {
    const info = decodeAccessKey(KEY)!;
    expect(info.uf).toBe("SP");
    expect(info.year).toBe(2026);
    expect(info.month).toBe(11);
    expect(info.cnpj).toBe("12345678000190");
    expect(info.model).toBe("65");
  });
  it("extrai a chave da URL do QR Code", () => {
    const url = `https://www.nfce.fazenda.sp.gov.br/NFCeConsultaPublica/Paginas/ConsultaQRCode.aspx?p=${KEY}|2|1|1|ABCDEF0123`;
    expect(extractAccessKey(url)).toBe(KEY);
    expect(extractAccessKey(KEY.replace(/(\d{4})/g, "$1 "))).toBe(KEY);
    expect(extractAccessKey("https://exemplo.com/?p=123")).toBeNull();
  });
  it("aceita os hosts reais de consulta NFC-e das UFs", () => {
    for (const host of [
      "www.nfce.fazenda.sp.gov.br",
      "sistemas.sefaz.am.gov.br",
      "portalsped.fazenda.mg.gov.br",
      "nfce.fazenda.mg.gov.br",
      "www.fazenda.pr.gov.br",
      "www.sefaz.rs.gov.br",
      "dfe-portal.svrs.rs.gov.br",
      "nfe.sefaz.ba.gov.br",
      "www.sefaz.mt.gov.br",
      "www.sefaznet.ac.gov.br",
      "www.sefaz.al.gov.br",
      "www.sefaz.ap.gov.br",
      "nfce.sefaz.ce.gov.br",
      "www.fazenda.df.gov.br",
      "app.sefaz.es.gov.br",
      "nfe.sefaz.go.gov.br",
      "www.sefaz.ma.gov.br",
      "www.dfe.ms.gov.br",
      "appnfc.sefa.pa.gov.br",
      "www.sefaz.pb.gov.br",
      "nfce.sefaz.pe.gov.br",
      "www.sefaz.pi.gov.br",
      "www4.fazenda.rj.gov.br",
      "nfce.set.rn.gov.br",
      "www.nfce.sefin.ro.gov.br",
      "www.sefaz.rr.gov.br",
      "sat.sef.sc.gov.br",
      "www.nfce.se.gov.br",
      "www.sefaz.to.gov.br",
    ]) {
      expect(isAllowedSefazUrl(`https://${host}/nfce/qrcode?p=1`), host).toBe(true);
    }
  });
  it("recusa outros hosts gov.br e truques de host", () => {
    expect(isAllowedSefazUrl("https://www.gov.br/receitafederal")).toBe(false); // federal, não UF
    expect(isAllowedSefazUrl("https://portal.ba.gov.br/")).toBe(false); // UF, mas não é fazenda/NFC-e
    expect(isAllowedSefazUrl("https://sefaz.xx.gov.br/")).toBe(false); // UF inexistente
    expect(isAllowedSefazUrl("https://localhost.sefaz.ba.gov.br/")).toBe(false);
    expect(isAllowedSefazUrl("https://sefaz.ba.gov.br./")).toBe(false); // ponto final
    expect(isAllowedSefazUrl("https://sefaz.ba.gov.br:8443/")).toBe(false);
    expect(isAllowedSefazUrl("http://[::1]/")).toBe(false);
    expect(isAllowedSefazUrl("https://localhost/")).toBe(false);
  });
  it("lê o corpo com limite de bytes em streaming", async () => {
    const small = new Response("<html>olá</html>", { headers: { "content-type": "text/html; charset=utf-8" } });
    expect(await readBodyCapped(small, 1000)).toBe("<html>olá</html>");

    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(1024));
      },
    });
    await expect(readBodyCapped(new Response(endless), 10_000)).rejects.toThrow("grande demais");
    expect(pulled).toBeLessThan(20); // parou logo após passar do limite

    const declared = new Response("x", { headers: { "content-length": "5000000" } });
    await expect(readBodyCapped(declared, 2_000_000)).rejects.toThrow("grande demais");

    const latin1 = new Response(new Uint8Array([0x45, 0x6d, 0x69, 0x73, 0x73, 0xe3, 0x6f]), {
      headers: { "content-type": "text/html; charset=ISO-8859-1" },
    });
    expect(await readBodyCapped(latin1)).toBe("Emissão");
  });
  it("bloqueia URLs fora da SEFAZ (SSRF)", () => {
    expect(isAllowedSefazUrl("https://nfe.sefaz.ba.gov.br/servicos/nfce/x")).toBe(true);
    expect(isAllowedSefazUrl("https://evil.com/?x=.gov.br")).toBe(false);
    expect(isAllowedSefazUrl("http://169.254.169.254/latest")).toBe(false);
    expect(isAllowedSefazUrl("file:///etc/passwd")).toBe(false);
    expect(isAllowedSefazUrl("https://sefaz.ba.gov.br.evil.com/")).toBe(false);
    expect(isAllowedSefazUrl("https://user:pw@sefaz.ba.gov.br/")).toBe(false);
  });
  it("lê a página padrão de consulta NFC-e", () => {
    const html = `<html><body><div id="conteudo">
      <div id="u20" class="txtTopo">SUPERMERCADO EXEMPLO LTDA</div>
      <div class="text">CNPJ: 12.345.678/0001-90</div>
      <table id="tabResult">
        <tr><td><span class="txtTit">ARROZ 5KG</span><span class="Rqtd"><strong>Qtde.:</strong>1</span><span class="RUN"><strong>UN: </strong>UN</span><span class="RvlUnit"><strong>Vl. Unit.:</strong> 25,90</span></td><td><span class="valor">25,90</span></td></tr>
        <tr><td><span class="txtTit">BANANA</span><span class="Rqtd"><strong>Qtde.:</strong>1,235</span><span class="RUN"><strong>UN: </strong>KG</span><span class="RvlUnit"><strong>Vl. Unit.:</strong> 6,99</span></td><td><span class="valor">8,63</span></td></tr>
      </table>
      <div id="totalNota"><div id="linhaTotal"><label>Valor a pagar R$:</label><span class="totalNumb txtMax">34,53</span></div></div>
      <div id="infos"><ul><li><strong>Emissão: </strong>25/11/2026 18:32:10</li></ul></div>
    </div></body></html>`;
    const r = parseNfceHtml(html);
    expect(r.issuerName).toBe("SUPERMERCADO EXEMPLO LTDA");
    expect(r.issuerCnpj).toBe("12345678000190");
    expect(r.issuedOn).toBe("2026-11-25");
    expect(r.totalCents).toBe(3453);
    expect(r.items).toHaveLength(2);
    expect(r.items[1]).toMatchObject({ description: "BANANA", quantity: 1.235, unit: "KG", unitPriceCents: 699, totalCents: 863 });
  });
});

describe("dedupe", () => {
  const base = { kind: "expense", description: "x" };
  it("encontra a mesma compra vinda de outra fonte com data próxima", () => {
    const candidates = [
      { ...base, id: "a", occurred_on: "2026-11-20", amount_cents: 3453, source: "open_finance" },
      { ...base, id: "b", occurred_on: "2026-11-26", amount_cents: 3453, source: "open_finance" },
    ];
    expect(findLikelyDuplicate(candidates, { occurred_on: "2026-11-25", amount_cents: 3453, source: "nfce" })?.id).toBe("b");
  });
  it("ignora valor diferente, mesma fonte ou data distante", () => {
    const candidates = [
      { ...base, id: "a", occurred_on: "2026-11-25", amount_cents: 3500, source: "open_finance" },
      { ...base, id: "b", occurred_on: "2026-11-25", amount_cents: 3453, source: "nfce" },
      { ...base, id: "c", occurred_on: "2026-11-10", amount_cents: 3453, source: "open_finance" },
    ];
    expect(findLikelyDuplicate(candidates, { occurred_on: "2026-11-25", amount_cents: 3453, source: "nfce" })).toBeNull();
  });
});

describe("insights", () => {
  const tx = (category: string, amount_cents: number, kind: Tx["kind"] = "expense", description = category): Tx => ({
    occurred_on: "2026-11-10", description, amount_cents, kind, category,
  });
  it("calcula taxa de poupança e dicas", () => {
    const s = summarizeMonth(
      [tx("Delivery", 60000, "expense", "IFOOD"), tx("Assinaturas", 4490, "expense", "NETFLIX"), tx("Moradia", 150000), tx("Tarifas e juros", 2500, "expense", "TARIFA PACOTE SERVICOS")],
      500000,
    );
    expect(s.incomeCents).toBe(500000);
    expect(s.incomeSource).toBe("renda cadastrada");
    expect(s.expenseCents).toBe(216990);
    expect(s.savingsRate).toBeCloseTo(0.566, 2);
    expect(s.tips.some((t) => t.title.startsWith("Delivery"))).toBe(true);
    expect(s.tips.some((t) => t.title.includes("tarifas"))).toBe(true);
    // Sem juros/rotativo, o resumo de economia abre a lista
    expect(s.tips[0].title).toContain("Potencial de economia");
    expect(s.tips[0].detail).toMatch(/\/ano/);
    expect(s.emergencyFundTargetCents).toBe(216990 * 6);
  });
  it("renda cadastrada é a base: salário lançado não soma nem substitui", () => {
    const s = summarizeMonth([tx("Salário", 480000, "income")], 500000);
    expect(s.incomeCents).toBe(500000);
    expect(s.incomeSource).toBe("renda cadastrada");
    expect(s.salaryReceivedCents).toBe(480000);
  });
  it("outras entradas (Pix de amigo, estorno) não contam como renda", () => {
    const s = summarizeMonth([tx("Outros", 20000, "income", "PIX RECEBIDO FREELA")], 500000);
    expect(s.incomeCents).toBe(500000);
    expect(s.otherInflowCents).toBe(20000);
    const none = summarizeMonth([tx("Outros", 20000, "income", "PIX RECEBIDO AMIGO")], 0);
    expect(none.incomeCents).toBe(0);
    expect(none.incomeSource).toBe("nenhuma");
  });
  it("sem renda cadastrada usa só o salário que entrou", () => {
    const s = summarizeMonth([tx("Salário", 480000, "income"), tx("Outros", 9000, "income", "ESTORNO")], 0);
    expect(s.incomeCents).toBe(480000);
    expect(s.incomeSource).toBe("transações");
    expect(s.otherInflowCents).toBe(9000);
  });
  it("aporte em investimento não conta como gasto", () => {
    const s = summarizeMonth([tx("Investimentos", 100000, "expense", "APLICACAO CDB"), tx("Mercado", 50000)], 500000);
    expect(s.expenseCents).toBe(50000);
    expect(s.investedCents).toBe(100000);
    expect(s.savingsRate).toBeCloseTo(0.9, 5);
    expect(s.byCategory.map((c) => c.category)).toEqual(["Mercado"]);
  });
  it("prioriza juros de rotativo/cheque especial acima de tudo", () => {
    const s = summarizeMonth(
      [tx("Delivery", 80000, "expense", "IFOOD"), tx("Tarifas e juros", 35000, "expense", "JUROS ROTATIVO"), tx("Tarifas e juros", 2990, "expense", "ANUIDADE")],
      500000,
    );
    expect(s.tips[0].level).toBe("bad");
    expect(s.tips[0].title).toContain("juros");
    expect(s.tips[0].monthlySavingCents).toBe(35000);
    expect(s.tips[1].title).toContain("Potencial de economia");
    expect(s.indicators.find((i) => i.label === "Juros e encargos")?.level).toBe("bad");
    const fees = s.tips.find((t) => t.title.includes("tarifas e anuidade"));
    expect(fees?.monthlySavingCents).toBe(2990);
  });
  it("saldo negativo vem antes de qualquer corte", () => {
    const s = summarizeMonth([tx("Delivery", 200000, "expense", "IFOOD"), tx("Moradia", 350000)], 500000);
    expect(s.balanceCents).toBe(-50000);
    expect(s.tips[0].title).toContain("a mais do que ganhou");
    expect(s.tips.some((t) => t.title.startsWith("Reserva de emergência"))).toBe(false);
  });
  it("ordena cortes pelo impacto em R$", () => {
    const s = summarizeMonth(
      [tx("Delivery", 30000, "expense", "IFOOD"), tx("Compras", 150000, "expense", "SHOPEE"), tx("Mercado", 100000)],
      600000,
    );
    const cuts = s.tips.filter((t) => t.priority === 4 && t.monthlySavingCents);
    const savings = cuts.map((t) => t.monthlySavingCents!);
    expect(savings).toEqual([...savings].sort((a, b) => b - a));
    expect(cuts[0].title).toContain("Compras");
  });
  it("sugere reserva de 6x os gastos e mostra meses guardados", () => {
    const s = summarizeMonth([tx("Moradia", 200000)], 500000, [], { emergencyFundCents: 300000 });
    const reserve = s.tips.find((t) => t.title.startsWith("Reserva de emergência"))!;
    expect(reserve.title).toContain("12.000,00");
    expect(reserve.detail).toContain("completa em ~3 meses"); // faltam 9.000 / sobra 3.000
    expect(s.indicators.find((i) => i.label === "Reserva de emergência")?.level).toBe("bad"); // 1,5 mês
  });
  it("rodízio de streamings estima economia", () => {
    const s = summarizeMonth(
      [tx("Assinaturas", 4490, "expense", "NETFLIX.COM"), tx("Assinaturas", 2190, "expense", "SPOTIFY"), tx("Assinaturas", 3390, "expense", "DISNEY PLUS")],
      500000,
    );
    const subs = s.tips.find((t) => t.title.includes("assinatura"))!;
    expect(subs.monthlySavingCents).toBe(3390); // rodízio de vídeo: mantém Netflix, pausa Disney; música (Spotify) fica fora do rodízio
  });
  it("corridas por app e mercado acima de 15%", () => {
    const s = summarizeMonth([tx("Transporte", 40000, "expense", "UBER *TRIP"), tx("Mercado", 90000, "expense", "SUPERMERCADOS BOM DIA")], 500000);
    expect(s.tips.some((t) => t.title.startsWith("Corridas por app"))).toBe(true);
    expect(s.tips.some((t) => t.title.startsWith("Mercado"))).toBe(true);
  });
  it("valor futuro", () => {
    expect(futureValue(10000, 0, 12)).toBe(120000);
    expect(futureValue(10000, 0.01, 12)).toBe(126825);
  });
});
