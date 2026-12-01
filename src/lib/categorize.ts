export const CATEGORIES = [
  "Moradia",
  "Mercado",
  "Delivery",
  "Restaurantes",
  "Transporte",
  "Saúde",
  "Educação",
  "Assinaturas",
  "Lazer",
  "Jogos",
  "Compras",
  "Cuidados pessoais",
  "Pets",
  "Doações",
  "Tarifas e juros",
  "Dívidas",
  "Investimentos",
  "Impostos",
  "Salário",
  "Transferências",
  "Outros",
] as const;

export type Category = (typeof CATEGORIES)[number];

/** Categorias consideradas "desejos" (regra 50/30/20). */
export const WANT_CATEGORIES: Category[] = [
  "Delivery",
  "Restaurantes",
  "Assinaturas",
  "Lazer",
  "Jogos",
  "Compras",
];

/** Categorias que não são consumo: movimentam patrimônio, não "gastam" dinheiro. */
export const NON_SPENDING_CATEGORIES: Category[] = ["Investimentos", "Transferências", "Salário"];

/**
 * Regras aplicadas sobre a descrição SEM acentos e em minúsculas (ver `stripAccents`),
 * então os padrões são escritos em ASCII. A ORDEM importa: a primeira regra que casar vence.
 *
 * Ordem pensada para evitar falsos positivos:
 *  1. Movimentações que não são gasto (fatura, entre contas, salário, rendimento, aplicação).
 *  2. Juros/tarifas, dívidas e impostos (descrições "técnicas" do banco).
 *  3. Comerciantes específicos (delivery antes de transporte por causa de "Uber Eats";
 *     saúde antes de mercado/compras por causa de "Americanas Farma"; mercado antes de restaurantes).
 *  4. Termos genéricos e Compras (marketplaces) por último.
 *
 * Jogos: lojas, microtransações (diamantes do Free Fire, Robux, RP) E assinaturas de jogos
 * (Game Pass, PS Plus, Nintendo Switch Online, EA Play, Ubisoft+) ficam juntas em "Jogos",
 * para o gasto total com games aparecer num lugar só e o planejador sugerir um único
 * limite/pausa. "Microsoft 365" continua em Assinaturas. A regra de Jogos vem antes de
 * Assinaturas e de Lazer (Steam/PlayStation/Nintendo saíram de Lazer).
 */
const RULES: Array<[RegExp, Category]> = [
  // 0. Financeira de varejo (ex.: Realize CFI): o boleto é a parcela de um carnê/crediário de loja (parcelamento
  //    fora da fatura do cartão, acompanhado em Empréstimos) → Dívidas. Vem antes de tudo porque a razão social
  //    completa ("...crédito, financiamento e investimento") casaria Investimentos.
  [/realize (sociedade|cfi|credito)|(boleto|pagamento efetuado|pagto|pagamento)\W{0,3}realize\b/, "Dívidas"],
  // 1. Não é gasto: pagamento de fatura (evita contar a compra duas vezes) e transferências próprias
  [/pag(amento|to|t)?\.? (de )?fatura|pgto (de )?fatura|pagamento (de )?cartao|pagamento recebido|transf(erencia)? entre contas|mesma titularidade|transf(erencia)? (para )?conta propria|resgate (para )?conta/, "Transferências"],
  // Investimentos antes de Salário: "proventos/dividendos/JCP" de ações e FIIs não são salário
  [/rendimento|rend\.? pago|aplicacao|resgate|\btesouro\b|dividendo|\bjcp\b|juros sobre capital|proventos? (de )?(fii|acoes)|\bcdb\b|\blci\b|\blca\b|corretora(?! de seguros)|xp invest|nuinvest|btg pactual invest|investimento|caixinha|cofrinho|poupanca|porquinho/, "Investimentos"],
  [/salario|folha (de )?pag|pagto sal|proventos|pro-?labore|remuneracao|adiant(amento)? salarial|\bplr\b|participacao (nos )?lucros|13o sal/, "Salário"],

  // 2. Juros, tarifas, dívidas e impostos
  [/rotativo|cheque especial|limite (da conta|especial)|saldo devedor|\bjuros\b|\biof\b|\bmulta\b|\bencargos?\b|\bmora\b|tarifa|anuidade|cesta (de )?servicos?|pacote (de )?servicos?/, "Tarifas e juros"],
  [/emprestimo|financiamento|consignado|parcela acordo|\bacordo\b|crediario|credito pessoal|desenrola|serasa limpa nome/, "Dívidas"],
  [/\bdarf\b|\bipva\b|\biptu\b|imposto|receita federal|das (do )?mei|\bdas simples|detran|licenciamento|sefaz/, "Impostos"],
  // Doações: igreja, dízimo, ONG, vaquinha.
  [/igreja|dizimo|paroquia|vaquinha|vakinha|\bdoac(ao|oes)\b|\bong\b/, "Doações"],

  // 3. Comerciantes
  [/\bsteam|steampowered|valve corp|epic ?games|playstation|\bpsn\b|sony interactive|\bps plus\b|xbox|game ?pass|nintendo|nuuvem|riot ?games?|\briot\b|garena|free ?fire|diamantes? (ff|free)|\d+ ?diamantes|battle\.?net|blizzard|electronic arts|\bea (games|play|app)\b|\bea\.com|ubisoft|\bgog\b|green ?man ?gaming|roblox|robux|twitch|codashop/, "Jogos"],
  [/ifood|ifd\*|rappi|aiqfome|99 ?food|uber ?eats|delivery/, "Delivery"],
  [/netflix|spotify|disney|\bhbo\b|max\.com|prime video|amazon prime|primevideo|youtube premium|google youtube|deezer|globoplay|apple\.com\/bill|icloud|google one|google storage|chatgpt|openai|claude\.ai|anthropic|crunchyro|paramount|smart ?fit|gympass|wellhub|total ?pass|meli ?(\+|mais)|bodytech|selfit|github|microsoft 365/, "Assinaturas"],
  [/farmacia|drogaria|droga ?raia|drogasil|pague menos|panvel|extrafarma|big ben|farma\b|hospital|clinica|laborat|unimed|hapvida|notredame|\bgndi\b|\bamil\b|bradesco saude|sulamerica|odonto|dentista|psicolog|fisioterap|otica|exame/, "Saúde"],
  [/supermerc|hipermerc|super ?mercado|\bmercadinho|minimercado|mercearia|atacad|atacarejo|\bassai\b|carrefour|pao de acucar|hortifruti|sacolao|guanabara|zaffari|savegnago|hirota|\boxxo|\bemporio\b|acougue|padaria|panific|\bfeira\b|frigorifico/, "Mercado"],
  [/restaur|lanchonete|\blanches?\b|salgad|pastel|cachorro.?quente|hot ?dog|hamburg|burger|burguer|\bx-?(tudo|burg|salada|egg)|mc ?donald|\bbk\b|burger king|subway|\bbobs|pizzaria|pizza|sushi|temaki|\bbar\b|churrasc|cafeteria|\bcafe\b|starbucks|outback|coco bambu|habib|spoleto|giraffas|sorveteria|\bacai|\bbistro/, "Restaurantes"],
  // Cartão cola cidade+país no nome ("DL*UBERRIDESSAO PAULOBR"): sem \b no fim de "uber"/"shell".
  // Uber Eats já caiu em Delivery acima; Uberlândia/Uberaba são cidades.
  [/uber(?!landia|aba)|\bl2l\b.*ride|\b99 ?(app|pop|tecnologia|taxi)|99\*|cabify|indriver|\bposto\b|auto ?posto|combust|gasolina|\bshell|ipiranga|petrobras|\bbr mania|estaciona|zona azul|sem parar|conectcar|veloe|\bmetro\b|onibus|bilhete unico|\bsptrans|passagem|latam|gol linhas|azul linhas|voeazul|oficina|autopecas|auto pecas|borracharia|lava ?jato|nupay ?\| ?99/, "Transporte"],
  [/aluguel|quinto ?andar|condominio|energia eletrica|\benergia\b|\benel\b|cemig|copel|aguas de|saneamento|sabesp|copasa|cedae|\bgas\b|comgas|ultragaz|liquigas|supergasbras|nacional gas|internet|fibra|telefonica|\bvivo\b|\bclaro\b|\btim\b|\boi\b|telefonia|seguro residencial/, "Moradia"],
  [/escola|faculdade|universidade|\bcursos?\b|udemy|alura|rocketseat|dio\.me|coursera|livraria|kindle|ingles|idiomas|mensalidade escolar/, "Educação"],
  [/cinema|cinemark|ingresso|sympla|\bshow\b|parque|viagem|hotel|pousada|airbnb|booking|decolar|\bclube\b|teatro/, "Lazer"],
  [/petz|cobasi|pet ?shop|petshop|veterin|agropet|racao/, "Pets"],
  [/\bsalao\b|barbearia|barber|cabeleir|estetica|manicure|perfumaria|boticario|\bnatura\b|sephora|eudora|avon\b/, "Cuidados pessoais"],

  // 4. Compras (marketplaces e varejo). Sem \b no fim: o cartão cola
  //    parcela/cidade no nome ("PERNAMBUCANAS2/5", "MOBLYSAO PAULOBR"). — por último porque "amazon"/"mercado" são genéricos
  [/amazon(?!as|ia)|\bamzn|mercado ?livre|mercadolivre|shopee|shein|aliexpress|\btemu\b|magalu|magazine luiza|americanas|casas bahia|renner|riachuelo|marisa|pernambucanas|\bc&a\b|centauro|netshoes|kabum|zara|leroy merlin|havan|tok ?stok|mobly|camicado|decathlon|fast ?shop/, "Compras"],
];

/** Remove acentos e passa para minúsculas (base para casar regras em ASCII). */
export function stripAccents(s: string): string {
  // \p{M} = marcas diacríticas (acentos) separadas pelo NFD
  return s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

export function categorize(description: string): Category {
  const text = stripAccents(description ?? "");
  for (const [re, cat] of RULES) {
    if (re.test(text)) return cat;
  }
  return "Outros";
}

/** Normaliza descrições de extrato para agrupar (ex.: "IFD*IFOOD 1234" → "IFOOD"). */
export function normalizeMerchant(description: string): string {
  return description
    .toUpperCase()
    .replace(/^(COMPRA (NO )?(CARTAO|CARTÃO|DEBITO|DÉBITO|CREDITO|CRÉDITO)( -)?\s+)/, "")
    .replace(/^(PIX (ENVIADO|RECEBIDO|TRANSF\.?|QRS?)\s*-?\s*)/, "PIX ")
    .replace(/^(IFD\*|PAG\*|PG \*|MP \*|MERCADOPAGO \*|EC \*|PICPAY \*|SUMUP \*|STONE \*|PAYPAL \*|EBANX \*|DL\*)/, "")
    .replace(/PARC(ELA)?\.? ?\d{1,2} ?(\/|DE) ?\d{1,2}/g, "")
    .replace(/\d{2}\/\d{2}(\/\d{2,4})?/g, "")
    .replace(/[*#]|\s\d{3,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
