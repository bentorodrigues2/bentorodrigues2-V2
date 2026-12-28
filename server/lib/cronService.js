import { jsPDF } from "jspdf";
import { supabase } from "./supabaseServer.js";
import { generateOfficialReceiptPDF, nomeFicheiroRecibo } from "./receiptGenerator.js";
import { guardarNoArquivo, registarDocumento, enviarEmailPDF, enviarEmailPDFComConfirmacaoLeitura } from "./pdfService.js";
import { escolherIbanContaPorTipo } from "./contaSaldo.js";
import { calcularRatesPredio } from "./rateio.js";
import { gerarHtmlResposta, gerarHtmlAniversario } from "./htmlemail.js";
import { derivarPrefixoEdificio } from "./reciboUtils.js";
import { enviarEmailSemAnexo } from "./mailer.js";
import { obterModeloEmail, interpolarModeloEmail } from "./emailTemplates.js";
import { sanitizarSegmentoStorage } from "./storageUtils.js";

/**
 * Guarda de "já executado hoje" — protege contra envios duplicados quando o
 * endpoint /api/cron é chamado mais do que uma vez no mesmo dia (cron externo
 * mal configurado, novo trigger a testar o worker, retry, etc.). Usa a
 * tabela ai_auditoria como registo leve (origem + referencia + dia).
 */
async function jaExecutadoHoje(origem, referencia) {
  if (!referencia) return false;
  const hojeISO = new Date().toISOString().split("T")[0];
  const { data } = await supabase
    .from("ai_auditoria")
    .select("id_log")
    .eq("origem", origem)
    .eq("referencia", referencia)
    .gte("criado_em", `${hojeISO}T00:00:00`)
    .limit(1);
  return Boolean(data && data.length);
}

async function marcarExecutadoHoje(origem, referencia, entidade, idPredio) {
  try {
    await supabase.from("ai_auditoria").insert({ origem, referencia, entidade: entidade || null, id_predio: idPredio || null });
  } catch (err) {
    console.warn(`[cronService] Aviso ao marcar "${origem}" como executado:`, err?.message || err);
  }
}

/**
 * Marca (via ai_auditoria, sem filtro de data — ao contrário de
 * jaExecutadoHoje) que a nota de cobrança de UM aviso específico de "Quota
 * Extraordinária" já foi emitida/enviada — permanente, não "só hoje", porque
 * uma prestação só tem a sua nota emitida UMA vez em toda a vida, seja pelo
 * fluxo mensal normal (avisoExtraDoMes, quando o vencimento é "o mês
 * seguinte") ou pela apanha retroativa (emitirNotasExtraordinariasEmAtraso,
 * para vencimentos já passados). Sem isto não há como o job retroativo saber
 * se uma prestação processada normalmente no seu mês certo já foi tratada.
 */
async function jaFoiEnviadaNotaExtraordinaria(idAviso) {
  const { data } = await supabase
    .from("ai_auditoria")
    .select("id_log")
    .eq("origem", "nota_extraordinaria_enviada")
    .eq("referencia", idAviso)
    .limit(1);
  return Boolean(data && data.length);
}

// Todas as datas deste ficheiro são calculadas em UTC (getUTCFullYear/
// getUTCMonth/getUTCDate, Date.UTC) em vez do calendário local do processo
// Node — evita que a construção de datas via new Date(ano, mes, dia) e o
// .toISOString() subsequente desloquem um dia (o cron corre num servidor
// cuja timezone não é garantidamente a de Portugal).
function isoDate(ano, mesIndex0, dia) {
  const m = String(mesIndex0 + 1).padStart(2, "0");
  const d = String(dia).padStart(2, "0");
  return `${ano}-${m}-${d}`;
}

function nomeMesUTC(ano, mesIndex0) {
  return new Date(Date.UTC(ano, mesIndex0, 1)).toLocaleDateString("pt-PT", { month: "long", timeZone: "UTC" });
}

function ultimoDiaMesUTC(ano, mesIndex0) {
  return new Date(Date.UTC(ano, mesIndex0 + 1, 0)).getUTCDate();
}

/** Devolve [inicioMes, fimMes] (YYYY-MM-DD) do mês corrente, em UTC. */
function limitesMesAtualUTC(hoje) {
  const ano = hoje.getUTCFullYear();
  const mes = hoje.getUTCMonth();
  return [isoDate(ano, mes, 1), isoDate(ano, mes, ultimoDiaMesUTC(ano, mes))];
}

function formatarDataPT(iso) {
  if (!iso) return "";
  const [ano, mes, dia] = iso.split("-");
  if (!ano || !mes || !dia) return iso;
  return `${dia}-${mes}-${ano}`;
}

async function obterPredios() {
  const { data, error } = await supabase.from("predios").select("*");
  if (error) {
    console.error("[cronService] Erro ao obter prédios:", error.message);
    return [];
  }
  return data || [];
}

async function obterFracoesDoPredio(id_predio) {
  const { data } = await supabase.from("fracoes").select("*").eq("id_predio", id_predio);
  return data || [];
}

// Lê sempre diretamente do JSONB de fracoes.proprietario — a mesma fonte de
// verdade já usada em server/lib/inboundProcessor.js (obterContexto). A
// tabela "proprietarios" paralela não é fiável: o upsert a partir do
// frontend falhava sempre por incompatibilidade de tipos com colunas
// enum/boolean (corrigido em src/lib/supabaseService.ts, mas manter aqui a
// dependência da tabela paralela continuava frágil a uma futura regressão
// do mesmo tipo) — o que fazia a emissão automática de quotas (dia 25) e a
// emissão retroativa nunca encontrarem o email de nenhum proprietário real.
async function obterProprietarioDaFracao(id_fracao) {
  const { data } = await supabase.from("fracoes").select("proprietario").eq("id_fracao", id_fracao).maybeSingle();
  return data?.proprietario || null;
}

// Coeficiente real das lojas com acesso direto pelo exterior — NÃO é uma
// isenção legal fixa — ver a nota completa em server/lib/rateio.js, fonte
// única desta fórmula no lado do servidor (antes replicada também em
// inboundProcessor.js).

/**
 * Quota Ordinária mensal já estabelecida para esta fração — a fonte de
 * verdade real a usar na emissão mensal automática, em vez de recalcular
 * sempre do zero por permilagem (ver nota em emitirNotaCobrancaFracaoMes).
 * Encontra o aviso "Quota Ordinária" real mais recente desta fração
 * (excluindo dívida de "administração anterior", que não é a quota
 * corrente) e soma-lhe qualquer "Diferença de Quota" gravada para o MESMO
 * mês — mesmo padrão já usado em quotaMensalAtualPorFracao
 * (FinanceiroAvancado.tsx), só que aqui do lado do servidor. Devolve null
 * quando a fração nunca teve nenhuma quota emitida (primeira vez).
 */
async function obterQuotaMensalEstabelecidaFracao(id_fracao) {
  const { data: avisos } = await supabase
    .from("avisos")
    .select("valor, vencimento, id_aviso, descricao")
    .eq("id_fracao", id_fracao)
    .eq("tipo", "Quota Ordinária")
    .not("descricao", "ilike", "%administração anterior%")
    .order("vencimento", { ascending: false })
    .limit(50);
  if (!avisos || avisos.length === 0) return null;

  const maisRecente = avisos[0];
  const mesMaisRecente = (maisRecente.vencimento || "").slice(0, 7);
  if (!mesMaisRecente) return null;

  const avisosDoMes = avisos.filter((a) => (a.vencimento || "").slice(0, 7) === mesMaisRecente);

  // Uma "Diferença de Quota" cujo valor-alvo ("...para X€") já coincide com o
  // valor de outro aviso do mesmo mês está duplicada: o aumento já foi
  // aplicado diretamente ao aviso base, pelo que somar a diferença outra vez
  // duplicaria o aumento (bug real encontrado nas frações P e F, dez/2026).
  const diferencaJaRefletida = (aviso) => {
    const match = /para\s+([\d.,]+)\s*€/i.exec(aviso.descricao || "");
    if (!match) return false;
    const alvo = Number(match[1].replace(",", "."));
    if (!Number.isFinite(alvo)) return false;
    return avisosDoMes.some(
      (outro) => outro.id_aviso !== aviso.id_aviso && Math.abs(Number(outro.valor || 0) - alvo) < 0.02
    );
  };

  const totalMes = avisosDoMes
    .filter((a) => !diferencaJaRefletida(a))
    .reduce((soma, a) => soma + Number(a.valor || 0), 0);

  return Math.round(totalMes * 100) / 100;
}

async function obterContasDoPredio(id_predio) {
  const { data } = await supabase.from("contas").select("iban, is_principal").eq("id_predio", id_predio);
  return data || [];
}

/** Existe já uma nota de cobrança (aviso "Quota Ordinária") desta fração com vencimento nesse mês?
 *
 * Exclui o aviso de "dívida inicial em bloco" (criado em
 * ConfiguracaoArranqueSaldos.tsx para somar vários meses da administração
 * anterior numa única linha) — esse aviso tem tipo "Quota Ordinária" e um
 * vencimento próprio (o dia em que o arranque foi configurado), que por
 * coincidência cai sempre dentro de ALGUM mês do calendário. Sem esta
 * exclusão, esse mês específico ficava permanentemente "coberto" aos olhos
 * desta verificação, e a nota de cobrança mensal real desse mês nunca mais
 * era gerada — bug real confirmado em produção: a Fração N nunca teve nota
 * de cobrança de agosto/2026 por o aviso de dívida inicial (691.95€, 15
 * meses) estar datado 2026-08-01.
 */
async function existeNotaCobrancaMes(id_fracao, anoRef, mesIndex0) {
  const inicioMes = isoDate(anoRef, mesIndex0, 1);
  const fimMes = isoDate(anoRef, mesIndex0, ultimoDiaMesUTC(anoRef, mesIndex0));
  const { data } = await supabase
    .from("avisos")
    .select("id_aviso")
    .eq("id_fracao", id_fracao)
    .eq("tipo", "Quota Ordinária")
    .not("descricao", "ilike", "Quotas Ordinárias em dívida da administração anterior%")
    .gte("vencimento", inicioMes)
    .lte("vencimento", fimMes)
    .limit(1);
  return Boolean(data && data.length);
}

/**
 * Há uma prestação de "Quota Extraordinária" (já criada de uma vez só ao
 * configurar-se em GestaoQuotasOrcamento.tsx, uma por mês) com vencimento
 * neste mês de referência, ainda não paga? Devolve o aviso, para a nota de
 * cobrança deste mês poder incluí-la — junto com a Ordinária se a conta
 * bancária for a mesma, ou numa nota à parte se for diferente.
 */
async function obterExtraordinariaPendenteDoMes(id_fracao, anoRef, mesIndex0) {
  const inicioMes = isoDate(anoRef, mesIndex0, 1);
  const fimMes = isoDate(anoRef, mesIndex0, ultimoDiaMesUTC(anoRef, mesIndex0));
  const { data } = await supabase
    .from("avisos")
    .select("*")
    .eq("id_fracao", id_fracao)
    .eq("tipo", "Quota Extraordinária")
    .eq("estado", "Pendente")
    .gte("vencimento", inicioMes)
    .lte("vencimento", fimMes)
    .limit(1)
    .maybeSingle();
  return data || null;
}

/**
 * Cria o aviso "Quota Ordinária" de UM mês de referência para UMA fração e,
 * se houver email do proprietário, gera o PDF da nota de cobrança, arquiva-o
 * e envia-o por email — exatamente a mesma lógica por-fração que
 * emitirQuotasMensais usava inline, extraída para poder ser reutilizada pela
 * emissão retroativa (emitirNotasEmAtrasoFracao) sem duplicar a fórmula.
 */
async function emitirNotaCobrancaFracaoMes({ predio, f, proprietario, rates, anoRef, mesIndex0, prefixoEdificio, fluxo, contas, extraordinariaMesma }) {
  const mesRefLabel = nomeMesUTC(anoRef, mesIndex0);
  const hojeUTC = new Date();
  const dataEmissao = isoDate(hojeUTC.getUTCFullYear(), hojeUTC.getUTCMonth(), hojeUTC.getUTCDate());
  const vencimento = isoDate(anoRef, mesIndex0, 8);

  // Bug real confirmado em produção: recalcular a quota desta fração TODOS
  // os meses a partir do orçamento anual guardado, redistribuído por
  // permilagem, faz a quota mudar sozinha sempre que esse orçamento
  // divergir (mesmo que ninguém tenha pedido nenhuma alteração) — foi
  // exatamente isto que mudou o valor de 12 frações de um mês para o
  // outro, sem nenhuma revisão real ter sido pedida para esse mês. A quota
  // mensal de uma fração só pode mudar quando uma revisão REAL é aplicada
  // (GestaoQuotasOrcamento.tsx), nunca sozinha de mês para mês — por isso
  // usa-se sempre a quota já estabelecida (o aviso mais recente desta
  // fração, já consolidado com eventuais "Diferença de Quota" do mesmo
  // mês), e só se recorre ao cálculo por permilagem quando a fração nunca
  // teve nenhuma quota emitida antes (primeira emissão de sempre).
  const quotaEstabelecida = await obterQuotaMensalEstabelecidaFracao(f.id_fracao);
  let valorOrdinario, valorFCR, valorTotal;
  if (quotaEstabelecida !== null) {
    valorTotal = quotaEstabelecida;
    valorFCR = Math.round(valorTotal * 0.1 * 100) / 100;
    valorOrdinario = Math.round((valorTotal - valorFCR) * 100) / 100;
  } else {
    const orcamentoMensalProporcional = f.permilagem * (rates.isLojaExterior(f) ? rates.rateLoja : rates.rateNormal);
    valorOrdinario = Math.round(orcamentoMensalProporcional * 0.9 * 100) / 100;
    valorFCR = Math.round(orcamentoMensalProporcional * 0.1 * 100) / 100;
    valorTotal = Math.round((valorOrdinario + valorFCR) * 100) / 100;
  }

  // Guarda contra dívida fantasma: se esta fração já tem a Quota Ordinária
  // deste mês marcada Paga (ex: coberta por um plano de pagamento
  // adiantado/"dividido" criado à parte), não gerar aqui mais um aviso
  // Pendente para o mesmo mês — era isto que fazia frações que já tinham
  // pago o ano inteiro adiantado (ex: B, F, P) voltarem a aparecer como
  // "Pendente" assim que este cron corria para esse mês.
  const inicioMes = isoDate(anoRef, mesIndex0, 1);
  // isoDate() só formata strings, não faz aritmética de datas — o "dia 0"
  // do mês seguinte só dá mesmo o último dia do mês atual através do
  // construtor real Date.UTC(), nunca por padStart.
  const fimMes = new Date(Date.UTC(anoRef, mesIndex0 + 1, 0)).toISOString().split("T")[0];
  const { data: avisosExistentesMes } = await supabase
    .from("avisos")
    .select("estado")
    .eq("id_fracao", f.id_fracao)
    .eq("tipo", "Quota Ordinária")
    .eq("estado", "Pago")
    .gte("vencimento", inicioMes)
    .lte("vencimento", fimMes);
  if (avisosExistentesMes && avisosExistentesMes.length > 0) {
    console.log(`[cronService] Fração ${f.fracao_nome} já tem a Quota Ordinária de ${mesRefLabel}/${anoRef} Paga — a saltar para não duplicar.`);
    return { ok: false, jaPaga: true };
  }

  const idAviso = `av-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

  const { error: errAv } = await supabase.from("avisos").insert([
    {
      id_aviso: idAviso,
      id_predio: predio.id_predio,
      id_fracao: f.id_fracao,
      tipo: "Quota Ordinária",
      data: dataEmissao,
      vencimento,
      descricao: `Quota de Condomínio (Ordinária + Fundo de Reserva) - ${mesRefLabel} / ${anoRef}`,
      valor: valorTotal,
      valor_fundo_reserva: valorFCR,
      estado: "Pendente",
      proprietario_nome: proprietario?.nome || null,
      proprietario_nif: proprietario?.nif || null
    }
  ]);

  if (errAv) {
    console.warn(`[cronService] Erro ao criar aviso de ${mesRefLabel}/${anoRef} da fração ${f.fracao_nome}:`, errAv.message);
    return { ok: false };
  }

  if (!proprietario?.email) return { ok: true, emailEnviado: false };

  // Numeração atómica (obter_proximo_numero_nota, tabela nota_sequencias) —
  // antes um COUNT(*) direto, a mesma condição de corrida já confirmada em
  // produção com os recibos (BR2 00114 duplicado) e corrigida lá com
  // obter_proximo_numero_recibo; faltava aqui, nas notas de cobrança.
  const { data: totalNotas } = await supabase.rpc("obter_proximo_numero_nota", { p_tipo: "Quota Ordinária" });

  const sequencial = String(totalNotas || 1).padStart(5, "0");
  const idNota = `${prefixoEdificio} ${sequencial}`;

  // extraordinariaMesma: aviso "Quota Extraordinária" pendente deste mês, só
  // passado aqui pelo chamador quando a conta bancária da extraordinária é a
  // MESMA da ordinária — nesse caso entra como rubrica extra na MESMA
  // nota/recibo (só no documento impresso — o registo do aviso extraordinário
  // continua separado na BD, com o seu próprio valor e estado de pagamento)
  // em vez de gerar um documento à parte (ver emitirQuotasMensais).
  const rubricas = [
    { descricao: `Quota de Condomínio Ordinária - ${mesRefLabel} / ${anoRef}`, valor: valorOrdinario, tipo: "Quota Ordinária" },
    { descricao: `Fundo Comum de Reserva (FCR) - ${mesRefLabel} / ${anoRef}`, valor: valorFCR, tipo: "Fundo Comum de Reserva" }
  ];
  if (extraordinariaMesma) {
    rubricas.push({ descricao: extraordinariaMesma.descricao || `Quota Extraordinária - ${mesRefLabel} / ${anoRef}`, valor: extraordinariaMesma.valor, tipo: "Quota Extraordinária" });
  }
  const valorTotalNota = Math.round(rubricas.reduce((s, r) => s + r.valor, 0) * 100) / 100;

  const nota = {
    id_recibo: idNota,
    tipoDocumento: "nota_cobranca",
    numero_sequencial: totalNotas || 1,
    ano: anoRef,
    id_predio: predio.id_predio,
    id_fracao: f.id_fracao,
    nome_condomino: proprietario.nome,
    nif_condomino: proprietario.nif || "",
    fracao_nome: f.fracao_nome,
    permilagem: f.permilagem,
    data_emissao: dataEmissao,
    data_pagamento: vencimento,
    metodo_pagamento: "Transferência Bancária",
    valor_total: valorTotalNota,
    rubricas,
    iban_predio: escolherIbanContaPorTipo(contas, "Quota Ordinária") || predio.iban || "",
    emitido_por: "Administração do Condomínio",
    adminSignatureBase64: predio.patrimonio?.assinatura_admin_base64 || "sem-assinatura-digital"
  };

  const doc = generateOfficialReceiptPDF(nota, predio, f);
  const pdfBuffer = Buffer.from(doc.output("arraybuffer"));
  // Nome do ficheiro/descrição têm de identificar fração + mês + ano de
  // relance — pedido explícito do administrador, para nunca mais "andar
  // 1h à procura" de uma nota de cobrança específica.
  const fracaoSlug = sanitizarSegmentoStorage(f.fracao_nome || f.id_fracao || "fracao");
  const mesAnoSlug = sanitizarSegmentoStorage(`${mesRefLabel}_${anoRef}`);
  const nomeFicheiro = nomeFicheiroRecibo(nota).replace(/\.pdf$/i, `_${fracaoSlug}_${mesAnoSlug}.pdf`);
  const descricaoNota = `Nota de cobrança — Fração ${f.fracao_nome} — ${mesRefLabel} / ${anoRef}`;

  const caminho = await guardarNoArquivo({
    pdfBuffer,
    ano: anoRef,
    tema: "Notas de Cobrança",
    tipo: "Nota de Cobrança",
    predio: predio.id_predio,
    fracao: f.fracao_nome || f.id_fracao,
    fluxo: fluxo || "emissao_quotas_mensal",
    nomeFicheiro
  });

  await registarDocumento({
    caminho,
    ano: anoRef,
    tema: "Financeiro",
    tipo: "Nota de Cobrança",
    predio: predio.id_predio,
    fracao: f.id_fracao,
    fluxo: fluxo || "emissao_quotas_mensal",
    origem: "cron_emissao_quotas",
    nomeFicheiro,
    categoria: "Pasta Paga. Quotas",
    subPasta: f.fracao_nome || undefined,
    visibilidade: "Público",
    descricao: descricaoNota
  });

  const modeloCobranca = await obterModeloEmail(predio.id_predio, "aviso_cobranca");
  const valoresCobranca = {
    nome: proprietario.nome,
    fracao: f.fracao_nome,
    valor: `${valorTotalNota.toFixed(2)} €`,
    data: formatarDataPT(vencimento)
  };

  const ehRetroativa = fluxo === "emissao_quotas_retroativa";
  const notaTextoExtra = extraordinariaMesma ? " Este valor inclui também a prestação da quota extraordinária deste mês, discriminada em separado na nota." : "";
  // Confirmação de leitura real (Resend) — antes só os envios manuais a
  // partir do ecrã de Financeiro/Jurídico/Seguros tinham isto; a imensa
  // maioria dos documentos financeiros reais (emitidos automaticamente
  // pelo cron todos os meses) não tinha nenhum rasto de "foi aberto?".
  const { ok: emailEnviado } = await enviarEmailPDFComConfirmacaoLeitura({
    to: proprietario.email,
    nomeDestinatario: proprietario.nome,
    assunto: modeloCobranca
      ? interpolarModeloEmail(modeloCobranca.subject, valoresCobranca)
      : `Nota de Cobrança — Quota de ${mesRefLabel} / ${anoRef} — Fração ${f.fracao_nome}`,
    mensagem: modeloCobranca
      ? interpolarModeloEmail(modeloCobranca.body, valoresCobranca).replace(/\n/g, "<br>")
      : `Segue em anexo a nota de cobrança referente à quota de condomínio de <strong>${mesRefLabel} de ${anoRef}</strong>, no valor de <strong>${valorTotalNota.toFixed(2)} €</strong>, com vencimento a <strong>${formatarDataPT(vencimento)}</strong>.${notaTextoExtra}${ehRetroativa ? " Esta nota refere-se a um mês anterior ao seu registo na plataforma, emitida agora retroativamente desde o início de atividade da administração." : ""}<br><br>Assim que o pagamento for confirmado pela administração, receberá o respetivo recibo de pagamento oficial. Para um rápido cruzamento de dados, envie o comprovativo do pagamento para o email <strong>bentorodrgues2@gmail.com</strong>.`,
    pdfBuffer,
    nome: nomeFicheiro,
    idPredio: predio.id_predio,
    idFracao: f.id_fracao,
    tipo: "nota_cobranca",
    idRastreio: `leit_email_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  });

  return { ok: true, emailEnviado };
}

/**
 * Emite a nota de cobrança de UMA prestação de "Quota Extraordinária" JÁ
 * EXISTENTE (criada de uma vez só ao configurar-se em
 * GestaoQuotasOrcamento.tsx), à parte da nota da Quota Ordinária — usada
 * quando as duas usam contas bancárias diferentes, caso em que não podem
 * ser combinadas na mesma nota/recibo (ver emitirQuotasMensais). Não cria
 * nenhum aviso novo, só gera e envia o documento do que já existe.
 */
async function emitirNotaExtraordinariaSeparada({ predio, f, proprietario, avisoExtra, prefixoEdificio, contas }) {
  if (!proprietario?.email) return { ok: true, emailEnviado: false };

  // Numeração atómica — ver nota junto do mesmo padrão em emitirNotaCobrancaFracaoMes.
  const { data: totalNotas } = await supabase.rpc("obter_proximo_numero_nota", { p_tipo: "Quota Extraordinária" });

  const sequencial = String(totalNotas || 1).padStart(5, "0");
  const idNota = `${prefixoEdificio} ${sequencial}`;
  const dataEmissaoHoje = new Date().toISOString().split("T")[0];

  const nota = {
    id_recibo: idNota,
    tipoDocumento: "nota_cobranca",
    numero_sequencial: totalNotas || 1,
    ano: new Date(avisoExtra.vencimento).getUTCFullYear(),
    id_predio: predio.id_predio,
    id_fracao: f.id_fracao,
    nome_condomino: proprietario.nome,
    nif_condomino: proprietario.nif || "",
    fracao_nome: f.fracao_nome,
    permilagem: f.permilagem,
    data_emissao: dataEmissaoHoje,
    data_pagamento: avisoExtra.vencimento,
    metodo_pagamento: "Transferência Bancária",
    valor_total: avisoExtra.valor,
    rubricas: [{ descricao: avisoExtra.descricao, valor: avisoExtra.valor, tipo: "Quota Extraordinária" }],
    iban_predio: escolherIbanContaPorTipo(contas, "Quota Extraordinária") || predio.iban || "",
    emitido_por: "Administração do Condomínio",
    adminSignatureBase64: predio.patrimonio?.assinatura_admin_base64 || "sem-assinatura-digital"
  };

  const doc = generateOfficialReceiptPDF(nota, predio, f);
  const pdfBuffer = Buffer.from(doc.output("arraybuffer"));
  const mesRefExtra = new Date(avisoExtra.vencimento).toLocaleDateString("pt-PT", { month: "long", timeZone: "UTC" });
  const fracaoSlugExtra = sanitizarSegmentoStorage(f.fracao_nome || f.id_fracao || "fracao");
  const mesAnoSlugExtra = sanitizarSegmentoStorage(`${mesRefExtra}_${nota.ano}`);
  const nomeFicheiro = nomeFicheiroRecibo(nota).replace(/\.pdf$/i, `_${fracaoSlugExtra}_${mesAnoSlugExtra}.pdf`);
  const descricaoNotaExtra = `Nota de cobrança — Quota Extraordinária — Fração ${f.fracao_nome} — ${mesRefExtra} / ${nota.ano}`;

  const caminho = await guardarNoArquivo({
    pdfBuffer,
    ano: nota.ano,
    tema: "Notas de Cobrança",
    tipo: "Nota de Cobrança",
    predio: predio.id_predio,
    fracao: f.fracao_nome || f.id_fracao,
    fluxo: "emissao_quota_extraordinaria",
    nomeFicheiro
  });

  await registarDocumento({
    caminho,
    ano: nota.ano,
    tema: "Financeiro",
    tipo: "Nota de Cobrança",
    predio: predio.id_predio,
    fracao: f.id_fracao,
    fluxo: "emissao_quota_extraordinaria",
    origem: "cron_emissao_quotas",
    nomeFicheiro,
    categoria: "Pasta Paga. Quotas",
    subPasta: f.fracao_nome || undefined,
    visibilidade: "Público",
    descricao: descricaoNotaExtra
  });

  const modeloCobranca = await obterModeloEmail(predio.id_predio, "aviso_cobranca");
  const valoresCobranca = {
    nome: proprietario.nome,
    fracao: f.fracao_nome,
    valor: `${avisoExtra.valor.toFixed(2)} €`,
    data: formatarDataPT(avisoExtra.vencimento)
  };

  const { ok: emailEnviado } = await enviarEmailPDFComConfirmacaoLeitura({
    to: proprietario.email,
    nomeDestinatario: proprietario.nome,
    assunto: modeloCobranca
      ? interpolarModeloEmail(modeloCobranca.subject, valoresCobranca)
      : `Nota de Cobrança — Quota Extraordinária — Fração ${f.fracao_nome}`,
    mensagem: modeloCobranca
      ? interpolarModeloEmail(modeloCobranca.body, valoresCobranca).replace(/\n/g, "<br>")
      : `Segue em anexo a nota de cobrança referente à quota extraordinária (${avisoExtra.descricao}), no valor de <strong>${avisoExtra.valor.toFixed(2)} €</strong>, com vencimento a <strong>${formatarDataPT(avisoExtra.vencimento)}</strong>.<br><br>Assim que o pagamento for confirmado pela administração, receberá o respetivo recibo de pagamento oficial. Para um rápido cruzamento de dados, envie o comprovativo do pagamento para o email <strong>bentorodrgues2@gmail.com</strong>.`,
    pdfBuffer,
    nome: nomeFicheiro,
    idPredio: predio.id_predio,
    idFracao: f.id_fracao,
    tipo: "nota_cobranca",
    idRastreio: `leit_email_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  });

  return { ok: true, emailEnviado };
}

/**
 * Reenvia a nota de cobrança de UM aviso "Quota Ordinária" JÁ EXISTENTE,
 * com os valores atuais desse aviso (sem criar/alterar nenhum aviso) — usada
 * para corrigir e reenviar notas que tinham saído com um valor errado
 * (ex: bug de permilagem), depois de o aviso já ter sido corrigido na base
 * de dados. O assunto e o corpo do email deixam explícito que se trata de
 * uma correção a uma nota anteriormente enviada.
 */
export async function reenviarNotaCobrancaCorrigida(id_predio, aviso) {
  const { data: predio } = await supabase.from("predios").select("*").eq("id_predio", id_predio).maybeSingle();
  if (!predio) return { ok: false, error: "Prédio não encontrado." };

  const { data: f } = await supabase.from("fracoes").select("*").eq("id_fracao", aviso.id_fracao).maybeSingle();
  if (!f) return { ok: false, error: "Fração não encontrada." };

  const proprietario = await obterProprietarioDaFracao(aviso.id_fracao);
  if (!proprietario?.email) return { ok: false, error: "Fração sem email de proprietário." };

  const contas = await obterContasDoPredio(id_predio);
  const prefixoEdificio = derivarPrefixoEdificio(predio.nome);

  const [anoRef, mesNum] = aviso.vencimento.split("-").map((n) => parseInt(n, 10));
  const mesIndex0 = mesNum - 1;
  const mesRefLabel = nomeMesUTC(anoRef, mesIndex0);
  const hojeUTC = new Date();
  const dataEmissao = isoDate(hojeUTC.getUTCFullYear(), hojeUTC.getUTCMonth(), hojeUTC.getUTCDate());

  const valorFCR = Number(aviso.valor_fundo_reserva || 0);
  const valorTotal = Number(aviso.valor || 0);
  const valorOrdinario = Math.round((valorTotal - valorFCR) * 100) / 100;

  // Numeração atómica — ver nota junto do mesmo padrão em emitirNotaCobrancaFracaoMes.
  const { data: totalNotas } = await supabase.rpc("obter_proximo_numero_nota", { p_tipo: "Quota Ordinária" });
  const sequencial = String(totalNotas || 1).padStart(5, "0");
  const idNota = `${prefixoEdificio} ${sequencial}`;

  const nota = {
    id_recibo: idNota,
    tipoDocumento: "nota_cobranca",
    numero_sequencial: totalNotas || 1,
    ano: anoRef,
    id_predio: predio.id_predio,
    id_fracao: f.id_fracao,
    nome_condomino: proprietario.nome,
    nif_condomino: proprietario.nif || "",
    fracao_nome: f.fracao_nome,
    permilagem: f.permilagem,
    data_emissao: dataEmissao,
    data_pagamento: aviso.vencimento,
    metodo_pagamento: "Transferência Bancária",
    valor_total: valorTotal,
    rubricas: [
      { descricao: `Quota de Condomínio Ordinária - ${mesRefLabel} / ${anoRef}`, valor: valorOrdinario, tipo: "Quota Ordinária" },
      { descricao: `Fundo Comum de Reserva (FCR) - ${mesRefLabel} / ${anoRef}`, valor: valorFCR, tipo: "Fundo Comum de Reserva" }
    ],
    iban_predio: escolherIbanContaPorTipo(contas, "Quota Ordinária") || predio.iban || "",
    emitido_por: "Administração do Condomínio",
    adminSignatureBase64: predio.patrimonio?.assinatura_admin_base64 || "sem-assinatura-digital"
  };

  const doc = generateOfficialReceiptPDF(nota, predio, f);
  const pdfBuffer = Buffer.from(doc.output("arraybuffer"));
  const fracaoSlugCorr = sanitizarSegmentoStorage(f.fracao_nome || f.id_fracao || "fracao");
  const mesAnoSlugCorr = sanitizarSegmentoStorage(`${mesRefLabel}_${anoRef}`);
  const nomeFicheiro = nomeFicheiroRecibo(nota).replace(/\.pdf$/i, `_${fracaoSlugCorr}_${mesAnoSlugCorr}.pdf`);
  const descricaoNotaCorr = `Nota de cobrança (correção) — Fração ${f.fracao_nome} — ${mesRefLabel} / ${anoRef}`;

  const caminho = await guardarNoArquivo({
    pdfBuffer,
    ano: anoRef,
    tema: "Notas de Cobrança",
    tipo: "Nota de Cobrança",
    predio: predio.id_predio,
    fracao: f.fracao_nome || f.id_fracao,
    fluxo: "correcao_quotas",
    nomeFicheiro
  });

  await registarDocumento({
    caminho,
    ano: anoRef,
    tema: "Financeiro",
    tipo: "Nota de Cobrança",
    predio: predio.id_predio,
    fracao: f.id_fracao,
    fluxo: "correcao_quotas",
    origem: "correcao_manual_permilagem",
    nomeFicheiro,
    categoria: "Pasta Paga. Quotas",
    subPasta: f.fracao_nome || undefined,
    visibilidade: "Público",
    descricao: descricaoNotaCorr
  });

  const { ok: emailEnviado } = await enviarEmailPDFComConfirmacaoLeitura({
    to: proprietario.email,
    nomeDestinatario: proprietario.nome,
    assunto: `Correção — Nota de Cobrança — Quota de ${mesRefLabel} / ${anoRef} — Fração ${f.fracao_nome}`,
    mensagem: `Pedimos desculpa pelo incómodo: a nota de cobrança da quota de <strong>${mesRefLabel} de ${anoRef}</strong> que lhe foi enviada anteriormente continha um valor incorreto, devido a um erro técnico na permilagem da fração. Segue em anexo a nota corrigida, com o valor certo de <strong>${valorTotal.toFixed(2)} €</strong>, com vencimento a <strong>${formatarDataPT(aviso.vencimento)}</strong>.<br><br>Esta nota substitui a anteriormente enviada — desconsidere o valor antigo. Assim que o pagamento for confirmado pela administração, receberá o respetivo recibo de pagamento oficial.`,
    pdfBuffer,
    nome: nomeFicheiro,
    idPredio: predio.id_predio,
    idFracao: f.id_fracao,
    tipo: "nota_cobranca",
    idRastreio: `leit_email_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  });

  return { ok: true, emailEnviado };
}

/**
 * Emite retroativamente, para UMA fração, todas as notas de cobrança mensais
 * em falta desde o início de atividade da administração (mesInicioISO, por
 * omissão 01/06/2026) até ao mês corrente — disparado a partir do frontend
 * logo que o proprietário dessa fração é registado pela primeira vez (ver
 * GestaoFracoes.tsx / api/pagamento.js?acao=emitir-notas-atraso). Idempotente
 * por mês: se já existir um aviso "Quota Ordinária" com vencimento nesse mês
 * para a fração, salta-o (não duplica).
 */
export async function emitirNotasEmAtrasoFracao(id_predio, id_fracao, mesInicioISO = "2026-06-01") {
  const { data: predio } = await supabase.from("predios").select("*").eq("id_predio", id_predio).maybeSingle();
  if (!predio) return { ok: false, error: "Prédio não encontrado." };

  const orcamentoAnual = Number(predio.patrimonio?.orcamento_anual || 0);
  if (!orcamentoAnual) return { ok: false, error: "Prédio sem orçamento anual definido — não é possível calcular o valor da quota." };

  const fracoes = await obterFracoesDoPredio(id_predio);
  const f = fracoes.find((fr) => fr.id_fracao === id_fracao);
  if (!f) return { ok: false, error: "Fração não encontrada." };

  const proprietario = await obterProprietarioDaFracao(id_fracao);
  const rates = calcularRatesPredio(predio, fracoes);
  const prefixoEdificio = derivarPrefixoEdificio(predio.nome);
  const contas = await obterContasDoPredio(id_predio);

  const [anoInicio, mesInicio] = mesInicioISO.split("-").map((n) => parseInt(n, 10));
  const hoje = new Date();
  const anoFim = hoje.getUTCFullYear();
  const mesFim = hoje.getUTCMonth() + 1; // mês corrente, 1-indexado

  let emitidas = 0;
  let jaExistiam = 0;
  let ano = anoInicio;
  let mes = mesInicio; // 1-indexado

  while (ano < anoFim || (ano === anoFim && mes <= mesFim)) {
    const mesIndex0 = mes - 1;
    try {
      const jaExiste = await existeNotaCobrancaMes(id_fracao, ano, mesIndex0);
      if (jaExiste) {
        jaExistiam += 1;
      } else {
        const resultado = await emitirNotaCobrancaFracaoMes({
          predio,
          f,
          proprietario,
          rates,
          anoRef: ano,
          mesIndex0,
          prefixoEdificio,
          fluxo: "emissao_quotas_retroativa",
          contas
        });
        if (resultado.ok) emitidas += 1;
      }
    } catch (errMes) {
      console.error(`[cronService] Erro ao emitir nota retroativa de ${mes}/${ano} da fração ${f.fracao_nome}:`, errMes);
    }
    mes += 1;
    if (mes > 12) { mes = 1; ano += 1; }
  }

  return { ok: true, id_fracao, fracao_nome: f.fracao_nome, mesesEmitidos: emitidas, mesesJaExistentes: jaExistiam };
}

/**
 * Rede de segurança diária: o disparo automático de emitirNotasEmAtrasoFracao
 * (ver submeterEditarProprietario em GestaoFracoes.tsx) só corre no primeiro
 * registo do proprietário de uma fração nova — se esse registo falhar, for
 * feito por outra via (ex: importação), ou simplesmente nunca disparar por
 * qualquer razão, a fração fica com um buraco permanente nas notas de
 * cobrança, sem nenhum mecanismo a dar por isso depois.
 *
 * Caso real confirmado em produção: a Fração N foi registada a 2026-09-19,
 * mas só entrou em atividade de cobrança normal a partir de outubro — julho,
 * agosto e setembro ficaram sem nenhuma nota de cobrança, nunca detetado
 * porque a única "apanha de atraso" que existia era uma lista fixa de 4
 * frações específicas, para uma ação pontual de 2026-09-20 (ver
 * FRACOES_NOTAS_ATRASO_REGISTADOS em api/cron.js) — a Fração N, registada no
 * dia anterior, nunca lá entrou.
 *
 * Corre todos os dias, para TODAS as frações de TODOS os prédios, a partir
 * da data de início de gestão de cada prédio (predios.patrimonio.
 * data_inicio_gestao) — idempotente (emitirNotasEmAtrasoFracao salta meses
 * já emitidos), por isso é seguro correr sempre, sem precisar de saber de
 * antemão quais frações precisam de ser apanhadas.
 */
export async function emitirNotasAtrasoTodasFracoes() {
  const predios = await obterPredios();
  const resultados = [];
  for (const predio of predios) {
    const dataInicioGestao = predio.patrimonio?.data_inicio_gestao;
    if (!dataInicioGestao) continue; // sem data de início de gestão definida, não há a partir de quando apanhar o atraso
    const fracoes = await obterFracoesDoPredio(predio.id_predio);
    for (const f of fracoes) {
      if (!f.proprietario?.nome) continue; // fração sem proprietário registado ainda — nada a cobrar
      try {
        const resultado = await emitirNotasEmAtrasoFracao(predio.id_predio, f.id_fracao, dataInicioGestao);
        if (resultado.ok && resultado.mesesEmitidos > 0) resultados.push(resultado);
      } catch (err) {
        console.error(`[cronService] Erro na rede de segurança de notas em atraso da fração ${f.fracao_nome} (${predio.nome}):`, err);
      }
    }
  }
  return { job: "emitirNotasAtrasoTodasFracoes", prediosVarridos: predios.length, fracoesComMesesEmitidos: resultados.length, resultados };
}

/**
 * Todos os dias: apanha prestações de "Quota Extraordinária" já criadas (de
 * uma vez só, em GestaoQuotasOrcamento.tsx) cujo vencimento já chegou ou
 * passou, continuam "Pendente" e NUNCA tiveram a sua nota de cobrança
 * emitida. Ao contrário da Quota Ordinária — emitida todo santo dia 25 do
 * mês anterior, sempre "para a frente" a partir de hoje, e com
 * emitirNotasEmAtrasoFracao a cobrir o passado assim que uma fração é
 * registada — a Quota Extraordinária só tinha o disparo normal de
 * emitirQuotasMensais, que só olha para o "mês seguinte" a cada dia que
 * corre. Uma Quota Extraordinária criada com data de início já no passado
 * (ex: prestações de meses anteriores ao dia em que foi configurada) nunca
 * tinha nenhum job a voltar atrás — ficava "Pendente" na BD para sempre, sem
 * nota de cobrança nem email, e portanto sem recibo depois de paga (o
 * recibo só é emitido a partir de aprovarPagamentoCondomino/
 * confirmar-pagamento.js, que exigem o pagamento ter sido reconhecido —
 * nunca acontecia porque nem sequer havia notificação).
 *
 * Idempotente por aviso, não por dia (jaFoiEnviadaNotaExtraordinaria) — cada
 * prestação só recebe a nota uma única vez em toda a vida, seja por este job
 * retroativo ou pelo fluxo mensal normal (que também marca a mesma flag).
 */
export async function emitirNotasExtraordinariasEmAtraso() {
  const hojeISO = new Date().toISOString().split("T")[0];
  const { data: avisosEmAtraso, error } = await supabase
    .from("avisos")
    .select("*")
    .eq("tipo", "Quota Extraordinária")
    .eq("estado", "Pendente")
    .lte("vencimento", hojeISO);

  if (error) {
    console.error("[cronService] Erro ao procurar prestações de Quota Extraordinária em atraso:", error.message);
    return { job: "emitirNotasExtraordinariasEmAtraso", total: 0, resultados: [], error: error.message };
  }

  // Um aviso que já pertença a um agendamento ainda pendente cuja hora ainda
  // não chegou (ver processarAgendamentosAvisos) não deve ser apanhado por
  // este job de atraso antes de tempo — respeita a data/hora que o
  // administrador escolheu ao emitir, em vez de disparar logo que o
  // vencimento passa a "hoje ou antes".
  const idsAgendadosFuturo = await idsAvisosComAgendamentoFuturo();

  const resultados = [];
  for (const avisoExtra of avisosEmAtraso || []) {
    try {
      if (idsAgendadosFuturo.has(avisoExtra.id_aviso)) continue;
      if (await jaFoiEnviadaNotaExtraordinaria(avisoExtra.id_aviso)) continue;

      const { data: f } = await supabase.from("fracoes").select("*").eq("id_fracao", avisoExtra.id_fracao).maybeSingle();
      const { data: predio } = await supabase.from("predios").select("*").eq("id_predio", avisoExtra.id_predio).maybeSingle();
      if (!f || !predio) continue;

      const proprietario = await obterProprietarioDaFracao(avisoExtra.id_fracao);
      const contas = await obterContasDoPredio(predio.id_predio);
      const prefixoEdificio = derivarPrefixoEdificio(predio.nome);

      const resultado = await emitirNotaExtraordinariaSeparada({ predio, f, proprietario, avisoExtra, prefixoEdificio, contas });
      await marcarExecutadoHoje("nota_extraordinaria_enviada", avisoExtra.id_aviso, f.fracao_nome, predio.id_predio);

      if (proprietario?.email) {
        resultados.push({ predio: predio.nome, fracao: f.fracao_nome, vencimento: avisoExtra.vencimento, email: proprietario.email, emailEnviado: resultado.emailEnviado });
      }
    } catch (errAviso) {
      console.error(`[cronService] Erro ao emitir nota extraordinária em atraso do aviso ${avisoExtra.id_aviso}:`, errAviso);
    }
  }

  return { job: "emitirNotasExtraordinariasEmAtraso", total: resultados.length, resultados };
}

/** ids de avisos que pertencem a um agendamento ("agendamentos_avisos") ainda pendente e cuja hora ainda não chegou. */
async function idsAvisosComAgendamentoFuturo() {
  const agoraISO = new Date().toISOString();
  const { data } = await supabase
    .from("agendamentos_avisos")
    .select("ids_avisos")
    .eq("estado", "Pendente")
    .gt("data_hora_agendada", agoraISO);
  const ids = new Set();
  (data || []).forEach((row) => (row.ids_avisos || []).forEach((id) => ids.add(id)));
  return ids;
}

/**
 * Processa agendamentos de envio de notas de cobrança (tabela
 * "agendamentos_avisos", criada em GestaoQuotasOrcamento.tsx ao emitir Quota
 * Extraordinária com a opção "Agendar para depois") — pedido explícito do
 * administrador: poder escolher entre enviar imediatamente ou agendar
 * data/hora de envio, individualmente por lote de emissão.
 *
 * Sem argumento (chamado pelo /api/cron diário): processa TODOS os
 * agendamentos "Pendente" cuja data_hora_agendada já chegou. Com
 * idAgendamentoEspecifico (chamado logo a seguir a criar-se um agendamento
 * com "Enviar Imediatamente"): processa só esse, de imediato, sem esperar
 * pelo próximo cron — dá feedback instantâneo ao administrador em vez de o
 * deixar à espera de um cron que só corre 1x/dia.
 *
 * Cada aviso do lote só recebe a nota uma única vez (jaFoiEnviadaNotaExtraordinaria,
 * partilhada com emitirNotasExtraordinariasEmAtraso) — nunca duplica, mesmo
 * que o mesmo agendamento seja processado por engano mais do que uma vez.
 */
// Mesmo email/assunto do pedido manual em GestaoSinistrosSeguros.tsx
// (handleEnviarPedidoApolice/enviarNotificacaoApolice) — repetido aqui em
// vez de chamado por HTTP interno, porque este job corre do lado do
// servidor (/api/cron ou logo a seguir a agendar), sem browser nenhum
// aberto a fazer o fetch original.
async function enviarNotificacaoApoliceSeguroJob(id_fracao) {
  const { data: f } = await supabase.from("fracoes").select("fracao_nome, proprietario").eq("id_fracao", id_fracao).maybeSingle();
  if (!f) return { enviado: false, erro: "Fração não encontrada" };
  const email = f.proprietario?.email;
  if (!email) return { enviado: false, erro: "Proprietário sem email registado", fracao_nome: f.fracao_nome };

  const nome = f.proprietario?.nome || f.fracao_nome;
  const assunto = `Notificação Legal — Seguro de Incêndio da Fração ${f.fracao_nome}`;
  const mensagem = `Nos termos do <strong>Artigo 1429.º do Código Civil</strong>, é obrigatório o seguro contra o risco de incêndio da sua fração e das partes comuns do edifício.<br><br>Solicitamos o envio do comprovativo de apólice em vigor (ou da sua renovação) referente à fração <strong>${f.fracao_nome}</strong>, no mais curto espaço de tempo possível.<br><br>Caso já tenha efetuado a contratação/renovação, agradecemos o envio do comprovativo por email.`;
  const html = gerarHtmlResposta(nome, mensagem);
  const enviado = await enviarEmailSemAnexo({ to: email, subject: assunto, html });
  return { enviado: !!enviado, fracao_nome: f.fracao_nome, email };
}

/**
 * Despacha UM agendamento devido para a rotina real de envio certa, segundo
 * o seu "tipo" — ver processarAgendamentosAvisos. "Quota Extraordinária"
 * (o tipo original, único até agora) usa o lote de avisos (ids_avisos); os
 * 3 tipos novos (pedido explícito do administrador: dar opção de agendar
 * também aos avisos manuais de "Notas em Atraso" e ao pedido de apólice de
 * Seguro de Incêndio, não só à emissão de Quota Extraordinária) usam
 * "payload" para os parâmetros próprios de cada um (ex.: id_fracao).
 */
async function executarAgendamentoDevido(agendamento) {
  const payload = agendamento.payload || {};

  if (agendamento.tipo === "Notas em Atraso — Quota Ordinária") {
    const resultado = await emitirNotasEmAtrasoFracao(agendamento.id_predio, payload.id_fracao, payload.mes_inicio || "2026-06-01");
    if (!resultado.ok) throw new Error(resultado.error || "Falha ao emitir notas em atraso");
    return { enviados: resultado.mesesEmitidos, total_lote: resultado.mesesEmitidos + (resultado.mesesJaExistentes || 0) };
  }

  if (agendamento.tipo === "Notas em Atraso — Quota Extraordinária") {
    const resultado = await emitirNotasExtraordinariasEmAtraso();
    return { enviados: resultado.resultados.filter((r) => r.emailEnviado).length, total_lote: resultado.total };
  }

  if (agendamento.tipo === "Notificação Seguro de Incêndio") {
    const resultado = await enviarNotificacaoApoliceSeguroJob(payload.id_fracao);
    if (!resultado.enviado) throw new Error(resultado.erro || "Falha ao enviar notificação de apólice");
    return { enviados: 1, total_lote: 1 };
  }

  // "Quota Extraordinária" (comportamento original, por lote de avisos já
  // criados em GestaoQuotasOrcamento.tsx) — fica como estava.
  const ids = agendamento.ids_avisos || [];
  const { data: avisosDoLote } = await supabase.from("avisos").select("*").in("id_aviso", ids);
  const { data: predio } = await supabase.from("predios").select("*").eq("id_predio", agendamento.id_predio).maybeSingle();
  if (!predio) throw new Error("Prédio não encontrado");

  const contas = await obterContasDoPredio(predio.id_predio);
  const prefixoEdificio = derivarPrefixoEdificio(predio.nome);

  let enviados = 0;
  for (const aviso of avisosDoLote || []) {
    // Já pago ou cancelado entretanto — não faz sentido notificar.
    if (aviso.estado !== "Pendente") continue;
    if (await jaFoiEnviadaNotaExtraordinaria(aviso.id_aviso)) continue;

    const { data: f } = await supabase.from("fracoes").select("*").eq("id_fracao", aviso.id_fracao).maybeSingle();
    if (!f) continue;
    const proprietario = await obterProprietarioDaFracao(aviso.id_fracao);

    await emitirNotaExtraordinariaSeparada({ predio, f, proprietario, avisoExtra: aviso, prefixoEdificio, contas });
    await marcarExecutadoHoje("nota_extraordinaria_enviada", aviso.id_aviso, f.fracao_nome, predio.id_predio);
    enviados += 1;
  }

  return { enviados, total_lote: ids.length };
}

export async function processarAgendamentosAvisos(idAgendamentoEspecifico) {
  let query = supabase.from("agendamentos_avisos").select("*").eq("estado", "Pendente");
  query = idAgendamentoEspecifico
    ? query.eq("id_agendamento", idAgendamentoEspecifico)
    : query.lte("data_hora_agendada", new Date().toISOString());
  const { data: agendamentosDevidos, error } = await query;

  if (error) {
    console.error("[cronService] Erro ao procurar agendamentos de avisos:", error.message);
    return { job: "processarAgendamentosAvisos", total: 0, resultados: [], error: error.message };
  }

  const resultados = [];
  for (const agendamento of agendamentosDevidos || []) {
    try {
      const { enviados, total_lote } = await executarAgendamentoDevido(agendamento);

      await supabase
        .from("agendamentos_avisos")
        .update({ estado: "Executado", executado_em: new Date().toISOString() })
        .eq("id_agendamento", agendamento.id_agendamento);

      resultados.push({ id_agendamento: agendamento.id_agendamento, ok: true, enviados, total_lote });
    } catch (errAg) {
      console.error(`[cronService] Erro ao processar agendamento ${agendamento.id_agendamento}:`, errAg);
      resultados.push({ id_agendamento: agendamento.id_agendamento, ok: false, error: errAg?.message || String(errAg) });
    }
  }

  return { job: "processarAgendamentosAvisos", total: resultados.length, resultados };
}

/**
 * Todos os dias: se algum prédio tiver uma adenda/revisão ao orçamento anual
 * (tabela revisoes_orcamento) cuja data de vigência já chegou e que ainda não
 * foi aplicada, atualiza predios.patrimonio.orcamento_anual para esse valor.
 * É esta sincronização diária que faz uma revisão agendada para uma data
 * futura (ex: "a partir de 1 de julho") entrar mesmo em vigor sozinha nessa
 * data, sem o administrador ter de voltar a mexer em nada — o cálculo de
 * quotas e a emissão automática do dia 25 continuam só a ler
 * patrimonio.orcamento_anual, agora sempre com o valor certo.
 */
export async function sincronizarOrcamentosVigentes() {
  const hojeISO = new Date().toISOString().split("T")[0];
  const predios = await obterPredios();
  const resultados = [];

  for (const predio of predios) {
    const { data: revisoes } = await supabase
      .from("revisoes_orcamento")
      .select("*")
      .eq("id_predio", predio.id_predio)
      .lte("data_vigencia", hojeISO)
      .order("data_vigencia", { ascending: false })
      .limit(1);

    const revisaoVigente = (revisoes || [])[0];
    if (!revisaoVigente) continue;

    const valorAtual = Number(predio.patrimonio?.orcamento_anual || 0);
    if (Number(revisaoVigente.valor) === valorAtual) continue;

    await supabase
      .from("predios")
      .update({ patrimonio: { ...(predio.patrimonio || {}), orcamento_anual: Number(revisaoVigente.valor) } })
      .eq("id_predio", predio.id_predio);

    resultados.push({ id_predio: predio.id_predio, novo_orcamento: revisaoVigente.valor, data_vigencia: revisaoVigente.data_vigencia });
  }

  return { job: "SINCRONIZAR_ORCAMENTOS_VIGENTES", prédios_atualizados: resultados.length, detalhe: resultados };
}

/**
 * Todos os dias: percorre os contratos de fornecedores ativos de todos os
 * prédios e, para cada um, calcula quantos dias faltam até data_fim:
 *  - Já passou (dias <= 0) e tem renovação automática ligada: renova +1 ano
 *    sozinho, tal como o botão manual "Renovar" faz, e avisa a
 *    administração por email.
 *  - Já passou e NÃO tem renovação automática: marca o contrato como
 *    "Expirado" e arquiva-o em Arquivo → Fornecedores → "Contratos
 *    Rescindidos / Não Renovados", para não ficar simplesmente esquecido.
 *  - Ainda não chegou mas está dentro do prazo de alerta configurado por
 *    contrato (alerta_dias_antecedencia — 30/60/90/120 dias, escolhido em
 *    Fornecedores → Contratos): envia um único email de aviso à
 *    administração (alerta_enviado_em evita repetir todos os dias) a avisar
 *    que o contrato está a aproximar-se do fim.
 * Antes disto, o campo "alerta_renovacao" existia mas nunca era realmente
 * usado para enviar nada — era só um badge visual calculado a partir de uma
 * data "hoje" fixa no código, por isso nunca funcionava passada essa data.
 */
export async function processarContratosFornecedores() {
  const hojeISO = new Date().toISOString().split("T")[0];
  const predios = await obterPredios();
  const resultado = { renovados: 0, expirados: 0, alertas_enviados: 0, detalhe: [] };

  for (const predio of predios) {
    const { data: contratos } = await supabase
      .from("contratos")
      .select("*")
      .eq("id_predio", predio.id_predio)
      .eq("estado", "Ativo");
    if (!contratos || contratos.length === 0) continue;

    const { data: fornecedoresPredio } = await supabase
      .from("fornecedores")
      .select("id_fornecedor, nome")
      .eq("id_predio", predio.id_predio);
    const nomeFornecedor = (idFornecedor) =>
      (fornecedoresPredio || []).find((f) => f.id_fornecedor === idFornecedor)?.nome || "Fornecedor";

    // Destinatários administrativos: os que gerem este prédio especificamente
    // e os que não têm id_predio definido (administradores globais).
    const { data: admins } = await supabase
      .from("profiles")
      .select("email, nome")
      .in("role", ["ADMIN", "EMPRESA_GESTORA", "GESTOR"])
      .or(`id_predio.eq.${predio.id_predio},id_predio.is.null`);
    const destinatarios = (admins || []).filter((a) => a.email);
    if (destinatarios.length === 0) continue;

    for (const c of contratos) {
      const nomeForn = nomeFornecedor(c.id_fornecedor);
      const diasRestantes = Math.ceil((new Date(c.data_fim).getTime() - new Date(hojeISO).getTime()) / 86400000);

      if (diasRestantes <= 0) {
        // Protege contra o /api/cron ser invocado mais do que uma vez no
        // mesmo dia (foi o que aconteceu de facto em produção: 17, 18 e 19
        // de outubro de 2026 tiveram cada um 2 renovações deste mesmo
        // contrato) — sem isto, cada invocação a mais avançava a data de
        // fim outro ano e reenviava o email de "renovado".
        if (await jaExecutadoHoje("cron_contrato_fornecedor", c.id_contrato)) continue;
        await marcarExecutadoHoje("cron_contrato_fornecedor", c.id_contrato, c.titulo, predio.id_predio);

        if (c.renovacao_automatica) {
          const parts = String(c.data_fim).split("-");
          const anoAntigo = parseInt(parts[0], 10) || new Date().getFullYear();
          // Um contrato pode ficar "parado" vários anos sem o cron correr
          // (ex: descoberto tarde, ou invocações falhadas) — avançar sempre
          // +1 ano a partir da data de fim ANTIGA nunca apanha o presente
          // nesse caso: um contrato de 2018 só chegaria a 2026 depois de 8
          // dias seguidos de cron, reenviando um email de "renovado" por
          // dia. Em vez disso, avança já o número de anos suficiente para
          // ultrapassar hoje, numa só vez.
          const anoHoje = new Date(hojeISO).getFullYear();
          let anoSeguinte = anoAntigo + Math.max(1, anoHoje - anoAntigo + 1);
          let novaDataFim = `${anoSeguinte}-${parts[1] || "12"}-${parts[2] || "31"}`;
          while (new Date(novaDataFim).getTime() <= new Date(hojeISO).getTime()) {
            anoSeguinte += 1;
            novaDataFim = `${anoSeguinte}-${parts[1] || "12"}-${parts[2] || "31"}`;
          }
          const logMsg = `Renovado automaticamente pelo sistema em ${new Date().toLocaleDateString("pt-PT")} para ${novaDataFim}`;

          await supabase
            .from("contratos")
            .update({
              data_fim: novaDataFim,
              alerta_enviado_em: null,
              historico_renovacoes: [logMsg, ...(c.historico_renovacoes || [])]
            })
            .eq("id_contrato", c.id_contrato);
          resultado.renovados += 1;
          resultado.detalhe.push({ id_contrato: c.id_contrato, acao: "renovado", nova_data_fim: novaDataFim });

          const html = gerarHtmlResposta(
            "Administração",
            `O contrato "${c.titulo}" com <strong>${nomeForn}</strong> (${predio.nome}) tinha renovação automática ativa e foi renovado por mais um ano, até <strong>${novaDataFim}</strong>.`
          );
          for (const dest of destinatarios) {
            await enviarEmailSemAnexo({ to: dest.email, subject: `Contrato renovado automaticamente — ${nomeForn}`, html }).catch(() => {});
          }
        } else {
          const logMsg = `Expirado sem renovação em ${new Date().toLocaleDateString("pt-PT")}`;
          await supabase
            .from("contratos")
            .update({
              estado: "Expirado",
              historico_renovacoes: [logMsg, ...(c.historico_renovacoes || [])]
            })
            .eq("id_contrato", c.id_contrato);
          resultado.expirados += 1;
          resultado.detalhe.push({ id_contrato: c.id_contrato, acao: "expirado" });

          try {
            await registarDocumento({
              ano: String(new Date().getFullYear()),
              tema: "Fornecedores",
              tipo: "Contrato Expirado",
              predio: predio.id_predio,
              fracao: null,
              fluxo: "contrato_expirado",
              origem: "cron_processar_contratos_fornecedores",
              nomeFicheiro: `Contrato_${c.titulo || c.id_contrato}_${nomeForn}.pdf`,
              categoria: "Contratos Rescindidos / Não Renovados",
              subPasta: nomeForn,
              fornecedor: nomeForn,
              visibilidade: "Administração"
            });
          } catch (err) {
            console.warn("[cronService] Aviso ao arquivar contrato expirado:", err?.message || err);
          }

          const html = gerarHtmlResposta(
            "Administração",
            `O contrato "${c.titulo}" com <strong>${nomeForn}</strong> (${predio.nome}) chegou à data de fim (${c.data_fim}) sem renovação automática ativa e foi marcado como <strong>Expirado</strong>. Se ainda for necessário, renove-o manualmente ou celebre um novo contrato em Fornecedores → Contratos.`
          );
          for (const dest of destinatarios) {
            await enviarEmailSemAnexo({ to: dest.email, subject: `Contrato expirou sem renovação — ${nomeForn}`, html }).catch(() => {});
          }
        }
        continue;
      }

      const prazoAlerta = Number(c.alerta_dias_antecedencia) || 60;
      if (diasRestantes <= prazoAlerta && !c.alerta_enviado_em) {
        await supabase.from("contratos").update({ alerta_enviado_em: hojeISO }).eq("id_contrato", c.id_contrato);
        resultado.alertas_enviados += 1;
        resultado.detalhe.push({ id_contrato: c.id_contrato, acao: "alerta", dias_restantes: diasRestantes });

        const html = gerarHtmlResposta(
          "Administração",
          `O contrato "${c.titulo}" com <strong>${nomeForn}</strong> (${predio.nome}) termina em <strong>${diasRestantes} dias</strong> (${c.data_fim}).${c.renovacao_automatica ? " Tem renovação automática ativa — será renovado sozinho quando chegar a data." : " Não tem renovação automática — decida se renova, rescinde ou deixa expirar."}`
        );
        for (const dest of destinatarios) {
          await enviarEmailSemAnexo({ to: dest.email, subject: `Contrato a vencer em ${diasRestantes} dias — ${nomeForn}`, html }).catch(() => {});
        }
      }
    }
  }

  return { job: "PROCESSAR_CONTRATOS_FORNECEDORES", ...resultado };
}

/**
 * Diário: alerta a administração X dias antes de uma inspeção/manutenção
 * técnica obrigatória vencer (Inventário Técnico — elevadores, extintores,
 * portas corta-fogo, etc.). Pedido explícito do administrador: "se houve
 * uma revisão tem de acertar logo a validade... e programar a próxima
 * inspeção... por isso 1 mês antes tenho de receber um alerta para agendar
 * com fornecedor". Mesmo padrão exato do alerta de contratos de
 * fornecedores acima (alerta_enviado_em como guarda de deduplicação,
 * reposto a null sempre que a vistoria é registada e a próxima inspeção
 * recalculada — ver handleGravarVistoria em InventarioTecnico.tsx).
 */
export async function alertarInspecoesEquipamentosAVencer() {
  const hojeISO = new Date().toISOString().split("T")[0];
  const predios = await obterPredios();
  const resultado = { alertas_enviados: 0, detalhe: [] };

  for (const predio of predios) {
    const { data: equipamentos } = await supabase
      .from("inventario_tecnico")
      .select("*")
      .eq("id_predio", predio.id_predio)
      .not("proxima_inspecao_data", "is", null);
    if (!equipamentos || equipamentos.length === 0) continue;

    const { data: admins } = await supabase
      .from("profiles")
      .select("email, nome")
      .in("role", ["ADMIN", "EMPRESA_GESTORA", "GESTOR"])
      .or(`id_predio.eq.${predio.id_predio},id_predio.is.null`);
    const destinatarios = (admins || []).filter((a) => a.email);
    if (destinatarios.length === 0) continue;

    for (const eq of equipamentos) {
      const diasRestantes = Math.ceil((new Date(eq.proxima_inspecao_data).getTime() - new Date(hojeISO).getTime()) / 86400000);
      const prazoAlerta = Number(eq.dias_alerta_antecedencia) || 30;
      if (diasRestantes <= prazoAlerta && !eq.alerta_enviado_em) {
        await supabase.from("inventario_tecnico").update({ alerta_enviado_em: hojeISO }).eq("id", eq.id);
        resultado.alertas_enviados += 1;
        resultado.detalhe.push({ id_equipamento: eq.id, acao: "alerta", dias_restantes: diasRestantes });

        const html = gerarHtmlResposta(
          "Administração",
          `O equipamento "${eq.nome}" (${eq.categoria}, ${predio.nome}) tem a próxima inspeção/manutenção obrigatória ${diasRestantes < 0 ? `<strong>vencida há ${Math.abs(diasRestantes)} dias</strong>` : `marcada para <strong>${eq.proxima_inspecao_data}</strong> (dentro de ${diasRestantes} dias)`}.${eq.entidade_responsavel ? ` Entidade responsável: <strong>${eq.entidade_responsavel}</strong>.` : " Agende com o fornecedor habitual."} Registe a vistoria em Inventário Técnico assim que for realizada, para a validade e a próxima inspeção ficarem atualizadas automaticamente.`
        );
        for (const dest of destinatarios) {
          await enviarEmailSemAnexo({ to: dest.email, subject: `Inspeção a vencer em ${diasRestantes} dias — ${eq.nome}`, html }).catch(() => {});
        }
      }
    }
  }

  return { job: "ALERTAR_INSPECOES_EQUIPAMENTOS", ...resultado };
}

/**
 * Deduplicação permanente (não "só hoje") por seguro+validade — sem data de
 * referência fixa, ao contrário de jaExecutadoHoje, porque uma apólice só
 * deve disparar UM alerta por cada período de validade. Quando a apólice é
 * renovada (apolice_validade muda), a referência muda com ela, por isso o
 * alerta volta a disparar naturalmente para a validade nova.
 */
async function jaFoiAlertadoVencimentoSeguro(idSeguro, dataValidade) {
  const { data } = await supabase
    .from("ai_auditoria")
    .select("id_log")
    .eq("origem", "seguro_vencimento_alertado")
    .eq("referencia", `${idSeguro}:${dataValidade}`)
    .limit(1);
  return Boolean(data && data.length);
}

/**
 * Diário: alerta a administração 30 dias antes de uma apólice de seguro
 * (de fração ou de partes comuns) vencer — ao contrário dos contratos de
 * fornecedores e das inspeções técnicas (ambos já com alerta automático
 * diário), uma apólice só gerava notificação se o administrador abrisse
 * manualmente o ecrã e clicasse no botão. Mesmo padrão exato de
 * alertarInspecoesEquipamentosAVencer, adaptado às 2 tabelas de seguros.
 */
export async function alertarApolicesSegurosAVencer() {
  const hojeISO = new Date().toISOString().split("T")[0];
  const predios = await obterPredios();
  const resultado = { alertas_enviados: 0, detalhe: [] };
  const PRAZO_ALERTA_DIAS = 30;

  for (const predio of predios) {
    const { data: admins } = await supabase
      .from("profiles")
      .select("email, nome")
      .in("role", ["ADMIN", "EMPRESA_GESTORA", "GESTOR"])
      .or(`id_predio.eq.${predio.id_predio},id_predio.is.null`);
    const destinatarios = (admins || []).filter((a) => a.email);
    if (destinatarios.length === 0) continue;

    const fracoes = await obterFracoesDoPredio(predio.id_predio);
    const idsFracoes = fracoes.map((f) => f.id_fracao);

    const itensAVerificar = [];
    if (idsFracoes.length > 0) {
      const { data: segurosFracoes } = await supabase
        .from("seguros_fracoes")
        .select("id, fracao_id, seguradora, apolice_numero, apolice_validade, estado_validacao")
        .in("fracao_id", idsFracoes)
        .not("apolice_validade", "is", null);
      for (const s of (segurosFracoes || []).filter((s) => s.estado_validacao !== "Expirado" && s.estado_validacao !== "Recusado")) {
        const fracaoNome = fracoes.find((f) => f.id_fracao === s.fracao_id)?.fracao_nome || s.fracao_id;
        itensAVerificar.push({ ...s, etiqueta: `Seguro da Fração ${fracaoNome} (${s.seguradora || "seguradora não identificada"})` });
      }
    }

    const { data: segurosComuns } = await supabase
      .from("seguros_partes_comuns")
      .select("id, seguradora, apolice_numero, apolice_validade, estado")
      .eq("condominio_id", predio.id_predio)
      .not("apolice_validade", "is", null);
    for (const s of (segurosComuns || []).filter((s) => s.estado !== "Expirado" && s.estado !== "Cancelado")) {
      itensAVerificar.push({ ...s, etiqueta: `Seguro de Partes Comuns (${s.seguradora || "seguradora não identificada"})` });
    }

    for (const item of itensAVerificar) {
      const diasRestantes = Math.ceil((new Date(item.apolice_validade).getTime() - new Date(hojeISO).getTime()) / 86400000);
      if (diasRestantes > PRAZO_ALERTA_DIAS) continue;
      if (await jaFoiAlertadoVencimentoSeguro(item.id, item.apolice_validade)) continue;

      await marcarExecutadoHoje("seguro_vencimento_alertado", `${item.id}:${item.apolice_validade}`, item.etiqueta, predio.id_predio);
      resultado.alertas_enviados += 1;
      resultado.detalhe.push({ id_seguro: item.id, acao: "alerta", dias_restantes: diasRestantes });

      const html = gerarHtmlResposta(
        "Administração",
        `O ${item.etiqueta} — apólice n.º ${item.apolice_numero || "?"} (${predio.nome}) ${diasRestantes < 0 ? `<strong>está vencido há ${Math.abs(diasRestantes)} dias</strong>` : `vence a <strong>${item.apolice_validade}</strong> (dentro de ${diasRestantes} dias)`}. Contacte a seguradora ou o mediador para renovar e carregue a nova apólice em Seguros & Sinistros assim que a tiver.`
      );
      for (const dest of destinatarios) {
        await enviarEmailSemAnexo({ to: dest.email, subject: `Apólice de seguro a vencer em ${diasRestantes} dias — ${item.etiqueta}`, html }).catch(() => {});
      }
    }
  }

  return { job: "ALERTAR_APOLICES_SEGUROS", ...resultado };
}

/**
 * Dia 25: emite a nota de cobrança das quotas do mês seguinte para todas as
 * frações de todos os prédios (Quota Ordinária + 10% Fundo Comum de Reserva,
 * DL 268/94). Cria os avisos ("Pendente") e envia a nota de cobrança por
 * email — o recibo de quitação só é emitido depois da confirmação manual do
 * pagamento pelo administrador (ver api_handlers_backup/confirmar-pagamento.js).
 */
export async function emitirQuotasMensais() {
  const predios = await obterPredios();
  const resultados = [];
  const hoje = new Date();
  let anoRef = hoje.getUTCFullYear();
  let mesRef = hoje.getUTCMonth() + 1; // mês seguinte, ainda 0-indexado após o +1 abaixo
  if (mesRef > 11) {
    mesRef = 0;
    anoRef += 1;
  }

  for (const predio of predios) {
    const orcamentoAnual = Number(predio.patrimonio?.orcamento_anual || 0);
    if (!orcamentoAnual) {
      console.log(`[cronService] Prédio "${predio.nome}" sem orçamento anual definido — a saltar emissão de quotas.`);
      continue;
    }

    // Não emitir quotas de meses anteriores ao início real da gestão deste
    // prédio (definido no Assistente de Arranque Inicial) — sem isto, um
    // prédio cuja gestão só arranca numa data futura já começava a receber
    // quotas mensais automáticas assim que tivesse orçamento configurado,
    // independentemente de a atividade ainda não ter começado.
    const dataInicioGestao = predio.patrimonio?.data_inicio_gestao;
    if (dataInicioGestao) {
      const inicioGestao = new Date(dataInicioGestao);
      if (!isNaN(inicioGestao.getTime())) {
        const inicioDoMesAFaturar = new Date(Date.UTC(anoRef, mesRef, 1));
        const inicioDoMesDeGestao = new Date(Date.UTC(inicioGestao.getUTCFullYear(), inicioGestao.getUTCMonth(), 1));
        if (inicioDoMesAFaturar < inicioDoMesDeGestao) {
          console.log(`[cronService] Prédio "${predio.nome}" ainda não iniciou gestão (início: ${dataInicioGestao}) — a saltar emissão de quotas de ${mesRef + 1}/${anoRef}.`);
          continue;
        }
      }
    }

    const fracoes = await obterFracoesDoPredio(predio.id_predio);
    const prefixoEdificio = derivarPrefixoEdificio(predio.nome);
    const rates = calcularRatesPredio(predio, fracoes);
    const contas = await obterContasDoPredio(predio.id_predio);
    const mesIndex0 = mesRef;

    for (const f of fracoes) {
      try {
        if (await jaExecutadoHoje("cron_emissao_quotas", f.id_fracao)) {
          console.log(`[cronService] Fração ${f.fracao_nome} já teve a quota emitida hoje — a saltar.`);
          continue;
        }

        // Buscado antes de criar o aviso para poder gravar logo a
        // "fotografia" do proprietário (nome/NIF) no momento da emissão —
        // sem isto, reabrir um aviso antigo depois de uma Transferência de
        // Propriedade mostrava sempre o proprietário ATUAL da fração.
        const proprietario = await obterProprietarioDaFracao(f.id_fracao);

        // Há alguma prestação de Quota Extraordinária desta fração a vencer
        // no mesmo mês (já criadas de uma vez só ao configurar-se em
        // GestaoQuotasOrcamento.tsx)? Se a conta bancária for a mesma da
        // Ordinária, entra como rubrica extra na MESMA nota/recibo; se for
        // diferente, é emitida uma nota à parte, só para essa prestação —
        // exatamente o mesmo fluxo (nota de cobrança + recibo) das quotas
        // ordinárias, como pedido.
        const avisoExtraDoMes = await obterExtraordinariaPendenteDoMes(f.id_fracao, anoRef, mesIndex0);
        const contasIguais = avisoExtraDoMes
          && escolherIbanContaPorTipo(contas, "Quota Ordinária") === escolherIbanContaPorTipo(contas, "Quota Extraordinária");

        const resultado = await emitirNotaCobrancaFracaoMes({
          predio,
          f,
          proprietario,
          rates,
          anoRef,
          mesIndex0,
          prefixoEdificio,
          fluxo: "emissao_quotas_mensal",
          contas,
          extraordinariaMesma: contasIguais ? avisoExtraDoMes : undefined
        });

        if (!resultado.ok) continue;

        // Marca já aqui (independentemente de combinada ou separada) para o
        // job de apanha retroativa (emitirNotasExtraordinariasEmAtraso) nunca
        // voltar a enviar esta mesma prestação quando o vencimento passar a
        // "hoje ou antes" — sem isto, toda prestação tratada normalmente
        // pelo fluxo mensal seria reenviada em duplicado assim que ficasse
        // em atraso.
        if (avisoExtraDoMes) {
          await marcarExecutadoHoje("nota_extraordinaria_enviada", avisoExtraDoMes.id_aviso, f.fracao_nome, predio.id_predio);
        }

        if (avisoExtraDoMes && !contasIguais) {
          try {
            await emitirNotaExtraordinariaSeparada({ predio, f, proprietario, avisoExtra: avisoExtraDoMes, prefixoEdificio, contas });
          } catch (errExtra) {
            console.error(`[cronService] Erro ao emitir nota extraordinária separada da fração ${f.fracao_nome}:`, errExtra);
          }
        }

        await marcarExecutadoHoje("cron_emissao_quotas", f.id_fracao, f.fracao_nome, predio.id_predio);
        if (proprietario?.email) {
          resultados.push({ predio: predio.nome, fracao: f.fracao_nome, email: proprietario.email });
        }
      } catch (errFracao) {
        console.error(`[cronService] Erro ao emitir quota da fração ${f.fracao_nome}:`, errFracao);
      }
    }
  }

  return { job: "emitirQuotasMensais", total: resultados.length, resultados };
}

/**
 * Dia 5: lembrete de pagamento — envia apenas às frações cuja quota do mês a
 * decorrer ainda esteja "Pendente" (avisos.estado). Sem anexo.
 */
export async function enviarLembretesQuotas() {
  const hoje = new Date();
  const [inicioMes, fimMes] = limitesMesAtualUTC(hoje);

  // Filtra por "vencimento" (sempre dia 8 do mês a que a quota respeita),
  // não por "data" (data de emissão do aviso) — a emissão mensal normal
  // (emitirQuotasMensais) corre no dia 25 do mês ANTERIOR, por isso um
  // filtro por "data" nunca apanhava as quotas normais no dia 5: a "data"
  // delas é sempre do mês passado. Isto fazia este job nunca encontrar
  // nada a enviar (só por coincidência um aviso retroativo/gap emitido a
  // meio do próprio mês corrente), sem nunca dar erro nenhum — silencioso.
  const { data: avisosPendentes, error } = await supabase
    .from("avisos")
    .select("*")
    .eq("tipo", "Quota Ordinária")
    .eq("estado", "Pendente")
    .gte("vencimento", inicioMes)
    .lte("vencimento", fimMes);

  if (error || !avisosPendentes) {
    if (error) console.error("[cronService] Erro ao obter avisos pendentes:", error.message);
    return { job: "enviarLembretesQuotas", total: 0, resultados: [] };
  }

  const resultados = [];
  for (const aviso of avisosPendentes) {
    try {
      if (await jaExecutadoHoje("cron_lembrete_quotas", aviso.id_fracao)) continue;

      const [{ data: fracao }, proprietario] = await Promise.all([
        supabase.from("fracoes").select("fracao_nome").eq("id_fracao", aviso.id_fracao).maybeSingle(),
        obterProprietarioDaFracao(aviso.id_fracao)
      ]);
      if (!proprietario?.email) continue;

      const fracaoNome = fracao?.fracao_nome || aviso.id_fracao;

      const modeloLembrete = await obterModeloEmail(aviso.id_predio, "lembrete_quota");
      const valoresLembrete = {
        nome: proprietario.nome,
        fracao: fracaoNome,
        valor: `${Number(aviso.valor).toFixed(2)} €`,
        data: formatarDataPT(aviso.vencimento),
        metodo: "Transferência Bancária"
      };

      const assuntoLembrete = modeloLembrete
        ? interpolarModeloEmail(modeloLembrete.subject, valoresLembrete)
        : `Lembrete: Quota de Condomínio por Regularizar — Fração ${fracaoNome}`;
      const corpoLembrete = modeloLembrete
        ? interpolarModeloEmail(modeloLembrete.body, valoresLembrete).replace(/\n/g, "<br>")
        : `Relembramos que a quota de condomínio referente à fração <strong>${fracaoNome}</strong>, no valor de <strong>${Number(aviso.valor).toFixed(2)} €</strong>, se encontra ainda por regularizar, com vencimento a <strong>${formatarDataPT(aviso.vencimento)}</strong>.<br><br>Se já efetuou o pagamento, pode ignorar esta mensagem — basta enviar o comprovativo para o email <strong>bentorodrgues2@gmail.com</strong> de forma a que seja validado pela administração e o respetivo recibo lhe seja enviado.`;

      const html = gerarHtmlResposta(proprietario.nome, corpoLembrete);

      const enviado = await enviarEmailSemAnexo({
        to: proprietario.email,
        subject: assuntoLembrete,
        html
      });

      if (enviado) {
        await marcarExecutadoHoje("cron_lembrete_quotas", aviso.id_fracao, fracaoNome, aviso.id_predio);
        resultados.push({ fracao: fracaoNome, email: proprietario.email });
      }
    } catch (errAviso) {
      console.error("[cronService] Erro ao enviar lembrete:", errAviso);
    }
  }

  return { job: "enviarLembretesQuotas", total: resultados.length, resultados };
}

/**
 * Soma a dívida real pendente de uma fração, discriminada por tipo de quota
 * (Ordinária vs Extraordinária) — pedido explícito do administrador para o
 * aviso de mora (dia 16) deixar de mostrar só o nº de meses em atraso e
 * passar a mostrar o valor total em dívida, separado por tipo (contas e
 * origem diferentes). Soma direta por avisos "Pendente"/"Paga Parcialmente"
 * — não repete a deduplicação por mês usada no Relatório de Dívidas da app
 * (FinanceiroAvancado.tsx), por ser um resumo informativo por email, não um
 * documento legal; mesmo nível de precisão já usado nesta função para o
 * "mesesEmAtraso".
 */
async function obterDividaPorTipoFracao(id_fracao) {
  const { data } = await supabase
    .from("avisos")
    .select("tipo, valor, valor_pago")
    .eq("id_fracao", id_fracao)
    .in("estado", ["Pendente", "Paga Parcialmente"]);

  let ordinaria = 0;
  let extraordinaria = 0;
  (data || []).forEach((a) => {
    const pendente = Number(a.valor || 0) - Number(a.valor_pago || 0);
    if (String(a.tipo || "").includes("Extraordinária")) extraordinaria += pendente;
    else ordinaria += pendente;
  });
  return { ordinaria, extraordinaria, total: ordinaria + extraordinaria };
}

/**
 * Dia 8: aviso de vencimento — lembra que o prazo de pagamento da quota do
 * mês a decorrer termina HOJE. Distinto do lembrete do dia 5 (cordial, "está
 * a aproximar-se") e do aviso de mora do dia 16 (já em atraso) — pedido
 * explícito do administrador: um terceiro ponto de contacto, exatamente no
 * dia do vencimento.
 */
export async function enviarAvisoVencimentoHoje() {
  const hoje = new Date();
  const [inicioMes, fimMes] = limitesMesAtualUTC(hoje);

  const { data: avisosPendentes, error } = await supabase
    .from("avisos")
    .select("*")
    .eq("tipo", "Quota Ordinária")
    .eq("estado", "Pendente")
    .gte("vencimento", inicioMes)
    .lte("vencimento", fimMes);

  if (error || !avisosPendentes) {
    if (error) console.error("[cronService] Erro ao obter avisos a vencer hoje:", error.message);
    return { job: "enviarAvisoVencimentoHoje", total: 0, resultados: [] };
  }

  const resultados = [];
  for (const aviso of avisosPendentes) {
    try {
      if (await jaExecutadoHoje("cron_vencimento_hoje", aviso.id_fracao)) continue;

      const [{ data: fracao }, proprietario] = await Promise.all([
        supabase.from("fracoes").select("fracao_nome").eq("id_fracao", aviso.id_fracao).maybeSingle(),
        obterProprietarioDaFracao(aviso.id_fracao)
      ]);
      if (!proprietario?.email) continue;

      const fracaoNome = fracao?.fracao_nome || aviso.id_fracao;

      const assunto = `Hoje é o Dia de Vencimento da Quota — Fração ${fracaoNome}`;
      const corpo = `Relembramos que <strong>hoje, ${formatarDataPT(aviso.vencimento)}</strong>, é o dia limite de pagamento da quota de condomínio referente à fração <strong>${fracaoNome}</strong>, no valor de <strong>${Number(aviso.valor).toFixed(2)} €</strong>.<br><br>Se já efetuou o pagamento, pode ignorar esta mensagem — basta enviar o comprovativo para o email <strong>bentorodrgues2@gmail.com</strong> de forma a que seja validado pela administração e o respetivo recibo lhe seja enviado.`;

      const html = gerarHtmlResposta(proprietario.nome, corpo);

      const enviado = await enviarEmailSemAnexo({
        to: proprietario.email,
        subject: assunto,
        html
      });

      if (enviado) {
        await marcarExecutadoHoje("cron_vencimento_hoje", aviso.id_fracao, fracaoNome, aviso.id_predio);
        resultados.push({ fracao: fracaoNome, email: proprietario.email });
      }
    } catch (errAviso) {
      console.error("[cronService] Erro ao enviar aviso de vencimento:", errAviso);
    }
  }

  return { job: "enviarAvisoVencimentoHoje", total: resultados.length, resultados };
}

/**
 * Dia 12: aviso de prazo ultrapassado — primeiro contacto já depois do
 * vencimento (dia 8), ainda com tom de lembrete (antes do aviso de mora mais
 * formal do dia 16). Pedido explícito do administrador.
 */
export async function enviarAvisoPrazoUltrapassado() {
  const hoje = new Date();
  const [inicioMes, fimMes] = limitesMesAtualUTC(hoje);

  const { data: avisosPendentes, error } = await supabase
    .from("avisos")
    .select("*")
    .eq("tipo", "Quota Ordinária")
    .eq("estado", "Pendente")
    .gte("vencimento", inicioMes)
    .lte("vencimento", fimMes);

  if (error || !avisosPendentes) {
    if (error) console.error("[cronService] Erro ao obter avisos com prazo ultrapassado:", error.message);
    return { job: "enviarAvisoPrazoUltrapassado", total: 0, resultados: [] };
  }

  const resultados = [];
  for (const aviso of avisosPendentes) {
    try {
      if (await jaExecutadoHoje("cron_prazo_ultrapassado", aviso.id_fracao)) continue;

      const [{ data: fracao }, proprietario] = await Promise.all([
        supabase.from("fracoes").select("fracao_nome").eq("id_fracao", aviso.id_fracao).maybeSingle(),
        obterProprietarioDaFracao(aviso.id_fracao)
      ]);
      if (!proprietario?.email) continue;

      const fracaoNome = fracao?.fracao_nome || aviso.id_fracao;

      const assunto = `Prazo de Pagamento Ultrapassado — Quota em Atraso — Fração ${fracaoNome}`;
      const corpo = `Informamos que o prazo de pagamento (<strong>${formatarDataPT(aviso.vencimento)}</strong>) da quota de condomínio referente à fração <strong>${fracaoNome}</strong>, no valor de <strong>${Number(aviso.valor).toFixed(2)} €</strong>, já foi ultrapassado.<br><br>Solicitamos a regularização o mais breve possível. Se já efetuou o pagamento, agradecemos o envio do comprovativo para o email <strong>bentorodrgues2@gmail.com</strong> de forma a que seja validado e o respetivo recibo lhe seja enviado.`;

      const html = gerarHtmlResposta(proprietario.nome, corpo);

      const enviado = await enviarEmailSemAnexo({
        to: proprietario.email,
        subject: assunto,
        html
      });

      if (enviado) {
        await marcarExecutadoHoje("cron_prazo_ultrapassado", aviso.id_fracao, fracaoNome, aviso.id_predio);
        resultados.push({ fracao: fracaoNome, email: proprietario.email });
      }
    } catch (errAviso) {
      console.error("[cronService] Erro ao enviar aviso de prazo ultrapassado:", errAviso);
    }
  }

  return { job: "enviarAvisoPrazoUltrapassado", total: resultados.length, resultados };
}

/**
 * Dia 16: aviso de mora — tom mais formal, para quem continua "Pendente"
 * depois do lembrete do dia 5. Não altera o estado do aviso (teria de
 * continuar "Pendente" para a dívida ser corretamente contabilizada em toda
 * a app — GestaoMovimentos, ContenciosoJuridico, DashboardKPIs, etc.).
 */
export async function avisarQuotasEmMora() {
  const hoje = new Date();
  const [inicioMes, fimMes] = limitesMesAtualUTC(hoje);

  // Mesmo motivo do fix em enviarLembretesQuotas: filtrar por "vencimento",
  // não por "data" de emissão (que é sempre do mês anterior para a emissão
  // mensal normal do dia 25).
  const { data: avisosPendentes, error } = await supabase
    .from("avisos")
    .select("*")
    .eq("tipo", "Quota Ordinária")
    .eq("estado", "Pendente")
    .gte("vencimento", inicioMes)
    .lte("vencimento", fimMes);

  if (error || !avisosPendentes) {
    if (error) console.error("[cronService] Erro ao obter avisos em mora:", error.message);
    return { job: "avisarQuotasEmMora", total: 0, resultados: [] };
  }

  const resultados = [];
  for (const aviso of avisosPendentes) {
    try {
      if (await jaExecutadoHoje("cron_aviso_mora", aviso.id_fracao)) continue;

      const [{ data: fracao }, proprietario] = await Promise.all([
        supabase.from("fracoes").select("fracao_nome").eq("id_fracao", aviso.id_fracao).maybeSingle(),
        obterProprietarioDaFracao(aviso.id_fracao)
      ]);
      if (!proprietario?.email) continue;

      const fracaoNome = fracao?.fracao_nome || aviso.id_fracao;

      const { count: mesesEmAtraso } = await supabase
        .from("avisos")
        .select("id_aviso", { count: "exact", head: true })
        .eq("id_fracao", aviso.id_fracao)
        .eq("tipo", "Quota Ordinária")
        .eq("estado", "Pendente");

      // Pedido explícito do administrador: este aviso de mora passa a
      // discriminar o total em dívida da fração por tipo de quota
      // (Ordinária vs Extraordinária), não só o nº de meses em atraso — e a
      // indicar o IBAN certo para cada transferência (mesma regra de
      // escolherIbanContaPorTipo usada nas notas de cobrança: Ordinária/FCR
      // na conta principal, Extraordinária na conta de poupança/obras).
      const dividaPorTipo = await obterDividaPorTipoFracao(aviso.id_fracao);
      const contasMora = await obterContasDoPredio(aviso.id_predio);
      const ibanOrdinaria = escolherIbanContaPorTipo(contasMora, "Quota Ordinária");
      const ibanExtraordinaria = escolherIbanContaPorTipo(contasMora, "Quota Extraordinária");
      const linhasDivida = [];
      if (dividaPorTipo.ordinaria > 0.004) {
        linhasDivida.push(`- Quota Ordinária: ${dividaPorTipo.ordinaria.toFixed(2)} €${ibanOrdinaria ? ` — IBAN: ${ibanOrdinaria}` : ""}`);
      }
      if (dividaPorTipo.extraordinaria > 0.004) {
        linhasDivida.push(`- Quota Extraordinária: ${dividaPorTipo.extraordinaria.toFixed(2)} €${ibanExtraordinaria ? ` — IBAN: ${ibanExtraordinaria}` : ""}`);
      }
      const resumoDividaHtml =
        `<br><br><strong>Resumo da Dívida Total da Fração:</strong><br>` +
        linhasDivida.join("<br>") +
        `<br>- Total: ${dividaPorTipo.total.toFixed(2)} €`;

      const modeloMora = await obterModeloEmail(aviso.id_predio, "aviso_divida");
      const valoresMora = {
        nome: proprietario.nome,
        fracao: fracaoNome,
        valor: `${Number(aviso.valor).toFixed(2)} €`,
        data: formatarDataPT(aviso.vencimento),
        x: `${mesesEmAtraso || 1} mês(es)`
      };

      const assuntoMora = modeloMora
        ? interpolarModeloEmail(modeloMora.subject, valoresMora)
        : `Aviso de Mora — Quota de Condomínio em Atraso — Fração ${fracaoNome}`;
      const corpoMora = (modeloMora
        ? interpolarModeloEmail(modeloMora.body, valoresMora).replace(/\n/g, "<br>")
        : `A quota de condomínio referente à fração <strong>${fracaoNome}</strong>, no valor de <strong>${Number(aviso.valor).toFixed(2)} €</strong>, encontra-se em mora — o prazo de vencimento (<strong>${formatarDataPT(aviso.vencimento)}</strong>) já foi ultrapassado.<br><br>Solicitamos a regularização o mais breve possível, de forma a evitar o agravamento da dívida nos termos regulamentares. Caso já tenha efetuado o pagamento, agradecemos o envio do comprovativo para o email <strong>bentorodrgues2@gmail.com</strong>.`
      ) + resumoDividaHtml;

      const html = gerarHtmlResposta(proprietario.nome, corpoMora);

      const enviado = await enviarEmailSemAnexo({
        to: proprietario.email,
        subject: assuntoMora,
        html
      });

      if (enviado) {
        await marcarExecutadoHoje("cron_aviso_mora", aviso.id_fracao, fracaoNome, aviso.id_predio);
        resultados.push({ fracao: fracaoNome, email: proprietario.email });
      }
    } catch (errAviso) {
      console.error("[cronService] Erro ao enviar aviso de mora:", errAviso);
    }
  }

  return { job: "avisarQuotasEmMora", total: resultados.length, resultados };
}

/**
 * Diário: felicitações de aniversário — compara mês/dia da data de
 * nascimento de hoje com a de cada pessoa real de cada fração.
 *
 * Bug real confirmado em produção (2026-10-19): esta função lia da tabela
 * "proprietarios", mas essa tabela está vazia/desatualizada para este
 * prédio — a Administração preenche sempre a Data de Nascimento em Gestão
 * de Frações, que grava em fracoes.proprietario/.inquilino/
 * .proprietarios_adicionais (JSONB), nunca na tabela "proprietarios".
 * Resultado: nenhum aniversário real desta fonte chegava a disparar.
 * Passa a ler sempre de "fracoes", e cobre as 3 pessoas possíveis por
 * fração (proprietário, inquilino, cada coproprietário) — antes só
 * considerava o proprietário.
 */
export async function enviarFelicitacoesAniversario() {
  const hoje = new Date();
  const mesHoje = hoje.getUTCMonth() + 1;
  const diaHoje = hoje.getUTCDate();

  const { data: fracoesTodas, error } = await supabase
    .from("fracoes")
    .select("id_fracao, id_predio, fracao_nome, proprietario, inquilino, proprietarios_adicionais");

  if (error || !fracoesTodas) {
    if (error) console.error("[cronService] Erro ao obter frações para aniversários:", error.message);
    return { job: "enviarFelicitacoesAniversario", total: 0, resultados: [] };
  }

  const aniversariantes = [];
  for (const f of fracoesTodas) {
    const coproprietarios = Array.isArray(f.proprietarios_adicionais) ? f.proprietarios_adicionais : [];
    const candidatos = [
      { pessoa: f.proprietario, papel: "Proprietário", ref: `${f.id_fracao}:proprietario` },
      { pessoa: f.inquilino, papel: "Inquilino", ref: `${f.id_fracao}:inquilino` },
      ...coproprietarios.map((p, i) => ({ pessoa: p, papel: "Coproprietário", ref: `${f.id_fracao}:coproprietario:${i}` }))
    ];
    for (const c of candidatos) {
      if (!c.pessoa?.data_nascimento || !c.pessoa?.email) continue;
      const partes = String(c.pessoa.data_nascimento).split("-");
      if (partes.length !== 3) continue;
      const [, mes, dia] = partes;
      if (Number(mes) === mesHoje && Number(dia) === diaHoje) {
        aniversariantes.push({ ...c, id_predio: f.id_predio, fracao_nome: f.fracao_nome });
      }
    }
  }

  const resultados = [];
  for (const aniv of aniversariantes) {
    try {
      if (await jaExecutadoHoje("cron_aniversario", aniv.ref)) continue;

      const { data: predio } = aniv.id_predio
        ? await supabase.from("predios").select("nome, patrimonio").eq("id_predio", aniv.id_predio).maybeSingle()
        : { data: null };

      // O postal é o próprio corpo do email (não faz sentido como PDF em
      // anexo) e leva a assinatura digital real do administrador quando
      // existir — ver src/components/GestaoFracoes.tsx.
      const html = gerarHtmlAniversario({
        nome: aniv.pessoa.nome,
        predioNome: predio?.nome || "Condomínio",
        adminNome: predio?.patrimonio?.nome_administrador || "José Carlos Guerra",
        adminSignatureBase64: predio?.patrimonio?.assinatura_admin_base64 || null
      });

      const enviado = await enviarEmailSemAnexo({
        to: aniv.pessoa.email,
        subject: `Feliz Aniversário, ${aniv.pessoa.nome}! 🎉`,
        html
      });

      if (enviado) {
        await marcarExecutadoHoje("cron_aniversario", aniv.ref, aniv.pessoa.nome, aniv.id_predio);
        resultados.push({ proprietario: aniv.pessoa.nome, email: aniv.pessoa.email, papel: aniv.papel, fracao: aniv.fracao_nome });
      }
    } catch (errAniv) {
      console.error("[cronService] Erro ao enviar felicitação de aniversário:", errAniv);
    }
  }

  return { job: "enviarFelicitacoesAniversario", total: resultados.length, resultados };
}

/**
 * Diário: arquiva automaticamente conversas de mensagens sem atividade há
 * mais de 7 dias (respondidas ou não) — gera um PDF com o histórico
 * completo, arquiva-o no Arquivo Digital (Mensagens, organizado por
 * ano/fração) e remove a conversa das tabelas ativas (conversas/
 * mensagens_conversa), para a caixa de entrada da Administração não ficar
 * a acumular indefinidamente.
 */
export async function arquivarConversasAntigas() {
  const limiteISO = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();

  const { data: conversas, error: errConv } = await supabase
    .from("conversas")
    .select("*")
    .lt("updated_at", limiteISO);

  if (errConv) {
    console.error("[cronService] Erro ao obter conversas para arquivar:", errConv.message);
    return { job: "arquivarConversasAntigas", total: 0, resultados: [] };
  }

  const resultados = [];
  for (const conversa of conversas || []) {
    try {
      const { data: mensagens } = await supabase
        .from("mensagens_conversa")
        .select("*")
        .eq("id_conversa", conversa.id_conversa)
        .order("created_at", { ascending: true });

      const { data: fracao } = await supabase
        .from("fracoes")
        .select("fracao_nome")
        .eq("id_fracao", conversa.id_fracao)
        .maybeSingle();
      const fracaoNome = fracao?.fracao_nome || conversa.id_fracao;
      const ano = new Date(conversa.created_at || Date.now()).getFullYear();

      const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
      doc.setLanguage("pt");
      doc.setFont("helvetica", "bold");
      doc.setFontSize(12);
      doc.text(`HISTÓRICO DE MENSAGENS — Fração ${fracaoNome}`, 105, 18, { align: "center" });
      doc.setFont("helvetica", "normal");
      doc.setFontSize(9);
      doc.text(`Condómino: ${conversa.proprietario_nome || "—"} | Assunto: ${conversa.assunto || "—"}`, 15, 27);
      doc.text(`Arquivado automaticamente em ${new Date().toLocaleDateString("pt-PT")} (sem atividade há mais de 7 dias)`, 15, 32);

      let y = 42;
      doc.setFontSize(8.5);
      for (const m of mensagens || []) {
        if (y > 275) { doc.addPage(); y = 20; }
        const autor = m.autor === "administracao" ? "Administração" : (conversa.proprietario_nome || "Condómino");
        const dataHora = m.created_at ? new Date(m.created_at).toLocaleString("pt-PT") : "";
        doc.setFont("helvetica", "bold");
        doc.text(`${autor} (${dataHora}):`, 15, y);
        y += 4.5;
        doc.setFont("helvetica", "normal");
        const linhas = doc.splitTextToSize(m.texto || "", 180);
        doc.text(linhas, 15, y);
        y += linhas.length * 4.2 + 3;
      }

      const pdfBuffer = Buffer.from(doc.output("arraybuffer"));
      const nomeFicheiro = `Mensagens_${fracaoNome}_${conversa.id_conversa}.pdf`;

      const caminho = await guardarNoArquivo({
        pdfBuffer,
        ano,
        tema: "Mensagens",
        tipo: "Histórico de Conversa",
        predio: conversa.id_predio,
        fracao: conversa.id_fracao,
        fluxo: "arquivamento_mensagens",
        nomeFicheiro
      });

      await registarDocumento({
        caminho,
        ano,
        tema: "Mensagens",
        tipo: "Histórico de Conversa",
        predio: conversa.id_predio,
        fracao: conversa.id_fracao,
        fluxo: "arquivamento_mensagens",
        origem: "cron_arquivar_mensagens",
        nomeFicheiro,
        categoria: "Mensagens Arquivadas",
        visibilidade: "Administração"
      });

      await supabase.from("mensagens_conversa").delete().eq("id_conversa", conversa.id_conversa);
      await supabase.from("conversas").delete().eq("id_conversa", conversa.id_conversa);

      resultados.push({ id_conversa: conversa.id_conversa, fracao: fracaoNome, mensagens: (mensagens || []).length });
    } catch (errConversa) {
      console.error(`[cronService] Erro ao arquivar conversa ${conversa.id_conversa}:`, errConversa);
    }
  }

  return { job: "arquivarConversasAntigas", total: resultados.length, resultados };
}

/**
 * Envio único (não recorrente) das notas de cobrança de outubro/2026 com o
 * valor da nova quotização, só para quem ainda não pagou esse mês — pedido
 * explícito do administrador para correr uma vez, às 8h30, depois de a
 * revisão de quotas ter sido aplicada. Título obrigatoriamente com
 * "correção nova Quota mensal", conforme pedido. Idempotente por fração
 * (jaExecutadoHoje) para não duplicar em caso de novo disparo no mesmo dia.
 */
export async function enviarNotasCorrecaoNovaQuota(id_predio, vencimentoISO) {
  const { data: predio } = await supabase.from("predios").select("*").eq("id_predio", id_predio).maybeSingle();
  if (!predio) return { job: "enviarNotasCorrecaoNovaQuota", total: 0, resultados: [], error: "Prédio não encontrado." };

  const { data: avisosPendentes, error } = await supabase
    .from("avisos")
    .select("*")
    .eq("id_predio", id_predio)
    .eq("tipo", "Quota Ordinária")
    .eq("estado", "Pendente")
    .eq("vencimento", vencimentoISO)
    .not("descricao", "ilike", "Diferença de Quota%");

  if (error || !avisosPendentes) {
    if (error) console.error("[cronService] Erro ao obter avisos de outubro:", error.message);
    return { job: "enviarNotasCorrecaoNovaQuota", total: 0, resultados: [] };
  }

  const contas = await obterContasDoPredio(id_predio);
  const prefixoEdificio = derivarPrefixoEdificio(predio.nome);
  const [anoRef, mesNum] = vencimentoISO.split("-").map((n) => parseInt(n, 10));
  const mesRefLabel = nomeMesUTC(anoRef, mesNum - 1);
  const hojeUTC = new Date();
  const dataEmissao = isoDate(hojeUTC.getUTCFullYear(), hojeUTC.getUTCMonth(), hojeUTC.getUTCDate());

  const resultados = [];
  for (const aviso of avisosPendentes) {
    try {
      if (await jaExecutadoHoje("cron_correcao_nova_quota", aviso.id_fracao)) continue;

      const { data: f } = await supabase.from("fracoes").select("*").eq("id_fracao", aviso.id_fracao).maybeSingle();
      if (!f) continue;
      const proprietario = await obterProprietarioDaFracao(aviso.id_fracao);
      if (!proprietario?.email) continue;

      const valorFCR = Number(aviso.valor_fundo_reserva || 0);
      const valorTotal = Number(aviso.valor || 0);
      const valorOrdinario = Math.round((valorTotal - valorFCR) * 100) / 100;

      // Numeração atómica — ver nota junto do mesmo padrão em emitirNotaCobrancaFracaoMes.
      const { data: totalNotas } = await supabase.rpc("obter_proximo_numero_nota", { p_tipo: "Quota Ordinária" });
      const sequencial = String(totalNotas || 1).padStart(5, "0");

      const nota = {
        id_recibo: `${prefixoEdificio} ${sequencial}`,
        tipoDocumento: "nota_cobranca",
        numero_sequencial: totalNotas || 1,
        ano: anoRef,
        id_predio: predio.id_predio,
        id_fracao: f.id_fracao,
        nome_condomino: proprietario.nome,
        nif_condomino: proprietario.nif || "",
        fracao_nome: f.fracao_nome,
        permilagem: f.permilagem,
        data_emissao: dataEmissao,
        data_pagamento: aviso.vencimento,
        metodo_pagamento: "Transferência Bancária",
        valor_total: valorTotal,
        rubricas: [
          { descricao: `Quota de Condomínio Ordinária - ${mesRefLabel} / ${anoRef}`, valor: valorOrdinario, tipo: "Quota Ordinária" },
          { descricao: `Fundo Comum de Reserva (FCR) - ${mesRefLabel} / ${anoRef}`, valor: valorFCR, tipo: "Fundo Comum de Reserva" }
        ],
        iban_predio: escolherIbanContaPorTipo(contas, "Quota Ordinária") || predio.iban || "",
        emitido_por: "Administração do Condomínio",
        adminSignatureBase64: predio.patrimonio?.assinatura_admin_base64 || "sem-assinatura-digital"
      };

      const doc = generateOfficialReceiptPDF(nota, predio, f);
      const pdfBuffer = Buffer.from(doc.output("arraybuffer"));
      const nomeFicheiro = nomeFicheiroRecibo(nota);

      const caminho = await guardarNoArquivo({
        pdfBuffer, ano: anoRef, tema: "Financeiro", tipo: "Nota de Cobrança",
        predio: predio.id_predio, fracao: f.id_fracao, fluxo: "correcao_nova_quota", nomeFicheiro
      });
      await registarDocumento({
        caminho, ano: anoRef, tema: "Financeiro", tipo: "Nota de Cobrança",
        predio: predio.id_predio, fracao: f.id_fracao, fluxo: "correcao_nova_quota",
        origem: "correcao_nova_quota_mensal", nomeFicheiro, categoria: "Pasta Paga. Quotas",
        // Faltava aqui (único dos emissores de Nota de Cobrança a esquecê-lo)
        // — sem isto, estes documentos ficavam presos em "Sem Fração
        // Identificada" no Arquivo Digital, tal como os 303 documentos
        // históricos corrigidos em 2026-11-17.
        subPasta: f.fracao_nome || undefined,
        visibilidade: "Público"
      });

      const { ok: emailEnviado } = await enviarEmailPDFComConfirmacaoLeitura({
        to: proprietario.email,
        nomeDestinatario: proprietario.nome,
        assunto: `Correção Nova Quota Mensal — ${mesRefLabel} / ${anoRef} — Fração ${f.fracao_nome}`,
        mensagem: `Na sequência da revisão de quotas aprovada, a quota de condomínio da fração <strong>${f.fracao_nome}</strong> foi atualizada a partir deste mês. Segue em anexo a nota de cobrança corrigida de <strong>${mesRefLabel} de ${anoRef}</strong>, no novo valor de <strong>${valorTotal.toFixed(2)} €</strong>, com vencimento a <strong>${formatarDataPT(aviso.vencimento)}</strong>.<br><br>Assim que o pagamento for confirmado pela administração, receberá o respetivo recibo oficial.`,
        pdfBuffer,
        nome: nomeFicheiro,
        idPredio: id_predio,
        idFracao: f.id_fracao,
        tipo: "nota_cobranca",
        idRastreio: `leit_email_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
      });

      if (emailEnviado) {
        await marcarExecutadoHoje("cron_correcao_nova_quota", aviso.id_fracao, f.fracao_nome, id_predio);
        resultados.push({ fracao: f.fracao_nome, email: proprietario.email, valor: valorTotal });
      }
    } catch (errAviso) {
      console.error("[cronService] Erro ao enviar correção de nova quota:", errAviso);
    }
  }

  return { job: "enviarNotasCorrecaoNovaQuota", total: resultados.length, resultados };
}

export default {
  emitirQuotasMensais,
  emitirNotasEmAtrasoFracao,
  emitirNotasAtrasoTodasFracoes,
  emitirNotasExtraordinariasEmAtraso,
  processarAgendamentosAvisos,
  reenviarNotaCobrancaCorrigida,
  enviarNotasCorrecaoNovaQuota,
  arquivarConversasAntigas,
  enviarLembretesQuotas,
  avisarQuotasEmMora,
  enviarFelicitacoesAniversario
};
