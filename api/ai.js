import {
  processAIChat,
  generateWithFallback
} from "../server/geminiService.js";
import { extrairDadosDocumento, extrairMovimentosExtrato } from "../server/lib/multimodalService.js";
import { exigirSessaoValida } from "../server/lib/verificarSessao.js";
import { supabase } from "../server/lib/supabaseServer.js";
import { registarAcessoDocumento } from "../server/lib/documentAccessLog.js";
import { aplicarLimiteTaxa } from "../server/lib/rateLimiter.js";

export default async function handler(req, res) {
  const acao = req.query?.acao || req.body?.acao;

  // Todas as ações reais deste endpoint (chamadas ao Gemini, com custo real)
  // exigem sessão válida — os GETs de "status: online" de cada ação
  // continuam públicos (não fazem nenhum trabalho real).
  let utilizadorAutenticado = null;
  if (req.method === "POST") {
    utilizadorAutenticado = await exigirSessaoValida(req, res);
    if (!utilizadorAutenticado) return;

    // Limite mais apertado do que /api/data: cada chamada aqui tem custo
    // real em créditos de IA — um bug num loop ou uma conta comprometida
    // não deve conseguir esgotar o orçamento de IA do condomínio.
    if (!aplicarLimiteTaxa(req, res, {
      chave: `ai:${utilizadorAutenticado.email}`,
      limite: 20,
      janelaMs: 60000,
      mensagem: "Demasiados pedidos à IA em pouco tempo. Aguarde um momento e tente novamente."
    })) {
      return;
    }
  }

  // Registo RGPD de leitura por OCR (ver server/lib/documentAccessLog.js) —
  // só para as ações que leem mesmo um documento real do utilizador
  // (reconhecer-*), nunca para chat/geração de texto, que não leem nenhum
  // documento anexado.
  const AÇÕES_OCR_A_REGISTAR = new Set([
    "reconhecer-recibo", "reconhecer-anexo", "reconhecer-apolice",
    "reconhecer-proposta", "reconhecer-contrato", "reconhecer-contrato-adjudicacao",
    "classificar-documento", "classificar-documento-inspecao"
  ]);
  if (utilizadorAutenticado && AÇÕES_OCR_A_REGISTAR.has(acao)) {
    registarAcessoDocumento(supabase, { email: utilizadorAutenticado.email, acao: `OCR:${acao}`, caminho: "(documento anexado pelo utilizador)" }).catch(() => {});
  }

  // 1. CHAT COM IA (/api/ai-assistant/chat -> ?acao=chat)
  if (acao === "chat" || acao === "ai-assistant/chat") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "ai-assistant/chat" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const userRole = req.headers["x-user-role"] || "ADMIN";
      const userEmail = req.headers["x-user-email"] || "";
      const payload = {
        messages: req.body?.messages || [],
        enableWebSearch: req.body?.enableWebSearch,
        predioInfo: req.body?.predioInfo,
        userRole,
        userEmail
      };

      const result = await processAIChat(payload);
      return res.status(200).json(result);
    } catch (err) {
      console.error("[api/ai?acao=chat] Erro:", err);
      return res.status(500).json({
        error: err?.message || "Erro interno ao processar conversa com a IA."
      });
    }
  }

  // 2. NOTIFICAÇÃO LEGAL DE COBRANÇA (/api/generate-legal-notice -> ?acao=generate-legal-notice)
  if (acao === "generate-legal-notice") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/generate-legal-notice" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { proprietario, fracao } = req.body || {};
      const prompt = `Como advogado especialista em Direito de Condomínios em Portugal (Código Civil artigos 1414.º a 1438.º-A e Decreto-Lei 268/2022), redige uma Notificação Formal de Cobrança Extrajudicial de Quotas de Condomínio em Atraso com força de interpelação e aviso de constituição de título executivo.

Dados do Devedor e da Fração:
- Nome do Condómino / Proprietário: ${proprietario?.nome || "Exmo.(a) Senhor(a)"}
- Morada / Contacto: ${proprietario?.email || ""} ${proprietario?.telefone || ""}
- Fração: ${fracao?.fracao || "Fração"} (Piso: ${fracao?.piso || ""}, Tipologia: ${fracao?.tipologia || ""})
- Quota Mensal: ${fracao?.quota_mensal || 0} €
- Valor Total em Dívida: ${fracao?.divida_total || fracao?.quota_mensal || 0} €

Redige o documento formal e estruturado com:
1. Identificação da Administração do Condomínio.
2. Descrição pormenorizada da mora e fundamentação legal (art. 1424.º e 1434.º do Código Civil, e art. 6.º do Decreto-Lei 268/94).
3. Prazo improrrogável de 15 dias para liquidação ou acordo de pagamento.
4. Advertência expressa de instauração de competente Ação Executiva caso não haja regularização.
5. Menção de que a Ata da Assembleia de Condóminos constitui Título Executivo nos termos da lei.`;

      const responseText = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }] }]
      });

      return res.status(200).json({ noticeText: responseText, text: responseText });
    } catch (err) {
      console.error("[api/ai?acao=generate-legal-notice] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao gerar notificação legal." });
    }
  }

  // 3. CONSULTA JURÍDICA (/api/ai-query -> ?acao=ai-query)
  if (acao === "ai-query") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/ai-query" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { prompt } = req.body || {};
      if (!prompt) {
        return res.status(400).json({ error: "Prompt não fornecido." });
      }

      const responseText = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        systemInstruction: "És um jurista e consultor perito em Direito das Coisas e Regime de Propriedade Horizontal em Portugal (Código Civil e DL 268/2022). Responde de modo rigoroso, citando artigos legais aplicáveis e jurisprudência consolidada sempre que pertinente."
      });

      return res.status(200).json({ answer: responseText, reply: responseText });
    } catch (err) {
      console.error("[api/ai?acao=ai-query] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao responder à questão jurídica." });
    }
  }

  // 3b. RESUMO EXECUTIVO DO PAINEL DE CONTROLO (?acao=resumo-painel)
  if (acao === "resumo-painel") {
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { predioNome, saldoCaixa, fundoReserva, quotasEmAtraso, ocorrenciasAbertas, totalFracoes } = req.body || {};

      const prompt = `Gera um resumo executivo curto (máx. 6 linhas, em português de Portugal) para a administração do condomínio "${predioNome || "Edifício"}", com base nestes dados reais:
- Saldo de caixa atual: ${Number(saldoCaixa || 0).toFixed(2)} €
- Fundo de reserva: ${Number(fundoReserva || 0).toFixed(2)} €
- Frações com quotas em atraso: ${Array.isArray(quotasEmAtraso) ? quotasEmAtraso.length : 0} de ${totalFracoes || 0}
${Array.isArray(quotasEmAtraso) && quotasEmAtraso.length > 0 ? quotasEmAtraso.map(q => `  • Fração ${q.fracao}: ${Number(q.valor).toFixed(2)} € em atraso`).join("\n") : ""}
- Ocorrências abertas: ${ocorrenciasAbertas || 0}

Escreve em tom profissional e direto, destacando apenas o que exige atenção da administração. Não inventes dados que não constam acima.`;

      const responseText = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        systemInstruction: "És um assistente de gestão de condomínios em Portugal. Resumes dados financeiros e operacionais reais de forma clara e objetiva, sem inventar factos."
      });

      return res.status(200).json({ resumo: responseText });
    } catch (err) {
      console.error("[api/ai?acao=resumo-painel] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao gerar o resumo executivo." });
    }
  }

  // 4. PREVISÃO ORÇAMENTAL (/api/predict-budget -> ?acao=predict-budget)
  // PREVISÃO ORÇAMENTAL — NARRATIVA (?acao=predict-budget)
  // Antes disto, o pedido enviava despesas/receitas/obras REAIS mas o
  // prompt só usava "predio" e "fracoes" — todo o resto (movimentos,
  // avisos, obras, rubricas editadas pelo administrador) era ignorado. Pior
  // ainda: a resposta era só {prediction: <texto>}, mas o cliente esperava
  // um objeto estruturado complexo (despesas_previstas, quota_minima,
  // chart_data, etc.) que nunca veio — os números que apareciam no ecrã
  // eram sempre os valores de exemplo iniciais, nunca uma resposta real.
  //
  // Os NÚMEROS (despesas, receitas, quotas, gráfico de 12 meses) passaram a
  // ser calculados de forma determinística no cliente, a partir de rubricas
  // reais e editáveis pelo administrador (handleRecalculateBudget em
  // IAAvancada.tsx) — matemática financeira simples não deve ser "pedida"
  // a um modelo de linguagem, que não garante rigor aritmético. A IA fica
  // só com o que lhe compete mesmo: escrever a análise narrativa em
  // português, com base nos números reais já calculados (nunca inventa
  // valores novos).
  if (acao === "predict-budget") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/ai?acao=predict-budget" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const {
        predioNome,
        numFracoes,
        despesasPrevistas,
        receitasPrevistas,
        fundoMinimoLegal,
        fundoRecomendado,
        saldoAnualPrevisto,
        quotaMinima,
        quotaRecomendada,
        quotaIdeal,
        totalObrasReal,
        obrasPendentes,
        inadimplenciaHistorica
      } = req.body || {};

      const prompt = `És um administrador experiente de condomínios em Portugal a redigir a análise narrativa de um orçamento anual já calculado (os números abaixo são reais e definitivos — nunca os alteres nem inventes outros).

Edifício: ${predioNome || "Condomínio"} (${numFracoes || "?"} frações).
Despesas anuais previstas: €${(despesasPrevistas || 0).toFixed(2)}
Receitas anuais previstas: €${(receitasPrevistas || 0).toFixed(2)}
Fundo de reserva mínimo legal (10%, DL 268/94): €${(fundoMinimoLegal || 0).toFixed(2)}
Fundo de reserva recomendado: €${(fundoRecomendado || 0).toFixed(2)}
Saldo anual previsto: €${(saldoAnualPrevisto || 0).toFixed(2)}
Quota mensal mínima por fração: €${(quotaMinima || 0).toFixed(2)}
Quota mensal recomendada por fração: €${(quotaRecomendada || 0).toFixed(2)}
Quota mensal ideal por fração: €${(quotaIdeal || 0).toFixed(2)}
Custo total de obras extraordinárias pendentes: €${(totalObrasReal || 0).toFixed(2)}
Obras pendentes: ${Array.isArray(obrasPendentes) && obrasPendentes.length > 0 ? obrasPendentes.map(o => `"${o.titulo}" (€${o.custo})`).join(", ") : "nenhuma obra extraordinária pendente registada"}
Taxa de inadimplência histórica assumida: ${inadimplenciaHistorica || 0}%

Escreve uma análise curta e clara para a administração, em português de Portugal, usando SEMPRE estes números exatos (nunca outros). Devolve APENAS um JSON válido, sem markdown, no formato exato:
{"impacto_obras": "...", "impacto_quotas_extraordinarias": "...", "impacto_inadimplencia_prevista": "...", "explicacao_quotas": "...", "impacto_fundo": "...", "impacto_saldo": "..."}

Cada campo deve ter 1 a 3 frases. Se não houver obras pendentes, impacto_obras e impacto_quotas_extraordinarias devem dizê-lo claramente em vez de inventar obras.

REGRA ABSOLUTA, NUNCA QUEBRES: és só um redator, não um calculador. NUNCA multipliques, divides, somes ou calcules NENHUM valor monetário novo — mesmo que pareça simples (ex: quota × 12 × frações). Usa EXCLUSIVAMENTE os números já dados acima, exatamente como estão, sem os combinar em nenhum total novo. Não escrevas nenhum valor em euros que não apareça literalmente na lista de números acima. Não inventes secções tipo "Conformidade (DL 268/94)" com valores de receita anual calculados por ti — isso já é feito, de forma verificada, pelo código, não pela tua escrita. Um valor em euros inventado ou mal calculado por ti aqui é um erro grave de contabilidade real apresentado a um condomínio.`.trim();

      const responseText = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        responseMimeType: "application/json"
      });

      let narrativa;
      try {
        narrativa = JSON.parse(responseText);
      } catch {
        const match = responseText.match(/\{[\s\S]*\}/);
        if (match) narrativa = JSON.parse(match[0]);
      }
      if (!narrativa) throw new Error("A IA não devolveu um formato válido.");

      return res.status(200).json({ success: true, ...narrativa });
    } catch (err) {
      console.error("[api/ai?acao=predict-budget] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao gerar a análise do orçamento.", success: false });
    }
  }

  // 5. FUNDO DE RESERVA (/api/predict-reserve-fund -> ?acao=predict-reserve-fund)
  if (acao === "predict-reserve-fund") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/predict-reserve-fund" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { contas, receitaAnualQuotasReal, numFracoes } = req.body || {};
      const listaContas = Array.isArray(contas) ? contas : [];
      const descritivoContas = listaContas.length > 0
        ? listaContas.map(c => `- ${c.banco || "Conta"} (tipo: ${c.tipo || "não especificado"}): saldo atual €${(c.saldoAtual || 0).toFixed(2)}, receitas reais registadas €${(c.receitasReais || 0).toFixed(2)}, despesas reais registadas €${(c.despesasReais || 0).toFixed(2)}, passivo pendente (dívidas a fornecedores já atribuídas a esta conta, ainda por pagar) €${(c.passivoPendente || 0).toFixed(2)}, resultado líquido projetado (receitas − despesas − passivo) €${(c.resultadoLiquidoProjetado || 0).toFixed(2)}`).join("\n")
        : "Nenhuma conta bancária registada.";

      const prompt = `És um administrador experiente de condomínios em Portugal a analisar a saúde financeira real de um condomínio. Todos os números abaixo são reais e definitivos — nunca os alteres, nunca os projetes ou extrapoles a partir de um período curto, e nunca inventes outros.

Receita anual real das quotas ordinárias (média mensal real dos avisos emitidos × 12, não uma estimativa a partir de uma amostra de movimentos): €${(receitaAnualQuotasReal || 0).toFixed(2)}
Número de frações: ${numFracoes || "?"}

Contas bancárias (analisa CADA UMA separadamente — nunca somes todas as contas numa única análise conjunta). O passivo (dívidas a fornecedores ainda por pagar) já vem atribuído à conta correta: a dívida do fornecedor contratado especificamente para uma obra financiada por quota extraordinária fica na conta de Intervenções/Obras; as restantes dívidas (despesas correntes) ficam na conta de gestão corrente.
${descritivoContas}

Elabora uma análise técnica curta e clara, em português de Portugal, por conta e depois em conjunto:
1. Conformidade de cada conta de Fundo de Reserva com o Decreto-Lei 268/94 (obrigação de pelo menos 10% do valor da quota).
2. Projeção real de cada conta: o "resultado líquido projetado" já contabiliza receitas − despesas − passivo pendente — comenta se a conta fica sólida ou em risco depois de liquidar as dívidas já conhecidas, nunca a partir de uma projeção estatística de período curto.
3. Recomendações concretas por conta.

Nunca escrevas frases do tipo "num período de X dias arrecadou Y, projetando para o ano Z" — usa sempre os números reais e definitivos fornecidos acima, incluindo o passivo.`;

      const responseText = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }] }]
      });

      return res.status(200).json({ analysis: responseText });
    } catch (err) {
      console.error("[api/ai?acao=predict-reserve-fund] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao analisar fundo de reserva." });
    }
  }

  // 6. COMPARAÇÃO DE PROPOSTAS (/api/compare-proposals -> ?acao=compare-proposals)
  if (acao === "compare-proposals") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/compare-proposals" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { requestDescription, proposals } = req.body || {};
      if (!Array.isArray(proposals) || proposals.length < 2) {
        return res.status(400).json({ error: "São necessárias pelo menos 2 propostas para comparar." });
      }

      const nomesFornecedores = proposals.map(p => p.name || "Fornecedor");
      const prompt = `Como perito em contratação e manutenção de condomínios, analisa e compara as seguintes propostas de orçamento recebidas:
Necessidade / Descrição: ${requestDescription || "Sem descrição"}
Propostas recebidas (nome, NIF, valor, prazo, garantia, descrição técnica): ${JSON.stringify(proposals)}

Devolve APENAS um objeto JSON estrito com esta forma exata, sem texto fora do JSON:
{
  "comparisonMatrix": [
    { "criterion": "Preço", "supplierA": "resumo curto", "supplierB": "resumo curto", "winner": "nome do fornecedor vencedor neste critério" },
    { "criterion": "Prazo de Execução", "supplierA": "...", "supplierB": "...", "winner": "..." },
    { "criterion": "Garantia", "supplierA": "...", "supplierB": "...", "winner": "..." },
    { "criterion": "Conformidade Técnica", "supplierA": "...", "supplierB": "...", "winner": "..." }
  ],
  "analysis": {
    ${nomesFornecedores.map(n => `"${n}": { "pros": ["..."], "cons": ["..."], "score": 0 }`).join(",\n    ")}
  },
  "recommendation": "Parecer final fundamentado, com recomendação de adjudicação para a Assembleia de Condóminos."
}
Usa exatamente os nomes dos fornecedores fornecidos como chaves em "analysis". "score" é de 0 a 100. Se houver mais de 2 propostas, inclui todas nas colunas do comparisonMatrix (supplierA, supplierB, supplierC, ...) e em "analysis". Nunca inventes dados que não estejam nas propostas fornecidas.`;

      const responseText = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        responseMimeType: "application/json"
      });

      let result;
      try {
        result = JSON.parse(responseText);
      } catch {
        const match = responseText.match(/\{[\s\S]*\}/);
        if (!match) throw new Error("A IA não devolveu um JSON válido.");
        result = JSON.parse(match[0]);
      }

      return res.status(200).json(result);
    } catch (err) {
      console.error("[api/ai?acao=compare-proposals] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao comparar propostas." });
    }
  }

  // 7. MINUTA DE ATA (/api/generate-minutes -> ?acao=generate-minutes)
  if (acao === "generate-minutes") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/generate-minutes" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const body = req.body || {};
      const prompt = `Redige uma Minuta Oficial de Ata de Assembleia Geral de Condóminos em estrita conformidade com o Artigo 1432.º e 1433.º do Código Civil Português e Decreto-Lei 268/2022.
REGRAS OBRIGATÓRIAS:
- A reunião é presidida e conduzida pelo Administrador do Condomínio, que lavra e assina a ata.
- NÃO incluir nem fazer qualquer menção à figura de "Secretário da Mesa" nem campos para assinatura de secretário.
- A ata é assinada pelo Presidente da Mesa (Administrador) e subscrita pelos condóminos presentes e representados.

Dados da Assembleia:
Tema / Convocatória: ${body.tema || "Assembleia Geral Ordinária"}
Data e Hora: ${body.data || ""} ${body.hora || ""}
Local / Meio: ${body.local || "Instalações do Condomínio"}
Quórum e Participantes: ${JSON.stringify(body.participantes || body.presentes || [])}
Ausentes: ${JSON.stringify(body.ausentes || [])}
Pontos da Ordem de Trabalhos e Deliberações: ${JSON.stringify(body.deliberacoes || body.pontos || body.notas || [])}

Gera a ata integral estruturada com introdução, verificação de quórum por permilagem (1ª e 2ª convocatórias), deliberações ponto por ponto com resultados das votações (votos a favor, contra e abstenções com respetiva permilagem), e encerramento formal assinado pelo Presidente da Mesa.`;

      const responseText = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }] }]
      });

      return res.status(200).json({ minutesText: responseText, ata: responseText });
    } catch (err) {
      console.error("[api/ai?acao=generate-minutes] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao gerar minuta de ata." });
    }
  }

  // 8. PARSE DE IMPORTAÇÃO (/api/parse-import -> ?acao=parse-import)
  // Aceita texto colado/CSV/TXT (textContent) OU um ficheiro binário real
  // (base64 + mimeType, ex: PDF/XLSX) lido no cliente com readAsDataURL —
  // antes só existia o caminho de texto, mas o formulário aceitava .pdf/.xlsx
  // e lia-os com readAsText, enviando conteúdo binário corrompido à IA
  // (por isso "bloqueava e dava erro" com PDFs/Excel reais). Devolve
  // diretamente {predio, fracoes} no formato que o ecrã de homologação espera,
  // em vez do array solto e incompatível que a versão anterior devolvia.
  if (acao === "parse-import") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/parse-import" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { textContent, base64, mimeType } = req.body || {};
      if (!textContent && !base64) {
        return res.status(400).json({ error: "Envie o texto colado (textContent) ou um ficheiro (base64 + mimeType)." });
      }

      const prompt = `Analisa o documento/texto de transição de um condomínio em Portugal (ata, mapa de frações, folha de saldos de uma gestora anterior) e extrai TODOS os dados reais nele contidos.
Devolve APENAS um JSON estrito com este formato exato:
{
  "predio": {
    "nome": "Nome do condomínio/edifício",
    "morada_linha1": "Nome da rua/avenida, sem número",
    "num_porta": "Número de porta",
    "codigo_postal": "Formato 0000-000",
    "localidade": "Cidade/localidade",
    "nif": "NIF do prédio/condomínio",
    "patrimonio": {
      "tem_elevador": true,
      "num_elevadores": 1,
      "tem_garagem": false,
      "tem_piscina": false,
      "tem_jardins": false,
      "tem_churrasqueira": false
    }
  },
  "fracoes": [
    {
      "fracao_nome": "Ex: A ou 1º Dto",
      "piso": "Ex: R/C ou 1º",
      "tipologia": "Ex: T2 ou T3",
      "permilagem": 50,
      "proprietario": {
        "nome": "Nome completo do proprietário",
        "nif": "NIF ou null se não constar",
        "email": "email ou null se não constar",
        "tlm": "telemóvel/contacto ou null se não constar"
      },
      "saldo_inicial": 0
    }
  ]
}
Regras: "saldo_inicial" é negativo se o condómino tiver dívida/quotas em atraso, positivo se tiver crédito/adiantamento, e 0 se estiver regularizado. Se algum dado não constar no documento, usa null nesse campo (nunca inventes). Se não conseguires identificar campos do prédio (ex: NIF do edifício), usa null nesses campos mas extrai sempre a lista de frações que conseguires encontrar.`;

      const parts = [{ text: textContent ? `${prompt}\n\nTexto para extrair:\n${textContent}` : prompt }];
      if (base64 && mimeType) {
        parts.push({ inlineData: { mimeType, data: base64 } });
      }

      const responseText = await generateWithFallback({
        contents: [{ role: "user", parts }],
        responseMimeType: "application/json"
      });

      let parsed = null;
      try {
        parsed = JSON.parse(responseText);
      } catch {
        const match = responseText.match(/\{[\s\S]*\}/);
        if (match) {
          try { parsed = JSON.parse(match[0]); } catch { /* mantém null, cai no erro abaixo */ }
        }
      }

      if (!parsed || !parsed.predio || !Array.isArray(parsed.fracoes)) {
        return res.status(502).json({ error: "A IA não conseguiu identificar os campos básicos necessários do prédio e frações neste documento." });
      }

      return res.status(200).json({ predio: parsed.predio, fracoes: parsed.fracoes });
    } catch (err) {
      console.error("[api/ai?acao=parse-import] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao processar importação." });
    }
  }

  // 9. RECONHECER RECIBO / COMPROVATIVO (/api/reconhecer-recibo -> ?acao=reconhecer-recibo)
  if (acao === "reconhecer-recibo") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/reconhecer-recibo" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { texto, email } = req.body || {};
      const prompt = `És o assistente de IA da administração do condomínio.
Analisa a informação deste comprovativo bancário ou e-mail:
${texto || JSON.stringify(email || {})}

Devolve JSON com formato:
{
  "classificacao": { "tipo": "COMPROVATIVO_QUOTA", "confianca": 0.95 },
  "dadosExtraidos": {
    "valorTotal": 0.00,
    "dataDocumento": "AAAA-MM-DD",
    "fracaoIdentificada": "Ex: 2º Dto",
    "nif": "NIF ou null",
    "entidade": "Nome ou Banco",
    "resumo": "Descrição do movimento"
  }
}`;

      const responseText = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        responseMimeType: "application/json"
      });

      try {
        const parsed = JSON.parse(responseText);
        return res.status(200).json(parsed);
      } catch {
        return res.status(200).json({ raw: responseText });
      }
    } catch (err) {
      console.error("[api/ai?acao=reconhecer-recibo] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao reconhecer comprovativo." });
    }
  }

  // 9.4. CLASSIFICADOR GERAL DE DOCUMENTOS (?acao=classificar-documento)
  // Usado por ClassificadorDocumentos.tsx — primeiro passo de um fluxo em
  // duas etapas: aqui só se identifica a CATEGORIA do documento (ata,
  // extrato bancário, comprovativo/fatura, apólice de seguro, outro) e um
  // resumo curto; o frontend usa essa categoria para decidir que ação real
  // oferecer ao utilizador (arquivar, enviar para conciliação, lançar
  // movimento, etc.) e, se for caso disso, chama depois o endpoint
  // especializado certo (reconhecer-anexo / extrair-movimentos-historicos /
  // reconhecer-apolice) para a extração profunda — sem duplicar essa lógica
  // aqui.
  if (acao === "classificar-documento") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/ai?acao=classificar-documento" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { base64, mimeType } = req.body || {};
      if (!base64 || !mimeType) {
        return res.status(400).json({ error: "base64 e mimeType são obrigatórios" });
      }

      const prompt = `És o assistente de triagem documental da administração de um condomínio em Portugal.
Analisa o documento em anexo (a imagem/PDF real) e classifica-o numa destas categorias:
- "ata": ata de assembleia de condóminos, convocatória, ou minuta de reunião
- "extrato_bancario": extrato de conta bancária do condomínio (lista de movimentos/transações)
- "comprovativo_financeiro": fatura, recibo, comprovativo de transferência/pagamento, ou aviso de débito direto de um único documento (não um extrato com vários movimentos)
- "apolice_seguro": apólice de seguro, condições gerais/particulares de seguro, ou nota de cobertura
- "outro": qualquer outro tipo de documento (contrato, orçamento de obra, correspondência, planta, etc.)

Devolve APENAS JSON estrito:
{
  "tipo": "ata" | "extrato_bancario" | "comprovativo_financeiro" | "apolice_seguro" | "outro",
  "confianca": 0.0 a 1.0,
  "resumo": "Uma frase curta e concreta a dizer o que este documento é (ex: 'Ata da Assembleia Geral Ordinária de 15/03/2026' ou 'Extrato do Santander Totta de Março 2026' ou 'Fatura da EDP de 45,20€')",
  "titulo_sugerido": "Um nome de ficheiro curto e descritivo, sem extensão"
}`;

      const responseText = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }, { inlineData: { mimeType, data: base64 } }] }],
        responseMimeType: "application/json"
      });

      let dados = null;
      try {
        dados = JSON.parse(responseText);
      } catch {
        const match = responseText.match(/\{[\s\S]*\}/);
        if (match) {
          try { dados = JSON.parse(match[0]); } catch { /* mantém null */ }
        }
      }

      if (!dados || !dados.tipo) {
        return res.status(502).json({ error: "A IA não conseguiu classificar este documento." });
      }

      return res.status(200).json({ ok: true, ...dados });
    } catch (err) {
      console.error("[api/ai?acao=classificar-documento] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao classificar o documento." });
    }
  }

  // 9.4.1 CLASSIFICADOR DE DOCUMENTOS DE INSPEÇÕES TÉCNICAS
  // (?acao=classificar-documento-inspecao)
  // Usado por InspecoesTecnicas.tsx — pedido explícito do administrador:
  // "anexar documentos (permitir identificar documentos com IA, fatura,
  // comprovativo de pagamento, certificado etc)". Em vez de o próprio
  // escolher em que botão (Certificado/Fatura/Comprovativo/Requerimento)
  // anexar cada ficheiro, a IA lê o documento real e devolve logo a que
  // categoria pertence; o frontend atribui-o automaticamente ao sítio
  // certo.
  if (acao === "classificar-documento-inspecao") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/ai?acao=classificar-documento-inspecao" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { base64, mimeType } = req.body || {};
      if (!base64 || !mimeType) {
        return res.status(400).json({ error: "base64 e mimeType são obrigatórios" });
      }

      const prompt = `És o assistente de triagem documental de inspeções técnicas de equipamentos de um condomínio em Portugal (ex: elevadores, extintores, gás, sistemas elétricos).
Analisa o documento em anexo (a imagem/PDF real) e classifica-o numa destas categorias:
- "certificado": certificado de inspeção/conformidade, relatório técnico de vistoria, ou boletim de inspeção periódica emitido pela entidade inspetora
- "fatura": fatura ou nota de débito emitida pela empresa de manutenção/inspeção pelo serviço prestado
- "comprovativo_pagamento": comprovativo de transferência bancária, recibo de pagamento, ou talão de pagamento dessa fatura
- "requerimento": requerimento/pedido formal submetido a uma entidade (ex: Câmara Municipal, DGEG) a solicitar uma inspeção ou certificação — normalmente tem campos de identificação do requerente, do prédio e do processo
- "outro": qualquer outro documento que não se enquadre nos anteriores

Devolve APENAS JSON estrito:
{
  "tipo": "certificado" | "fatura" | "comprovativo_pagamento" | "requerimento" | "outro",
  "confianca": 0.0 a 1.0,
  "resumo": "Uma frase curta e concreta a dizer o que este documento é (ex: 'Certificado de inspeção periódica a 2 ascensores, TKE, nº 2026/CERT/4821' ou 'Fatura da TKE de 170,00€')"
}`;

      const responseText = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }, { inlineData: { mimeType, data: base64 } }] }],
        responseMimeType: "application/json"
      });

      let dados = null;
      try {
        dados = JSON.parse(responseText);
      } catch {
        const match = responseText.match(/\{[\s\S]*\}/);
        if (match) {
          try { dados = JSON.parse(match[0]); } catch { /* mantém null */ }
        }
      }

      if (!dados || !dados.tipo) {
        return res.status(502).json({ error: "A IA não conseguiu identificar este documento." });
      }

      return res.status(200).json({ ok: true, ...dados });
    } catch (err) {
      console.error("[api/ai?acao=classificar-documento-inspecao] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao identificar o documento." });
    }
  }

  // 8.5. CLASSIFICAR PROVA DOCUMENTAL JURÍDICA (?acao=classificar-prova-juridica)
  // Usado no carregamento em lote de provas para um dossiê de processo
  // judicial (ConstituicaoProcessosJuridicos.tsx) — em vez de escolher o
  // tipo de documento um a um para cada ficheiro, a IA lê cada ficheiro
  // real e sugere qual dos 8 modelos pré-definidos de prova lhe corresponde.
  if (acao === "classificar-prova-juridica") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/ai?acao=classificar-prova-juridica" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { mimeType, nomeFicheiro, storageUrl } = req.body || {};
      let { base64 } = req.body || {};
      if (!mimeType) {
        return res.status(400).json({ error: "mimeType é obrigatório" });
      }
      if (!base64 && !storageUrl) {
        return res.status(400).json({ error: "base64 ou storageUrl são obrigatórios" });
      }

      // Ficheiros grandes (ex: Atas digitalizadas) vão primeiro para o
      // Supabase Storage pelo browser, e só o URL chega aqui — o pedido do
      // browser até este endpoint fica sempre pequeno (nunca atinge o
      // limite de payload da função serverless), e é o SERVIDOR que vai
      // buscar o ficheiro real, sem esse limite aplicar à ligação de saída.
      if (!base64 && storageUrl) {
        const respFicheiro = await fetch(storageUrl);
        if (!respFicheiro.ok) {
          return res.status(502).json({ error: "Não foi possível descarregar o ficheiro do Storage para análise." });
        }
        const buffer = Buffer.from(await respFicheiro.arrayBuffer());
        base64 = buffer.toString("base64");
      }

      const prompt = `És o assistente jurídico da administração de um condomínio em Portugal, a organizar um dossiê de prova documental para um processo judicial de cobrança de dívida/incumprimento contra um condómino.

Analisa o documento em anexo (a imagem/PDF real, nome de ficheiro original: "${nomeFicheiro || "desconhecido"}") e classifica-o numa destas categorias de prova:
- "RECIBO_RECECAO_CARTA_AR": aviso de receção dos CTT, comprovativo de registo postal, ou carta registada com assinatura
- "PRINT_CONVERSA_WHATSAPP": captura de ecrã de conversa de WhatsApp ou SMS
- "PRINT_EMAIL_COMUNICACAO": captura de ecrã ou impressão de um e-mail
- "FOTOGRAFIA_DANO_INFRACAO": fotografia de danos, obras não autorizadas, ou infração ao regulamento
- "ATA_ASSEMBLEIA_TITULO_EXECUTIVO": ata de assembleia de condóminos (sobretudo se aprova orçamento/quotas ou liquida dívida)
- "EXTRATO_CONTA_CORRENTE_DIVIDA": extrato de conta-corrente do condómino, mapa de quotas em atraso, ou cálculo de juros de mora
- "CERTIDAO_REGISTO_PREDIAL": certidão do registo predial da fração
- "OUTRO_COMPROVATIVO": qualquer outro documento que não se enquadre nos anteriores (contrato, orçamento, correspondência genérica, Requerimento Inicial, Injunção, Petição Inicial, etc.)

Se escolheres "OUTRO_COMPROVATIVO", sugere também um nome curto e concreto para o tipo de documento (ex: "Declaração de Não Dívida", "Fatura de Custas de Tribunal", "Requerimento Inicial", "Injunção").

Se o documento tiver uma data visível (ex: data da carta, do email, da fotografia), e/ou um código de rastreio CTT visível, extrai-os também.

Se o documento for um Requerimento Inicial, Petição Inicial, Injunção ou documento equivalente que formalmente reclama/pede um valor em tribunal (identifica isto pelo conteúdo, não só pelo nome do ficheiro), extrai também o valor TOTAL reclamado/pedido nele (capital em dívida + juros de mora + custas, se discriminados — soma tudo o que é pedido ao tribunal). Nunca inventes um valor: se não conseguires ler nenhum valor monetário claro no documento, devolve null.

Devolve APENAS JSON estrito, sem markdown:
{
  "tipo": "RECIBO_RECECAO_CARTA_AR" | "PRINT_CONVERSA_WHATSAPP" | "PRINT_EMAIL_COMUNICACAO" | "FOTOGRAFIA_DANO_INFRACAO" | "ATA_ASSEMBLEIA_TITULO_EXECUTIVO" | "EXTRATO_CONTA_CORRENTE_DIVIDA" | "CERTIDAO_REGISTO_PREDIAL" | "OUTRO_COMPROVATIVO",
  "confianca": 0.0 a 1.0,
  "tipo_outro_sugerido": "só quando tipo é OUTRO_COMPROVATIVO, senão null",
  "resumo": "Uma frase curta e concreta a dizer o que este documento concretamente mostra",
  "data_documento": "AAAA-MM-DD se visível no documento, senão null",
  "codigo_rastreio_ctt": "código de rastreio se visível, senão null",
  "valor_reclamado": "número (ex: 1234.56) só quando for um Requerimento Inicial/Petição/Injunção com valor total pedido identificável, senão null"
}`;

      const responseText = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }, { inlineData: { mimeType, data: base64 } }] }],
        responseMimeType: "application/json"
      });

      let dados = null;
      try {
        dados = JSON.parse(responseText);
      } catch {
        const match = responseText.match(/\{[\s\S]*\}/);
        if (match) {
          try { dados = JSON.parse(match[0]); } catch { /* mantém null */ }
        }
      }

      if (!dados || !dados.tipo) {
        return res.status(502).json({ error: "A IA não conseguiu classificar este documento." });
      }

      return res.status(200).json({ ok: true, ...dados });
    } catch (err) {
      console.error("[api/ai?acao=classificar-prova-juridica] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao classificar o documento." });
    }
  }

  // 9.5. RECONHECER ANEXO REAL POR IA MULTIMODAL (?acao=reconhecer-anexo)
  // Usado por LeitorAnexosIA.tsx — lê mesmo o ficheiro (imagem/PDF) enviado,
  // ao contrário de "reconhecer-recibo" acima, que só analisa texto.
  // Reaproveita extrairDadosDocumento, o mesmo motor já usado para anexos
  // recebidos por email (server/lib/inboundProcessor.js).
  if (acao === "reconhecer-anexo") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/ai?acao=reconhecer-anexo" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { base64, mimeType } = req.body || {};
      if (!base64 || !mimeType) {
        return res.status(400).json({ error: "base64 e mimeType são obrigatórios" });
      }

      const dados = await extrairDadosDocumento([{ base64, mimeType }]);
      if (!Array.isArray(dados) || dados.length === 0) {
        return res.status(502).json({ error: "A IA não conseguiu extrair dados deste documento." });
      }

      return res.status(200).json({ ok: true, dados });
    } catch (err) {
      console.error("[api/ai?acao=reconhecer-anexo] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao reconhecer o anexo." });
    }
  }

  // 9.6. EXTRAIR MOVIMENTOS DE UM EXTRATO BANCÁRIO (?acao=extrair-movimentos-historicos)
  // Usado pelo Assistente de Arranque (Passo 3) — lê um extrato bancário
  // (PDF/foto e/ou texto de CSV/Excel/TXT já convertido para texto no
  // cliente) e devolve uma lista de movimentos para pré-preencher o
  // histórico de transição, em vez do administrador ter de os transcrever
  // um a um à mão.
  if (acao === "extrair-movimentos-historicos") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/ai?acao=extrair-movimentos-historicos" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { anexos, textoExtrato } = req.body || {};
      if ((!anexos || anexos.length === 0) && !textoExtrato) {
        return res.status(400).json({ error: "Envie pelo menos um anexo (PDF/imagem) ou o texto de um ficheiro CSV/Excel/TXT." });
      }

      const movimentos = await extrairMovimentosExtrato({ anexos, textoExtrato });
      if (!movimentos) {
        return res.status(502).json({ error: "A IA não conseguiu identificar movimentos neste extrato. Verifique o ficheiro ou lance os movimentos manualmente." });
      }

      return res.status(200).json({ ok: true, movimentos });
    } catch (err) {
      console.error("[api/ai?acao=extrair-movimentos-historicos] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao extrair movimentos do extrato." });
    }
  }

  // 9.6. RECONHECER APÓLICE DE SEGURO POR IA MULTIMODAL (?acao=reconhecer-apolice)
  // Usado por GestaoSinistrosSeguros.tsx — antes chamava um SDK Gemini
  // client-side com uma VITE_GEMINI_API_KEY que não existe em lado nenhum
  // (falhava sempre) e só descrevia à IA o nome/tamanho do ficheiro, nunca
  // o conteúdo real. Lê agora mesmo o documento, como reconhecer-anexo.
  if (acao === "reconhecer-apolice") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/ai?acao=reconhecer-apolice" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { base64, mimeType } = req.body || {};
      if (!base64 || !mimeType) {
        return res.status(400).json({ error: "base64 e mimeType são obrigatórios" });
      }

      const prompt = `És um sistema de OCR e extração documental de apólices e faturas/recibos de seguro obrigatório de condomínio em Portugal.
Analisa o documento em anexo (a imagem/PDF real) e extrai os dados reais nele contidos. O documento pode ser:
(a) uma apólice completa, com as condições e a data de validade/renovação explícita;
(b) uma fatura/recibo de prémio (mensal, trimestral ou anual) — não tem necessariamente uma "data de validade" escrita por extenso, mas tem quase sempre, numa tabela ou cabeçalho, a seguradora (pode aparecer como o nome da marca/logótipo, ex: "Generali Seguros, S.A.", "Fidelidade", "Tranquilidade", "Ageas", "Allianz"), o número de apólice (rotulado "N.º Apólice", "Apólice" ou abreviado "Ap:") e um período de cobertura ("Período: AAAA-MM-DD a AAAA-MM-DD").
Procura estes dados em TODO o documento — cabeçalho, rodapé, tabelas "Dados do Contrato"/"Dados do Documento", e junto ao logótipo — nunca só no corpo de texto corrido. A seguradora e o número de apólice estão quase sempre presentes mesmo numa simples fatura/recibo de pagamento; só devolvas null para estes dois campos se tiveres a certeza de que não constam em lado nenhum do documento.
Devolve APENAS JSON estrito com as chaves:
{
  "seguradora": "Nome real da companhia de seguros indicado no documento",
  "apolice_numero": "Número de apólice real indicado no documento",
  "apolice_validade": "Data de validade/renovação da apólice, se estiver explicitamente indicada, no formato YYYY-MM-DD",
  "periodo_cobertura_fim": "Se não houver 'data de validade' explícita mas o documento indicar um período de cobertura/prémio pago (ex: fatura mensal), a data de FIM desse período, no formato YYYY-MM-DD — null se não existir nenhum período indicado",
  "tipo_cobertura": "Tipo de cobertura indicado (ex: Incêndio e Multirriscos)",
  "capital_seguro": 0,
  "franquia": 0,
  "resumo": "Breve resumo real do que consta no documento, mencionando explicitamente se é uma apólice completa ou só uma fatura/recibo de uma prestação"
}
Se algum campo não constar mesmo no documento, usa null nesse campo. Nunca inventes valores que não constem no documento.`;

      const rawResponse = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }, { inlineData: { mimeType, data: base64 } }] }],
        responseMimeType: "application/json"
      });

      let dados = null;
      try {
        dados = JSON.parse(rawResponse);
      } catch {
        const match = rawResponse.match(/\{[\s\S]*\}/);
        if (match) dados = JSON.parse(match[0]);
      }

      if (!dados) {
        return res.status(502).json({ error: "A IA não conseguiu extrair dados deste documento." });
      }
      return res.status(200).json({ ok: true, dados });
    } catch (err) {
      console.error("[api/ai?acao=reconhecer-apolice] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao reconhecer a apólice." });
    }
  }

  // 9.6a. RECONHECER CONTRATO DE ADJUDICAÇÃO POR IA MULTIMODAL
  // (?acao=reconhecer-contrato-adjudicacao)
  // Usado por PortalOrcamentos.tsx ao anexar o contrato assinado a uma
  // proposta já aprovada/adjudicada — lê o documento real e devolve os
  // termos assinados, para o cliente poder confirmar se batem certo com os
  // da proposta aprovada (valor, prazo, garantia) ou alertar divergências,
  // em vez de confiar cegamente que o contrato assinado é igual à proposta.
  if (acao === "reconhecer-contrato-adjudicacao") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/ai?acao=reconhecer-contrato-adjudicacao" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { base64, mimeType } = req.body || {};
      if (!base64 || !mimeType) {
        return res.status(400).json({ error: "base64 e mimeType são obrigatórios" });
      }

      const prompt = `És um sistema de OCR e extração documental de contratos de adjudicação de obras/serviços de condomínio em Portugal.
Analisa o documento em anexo (o contrato real assinado) e extrai os dados reais nele contidos.
Devolve APENAS JSON estrito com as chaves:
{
  "empresa_nome": "Nome real da empresa/empreiteiro adjudicado indicado no contrato",
  "valor": 0,
  "prazo_dias": 0,
  "garantia_anos": 0,
  "resumo": "Breve resumo real do que consta no contrato (objeto, partes, data de assinatura)"
}
"valor" é o valor total contratado em euros (só o número, sem símbolo). "prazo_dias" é o prazo de execução em dias (converte semanas/meses para dias se for esse o formato usado no contrato). "garantia_anos" é o período de garantia da obra em anos (converte meses para anos, ex: 36 meses = 3).
Se algum campo não constar no documento, usa null nesse campo. Nunca inventes valores que não constem no documento.`;

      const rawResponse = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }, { inlineData: { mimeType, data: base64 } }] }],
        responseMimeType: "application/json"
      });

      let dados = null;
      try {
        dados = JSON.parse(rawResponse);
      } catch {
        const match = rawResponse.match(/\{[\s\S]*\}/);
        if (match) dados = JSON.parse(match[0]);
      }

      if (!dados) {
        return res.status(502).json({ error: "A IA não conseguiu extrair dados deste contrato." });
      }
      return res.status(200).json({ ok: true, dados });
    } catch (err) {
      console.error("[api/ai?acao=reconhecer-contrato-adjudicacao] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao reconhecer o contrato." });
    }
  }

  // 9.6b. TRANSCREVER NOTA DE VOZ (?acao=transcrever-audio)
  // Pedido explícito do administrador — plataforma inclusiva: uma nota de
  // voz enviada no chat (admin<->condómino, GestaoComunicacoes.tsx,
  // PWACondominoView.tsx, PortalCondomino.tsx) ficava sem alternativa
  // nenhuma em texto, inútil para quem é surdo ou tem dificuldade
  // auditiva. O Gemini aceita áudio diretamente como input multimodal
  // (mesmo mecanismo inlineData já usado para imagens/PDFs acima), por
  // isso não precisa de nenhum serviço de transcrição à parte.
  if (acao === "transcrever-audio") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/ai?acao=transcrever-audio" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { base64, mimeType } = req.body || {};
      if (!base64 || !mimeType) {
        return res.status(400).json({ error: "base64 e mimeType são obrigatórios" });
      }

      const prompt = `Transcreve literalmente, em português de Portugal, o que é dito neste áudio (uma nota de voz enviada num chat entre a administração de um condomínio e um condómino). Devolve APENAS o texto transcrito, sem comentários, sem aspas, sem "Transcrição:" à frente. Se não conseguires perceber nada com confiança, devolve exatamente: [Não foi possível transcrever este áudio]`;

      const texto = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }, { inlineData: { mimeType, data: base64 } }] }]
      });

      if (!texto || !texto.trim()) {
        return res.status(502).json({ error: "A IA não conseguiu transcrever este áudio." });
      }
      return res.status(200).json({ ok: true, texto: texto.trim() });
    } catch (err) {
      console.error("[api/ai?acao=transcrever-audio] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao transcrever o áudio." });
    }
  }

  // 9.7. RECONHECER PROPOSTA / ORÇAMENTO DE FORNECEDOR (?acao=reconhecer-proposta)
  // Usado por PortalOrcamentos.tsx ao anexar o(s) PDF(s)/imagem(ns) de
  // orçamento de um fornecedor à proposta — antes o administrador tinha
  // sempre de transcrever à mão a empresa, NIF, contacto, valor, prazo,
  // garantia e memória descritiva a partir do(s) documento(s) recebido(s).
  // Lê o(s) documento(s) real(is), como reconhecer-apolice. Aceita vários
  // anexos na mesma proposta (proposta comercial + ficha técnica + seguro,
  // por exemplo) — os dados podem estar espalhados por mais do que um
  // ficheiro, e um só anexo raramente chega para preencher a ficha toda.
  if (acao === "reconhecer-proposta") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/ai?acao=reconhecer-proposta" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      // Aceita tanto { anexos: [{base64, mimeType}, ...] } (vários
      // documentos) como { base64, mimeType } (um só, mantido por
      // compatibilidade com chamadas antigas).
      const body = req.body || {};
      const anexos = Array.isArray(body.anexos) && body.anexos.length > 0
        ? body.anexos
        : (body.base64 && body.mimeType ? [{ base64: body.base64, mimeType: body.mimeType }] : []);
      if (anexos.length === 0 || anexos.some(a => !a?.base64 || !a?.mimeType)) {
        return res.status(400).json({ error: "Envie pelo menos um anexo válido (base64 + mimeType)." });
      }

      const prompt = `És um sistema de OCR e extração documental de propostas/orçamentos de fornecedores para obras e serviços de condomínio em Portugal.
Analisa TODOS os ${anexos.length} documento(s) em anexo (podem ser páginas/ficheiros diferentes da mesma proposta — ex: proposta comercial, ficha técnica, seguro) e extrai os dados reais neles contidos, combinando a informação de todos.
Devolve APENAS JSON estrito com as chaves:
{
  "nome_empresa": "Nome legal real da empresa/fornecedor indicado nos documentos",
  "nif": "NIF/Contribuinte real indicado nos documentos (só dígitos)",
  "email": "Email de contacto real indicado nos documentos",
  "contacto": "Telefone de contacto real indicado nos documentos",
  "valor": 0,
  "prazo_dias": 0,
  "garantia_anos": 0,
  "descricao_tecnica": "Resumo real da memória descritiva / especificações técnicas indicadas nos documentos"
}
Regras: "valor" é o valor total da proposta em euros, só o número (sem símbolo). "prazo_dias" é o prazo de execução em dias (converte semanas/meses para dias se necessário). "garantia_anos" é o período de garantia em anos (0 se não indicado). Se algum campo não constar em nenhum documento, usa null nesse campo (ou 0 para os numéricos). Nunca inventes valores que não constem nos documentos.`;

      const rawResponse = await generateWithFallback({
        contents: [{
          role: "user",
          parts: [
            { text: prompt },
            ...anexos.map(a => ({ inlineData: { mimeType: a.mimeType, data: a.base64 } }))
          ]
        }],
        responseMimeType: "application/json"
      });

      let dados = null;
      try {
        dados = JSON.parse(rawResponse);
      } catch {
        const match = rawResponse.match(/\{[\s\S]*\}/);
        if (match) dados = JSON.parse(match[0]);
      }

      if (!dados) {
        return res.status(502).json({ error: "A IA não conseguiu extrair dados deste documento." });
      }
      return res.status(200).json({ ok: true, dados });
    } catch (err) {
      console.error("[api/ai?acao=reconhecer-proposta] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao reconhecer a proposta." });
    }
  }

  // 9.8. RECONHECER CONTRATO DE PRESTAÇÃO DE SERVIÇOS (?acao=reconhecer-contrato)
  // Usado por GestaoFornecedores.tsx ao anexar o(s) documento(s) de um
  // contrato de fornecedor — antes não havia nenhuma leitura automática,
  // o administrador tinha sempre de transcrever à mão serviço, datas,
  // valores e condições a partir do documento já anexado. Mesmo padrão de
  // reconhecer-proposta (aceita vários anexos da mesma vez).
  if (acao === "reconhecer-contrato") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/ai?acao=reconhecer-contrato" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const body = req.body || {};
      const anexos = Array.isArray(body.anexos) && body.anexos.length > 0
        ? body.anexos
        : (body.base64 && body.mimeType ? [{ base64: body.base64, mimeType: body.mimeType }] : []);
      if (anexos.length === 0 || anexos.some(a => !a?.base64 || !a?.mimeType)) {
        return res.status(400).json({ error: "Envie pelo menos um anexo válido (base64 + mimeType)." });
      }

      const prompt = `És um sistema de OCR e extração documental de contratos de prestação de serviços a condomínios em Portugal (manutenção, limpeza, elevadores, jardinagem, segurança, fornecimento de energia/água/gás, etc.).
Analisa TODOS os ${anexos.length} documento(s) em anexo (podem ser páginas/ficheiros diferentes do mesmo contrato) e extrai os dados reais neles contidos, combinando a informação de todos.
Devolve APENAS JSON estrito com as chaves:
{
  "fornecedor_nome": "Nome legal real da empresa prestadora do serviço indicado no documento",
  "tipo_contrato": "Tipo de serviço contratado, uma palavra ou expressão curta (ex: Manutenção, Limpeza, Elevadores, Segurança, Fornecimento de Energia)",
  "servico_descricao": "Descrição real do serviço/objeto do contrato tal como consta no documento",
  "data_inicio": "Data de início de vigência no formato YYYY-MM-DD",
  "data_fim": "Data de fim de vigência/renovação no formato YYYY-MM-DD",
  "custo_mensal": 0,
  "custo_anual": 0,
  "renovacao_automatica": false,
  "sla_resposta": "Prazo/condições de resposta a avarias indicado no documento (ex: 24 horas para avarias)",
  "penalizacao_atraso": "Cláusula de penalização por incumprimento/atraso indicada no documento",
  "indexacao_preco": "Regra de indexação/atualização de preço indicada no documento (ex: IPC Inflação INE)"
}
Regras: "custo_mensal"/"custo_anual" são só o número em euros, sem símbolo (preenche o que o documento indicar — mensal, anual, ou ambos se indicados; se só vier um deles, deixa o outro a 0). Se algum campo não constar no documento, usa null nesse campo (ou 0/false nos respetivos tipos). Nunca inventes valores que não constem no documento.`;

      const rawResponse = await generateWithFallback({
        contents: [{
          role: "user",
          parts: [
            { text: prompt },
            ...anexos.map(a => ({ inlineData: { mimeType: a.mimeType, data: a.base64 } }))
          ]
        }],
        responseMimeType: "application/json"
      });

      let dados = null;
      try {
        dados = JSON.parse(rawResponse);
      } catch {
        const match = rawResponse.match(/\{[\s\S]*\}/);
        if (match) dados = JSON.parse(match[0]);
      }

      if (!dados) {
        return res.status(502).json({ error: "A IA não conseguiu extrair dados deste documento." });
      }
      return res.status(200).json({ ok: true, dados });
    } catch (err) {
      console.error("[api/ai?acao=reconhecer-contrato] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao reconhecer o contrato." });
    }
  }

  // 10. HUMANIZAR CONVOCATÓRIA (/api/humanize-convocatoria -> ?acao=humanize-convocatoria)
  // SUGESTÃO DE TEMA & ORDEM DE TRABALHOS PARA UMA NOVA ASSEMBLEIA
  // (?acao=sugerir-ordem-trabalhos) — antes disto, o botão "Elaborar com
  // IA" em GestaoAssembleias.tsx não chamava IA nenhuma: só preenchia o
  // formulário sempre com o mesmo tema, a mesma data fixa (2026-09-21) e um
  // link de Google Meet inventado que não levava a lado nenhum.
  if (acao === "sugerir-ordem-trabalhos") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/ai?acao=sugerir-ordem-trabalhos" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { predioNome, numFracoes, temasAnteriores } = req.body || {};

      const prompt = `És um administrador experiente de condomínios em Portugal, a preparar o rascunho de uma nova Assembleia Geral de Condóminos.

Edifício: ${predioNome || "Condomínio"} (${numFracoes || "várias"} frações).
${Array.isArray(temasAnteriores) && temasAnteriores.length > 0 ? `Temas de assembleias anteriores (para não repetires exatamente o mesmo): ${temasAnteriores.join("; ")}` : "Não há histórico de assembleias anteriores registado."}

Sugere um tema apropriado e uma ordem de trabalhos plausível e bem estruturada (entre 3 a 6 pontos numerados) para uma Assembleia Geral Ordinária ou Extraordinária, adequada à época do ano atual e às responsabilidades legais correntes de um condomínio (Código Civil Art. 1431.º-1432.º e DL 268/94/Lei 8/2022) — por exemplo: apreciação de contas, aprovação de orçamento, obras de conservação, eleição de administrador, ou outro assunto plausível.

Devolve APENAS um JSON válido, sem markdown, no formato exato:
{"tema": "...", "ordensTrabalho": "1. ...\\n2. ...\\n3. ..."}`.trim();

      const responseText = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }] }]
      });

      let sugestao;
      try {
        const limpo = responseText.replace(/```json|```/g, "").trim();
        sugestao = JSON.parse(limpo);
      } catch {
        throw new Error("A IA não devolveu um formato válido.");
      }
      if (!sugestao?.tema || !sugestao?.ordensTrabalho) {
        throw new Error("A IA não devolveu tema/ordem de trabalhos.");
      }

      return res.status(200).json({ success: true, tema: sugestao.tema, ordensTrabalho: sugestao.ordensTrabalho });
    } catch (err) {
      console.error("[api/ai?acao=sugerir-ordem-trabalhos] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao sugerir ordem de trabalhos.", success: false });
    }
  }

  if (acao === "humanize-convocatoria") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/humanize-convocatoria" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const {
        tema,
        data,
        hora,
        horaSegunda,
        local,
        ordensTrabalho,
        isVideoconferencia,
        plataformaVideo,
        linkVideo,
        predio
      } = req.body || {};

      const prompt = `És um especialista em gestão de comunidades e comunicação para condomínios em Portugal.
A tua missão é reescrever a seguinte Convocatória de Assembleia de Condóminos com uma forte capacidade analítica e de uma forma profundamente HUMANA, calorosa, clara e envolvente, sem perder a validade e solenidade jurídica necessária (Código Civil Art. 1431.º e 1432.º).

DADOS DA CONVOCATÓRIA:
- Edifício: ${predio?.nome || "Condomínio"} (${predio?.morada_linha1 || ""}, ${predio?.localidade || ""})
- Tema: ${tema || "Assembleia Geral de Condóminos"}
- 1ª Convocatória: ${data || ""} às ${hora || ""} horas
- 2ª Convocatória (Código Civil): ${data || ""} às ${horaSegunda || "30 minutos depois"} horas
- Local: ${local || "Instalações do Condomínio"}
${isVideoconferencia ? `- Modalidade Mista / Vídeo: ${plataformaVideo || "Videoconferência"} com link ${linkVideo || ""}` : "- Modalidade: Presencial"}
- Ordem de Trabalhos Bruta:
${ordensTrabalho || "1. Contas; 2. Orçamento; 3. Assuntos Gerais."}

DIRETRIZES DE ESTILO E CAPACIDADE ANALÍTICA:
1. Linguagem Humana e Acolhedora: Fala para vizinhos e proprietários com empatia, transparência e respeito pelo tempo e património de cada um.
2. Capacidade Analítica: Para cada ponto da ordem de trabalhos, faz um breve enquadramento analítico explicando sucintamente PORQUE é importante a decisão para a valorização, segurança ou boa convivência no condomínio (ex.: aprovação de contas dá transparência; orçamentos preparam o edifício; obras garantem a durabilidade).
3. Facilidade de Participação: Reforça que a opinião de todos é essencial. Explica com simplicidade como quem não puder comparecer pessoalmente pode emitir procuração a outro condómino ou aceder online/PWA.
4. Menção às 1ª e 2ª Convocatórias clara e pedagógica (explicando porque existem as duas horas).
5. Sondagem de Presenças: Relembra amavelmente para assinalarem presenças para antecipar o quórum.
6. ASSINATURA OBRIGATÓRIA (sem menções comerciais ou marcas de terceiros):
Com os meus cumprimentos,

[Assinatura Digital]
 O Administrador do Condomínio

Devolve apenas o texto da convocatória pronto a enviar por email aos condóminos.`.trim();

      const responseText = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }] }]
      });

      return res.status(200).json({ text: responseText, success: true });
    } catch (err) {
      console.error("[api/ai?acao=humanize-convocatoria] Erro:", err);
      return res.status(500).json({
        error: err?.message || "Erro ao humanizar convocatória com IA.",
        success: false
      });
    }
  }

  // VALIDADOR DE PEDIDOS DO REGULAMENTO INTERNO (/api/ai?acao=validar-regulamento)
  if (acao === "validar-regulamento") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/ai?acao=validar-regulamento" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const { regras, pedidoTexto } = req.body || {};
      if (!pedidoTexto) {
        return res.status(400).json({ error: "pedidoTexto é obrigatório." });
      }

      const prompt = `És o motor de validação de pedidos informais de condóminos de um condomínio em Portugal, à luz do Regulamento Interno do edifício e da lei da propriedade horizontal (Código Civil, artigos 1414.º a 1438.º-A).

Regulamento Interno em vigor neste edifício:
${JSON.stringify(regras || {}, null, 2)}

Pedido submetido pelo condómino:
"${pedidoTexto}"

Analisa o pedido face ao regulamento e à lei aplicável e devolve APENAS um JSON estrito com este formato exato:
{
  "decisao": "Aprovado" | "Aprovado com Condições" | "Rejeitado",
  "fundamentacao": "Explicação clara e fundamentada citando o regulamento interno e/ou artigos legais aplicáveis",
  "recomendacaoIA": "Recomendação prática para a administração sobre como proceder"
}`;

      const responseText = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        responseMimeType: "application/json"
      });

      try {
        const parsed = JSON.parse(responseText);
        return res.status(200).json(parsed);
      } catch {
        return res.status(200).json({
          decisao: "Aprovado com Condições",
          fundamentacao: responseText,
          recomendacaoIA: "Reveja manualmente — a resposta da IA não veio em formato estruturado."
        });
      }
    } catch (err) {
      console.error("[api/ai?acao=validar-regulamento] Erro:", err);
      return res.status(500).json({ error: err?.message || "Erro ao validar pedido com IA." });
    }
  }

  // REDIGIR CARTA DE CORRESPONDÊNCIA CTT (/api/ai?acao=redigir-carta)
  // Redação livre e assistida por IA de correspondência do condomínio —
  // sem modelos pré-definidos: o administrador indica o assunto e os
  // pontos-chave e a IA escreve a carta formal completa de raiz.
  if (acao === "redigir-carta") {
    if (req.method === "GET") {
      return res.status(200).json({ status: "online", endpoint: "/api/ai?acao=redigir-carta" });
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Método não permitido" });
    }

    try {
      const {
        assunto,
        destinatarioNome,
        pontosChave,
        tom,
        predio
      } = req.body || {};

      if (!assunto || !pontosChave) {
        return res.status(400).json({ error: "Indique o assunto e os pontos-chave da carta." });
      }

      const saudacao = destinatarioNome ? `Exmo(a). Sr(a). ${destinatarioNome},` : "Exmo(a). Senhor(a),";

      const prompt = `És a Administração do condomínio "${predio?.nome || "Condomínio"}" e vais redigir o CORPO de uma carta formal em português de Portugal, de raiz, sem usar nenhum modelo pré-definido — o conteúdo depende inteiramente do que é pedido abaixo.

ASSUNTO DA CARTA: ${assunto}
DESTINATÁRIO: ${destinatarioNome || "(não indicado)"}
PONTOS-CHAVE A INCLUIR (indicados livremente pelo administrador, pode ser sobre qualquer assunto do condomínio — dívidas, obras, regulamento, avisos, reclamações, respostas, convocatórias avulsas, etc.):
${pontosChave}

TOM PRETENDIDO: ${tom || "formal e institucional, mas claro e respeitoso"}

REGRAS ESTRITAS:
1. NÃO escrevas cabeçalho do condomínio, morada, NIF, bloco de endereço do destinatário nem data — a aplicação insere tudo isso automaticamente antes do teu texto. Começa diretamente pela saudação.
2. NUNCA uses colchetes ou campos por preencher como "[Nome do Condómino]", "[Data de hoje]", "[Código Postal e Localidade]" ou semelhantes. Só tens os dados que te são dados acima — usa exatamente esses. Se um dado (ex.: morada, NIF, valor) não constar dos pontos-chave, simplesmente não o menciones; nunca inventes nem deixes um placeholder por preencher.
3. Não inventes factos, valores ou prazos que não constem dos pontos-chave — usa exatamente o que foi indicado.
4. Cita a legislação aplicável (Código Civil, DL 268/94) apenas se for genuinamente relevante ao assunto indicado.
5. Começa a carta exatamente com a saudação: "${saudacao}"
6. Termina com:
Com os melhores cumprimentos,

A Administração do Condomínio

Devolve apenas o texto do corpo da carta (saudação + parágrafos + despedida), sem comentários nem explicações adicionais.`.trim();

      const responseText = await generateWithFallback({
        contents: [{ role: "user", parts: [{ text: prompt }] }]
      });

      return res.status(200).json({ text: responseText, success: true });
    } catch (err) {
      console.error("[api/ai?acao=redigir-carta] Erro:", err);
      return res.status(500).json({
        error: err?.message || "Erro ao redigir carta com IA.",
        success: false
      });
    }
  }

  // Se nenhuma ação válida foi especificada
  if (req.method === "GET") {
    return res.status(200).json({
      status: "online",
      dispatcher: "api/ai",
      acoesDisponiveis: [
        "chat",
        "generate-legal-notice",
        "ai-query",
        "predict-budget",
        "predict-reserve-fund",
        "compare-proposals",
        "generate-minutes",
        "parse-import",
        "reconhecer-recibo",
        "classificar-documento",
        "classificar-documento-inspecao",
        "reconhecer-anexo",
        "extrair-movimentos-historicos",
        "reconhecer-apolice",
        "reconhecer-proposta",
        "reconhecer-contrato",
        "reconhecer-contrato-adjudicacao",
        "humanize-convocatoria",
        "validar-regulamento",
        "redigir-carta"
      ]
    });
  }

  return res.status(400).json({
    error: "Ação não especificada ou inválida. Use ?acao=chat|generate-legal-notice|ai-query|predict-budget|predict-reserve-fund|compare-proposals|generate-minutes|parse-import|reconhecer-recibo|classificar-documento|reconhecer-anexo|extrair-movimentos-historicos|reconhecer-apolice|transcrever-audio|reconhecer-proposta|reconhecer-contrato|reconhecer-contrato-adjudicacao|humanize-convocatoria|validar-regulamento|redigir-carta"
  });
}
