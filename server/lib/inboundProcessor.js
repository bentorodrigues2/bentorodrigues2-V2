import { createHash, randomUUID } from "crypto";
import { supabase } from "./supabaseServer.js";
import { gerarHtmlAutoresponder, gerarHtmlResposta } from "./htmlemail.js";
import { classifyEmailCategory, generateCategoryResponse } from "../geminiService.js";
import { extrairDadosDocumento, arquivarAnexoOriginal, extrairMovimentosExtrato } from "./multimodalService.js";
import { cruzarMovimentoComFornecedor } from "./fornecedorMatching.js";
import { escolherContaPorTipo, ajustarSaldoConta } from "./contaSaldo.js";
import { classificarPorRegrasSNC, PLANO_CONTAS_SNC_DEFAULT, REGRAS_SNC_DEFAULT } from "./classificacaoSNC.js";
import { calcularRatesPredio } from "./rateio.js";

/**
 * Classificação SNC aplicada também no lançamento automático de movimentos
 * a partir de email (faturas de fornecedor "Movimento Cego" e movimentos
 * de extrato bancário) — pedido explícito do administrador: "na
 * contabilidade tem de ser aplicado o POC oficial português no lançamento
 * dos movimentos", não só numa vista de leitura à parte. Cache em memória
 * por id_predio (5 min) para não repetir 2 pedidos ao Supabase por cada
 * email recebido.
 */
const _cachePlanoContasSNC = {};
async function obterCodigoSNC(idPredio, descricao, tipo) {
  if (!idPredio) return null;
  try {
    const agora = Date.now();
    let emCache = _cachePlanoContasSNC[idPredio];
    if (!emCache || emCache.expiraEm <= agora) {
      const [{ data: planoContas }, { data: regras }] = await Promise.all([
        supabase.from("plano_contas").select("codigo, tipo").eq("id_predio", idPredio),
        supabase.from("regras_categorizacao").select("palavra_chave, codigo_conta").eq("id_predio", idPredio)
      ]);
      emCache = {
        planoContas: planoContas && planoContas.length > 0 ? planoContas : PLANO_CONTAS_SNC_DEFAULT,
        regras: regras && regras.length > 0 ? regras : REGRAS_SNC_DEFAULT,
        expiraEm: agora + 5 * 60 * 1000
      };
      _cachePlanoContasSNC[idPredio] = emCache;
    }
    return classificarPorRegrasSNC(descricao, tipo, emCache.planoContas, emCache.regras);
  } catch (e) {
    console.warn("[inboundProcessor] Aviso ao classificar SNC:", e?.message || e);
    return null;
  }
}

/**
 * Remetentes cujo email é 100% técnico/automático e nunca traz conteúdo
 * probatório real (bounces, confirmações de entrega, avisos do próprio
 * servidor de correio) — estes SIM são descartados por completo, sem
 * qualquer processamento.
 */
// Notificações do próprio Vercel/Resend (deploy falhado, limite de quota
// diária atingido, etc.) chegam à mesma caixa e estavam a ser tratadas como
// contactos genuínos — geravam resposta automática ("Recebemos o seu
// contacto...") a um sistema, sem nenhuma utilidade e a gastar quota de
// email à toa. Nunca trazem faturas/comprovativos, descartam-se por completo.
//
// CRÍTICO: o próprio endereço de envio da app (EMAIL_FROM_ADDRESS,
// administracao@condomanagerai.com) tem de estar aqui sempre. Confirmado em
// produção: um email ("Resumo Executivo IA") chegou de volta a esta caixa
// vindo deste mesmo endereço, foi tratado como um contacto normal e gerou
// uma resposta automática "Recebemos o seu contacto..." — que, sendo
// enviada do mesmo endereço, voltou a chegar à mesma caixa, gerou outra
// resposta, e assim por diante, num ciclo que se auto-alimentava a cada
// poucos segundos (146 emails só hoje, assunto já com quase 2000
// caracteres de "Recebemos o seu contacto -" repetido) até esgotar a quota
// diária do Resend.
const DESCARTE_TOTAL = [
  "mailer-daemon",
  "postmaster",
  "notifications@vercel.com",
  "notifications.resend.com",
  (process.env.EMAIL_FROM_ADDRESS || "administracao@condomanagerai.com").toLowerCase(),
  "administracao@condomanagerai.com"
];

/**
 * Remetentes automáticos de envio unidirecional (não conseguem receber
 * resposta) — mas cuja mensagem pode perfeitamente ser uma fatura real
 * (EDP, Galp, Vodafone, NOWO, seguradoras, etc. enviam faturas eletrónicas
 * de um endereço "noreply@"). Um filtro anterior descartava a mensagem
 * inteira ao ver "noreply" no remetente, o que impedia a extração/lançamento
 * de faturas reais de chegar sequer a correr — confirmado em produção com o
 * email real "NOWO Fatura Electrónica" <noreply@nowo.pt>, descartado sem
 * processar nada. Para estes, processa-se tudo (classificação, extração de
 * anexos, lançamento de fatura/comprovativo, arquivo) — só se suprime o
 * envio de resposta automática (que de qualquer forma nunca seria lida).
 */
const SEM_RESPOSTA_AUTOMATICA = ["noreply", "no-reply", "do-not-reply", "donotreply", "automated"];

/** Newsletters/marketing genuínos — nunca trazem faturas, descartam-se por completo. */
const NEWSLETTER_MARKETING = ["newsletter", "marketing", "promo", "campaign"];

function contemAlgumTermo(email, termos) {
  const e = (email || "").toLowerCase();
  return termos.some((termo) => e.includes(termo));
}

function isDescartadoTotalmente(email) {
  return contemAlgumTermo(email, DESCARTE_TOTAL) || contemAlgumTermo(email, NEWSLETTER_MARKETING);
}

function isSemRespostaAutomatica(email) {
  return contemAlgumTermo(email, SEM_RESPOSTA_AUTOMATICA);
}

function extrairEmailLimpo(fromStr) {
  if (!fromStr) return "";
  const match = fromStr.match(/<([^>]+)>/);
  return match ? match[1].trim() : fromStr.trim();
}

/**
 * Obter contexto da fração/pessoa através do email do remetente.
 *
 * Lê sempre diretamente do JSONB de fracoes.proprietario /
 * proprietarios_adicionais / inquilino — a única cópia destes dados que a
 * app efetivamente mantém atualizada (GestaoFracoes.tsx via
 * saveFracaoToSupabase / saveProprietarioToSupabase). Antes também se
 * consultava uma tabela "proprietarios" paralela e a coluna
 * "fracoes.email", mas nenhuma das duas é escrita de forma fiável (a
 * escrita em "proprietarios" falha sempre por incompatibilidade de tipos
 * com colunas enum/boolean, em silêncio) — o que fazia com que a
 * identificação do remetente falhasse silenciosamente na maior parte dos
 * casos reais.
 */
async function obterContexto(email) {
  try {
    const cleanEmail = extrairEmailLimpo(email).trim().toLowerCase();
    if (!cleanEmail) return null;

    const { data: todasFracoes, error } = await supabase
      .from("fracoes")
      .select("*, predios(*)");

    if (error || !Array.isArray(todasFracoes)) return null;

    for (const fracao of todasFracoes) {
      const candidatos = [
        fracao.proprietario,
        ...(Array.isArray(fracao.proprietarios_adicionais) ? fracao.proprietarios_adicionais : []),
        fracao.inquilino
      ];

      const encontrado = candidatos.find(
        (pessoa) => pessoa?.email && String(pessoa.email).trim().toLowerCase() === cleanEmail
      );

      if (encontrado) {
        return {
          ...fracao,
          fracao: fracao.fracao_nome || fracao.id_fracao || "Fração",
          id_predio: fracao.id_predio || fracao.predios?.id_predio || null,
          nome: encontrado.nome || null,
          id_proprietario: encontrado.nif || null
        };
      }
    }

    return null;
  } catch (e) {
    console.warn("[inboundProcessor] Aviso ao buscar contexto no Supabase:", e?.message || e);
    return null;
  }
}

function limparIban(iban) {
  return String(iban || "").replace(/\s+/g, "").toUpperCase();
}

function normalizarTexto(texto) {
  return String(texto || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

/**
 * Segunda tentativa de identificação, usada quando o email do remetente não
 * corresponde a nenhum condómino/inquilino registado (ex: um comprovativo
 * chega de uma conta de email pessoal diferente da registada, mas a
 * transferência em si foi feita a partir de uma conta bancária conhecida).
 * Cruza o IBAN do ordenante (extraído do comprovativo por IA multimodal)
 * contra o IBAN principal e as contas bancárias adicionais de cada
 * proprietário/coproprietário de todas as frações.
 */
async function obterContextoPorIban(ibanOrdenante) {
  try {
    const ibanLimpo = limparIban(ibanOrdenante);
    if (!ibanLimpo) return null;

    const { data: todasFracoes, error } = await supabase
      .from("fracoes")
      .select("*, predios(*)");

    if (error || !Array.isArray(todasFracoes)) return null;

    for (const fracao of todasFracoes) {
      const pessoas = [
        fracao.proprietario,
        ...(Array.isArray(fracao.proprietarios_adicionais) ? fracao.proprietarios_adicionais : [])
      ];

      for (const pessoa of pessoas) {
        if (!pessoa) continue;
        const ibansDaPessoa = [
          pessoa.iban,
          ...((pessoa.contas_bancarias_adicionais || []).map((c) => c.iban))
        ].map(limparIban).filter(Boolean);

        if (ibansDaPessoa.includes(ibanLimpo)) {
          return {
            ...fracao,
            fracao: fracao.fracao_nome || fracao.id_fracao || "Fração",
            id_predio: fracao.id_predio || fracao.predios?.id_predio || null,
            nome: pessoa.nome || null,
            id_proprietario: pessoa.nif || null,
            identificado_por: "iban"
          };
        }
      }
    }

    return null;
  } catch (e) {
    console.warn("[inboundProcessor] Aviso ao buscar contexto por IBAN:", e?.message || e);
    return null;
  }
}

/**
 * Terceira tentativa de identificação: procura a referência individual
 * BR23E de cada fração (gerada em GestaoFracoes.tsx para conciliação
 * bancária) dentro do texto que o ordenante escreveu no campo
 * "Descritivo"/"Referência" da transferência. Usada quando o IBAN do
 * ordenante não vem no documento ou não corresponde a nenhum proprietário
 * conhecido (ex: MB Way, ou transferência feita a partir de conta de
 * terceiros a pedido do condómino).
 */
async function obterContextoPorReferencia(descritivoTransferencia) {
  try {
    const textoNormalizado = normalizarTexto(descritivoTransferencia);
    if (!textoNormalizado) return null;

    const { data: todasFracoes, error } = await supabase
      .from("fracoes")
      .select("*, predios(*)");

    if (error || !Array.isArray(todasFracoes)) return null;

    for (const fracao of todasFracoes) {
      const refNormalizada = normalizarTexto(fracao.referencia_br23e);
      if (refNormalizada && textoNormalizado.includes(refNormalizada)) {
        return {
          ...fracao,
          fracao: fracao.fracao_nome || fracao.id_fracao || "Fração",
          id_predio: fracao.id_predio || fracao.predios?.id_predio || null,
          nome: fracao.proprietario?.nome || null,
          id_proprietario: fracao.proprietario?.nif || null,
          identificado_por: "referencia_br23e"
        };
      }
    }

    return null;
  } catch (e) {
    console.warn("[inboundProcessor] Aviso ao buscar contexto por referência BR23E:", e?.message || e);
    return null;
  }
}

/**
 * Quarta e última tentativa de identificação: cruza o nome do
 * ordenante/titular extraído do comprovativo contra o nome dos
 * proprietários/coproprietários de todas as frações. Só usada quando o
 * IBAN e a referência BR23E não permitiram identificar a fração — o nome
 * é o critério menos fiável (homónimos, nomes incompletos), por isso exige
 * correspondência exata (normalizada) e um mínimo de caracteres.
 */
async function obterContextoPorNome(nomeOrdenante) {
  try {
    const nomeNormalizado = normalizarTexto(nomeOrdenante);
    if (!nomeNormalizado || nomeNormalizado.length < 6) return null;

    const { data: todasFracoes, error } = await supabase
      .from("fracoes")
      .select("*, predios(*)");

    if (error || !Array.isArray(todasFracoes)) return null;

    for (const fracao of todasFracoes) {
      const pessoas = [
        fracao.proprietario,
        ...(Array.isArray(fracao.proprietarios_adicionais) ? fracao.proprietarios_adicionais : [])
      ];

      for (const pessoa of pessoas) {
        if (!pessoa?.nome) continue;
        if (normalizarTexto(pessoa.nome) === nomeNormalizado) {
          return {
            ...fracao,
            fracao: fracao.fracao_nome || fracao.id_fracao || "Fração",
            id_predio: fracao.id_predio || fracao.predios?.id_predio || null,
            nome: pessoa.nome || null,
            id_proprietario: pessoa.nif || null,
            identificado_por: "nome_titular"
          };
        }
      }
    }

    return null;
  } catch (e) {
    console.warn("[inboundProcessor] Aviso ao buscar contexto por nome do titular:", e?.message || e);
    return null;
  }
}

/**
 * Buscar documentos gerais do condomínio para anexar
 */
async function obterAnexosDoPredio(id_predio) {
  try {
    if (!id_predio) return [];
    const { data, error } = await supabase
      .from("documentos")
      .select("nome, url_foto")
      .eq("id_predio", id_predio);

    if (error || !data) return [];

    return data
      .filter((doc) => doc.url_foto)
      .map((doc) => ({
        filename: doc.nome || "documento.pdf",
        path: doc.url_foto
      }));
  } catch (e) {
    console.warn("[inboundProcessor] Aviso ao obter anexos do condomínio:", e?.message || e);
    return [];
  }
}

/**
 * Buscar o recibo de quitação mais recente da fração do remetente, para
 * anexar de facto na resposta da categoria "quotas" — antes o template
 * dizia sempre "Enviamos em anexo o recibo" sem nunca ir buscar nenhum
 * ficheiro real (ver server/lib/receiptGenerator.js / api_handlers_backup
 * /confirmar-pagamento.js, que é quem gera e arquiva o recibo oficial).
 */
async function obterReciboMaisRecente(contexto) {
  try {
    if (!contexto?.id_fracao) return null;

    const { data, error } = await supabase
      .from("documentos")
      .select("nome, caminho")
      .eq("fracao", contexto.id_fracao)
      .eq("tema", "Financeiro")
      .eq("tipo", "Recibo")
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error || !data?.caminho) return null;

    const { data: signed, error: errSigned } = await supabase.storage
      .from("documentos")
      .createSignedUrl(data.caminho, 3600);

    if (errSigned || !signed?.signedUrl) return null;

    return { filename: data.nome || "Recibo.pdf", path: signed.signedUrl };
  } catch (e) {
    console.warn("[inboundProcessor] Aviso ao obter recibo mais recente:", e?.message || e);
    return null;
  }
}

// Prioridade 1: o valor da "Quota Ordinária" emitida mais recentemente para
// esta fração (avisos, atualizado todo mês pela emissão automática em
// cronService.js) — é a fonte mais fiável, porque reflete sempre a quota
// REALMENTE cobrada, mesmo quando houve um aumento de quotas. Prioridade 2
// (só sem nenhum aviso ainda, ex: fração nova): recalcula por permilagem ×
// rate a partir de patrimonio.orcamento_anual — mesma fórmula já usada em
// cronService.js, fonte única em server/lib/rateio.js. Confirmado num caso
// real: orcamento_anual ficou desatualizado (6.934,26€/ano) depois de um
// aumento de quotas só refletido nos avisos (40,34€/mês), nunca naquele
// campo — um pagamento de 3 meses (121,02€ = 3×40,34€) não batia certo com
// a quota de 35,35€/mês que esta função calculava a partir do valor antigo,
// e a deteção "paga N meses adiantados" abaixo falhava em silêncio,
// deixando o pagamento por dividir pelos avisos em dívida.
export async function calcularQuotaMensalFracao(idPredio, idFracao) {
  try {
    const { data: ultimoAviso } = await supabase
      .from("avisos")
      .select("valor")
      .eq("id_fracao", idFracao)
      .eq("tipo", "Quota Ordinária")
      .order("vencimento", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (ultimoAviso?.valor && Number(ultimoAviso.valor) > 0) {
      return Math.round(Number(ultimoAviso.valor) * 100) / 100;
    }

    const [{ data: predioRow }, { data: fracoesPredio }] = await Promise.all([
      supabase.from("predios").select("patrimonio").eq("id_predio", idPredio).maybeSingle(),
      supabase.from("fracoes").select("id_fracao, permilagem, tipologia, tipo_access").eq("id_predio", idPredio)
    ]);
    if (!fracoesPredio?.length) return null;
    const fracaoAlvo = fracoesPredio.find((f) => f.id_fracao === idFracao);
    if (!fracaoAlvo) return null;
    const rates = calcularRatesPredio({ patrimonio: predioRow?.patrimonio }, fracoesPredio);
    if (!rates.orcamentoAnual) return null;
    const quota = fracaoAlvo.permilagem * (rates.isLojaExterior(fracaoAlvo) ? rates.rateLoja : rates.rateNormal);
    return Math.round(quota * 100) / 100;
  } catch {
    return null;
  }
}

/**
 * Lançar comprovativo pendente diretamente em pagamentos e movimentos
 * Mantém conformidade com o frontend (GestaoMovimentos.tsx / GestaoPagamentos.tsx)
 */
async function registarComprovativoPendente({ categoria, dadosExtraidos, contexto, comprovativoUrl, remetenteEmail, fileHash, fornecedorCruzado }) {
  try {
    const tipoDocumento = (dadosExtraidos?.tipo_documento || "").toLowerCase();
    // Sem dadosExtraidos (falha total da IA a ler o anexo) e sem a categoria
    // do email ser "quotas", isto nunca se qualificava como comprovativo —
    // uma fatura de fornecedor (Nowo, EDP, etc.) cuja leitura falhasse
    // desaparecia por completo, sem nenhum registo em lado nenhum. Se havia
    // mesmo um anexo real (fileHash presente), regista sempre na mesma,
    // para nunca perder silenciosamente um documento que chegou.
    // "extrato" fica de fora propositadamente — tem o seu próprio fluxo
    // dedicado (processarExtratoBancarioRecebido, chamado mais acima no
    // loop de anexos, que já trata do arquivo + reconciliação), e nunca
    // deve gerar aqui um "Movimento Cego / Por Justificar" fantasma com o
    // valor_total do classificador genérico (que não é nenhum movimento
    // real, é só um resumo do documento inteiro).
    const isComprovativo =
      tipoDocumento !== "extrato" && (
        categoria === "quotas" ||
        ["comprovativo", "fatura", "recibo"].includes(tipoDocumento) ||
        (dadosExtraidos?.valor_total > 0) ||
        (!dadosExtraidos && !!fileHash)
      );

    if (!isComprovativo) {
      // A IA leu o anexo com sucesso (dadosExtraidos não é null) mas nada
      // classificou como comprovativo/fatura/recibo/extrato nem encontrou
      // um valor > 0 — ficava completamente silencioso, sem nenhum registo
      // em lado nenhum, indistinguível de "não havia anexo nenhum". Regista
      // pelo menos um rasto de diagnóstico (sem criar movimento nenhum),
      // para nunca mais ter de adivinhar às cegas porque é que um anexo
      // real não gerou nada.
      if (dadosExtraidos) {
        try {
          await supabase.from("ai_auditoria").insert({
            origem: "email_inbound_nao_qualificado",
            tipo_documento: tipoDocumento || null,
            entidade: dadosExtraidos?.entidade || null,
            valor: dadosExtraidos?.valor_total || null,
            file_hash: fileHash || null,
            raw_json: dadosExtraidos
          });
        } catch (errAud) {
          console.warn("[inboundProcessor] Aviso ao gravar rasto de anexo não qualificado:", errAud?.message || errAud);
        }
      }
      return null;
    }

    const isFatura = tipoDocumento === "fatura";
    const valorExtraido = dadosExtraidos?.valor_total || null;
    const dataExtraida = dadosExtraidos?.data_documento || new Date().toISOString().split("T")[0];
    const entidadeExtraida = dadosExtraidos?.entidade || null;
    const fracaoNome = contexto?.fracao || contexto?.fracao_nome || "Fração Não Identificada";

    // Faturas de fornecedor são despesa; comprovativos/recibos de condómino são receita
    const tipoMovimento = isFatura ? "Despesa" : "Receita";
    // Para comprovativos de condómino (não fatura), a "categoria_contabilistica"
    // que a IA devolve é texto livre pouco fiável (ex: "condominio") — usa-se
    // sempre "Quotas" diretamente. Só para faturas de fornecedor é que essa
    // categoria da IA é útil o suficiente para mostrar (ex: "Eletricidade").
    const categoriaMovimento = isFatura ? (dadosExtraidos?.categoria_contabilistica || "Fornecedores") : "Quotas";

    // Deteção de pagamento de vários meses adiantados (ex: fração paga
    // 10€/mês mas envia de uma vez um comprovativo de 120€, referente ao
    // ano inteiro). Compara o valor recebido com a quota mensal real da
    // fração — só um indício gravado na descrição do pagamento, nunca
    // divide sozinho: a divisão em N recibos fica sempre sujeita a
    // confirmação do administrador (ver dividir-pagamento-meses.js).
    let mesesDetectados = null;
    let quotaMensalDetectada = null;
    if (!isFatura && valorExtraido && contexto?.id_fracao && contexto?.id_predio) {
      quotaMensalDetectada = await calcularQuotaMensalFracao(contexto.id_predio, contexto.id_fracao);
      if (quotaMensalDetectada && quotaMensalDetectada > 0) {
        const razao = valorExtraido / quotaMensalDetectada;
        const razaoArredondada = Math.round(razao);
        if (razaoArredondada >= 2 && razaoArredondada <= 24 && Math.abs(razao - razaoArredondada) < 0.05) {
          mesesDetectados = razaoArredondada;
        }
      }
    }

    // 1. Inserir em pagamentos (estado: 'pendente') — só faz sentido para receitas de condómino
    // "referencia" é NOT NULL sem default na tabela real, e "origem" tem um
    // CHECK constraint que só aceita um conjunto fechado de valores (não
    // inclui "email_inbound") — por isso gera-se uma referência própria e
    // omite-se "origem" (fica NULL, o que o constraint aceita).
    let pagamento = null;
    if (!isFatura) {
      const dadosPagamento = {
        estado: "pendente",
        fracao: fracaoNome,
        id_fracao: contexto?.id_fracao || contexto?.id || null,
        id_proprietario: contexto?.id_proprietario || contexto?.id || null,
        valor: valorExtraido,
        data_pagamento: dataExtraida,
        entidade: entidadeExtraida,
        comprovativo_url: comprovativoUrl || null,
        tipo: "quota_mensal",
        descricao: mesesDetectados ? `MESES_DETECTADOS:${mesesDetectados}|QUOTA:${quotaMensalDetectada.toFixed(2)}` : null,
        criado_em: new Date().toISOString()
      };
      // Sem este registo, o movimento fica sem a marca "[pagamento:<id>]"
      // na descrição e o botão "Confirmar e Enviar Recibo" no frontend não
      // tem nada a que se ligar (o frontend hoje já tem um contorno para
      // esse caso, mas é melhor nunca acontecer). Uma segunda tentativa,
      // com uma referência nova, cobre qualquer falha pontual/transitória —
      // mas a causa real mais comum não é transitória: pagamentos.id_proprietario
      // tem uma foreign key para "proprietarios", e essa tabela paralela nem
      // sempre tem uma linha para o NIF (a mesma razão pela qual obterContexto,
      // acima, já preferia o JSON fracoes.proprietario a esta tabela). Sem
      // detetar isto, as duas tentativas falhavam sempre da mesma forma. Na
      // 2ª tentativa larga-se o id_proprietario — id_fracao já é o vínculo
      // fiável e é o que confirmar-pagamento.js usa para encontrar o email.
      for (let tentativa = 0; tentativa < 2 && !pagamento; tentativa++) {
        const referenciaGerada = `EMAIL-${Date.now().toString(36).toUpperCase()}-${tentativa}`;
        const payload = { ...dadosPagamento, referencia: referenciaGerada };
        if (tentativa > 0) payload.id_proprietario = null;
        const { data, error: errPag } = await supabase
          .from("pagamentos")
          .insert(payload)
          .select()
          .maybeSingle();
        if (data) {
          pagamento = data;
        } else if (errPag) {
          console.warn(`[inboundProcessor] Aviso ao inserir pagamento pendente (tentativa ${tentativa + 1}):`, errPag.message);
        }
      }
    }

    // 2. Inserir em movimentos (estado: 'Movimento Cego / Por Justificar', is_movimento_cego: true, estado_conciliacao: 'PENDENTE')
    // "id_movimento" é a PK (text) e não tem default — tem de ser gerado aqui.
    const idMovimentoGerado = `MOV-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    // Quando a extração multimodal falha por completo (dadosExtraidos é
    // null — erro da IA, anexo ilegível, etc.), o lançamento cego criava-se
    // na mesma com valor 0€ sem nenhuma indicação de que a leitura falhou,
    // indistinguível de um comprovativo genuinamente sem valor legível. Isto
    // marca claramente o lançamento como "falha na leitura", para o
    // administrador saber que tem de abrir o anexo e corrigir manualmente,
    // em vez de assumir por engano que o valor real é mesmo 0€.
    const falhaLeituraTotal = !dadosExtraidos;
    const descricaoBase = `${entidadeExtraida || (isFatura ? "Fatura de fornecedor" : "Comprovativo")} via Email (${fracaoNome} - ${extrairEmailLimpo(remetenteEmail)})${pagamento?.id ? ` [pagamento:${pagamento.id}]` : ""}`;

    // Uma fatura de fornecedor recebida por email marcava-se logo
    // "Justificado" (a própria fatura já era a sua prova documental) —
    // pedido explícito do administrador: quer sempre ver e confirmar estes
    // lançamentos em "Lançamentos por Confirmar" antes de contarem como
    // confirmados, mesmo quando a IA leu tudo bem. Nasce sempre "Movimento
    // Cego / Por Justificar" para faturas por email; só os comprovativos de
    // condómino continuam a seguir o seu próprio fluxo (Pagamentos por
    // Confirmar).
    const jaJustificadaPelaPropriaFatura = false;

    // A conta bancária a debitar/creditar tem de ficar já ligada ao
    // movimento no momento em que ele nasce (mesmo que ainda "por
    // justificar") — sem isto era impossível, mais tarde, saber a que conta
    // pertence uma entrada/saída chegada por email, e "contas.saldo" (o
    // valor de verdade mostrado nos KPIs) nunca era atualizado por nenhum
    // pagamento/fatura recebidos automaticamente.
    let contaAlvo = null;
    if (contexto?.id_predio) {
      const { data: contasPredio } = await supabase
        .from("contas")
        .select("id_conta, is_principal")
        .eq("id_predio", contexto.id_predio);
      contaAlvo = escolherContaPorTipo(contasPredio, isFatura ? categoriaMovimento : "Quota Ordinária");
    }

    const descricaoFinalMov = falhaLeituraTotal
      ? `⚠️ FALHA NA LEITURA AUTOMÁTICA — ${descricaoBase} (abrir o anexo e corrigir o valor manualmente)`
      : descricaoBase;
    const codigoContaSnc = await obterCodigoSNC(contexto?.id_predio, descricaoFinalMov, tipoMovimento);

    const { data: movimento, error: errMov } = await supabase
      .from("movimentos")
      .insert({
        id_movimento: idMovimentoGerado,
        id_predio: contexto?.id_predio || null,
        id_conta: contaAlvo?.id_conta || null,
        fracao_id: contexto?.id_fracao || null,
        // Sem isto, uma fatura de fornecedor recebida por email (ex: NOWO)
        // nascia sem nenhum fornecedor ligado — quando o pagamento real
        // (débito direto) chegava depois pelo extrato bancário, a deteção
        // de duplicados (jaLancadoAntes, GestaoMovimentos.tsx) nunca
        // reconhecia que era a MESMA despesa, porque comparava por
        // id_fornecedor e este campo estava sempre vazio. Criava sempre um
        // segundo movimento paralelo, com a fatura original a ficar presa
        // em "Aguarda Pagamento" para sempre. Bug real confirmado em
        // produção (NOWO: 2 movimentos de 7,99€ nunca se cruzaram).
        id_fornecedor: fornecedorCruzado?.fornecedor?.id_fornecedor || null,
        descricao: descricaoFinalMov,
        valor: valorExtraido || 0,
        tipo: tipoMovimento,
        categoria: categoriaMovimento,
        data: dataExtraida,
        estado: jaJustificadaPelaPropriaFatura ? "Justificado" : "Movimento Cego / Por Justificar",
        is_movimento_cego: !jaJustificadaPelaPropriaFatura,
        estado_conciliacao: jaJustificadaPelaPropriaFatura ? "CONCILIADO" : "PENDENTE",
        comprovativo_url: comprovativoUrl || null,
        origem: "email_inbound",
        codigo_conta_snc: codigoContaSnc
      })
      .select()
      .maybeSingle();

    if (errMov) {
      console.warn("[inboundProcessor] Aviso ao inserir movimento pendente:", errMov.message);
    }

    // Nota: NÃO se debita o saldo da conta aqui, mesmo quando a fatura fica
    // "Justificada" automaticamente — uma fatura recebida por email é só o
    // documento (a dívida real fica registada em dividas_fornecedores por
    // registarFaturaFornecedor, chamada por quem invoca esta função). O
    // dinheiro só sai mesmo quando a dívida é paga de facto (tranche manual
    // em Fornecedores, ou reconhecida num extrato bancário real importado) —
    // debitar já aqui duplicaria a saída quando esse pagamento real chegasse.

    // 3. Log de auditoria (liga movimento + pagamento pelo mesmo evento, guarda o hash para deteção de duplicados)
    try {
      await supabase.from("ai_auditoria").insert({
        origem: "email_inbound",
        tipo_documento: tipoDocumento || null,
        entidade: entidadeExtraida,
        referencia: dadosExtraidos?.referencia || null,
        valor: valorExtraido,
        file_hash: fileHash || null,
        id_movimento: movimento?.id_movimento || null,
        id_pagamento: pagamento?.id || null,
        raw_json: dadosExtraidos || null,
        id_predio: contexto?.id_predio || null
      });
    } catch (errAud) {
      console.warn("[inboundProcessor] Aviso ao gravar ai_auditoria:", errAud?.message || errAud);
    }

    return { pagamento, movimento };
  } catch (err) {
    console.error("[inboundProcessor] Erro ao registar comprovativo pendente:", err);
    return null;
  }
}

/**
 * Antes de criar uma nova dívida/lançamento cego a partir de uma fatura
 * chegada por email, verifica se o extrato bancário já reconciliou este
 * pagamento primeiro (ordem inversa à mais comum: banco confirma a saída,
 * só depois chega a fatura a justificá-la — caso da Iberdrola nesta sessão).
 * Nesse caso já existe um movimento real (origem "extrato_bancario_email_
 * inbound" ou já "Justificado"), sem fatura anexada ainda — sem esta
 * verificação, cada fatura a chegar depois do banco gerava sempre uma
 * dívida "Pendente" + um "Movimento Cego" duplicados do que já estava pago.
 * Cruza por valor (tolerância a arredondamentos) + janela de data à volta
 * do documento, e por nome do fornecedor na descrição quando conhecido
 * (a mesma descrição montada em lancarMovimentosEmFaltaDoExtrato).
 */
async function encontrarMovimentoJaConfirmadoParaFatura({ idPredio, valor, dataDocumento, nomeFornecedor }) {
  if (!idPredio || !valor || valor <= 0) return null;
  try {
    const dataRef = dataDocumento ? new Date(dataDocumento) : new Date();
    if (Number.isNaN(dataRef.getTime())) return null;
    const desde = new Date(dataRef); desde.setDate(desde.getDate() - 45);
    const ate = new Date(dataRef); ate.setDate(ate.getDate() + 45);
    const { data: candidatos, error } = await supabase
      .from("movimentos")
      .select("id_movimento, valor, data, comprovativo_url, is_movimento_cego, estado, descricao")
      .eq("id_predio", idPredio)
      .eq("tipo", "Despesa")
      .is("comprovativo_url", null)
      .gte("data", desde.toISOString().split("T")[0])
      .lte("data", ate.toISOString().split("T")[0]);
    if (error || !candidatos) return null;

    const margem = Math.max(0.5, Number(valor) * 0.02);
    const nomeNormalizado = nomeFornecedor ? nomeFornecedor.trim().toLowerCase() : null;
    return candidatos.find((m) => {
      const aindaPorJustificar = m.is_movimento_cego && m.estado === "Movimento Cego / Por Justificar";
      if (aindaPorJustificar) return false;
      if (Math.abs(Number(m.valor) - Number(valor)) > margem) return false;
      if (nomeNormalizado && !(m.descricao || "").toLowerCase().includes(nomeNormalizado)) return false;
      return true;
    }) || null;
  } catch (err) {
    console.warn("[inboundProcessor] Aviso ao procurar movimento já confirmado para a fatura:", err?.message || err);
    return null;
  }
}

/**
 * Fatura de fornecedor reconhecida por email: regista-a como uma dívida a
 * pagar (dividas_fornecedores, estado "Pendente"), NUNCA mexendo no saldo
 * de nenhuma conta bancária diretamente — o dinheiro só sai mesmo quando
 * for realmente pago (manualmente em Fornecedores, ou por reconciliação
 * quando o extrato bancário confirmar a saída), tal como já acontece em
 * todo o resto da aplicação para dívidas a fornecedores. Cruza a fatura
 * com o fornecedor certo por IBAN → referência de contrato/ADC → nome
 * (a mesma lógica já usada na conciliação manual, agora também aqui).
 */
async function registarFaturaFornecedor({ dadosExtraidos, comprovativoUrl, idPredio, fornecedorJaCruzado }) {
  try {
    if (!idPredio || !dadosExtraidos) return null;

    let cruzamento = fornecedorJaCruzado || null;
    if (!cruzamento) {
      const { data: fornecedores, error: errForn } = await supabase
        .from("fornecedores")
        .select("id_fornecedor, nome, iban, referencias_contrato")
        .eq("id_predio", idPredio);

      if (errForn || !fornecedores) {
        console.warn("[inboundProcessor] Aviso ao buscar fornecedores para cruzamento:", errForn?.message || errForn);
        return null;
      }

      cruzamento = cruzarMovimentoComFornecedor(fornecedores, {
        iban_credor: dadosExtraidos.iban_credor,
        numero_adc: dadosExtraidos.numero_adc,
        referencia_credor: dadosExtraidos.referencia_credor,
        entidade_credora: dadosExtraidos.entidade_credora,
        entidade: dadosExtraidos.entidade
      });
    }

    if (!cruzamento) {
      console.log("[inboundProcessor] Fatura recebida mas sem fornecedor correspondente registado — fica só como movimento cego para associação manual.");
      return null;
    }

    const valor = dadosExtraidos.valor_total || 0;
    if (valor <= 0) return null;

    const movimentoJaConfirmado = await encontrarMovimentoJaConfirmadoParaFatura({
      idPredio,
      valor,
      dataDocumento: dadosExtraidos.data_documento,
      nomeFornecedor: cruzamento.fornecedor.nome
    });
    if (movimentoJaConfirmado) {
      await supabase.from("movimentos").update({ comprovativo_url: comprovativoUrl || null }).eq("id_movimento", movimentoJaConfirmado.id_movimento);
      console.log(`[inboundProcessor] Fatura de ${cruzamento.fornecedor.nome} (${valor.toFixed(2)}€) já tinha um movimento confirmado pelo extrato bancário para o mesmo valor/data — a fatura foi anexada a esse movimento em vez de criar uma dívida/lançamento duplicado.`);
      return { jaReconciliado: true, id_movimento: movimentoJaConfirmado.id_movimento, fornecedor: cruzamento.fornecedor, metodo: cruzamento.metodo };
    }

    const idDivida = `div-email-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const { error: errDivida } = await supabase.from("dividas_fornecedores").insert({
      id_divida: idDivida,
      id_predio: idPredio,
      id_fornecedor: cruzamento.fornecedor.id_fornecedor,
      fornecedor_nome: cruzamento.fornecedor.nome,
      descricao: `Fatura recebida por email${dadosExtraidos.referencia ? ` — Nº ${dadosExtraidos.referencia}` : ""}`,
      categoria: dadosExtraidos.categoria_contabilistica || "Fornecedores",
      valor,
      data_emissao: dadosExtraidos.data_documento || new Date().toISOString().split("T")[0],
      data_vencimento: dadosExtraidos.data_documento || new Date().toISOString().split("T")[0],
      estado: "Pendente",
      valor_pago: 0,
      documento_anexo: comprovativoUrl || null
    });

    if (errDivida) {
      console.warn("[inboundProcessor] Aviso ao registar dívida a fornecedor a partir de fatura por email:", errDivida.message);
      return null;
    }

    console.log(`[inboundProcessor] Fatura de ${cruzamento.fornecedor.nome} (${valor.toFixed(2)}€) registada como dívida pendente (cruzamento por ${cruzamento.metodo}).`);
    return { id_divida: idDivida, fornecedor: cruzamento.fornecedor, metodo: cruzamento.metodo };
  } catch (err) {
    console.error("[inboundProcessor] Erro ao registar fatura de fornecedor:", err);
    return null;
  }
}

/**
 * Resolve, num só sítio, tudo o que depende da configuração real feita nas
 * Definições/Empresa Gestora para esta resposta:
 *  - identidade de remetente (nome de apresentação + Reply-To), de acordo
 *    com "Remetente do Autoresponder" (EMPRESA vs. CONDOMINIO). O envio em
 *    si continua a sair do domínio verificado no Resend (EMAIL_FROM_ADDRESS)
 *    — um "from" com domínio arbitrário não verificado seria rejeitado —
 *    mas o nome apresentado e o Reply-To passam a refletir a escolha feita.
 *  - modoAutoresponder do prédio em causa ("confirmacao_previa" vs.
 *    "totalmente_autonomo"), que decide se a resposta da IA sai de imediato
 *    ou fica em fila de aprovação (ver processInboundEmail).
 */
async function obterContextoEnvio(contexto) {
  const fromEmailBase = process.env.EMAIL_FROM_ADDRESS || "administracao@condomanagerai.com";

  let predioRow = null;
  if (contexto?.id_predio) {
    try {
      const { data } = await supabase
        .from("predios")
        .select("nome, email, email_condominio, autoresponder_modo")
        .eq("id_predio", contexto.id_predio)
        .maybeSingle();
      predioRow = data || null;
    } catch (err) {
      console.warn("[inboundProcessor] Aviso ao ler o prédio:", err?.message || err);
    }
  }
  const modoAutoresponder = predioRow?.autoresponder_modo || "confirmacao_previa";

  let modoRemetente = "CONDOMINIO";
  let empresaNome = "CondoManager AI Condomínio";
  let empresaEmail = null;
  try {
    const { data: config } = await supabase
      .from("empresa_gestora_config")
      .select("email_autoresponder_principal, nome_empresa, email_corporativo")
      .eq("id", "default")
      .maybeSingle();
    if (config?.email_autoresponder_principal) modoRemetente = config.email_autoresponder_principal;
    if (config?.nome_empresa) empresaNome = config.nome_empresa;
    if (config?.email_corporativo) empresaEmail = config.email_corporativo;
  } catch (err) {
    console.warn("[inboundProcessor] Aviso ao ler empresa_gestora_config, a assumir modo CONDOMINIO:", err?.message || err);
  }

  if (modoRemetente === "EMPRESA") {
    return {
      fromAddress: `${empresaNome} <${fromEmailBase}>`,
      replyTo: empresaEmail || undefined,
      modoAutoresponder
    };
  }

  // Modo CONDOMINIO (predefinição): nome de apresentação fixo "Condomínio"
  // (consistente com os restantes emails da app), Reply-To do prédio em causa.
  if (predioRow) {
    return {
      fromAddress: `CondoManager AI Condomínio <${fromEmailBase}>`,
      replyTo: predioRow.email || predioRow.email_condominio || undefined,
      modoAutoresponder
    };
  }

  return { fromAddress: `CondoManager AI Condomínio <${fromEmailBase}>`, replyTo: undefined, modoAutoresponder };
}

/**
 * Enviar email via Resend API
 */
export async function enviarEmailResend({ to, subject, html, attachments = [], fromAddress, replyTo }) {
  const resendApiKey = process.env.RESEND_API_KEY || process.env.RESEND_KEY;
  if (!resendApiKey) {
    console.warn("[inboundProcessor] RESEND_API_KEY não configurada. Email ignorado:", { to, subject });
    return false;
  }

  try {
    const fromEmail = process.env.EMAIL_FROM_ADDRESS || "administracao@condomanagerai.com";
    const fromFinal = fromAddress || (fromEmail.includes("<") ? fromEmail : `CondoManager AI Condomínio <${fromEmail}>`);

    const payload = {
      from: fromFinal,
      to: [to],
      subject,
      html
    };

    if (replyTo) {
      payload.reply_to = replyTo;
    }

    if (Array.isArray(attachments) && attachments.length > 0) {
      payload.attachments = attachments;
    }

    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${resendApiKey}`
      },
      body: JSON.stringify(payload)
    });

    if (!resp.ok) {
      const errBody = await resp.text();
      console.error("[inboundProcessor] Resend API devolveu erro:", resp.status, errBody);
      return false;
    }

    return true;
  } catch (err) {
    console.error("[inboundProcessor] Falha ao enviar email via Resend:", err);
    return false;
  }
}

/**
 * O webhook `email.received` do Resend só envia metadados (from, subject,
 * lista de anexos com nome/tipo) — nunca o corpo do email nem o conteúdo
 * dos anexos. É preciso ir buscar isso à API depois de receber o webhook.
 * https://resend.com/docs/api-reference/emails/retrieve-received-email
 */
async function obterConteudoCompleto(emailId) {
  const resendApiKey = process.env.RESEND_API_KEY || process.env.RESEND_KEY;
  if (!emailId || !resendApiKey) return null;

  try {
    const resp = await fetch(`https://api.resend.com/emails/receiving/${emailId}`, {
      headers: { Authorization: `Bearer ${resendApiKey}` }
    });

    if (!resp.ok) {
      console.warn("[inboundProcessor] Falha ao obter email completo:", resp.status, await resp.text());
      return null;
    }

    return await resp.json();
  } catch (err) {
    console.warn("[inboundProcessor] Erro ao obter email completo:", err?.message || err);
    return null;
  }
}

/**
 * Vai buscar o conteúdo binário real de um anexo (o webhook e o "email
 * completo" só dão metadados — nome, tipo, id). Dois passos:
 * 1) pedir o download_url assinado; 2) descarregar o ficheiro em si.
 * https://resend.com/docs/api-reference/emails/retrieve-received-email-attachment
 */
async function obterConteudoAnexo(emailId, attachmentId) {
  const resendApiKey = process.env.RESEND_API_KEY || process.env.RESEND_KEY;
  if (!emailId || !attachmentId || !resendApiKey) return null;

  try {
    const meta = await fetch(
      `https://api.resend.com/emails/receiving/${emailId}/attachments/${attachmentId}`,
      { headers: { Authorization: `Bearer ${resendApiKey}` } }
    );
    if (!meta.ok) {
      console.warn("[inboundProcessor] Falha ao obter metadados do anexo:", meta.status, await meta.text());
      return null;
    }
    const metaJson = await meta.json();
    if (!metaJson?.download_url) {
      console.warn("[inboundProcessor] Anexo sem download_url:", JSON.stringify(metaJson));
      return null;
    }

    const ficheiro = await fetch(metaJson.download_url);
    if (!ficheiro.ok) {
      console.warn("[inboundProcessor] Falha ao descarregar o anexo:", ficheiro.status);
      return null;
    }

    const arrayBuffer = await ficheiro.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    return {
      filename: metaJson.filename || "anexo",
      mimeType: metaJson.content_type || "application/octet-stream",
      buffer,
      base64: buffer.toString("base64"),
      hash: createHash("sha256").update(buffer).digest("hex")
    };
  } catch (err) {
    console.warn("[inboundProcessor] Erro ao obter conteúdo do anexo:", err?.message || err);
    return null;
  }
}

/**
 * Devolve o subconjunto destes hashes que já foi processado com sucesso
 * antes (evita lançar o mesmo comprovativo duas vezes se o Resend
 * reentregar o webhook, ou se o mesmo anexo aparecer em dois emails).
 * Só conta como "já processado" um hash cuja tentativa anterior teve
 * mesmo sucesso a extrair dados (raw_json preenchido) — sem isto, a
 * primeira tentativa falhada ("FALHA NA LEITURA AUTOMÁTICA", raw_json
 * null) bloqueava para sempre qualquer reenvio seguinte do mesmo
 * ficheiro, mesmo que o condómino reenviasse de propósito à espera de
 * uma nova tentativa — o documento nunca mais era sequer tentado.
 * Verificado por hash individual (não "algum destes") para que, num email
 * com vários anexos, um duplicado não bloqueie os restantes que sejam
 * mesmo novos.
 */
async function hashesJaProcessados(hashes) {
  if (!hashes.length) return new Set();
  try {
    const { data } = await supabase
      .from("ai_auditoria")
      .select("file_hash")
      .in("file_hash", hashes)
      .not("raw_json", "is", null);
    return new Set((data || []).map((d) => d.file_hash));
  } catch {
    return new Set();
  }
}

/**
 * Deduplicação ao nível do email inteiro — evita processar (e sobretudo
 * responder) o MESMO email duas vezes quando chega por dois caminhos
 * diferentes (ex: o cron do gmail-reader.js processa-o diretamente, e um
 * Worker externo que lê a mesma caixa de correio reencaminha-o em separado
 * para /api/ai-studio?acao=inbound). O hash cobre remetente+assunto+corpo,
 * mais o "balde" de tempo corrente (janelas de 3 min) — dois pedidos quase
 * simultâneos para o mesmo email caem sempre no mesmo balde, logo no mesmo
 * hash, enquanto um reenvio genuíno minutos/horas depois cai num balde
 * diferente e não fica bloqueado (uma janela de 1h estava a bloquear
 * reenvios genuínos como se fossem duplicados).
 */
const JANELA_DEDUP_EMAIL_MS = 3 * 60 * 1000;
// anexosAssinatura: bug real confirmado em produção — dois comprovativos de
// pagamento REAIS e distintos (mesmo condómino, mesmo valor, documentos
// diferentes), reencaminhados pela app do banco dentro da mesma janela de 3
// min, têm o MESMO remetente/assunto/corpo (o corpo do email do banco é só
// um template genérico, nunca inclui os dados da transação, que só vêm no
// PDF anexo) — sem distinguir pelos anexos, o 2º comprovativo era descartado
// como "duplicado" antes sequer de o seu PDF ser lido, apesar de o
// deduplicador por anexo (hashesJaProcessados, mais abaixo) já saber
// corretamente distinguir dois PDFs diferentes. Incluir aqui uma assinatura
// barata dos anexos (id/nome/tamanho — sem ler o conteúdo completo) garante
// que só o mesmo email com os MESMOS anexos cai no mesmo hash.
function calcularHashEmail(cleanFrom, subject, body, anexosAssinatura) {
  const balde = Math.floor(Date.now() / JANELA_DEDUP_EMAIL_MS);
  return "EMAIL-" + createHash("sha256").update(`${cleanFrom}|${subject}|${(body || "").slice(0, 2000)}|${balde}|${anexosAssinatura || ""}`).digest("hex");
}

/**
 * Reclama atomicamente este email como "a processar agora" — substitui o
 * padrão anterior (ler se já existe, só depois inserir), que tinha uma
 * janela de corrida real: confirmado em produção, o mesmo email da
 * Iberdrola chegou 2x com ~1 segundo de diferença, ambos os pedidos leram
 * "ainda não processado" ANTES de qualquer um dos dois ter inserido o seu
 * próprio registo, e os dois prosseguiram — resultado, a mesma fatura
 * lançada 2x. Ao tentar logo o INSERT (sem leitura prévia) contra um
 * índice único em ai_auditoria(file_hash) WHERE origem =
 * 'email_inbound_dedup', a base de dados garante que só UM dos dois
 * pedidos consegue mesmo inserir — o outro recebe sempre um erro de
 * violação de unicidade (23505), de forma atómica, nunca uma leitura
 * desatualizada.
 */
async function tentarReclamarEmail(hashEmail) {
  try {
    const { error } = await supabase.from("ai_auditoria").insert({ origem: "email_inbound_dedup", file_hash: hashEmail });
    if (error) {
      if (error.code === "23505") return false; // outro pedido já reclamou este email neste balde de tempo
      console.warn("[inboundProcessor] Aviso ao reclamar deduplicação de email:", error.message);
      return true; // falha desconhecida a gravar o marcador — não bloqueia o processamento
    }
    return true;
  } catch (e) {
    console.warn("[inboundProcessor] Aviso ao reclamar deduplicação de email:", e?.message || e);
    return true;
  }
}

function htmlParaTexto(html) {
  if (!html) return "";
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Resolve a que conta/prédio registado pertence um extrato bancário
 * recebido por email — um extrato não tem "ordenante" nem "fração" (não é
 * um pagamento de ninguém, é o próprio movimento de conta do condomínio),
 * por isso não se aplica nenhum dos mecanismos de contexto usados para
 * comprovativos/faturas (obterContextoPorIban/Referencia/Nome). Cruza
 * primeiro pelo IBAN do TITULAR da conta (campo novo extraído do
 * cabeçalho do extrato, ver PROMPT_EXTRACAO em multimodalService.js) —
 * único e inequívoco — e só recorre ao nome do banco como reserva, e
 * mesmo assim só quando há exatamente UMA conta registada com esse banco
 * (nunca escolhe "a sorte" entre várias).
 */
async function resolverContaExtrato(ibanTitular, nomeBanco) {
  try {
    const { data: todasContas, error } = await supabase
      .from("contas")
      .select("id_conta, id_predio, banco, iban");
    if (error || !Array.isArray(todasContas)) return null;

    const ibanLimpo = limparIban(ibanTitular);
    if (ibanLimpo) {
      const match = todasContas.find((c) => limparIban(c.iban) === ibanLimpo);
      if (match) return { ...match, identificado_por: "iban" };
    }

    if (nomeBanco) {
      const nomeBancoNorm = normalizarTexto(nomeBanco);
      const candidatas = todasContas.filter((c) => {
        const bancoNorm = normalizarTexto(c.banco);
        return bancoNorm && nomeBancoNorm && (bancoNorm.includes(nomeBancoNorm) || nomeBancoNorm.includes(bancoNorm));
      });
      if (candidatas.length === 1) return { ...candidatas[0], identificado_por: "nome_banco" };
    }

    return null;
  } catch (e) {
    console.warn("[inboundProcessor] Aviso ao resolver conta do extrato:", e?.message || e);
    return null;
  }
}

/** Mesma janela de tolerância já usada do lado do cliente (GestaoMovimentos.tsx, jaLancadoAntes). */
const JANELA_DUPLICADO_EXTRATO_MS = 10 * 24 * 60 * 60 * 1000;

/**
 * Verifica se um movimento extraído do extrato já existe lançado nesta
 * conta — mesmo critério já usado e testado do lado do cliente (tipo +
 * valor a ±0,05€ + dentro de 10 dias), mas aqui à escala do servidor,
 * contra a lista de movimentos já lançados nesta conta específica
 * (nunca cruza contra outras contas/frações — evita o falso positivo de
 * coincidência de valor entre frações diferentes, já corrigido no
 * cliente).
 */
function movimentoExtratoJaLancado(movExtraido, movimentosExistentes) {
  const tData = new Date(movExtraido.data).getTime();
  const valorMov = Number(movExtraido.valor) || 0;
  return movimentosExistentes.some((mv) => {
    if (mv.tipo !== movExtraido.tipo || Math.abs(Number(mv.valor) - valorMov) > 0.05) return false;
    const dm = new Date(mv.data).getTime();
    return !isNaN(dm) && !isNaN(tData) && Math.abs(dm - tData) <= JANELA_DUPLICADO_EXTRATO_MS;
  });
}

/** Tolerância de valor para cruzar uma despesa do extrato com uma dívida a fornecedor pendente — mesmo critério (±0,05€) já usado em todo o resto da app para evitar falsos positivos de cêntimos. */
const TOLERANCIA_VALOR_DIVIDA = 0.05;

/**
 * Pede ao fornecedor, por email, a fatura que falta para justificar uma
 * despesa já confirmada pelo extrato bancário mas sem nenhum documento
 * correspondente (nem dívida pendente arquivada, nem fatura recebida por
 * email). Fecha sozinho o ciclo "o banco confirma que saiu dinheiro, mas
 * falta o papel", em vez de depender do administrador se lembrar de pedir
 * manualmente a cada fornecedor.
 */
async function solicitarFaturaEmFalta({ fornecedor, movimento, predioNome }) {
  const destino = fornecedor.email_contacto || fornecedor.email;
  if (!destino) return false;
  try {
    const mensagem =
      `Identificámos no extrato bancário do condomínio <strong>${predioNome}</strong> um pagamento efetuado a <strong>${fornecedor.nome}</strong>, sem termos ainda a respetiva fatura/recibo arquivado:<br><br>` +
      `<ul><li>Data: ${movimento.data}</li><li>Valor: ${Number(movimento.valor).toFixed(2)}€</li><li>Descritivo bancário: ${movimento.descricao}</li></ul>` +
      `Agradecemos o envio da fatura/recibo correspondente, respondendo a este email com o documento em anexo, para regularizarmos a contabilidade do condomínio.`;
    await enviarEmailResend({
      to: destino,
      subject: `Fatura em falta — pagamento de ${Number(movimento.valor).toFixed(2)}€ em ${movimento.data}`,
      html: gerarHtmlResposta(fornecedor.nome, mensagem)
    });
    return true;
  } catch (e) {
    console.warn("[inboundProcessor] Aviso ao solicitar fatura em falta:", e?.message || e);
    return false;
  }
}

/**
 * Lança na conta corrente (tabela movimentos) cada movimento do extrato
 * ainda por justificar, e tenta fechar o ciclo contabilístico sozinho:
 *  - Despesa com fornecedor identificado (IBAN/referência/nome) e com uma
 *    dívida PENDENTE do mesmo fornecedor por um valor compatível já
 *    registada (de uma fatura recebida antes por email, ver
 *    registarFaturaFornecedor) → a dívida já tem o documento justificativo,
 *    por isso o movimento nasce logo "Justificado" e a dívida passa a "Paga".
 *  - Despesa com fornecedor identificado mas SEM dívida/fatura à espera →
 *    fica "Movimento Cego / Por Justificar" e dispara automaticamente um
 *    pedido de fatura por email ao fornecedor (se tiver email registado).
 *  - Despesa sem fornecedor identificável (taxas bancárias, Imposto de
 *    Selo, etc.) ou Receita (quotas/condóminos, tratadas pelo seu próprio
 *    fluxo de "Pagamentos por Confirmar") → fica só "Movimento Cego / Por
 *    Justificar", sem tentativa de pedido automático.
 * Em qualquer um dos casos o saldo real da conta é atualizado — este é o
 * momento em que o extrato bancário real confirma que o dinheiro saiu/entrou
 * de facto (ver nota em registarComprovativoPendente sobre o saldo só ser
 * tocado quando há confirmação bancária real, nunca só pela fatura chegar).
 */
async function lancarMovimentosEmFaltaDoExtrato({ emFalta, contaResolvida, predioNome }) {
  const stats = { lancados: 0, autoJustificados: 0, pedidosFaturaEnviados: 0 };
  if (!Array.isArray(emFalta) || emFalta.length === 0) return stats;

  let fornecedoresPredio = [];
  try {
    const { data } = await supabase
      .from("fornecedores")
      .select("id_fornecedor, nome, iban, email, email_contacto, referencias_contrato")
      .eq("id_predio", contaResolvida.id_predio);
    fornecedoresPredio = data || [];
  } catch (e) {
    console.warn("[inboundProcessor] Aviso ao buscar fornecedores para cruzamento do extrato:", e?.message || e);
  }

  for (const m of emFalta) {
    const isDespesa = m.tipo === "Despesa";
    let fornecedor = null;
    if (isDespesa && fornecedoresPredio.length > 0) {
      const cruzamento = cruzarMovimentoComFornecedor(fornecedoresPredio, {
        iban_credor: m.iban_credor,
        numero_adc: m.numero_adc,
        entidade_credora: m.entidade_credora,
        entidade: m.entidade_credora,
        descricao: m.descricao
      });
      fornecedor = cruzamento?.fornecedor || null;
    }

    let dividaCorrespondente = null;
    if (fornecedor) {
      try {
        // Ordenado por data de emissão (FIFO) — sem isto, um fornecedor com
        // várias faturas em atraso do mesmo valor fixo (internet, seguros)
        // podia ter o mês errado marcado como pago, deixando o realmente
        // mais antigo pendente sem ninguém notar. Mesmo critério já usado
        // no cliente (reconciliarDividasFornecedor, GestaoMovimentos.tsx).
        const { data: dividas } = await supabase
          .from("dividas_fornecedores")
          .select("id_divida, valor, documento_anexo, data_emissao")
          .eq("id_predio", contaResolvida.id_predio)
          .eq("id_fornecedor", fornecedor.id_fornecedor)
          .eq("estado", "Pendente")
          .order("data_emissao", { ascending: true });
        dividaCorrespondente = (dividas || []).find((d) => Math.abs(Number(d.valor) - Number(m.valor)) <= TOLERANCIA_VALOR_DIVIDA) || null;
      } catch (e) {
        console.warn("[inboundProcessor] Aviso ao procurar dívida pendente para cruzar com o extrato:", e?.message || e);
      }
    }

    // Antes de lançar um movimento NOVO, procura um "Movimento Cego / Por
    // Justificar" já existente para a MESMA despesa — ex: a fatura chegou
    // por email antes (ver mais acima nesta função), criou logo um
    // movimento pendente com a fatura anexada; o extrato bancário real só
    // confirma o débito depois. Sem isto, os dois ficavam para sempre como
    // 2 movimentos paralelos desligados um do outro (mesmo bug confirmado em
    // produção com a NOWO, já corrigido no caminho do cliente em
    // GestaoMovimentos.tsx/lancarItemExtraido — faltava aqui, no caminho do
    // extrato chegado por email). Corresponde por fornecedor (mais fiável)
    // ou, na falta de fornecedor identificado, por valor igual e data dentro
    // de 45 dias.
    let candidatoCego = null;
    if (isDespesa) {
      try {
        const { data: candidatos } = await supabase
          .from("movimentos")
          .select("*")
          .eq("id_predio", contaResolvida.id_predio)
          .eq("tipo", "Despesa")
          .eq("is_movimento_cego", true)
          .eq("estado", "Movimento Cego / Por Justificar");
        candidatoCego = (candidatos || []).find((mv) => {
          if (fornecedor && mv.id_fornecedor) return mv.id_fornecedor === fornecedor.id_fornecedor;
          if (Math.abs(Number(mv.valor) - Number(m.valor)) > 0.05) return false;
          const dm = new Date(mv.data).getTime();
          const di = new Date(m.data).getTime();
          return !isNaN(dm) && !isNaN(di) && Math.abs(dm - di) <= 45 * 24 * 60 * 60 * 1000;
        }) || null;
      } catch (e) {
        console.warn("[inboundProcessor] Aviso ao procurar movimento cego para fundir com o extrato:", e?.message || e);
      }
    }

    const idMovimentoGerado = `MOV-EXT-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const justificadoPelaDivida = Boolean(dividaCorrespondente);
    const descricaoBase = fornecedor ? `${m.descricao} [${fornecedor.nome}]` : m.descricao;
    const codigoContaSnc = await obterCodigoSNC(contaResolvida.id_predio, descricaoBase, m.tipo);

    let movimentoInserido, errMov;
    if (candidatoCego) {
      ({ data: movimentoInserido, error: errMov } = await supabase
        .from("movimentos")
        .update({
          id_conta: contaResolvida.id_conta,
          data: m.data,
          descricao: `${candidatoCego.descricao} — confirmado pelo extrato`,
          estado: "Justificado",
          is_movimento_cego: false,
          estado_conciliacao: "CONCILIADO",
          origem: "extrato_bancario_email_inbound"
        })
        .eq("id_movimento", candidatoCego.id_movimento)
        .select()
        .maybeSingle());
    } else {
      ({ data: movimentoInserido, error: errMov } = await supabase
        .from("movimentos")
        .insert({
          id_movimento: idMovimentoGerado,
          id_predio: contaResolvida.id_predio,
          id_conta: contaResolvida.id_conta,
          descricao: descricaoBase,
          valor: m.valor,
          tipo: m.tipo,
          categoria: m.categoria || "Outro",
          data: m.data,
          estado: justificadoPelaDivida ? "Justificado" : "Movimento Cego / Por Justificar",
          is_movimento_cego: !justificadoPelaDivida,
          estado_conciliacao: justificadoPelaDivida ? "CONCILIADO" : "PENDENTE",
          comprovativo_url: dividaCorrespondente?.documento_anexo || null,
          origem: "extrato_bancario_email_inbound",
          codigo_conta_snc: codigoContaSnc
        })
        .select()
        .maybeSingle());
    }

    if (errMov) {
      console.warn("[inboundProcessor] Aviso ao lançar movimento do extrato:", errMov.message);
      continue;
    }
    stats.lancados++;

    await ajustarSaldoConta(contaResolvida.id_conta, m.tipo === "Receita" ? m.valor : -m.valor);

    if (justificadoPelaDivida) {
      stats.autoJustificados++;
      await supabase
        .from("dividas_fornecedores")
        .update({
          estado: "Pago",
          valor_pago: m.valor,
          data_pagamento: m.data,
          id_conta_pagamento: contaResolvida.id_conta,
          id_movimento_pagamento: movimentoInserido?.id_movimento || idMovimentoGerado
        })
        .eq("id_divida", dividaCorrespondente.id_divida);
    } else if (fornecedor) {
      const enviado = await solicitarFaturaEmFalta({ fornecedor, movimento: m, predioNome });
      if (enviado) stats.pedidosFaturaEnviados++;
    }
  }

  return stats;
}

/**
 * Notifica a administração por email sobre um extrato bancário acabado de
 * reconhecer e arquivar — resume quantos movimentos foram identificados,
 * quantos já foram lançados e classificados automaticamente, e para quantos
 * foi necessário pedir a fatura em falta ao fornecedor, para nunca ficar só
 * "arquivado em silêncio" sem o administrador saber o que foi feito.
 */
async function notificarAdminExtratoRecebido({ emailDestino, banco, caminhoArquivo, totalMovimentos, emFalta, erroLeitura, statsLancamento }) {
  if (!emailDestino) return;
  let mensagem;
  if (erroLeitura) {
    mensagem = `Foi recebido e arquivado automaticamente um extrato bancário do <strong>${banco}</strong> em Arquivo → Extratos Bancários.<br><br>Não foi possível ler automaticamente os movimentos deste extrato — confirme manualmente se está tudo lançado.`;
  } else if (emFalta.length === 0) {
    mensagem = `Foi recebido e arquivado automaticamente um extrato bancário do <strong>${banco}</strong> em Arquivo → Extratos Bancários.<br><br>Foram identificados <strong>${totalMovimentos} movimento(s)</strong> neste extrato — todos já estavam lançados no sistema. Nada a fazer.`;
  } else {
    const { lancados = 0, autoJustificados = 0, pedidosFaturaEnviados = 0 } = statsLancamento || {};
    const porJustificar = Math.max(0, lancados - autoJustificados);
    const linhas = emFalta
      .slice(0, 30)
      .map((m) => `<li>${m.data} — ${m.descricao} — ${m.tipo === "Receita" ? "+" : "-"}${Number(m.valor).toFixed(2)}€</li>`)
      .join("");
    mensagem = `Foi recebido e arquivado automaticamente um extrato bancário do <strong>${banco}</strong> em Arquivo → Extratos Bancários.<br><br>` +
      `Foram identificados <strong>${totalMovimentos} movimento(s)</strong> neste extrato, dos quais <strong>${lancados}</strong> foram agora lançados na conta corrente:` +
      `<ul>` +
      `<li><strong>${autoJustificados}</strong> já ${autoJustificados === 1 ? "foi" : "foram"} automaticamente justificado${autoJustificados === 1 ? "" : "s"} (tínhamos a fatura correspondente arquivada)</li>` +
      `<li><strong>${pedidosFaturaEnviados}</strong> ficaram "Movimento Cego" e já foi pedida a fatura em falta diretamente ao fornecedor por email</li>` +
      `<li><strong>${Math.max(0, porJustificar - pedidosFaturaEnviados)}</strong> ficaram "Movimento Cego" sem fornecedor identificável automaticamente (confirme manualmente)</li>` +
      `</ul>` +
      `Detalhe dos movimentos lançados:<ul>${linhas}</ul>${emFalta.length > 30 ? "<p>(lista limitada aos primeiros 30.)</p>" : ""}` +
      `Aceda a Finanças → Movimentos para rever os que ainda ficaram por justificar.`;
  }

  try {
    await enviarEmailResend({
      to: emailDestino,
      subject: `Extrato Bancário ${banco}${!erroLeitura && emFalta.length > 0 ? ` — ${emFalta.length} movimento(s) lançado(s)` : ""}`,
      html: gerarHtmlResposta("Administração", mensagem)
    });
  } catch (e) {
    console.warn("[inboundProcessor] Aviso ao notificar admin sobre extrato bancário:", e?.message || e);
  }
}

/**
 * Fluxo dedicado para um anexo classificado como "extrato" — nunca passa
 * por registarComprovativoPendente (não é um pagamento de ninguém) nem por
 * registarFaturaFornecedor. Resolve a conta/prédio a que pertence, arquiva
 * o PDF em Extratos Bancários (organizado por ano e banco), extrai os
 * movimentos reais e avisa a administração do que falta lançar.
 */
async function processarExtratoBancarioRecebido({ anexo, dadosExtraidosDoc }) {
  try {
    const contaResolvida = await resolverContaExtrato(dadosExtraidosDoc?.iban_titular_conta, dadosExtraidosDoc?.nome_banco_titular);
    if (!contaResolvida) {
      console.warn("[inboundProcessor] Extrato bancário recebido mas não foi possível identificar a conta/prédio (IBAN/banco não reconhecidos).");
      try {
        await supabase.from("ai_auditoria").insert({
          origem: "extrato_bancario_sem_conta_identificada",
          entidade: dadosExtraidosDoc?.nome_banco_titular || null,
          referencia: dadosExtraidosDoc?.iban_titular_conta || null,
          raw_json: dadosExtraidosDoc
        });
      } catch { /* diagnóstico best-effort */ }
      return;
    }

    const { data: predioRow } = await supabase
      .from("predios")
      .select("id_predio, nome, email_condominio, email")
      .eq("id_predio", contaResolvida.id_predio)
      .maybeSingle();
    const emailDestino = predioRow?.email_condominio || predioRow?.email;
    const banco = contaResolvida.banco || dadosExtraidosDoc?.nome_banco_titular || "Banco";
    const ano = new Date().getFullYear();

    let caminhoArquivo = null;
    try {
      caminhoArquivo = await arquivarAnexoOriginal({
        buffer: anexo.buffer,
        filename: anexo.filename,
        mimeType: anexo.mimeType,
        ano,
        tema: "Extratos Bancários",
        tipo: "Extrato Bancário",
        predio: contaResolvida.id_predio,
        fracao: null,
        subPasta: banco,
        fluxo: "extrato_bancario_email_inbound"
      });
    } catch (errArquivo) {
      console.warn("[inboundProcessor] Aviso ao arquivar extrato bancário:", errArquivo?.message || errArquivo);
    }

    let movimentosExtraidos = null;
    try {
      movimentosExtraidos = await extrairMovimentosExtrato({ anexos: [{ base64: anexo.base64, mimeType: anexo.mimeType }] });
    } catch (errExtracao) {
      console.warn("[inboundProcessor] Aviso ao extrair movimentos do extrato:", errExtracao?.message || errExtracao);
    }

    if (!Array.isArray(movimentosExtraidos) || movimentosExtraidos.length === 0) {
      await notificarAdminExtratoRecebido({ emailDestino, banco, caminhoArquivo, totalMovimentos: 0, emFalta: [], erroLeitura: true });
      return;
    }

    const { data: movimentosExistentes } = await supabase
      .from("movimentos")
      .select("tipo, valor, data")
      .eq("id_predio", contaResolvida.id_predio)
      .eq("id_conta", contaResolvida.id_conta);

    const emFalta = movimentosExtraidos.filter((m) => !movimentoExtratoJaLancado(m, movimentosExistentes || []));

    const statsLancamento = await lancarMovimentosEmFaltaDoExtrato({
      emFalta,
      contaResolvida,
      predioNome: predioRow?.nome || "Condomínio"
    });

    await notificarAdminExtratoRecebido({
      emailDestino,
      banco,
      caminhoArquivo,
      totalMovimentos: movimentosExtraidos.length,
      emFalta,
      statsLancamento
    });
  } catch (e) {
    console.error("[inboundProcessor] Erro ao processar extrato bancário recebido:", e?.message || e);
  }
}

/**
 * Uma fatura/débito direto de uma seguradora (ex: Fidelidade) chegada por
 * email de um condómino (comprovativo do seu seguro de incêndio obrigatório
 * da fração, não uma despesa do condomínio) estava a cair no mesmo fluxo
 * das faturas de fornecedores do condomínio — virava sempre "Movimento
 * Cego / Por Justificar" do tipo Despesa, uma despesa fantasma do
 * condomínio que o administrador eliminava manualmente e via reaparecer a
 * cada nova fatura/renovação da seguradora. Confirmado em produção: 3
 * documentos reais da Fidelidade (categoria_contabilistica "Seguros")
 * entraram por este caminho errado.
 *
 * Distingue-se com um sinal fiável que a extração geral já devolve
 * sempre: categoria_contabilistica a conter "seguro". Quando além disso o
 * email tem um contexto de fração resolvido (chegou da conta registada de
 * um condómino), arquiva o documento e anexa-o ao seguro de incêndio
 * dessa fração em vez de o lançar como despesa — cria um registo de
 * seguro "Pendente" se ainda não existir nenhum, para o administrador o
 * completar/validar em Seguros & Sinistros, sem nunca o perder.
 */
async function processarSeguroFracaoRecebido({ anexo, dadosExtraidosDoc, contexto }) {
  try {
    // Propositadamente SEM subPasta/fornecedor: antes (pelo caminho antigo
    // de fatura de fornecedor) cada seguradora criava a sua própria pasta
    // no Arquivo ("Fidelidade", "Fidelidade - Companhia de Seguros, S.A.",
    // etc. — 2 pastas diferentes só para a mesma seguradora, por pequenas
    // variações no nome extraído). Todos os seguros de fração, de qualquer
    // seguradora e de qualquer fração, devem cair sempre na MESMA pasta
    // única "Seguros & Apólices" (grupos.ts usa sub_pasta || fornecedor ||
    // tema como nome da pasta — sem os dois primeiros, cai sempre no tema).
    const caminhoArquivo = await arquivarAnexoOriginal({
      buffer: anexo.buffer,
      filename: anexo.filename,
      mimeType: anexo.mimeType,
      ano: new Date().getFullYear(),
      tema: "Seguros & Apólices",
      tipo: "Seguro de Fração",
      predio: contexto.id_predio,
      fracao: contexto.fracao,
      fluxo: "seguro_fracao_email_inbound"
    });

    const documentoUrl = `data:${anexo.mimeType || "application/pdf"};base64,${anexo.base64}`;
    const novoAnexo = {
      nome: anexo.filename,
      url: documentoUrl,
      tipo: "Fatura de Renovação",
      data_upload: new Date().toISOString().slice(0, 10)
    };

    const { data: seguroExistente } = await supabase
      .from("seguros_fracoes")
      .select("id, documentos_anexos")
      .eq("fracao_id", contexto.id_fracao)
      .maybeSingle();

    if (seguroExistente) {
      // Pedido explícito do administrador: mesmo sendo anexado diretamente
      // ao seguro da fração (nunca como despesa do condomínio), continua a
      // precisar de verificação/confirmação humana antes de contar como
      // válido — um novo documento chegado sozinho por email nunca marca
      // nada como automaticamente conforme, mesmo que o seguro já
      // estivesse "Valido" antes.
      const listaAtual = Array.isArray(seguroExistente.documentos_anexos) ? seguroExistente.documentos_anexos : [];
      await supabase
        .from("seguros_fracoes")
        .update({ documentos_anexos: [...listaAtual, novoAnexo], documento_url: documentoUrl, estado_validacao: "Pendente", atualizado_em: new Date().toISOString() })
        .eq("id", seguroExistente.id);
    } else {
      await supabase.from("seguros_fracoes").insert({
        id: randomUUID(),
        fracao_id: contexto.id_fracao,
        seguradora: dadosExtraidosDoc?.entidade || "A confirmar",
        apolice_numero: dadosExtraidosDoc?.referencia || "",
        apolice_validade: null,
        documento_url: documentoUrl,
        documentos_anexos: [novoAnexo],
        estado_validacao: "Pendente"
      });
    }

    console.log(`[inboundProcessor] Documento de seguro da fração ${contexto.fracao} arquivado e anexado (${dadosExtraidosDoc?.entidade || "seguradora não identificada"}).`);
    try {
      await supabase.from("ai_auditoria").insert({
        origem: "seguro_fracao_email_inbound",
        entidade: dadosExtraidosDoc?.entidade || null,
        referencia: dadosExtraidosDoc?.referencia || null,
        valor: dadosExtraidosDoc?.valor_total || null,
        id_predio: contexto.id_predio,
        raw_json: dadosExtraidosDoc
      });
    } catch { /* diagnóstico best-effort */ }
  } catch (e) {
    console.error("[inboundProcessor] Erro ao processar seguro de fração recebido:", e?.message || e);
  }
}

/**
 * Processador Central Inbound de Emails (Resend Webhook & API)
 */
export async function processInboundEmail(payload) {
  const isRealResendWebhook = payload?.type === "email.received" && payload?.data?.email_id;
  const webhookData = payload?.data || payload;

  let from = webhookData?.from || payload?.from || "";
  let subject = webhookData?.subject || payload?.subject || "(Sem assunto)";
  let body = webhookData?.text || webhookData?.body || payload?.body || payload?.bodyText || "";
  let attachments = webhookData?.attachments || payload?.attachments || [];

  // Payload vindo do pipeline Gmail (gmail-reader.js -> Worker externo ->
  // acao=inbound): usa o campo "anexos" (português), já com o conteúdo em
  // base64 embutido diretamente (lido da API do Gmail) — nada a ver com o
  // formato "attachments" do webhook do Resend, que só traz metadados e
  // exige um pedido extra à API do Resend para obter o conteúdo. Sem este
  // reconhecimento, qualquer email chegado via Gmail nunca tinha os seus
  // anexos processados: isRealResendWebhook ficava sempre false (o payload
  // não tem type "email.received") e "attachments" ficava sempre vazio.
  const anexosGmail = Array.isArray(payload?.anexos) ? payload.anexos : (Array.isArray(webhookData?.anexos) ? webhookData.anexos : []);

  // Payload real do Resend: ir buscar o corpo e a lista completa de anexos
  if (isRealResendWebhook) {
    const completo = await obterConteudoCompleto(webhookData.email_id);
    if (completo) {
      from = completo.from || from;
      subject = completo.subject || subject;
      body = completo.text || htmlParaTexto(completo.html) || body;
      attachments = completo.attachments || attachments;
    } else {
      console.warn("[inboundProcessor] Não foi possível obter o corpo completo do email; a processar só com metadados.");
    }
  }

  if (!from) {
    return { ok: false, status: 400, error: "Remetente ('from') é obrigatório." };
  }

  // 1. Filtro de descarte total (newsletters/marketing/bounces técnicos) —
  // remetentes "noreply"/"no-reply"/"automated" NÃO são descartados aqui,
  // porque muitas vezes são precisamente quem envia faturas reais (ver
  // isSemRespostaAutomatica mais abaixo, que só suprime a resposta).
  if (isDescartadoTotalmente(from)) {
    console.log("[inboundProcessor] Email descartado (newsletter/marketing/bounce técnico):", from);
    return { ok: true, status: 200, autoresponder: false, motivo: "newsletter_marketing_ou_bounce" };
  }

  // 1c. Travão geral contra ciclos de respostas automáticas — não chega
  // bloquear só o nosso próprio endereço (ver DESCARTE_TOTAL): confirmado
  // em produção, um email de marketing genuíno de um remetente externo
  // (apoio@manie.pt) cujo próprio servidor TAMBÉM auto-responde criou o
  // mesmo ciclo ("a nossa resposta automática" ⇄ "a resposta automática
  // deles"), repetindo "Re: Recebemos o seu contacto -" no assunto até
  // ficar com quase 2000 caracteres. Qualquer assunto que já comece pelo
  // texto da NOSSA própria resposta automática nunca pode gerar outra
  // resposta — independentemente de quem é o remetente.
  if (/^(re:\s*)*recebemos o seu contacto/i.test((subject || "").trim())) {
    console.log("[inboundProcessor] Email descartado (assunto já é uma resposta automática nossa — travão de ciclo):", from, subject);
    return { ok: true, status: 200, autoresponder: false, motivo: "ciclo_de_resposta_automatica" };
  }

  const semRespostaAutomatica = isSemRespostaAutomatica(from);
  const cleanFrom = extrairEmailLimpo(from);
  const textoEmail = (body && String(body).trim()) || "(Email recebido sem texto no corpo)";

  // 1b. Deduplicação — o mesmo email pode chegar por dois caminhos (cron do
  // Gmail + eventual reencaminhamento externo para acao=inbound); sem isto
  // o condómino recebia o aviso de receção e a resposta institucional 2x,
  // e um documento real (ex: fatura) podia ficar lançado em duplicado.
  // anexosAssinatura: ver nota em calcularHashEmail — distingue 2 emails
  // reais com o mesmo remetente/assunto/corpo mas anexos diferentes.
  // anexosGmail já traz o conteúdo completo em base64 neste ponto (sem
  // pedido de rede extra) — usa-se o hash do CONTEÚDO real, não o nome/
  // tamanho: dois comprovativos do mesmo banco, mesmo valor, só a diferir
  // numa referência curta, podem sair com o mesmo nome de ficheiro e um
  // tamanho em bytes praticamente igual, o que deixaria nome+tamanho
  // insuficiente para os distinguir (bug real reportado: exatamente este
  // caso). Para o webhook do Resend ("attachments"), o conteúdo só é obtido
  // mais abaixo (obterConteudoAnexo, assíncrono) — usa-se aqui o "id" do
  // anexo dado pelo Resend, que já identifica o ficheiro real em si, nunca
  // o nome/tamanho sozinhos.
  const anexosAssinatura = [
    ...(Array.isArray(attachments) ? attachments.map((a) => `${a.id || ""}`) : []),
    ...(Array.isArray(anexosGmail) ? anexosGmail.map((a) => createHash("sha256").update(Buffer.from(a.base64 || "", "base64")).digest("hex")) : [])
  ].sort().join("|");
  const hashEmail = calcularHashEmail(cleanFrom, subject, textoEmail, anexosAssinatura);
  if (!(await tentarReclamarEmail(hashEmail))) {
    console.log(`[inboundProcessor] Email de ${cleanFrom} (assunto: ${subject}) já foi reclamado por outro pedido simultâneo/recente — ignorado para evitar duplicação.`);
    return { ok: true, status: 200, autoresponder: false, motivo: "email_duplicado_ja_processado" };
  }

  console.log(`[inboundProcessor] A processar email de ${cleanFrom} | Assunto: ${subject}`);

  // 2. Obter contexto da fração/proprietário no Supabase
  let contexto = await obterContexto(cleanFrom);

  // 2a. Email reencaminhado (ex: administrador a reenviar para o próprio
  // sistema um comprovativo que um condómino lhe mandou diretamente para o
  // email pessoal) — sem isto, o contexto ficava sempre o de quem
  // reencaminhou, nunca o do condómino real identificado na mensagem
  // original citada no corpo. Bug real confirmado em produção: um "Fw:
  // Pagamento loja c" reencaminhado pelo administrador ficou atribuído à
  // fração do próprio administrador, em vez da fração do condómino que
  // mandou o pagamento (o nome/email dele estava, em texto simples, na
  // linha "De:"/"From:" da mensagem original citada — só nunca era lido).
  const ehReencaminhado = /^(fw|fwd|enc)\s*:/i.test((subject || "").trim()) || /forwarded message|mensagem reencaminhada/i.test(textoEmail);
  if (ehReencaminhado) {
    const matchRemetenteOriginal =
      textoEmail.match(/(?:De|From)\s*:\s*[^\n\r<]*<([^<>\s]+@[^<>\s]+)>/i) ||
      textoEmail.match(/(?:De|From)\s*:\s*([^\s<>,]+@[^\s<>,]+)/i);
    const emailOriginal = matchRemetenteOriginal ? extrairEmailLimpo(matchRemetenteOriginal[1]).toLowerCase() : null;
    if (emailOriginal && emailOriginal !== cleanFrom.toLowerCase()) {
      const contextoOriginal = await obterContexto(emailOriginal);
      if (contextoOriginal?.id_fracao) {
        console.log(`[inboundProcessor] Email reencaminhado — contexto corrigido de ${cleanFrom} para o remetente original citado no corpo (${emailOriginal}), Fração ${contextoOriginal.fracao || contextoOriginal.id_fracao}.`);
        contexto = contextoOriginal;
      }
    }
  }

  // 2b. Respeitar a pausa do Sincronizador de Caixa de Entrada & Auto-Responder
  // (toggle "Ligar/Pausar Sincronizador" em Configurações → predios.autoresponder_ativo).
  // Quando pausado para este prédio, não processar nem responder automaticamente.
  if (contexto?.id_predio) {
    try {
      const { data: predioPausa } = await supabase
        .from("predios")
        .select("autoresponder_ativo")
        .eq("id_predio", contexto.id_predio)
        .maybeSingle();
      if (predioPausa && predioPausa.autoresponder_ativo === false) {
        console.log(`[inboundProcessor] Sincronizador pausado para o prédio ${contexto.id_predio}; email de ${cleanFrom} não processado.`);
        return { ok: true, status: 200, autoresponder: false, motivo: "sincronizador_pausado_para_este_predio" };
      }
    } catch (err) {
      console.warn("[inboundProcessor] Aviso ao verificar autoresponder_ativo, a assumir ativo:", err?.message || err);
    }
  }

  // 3. Classificar categoria com IA (in-process)
  let categoria = "outro";
  try {
    const classif = await classifyEmailCategory({
      from: cleanFrom,
      subject,
      bodyText: textoEmail
    });
    categoria = classif.categoria || "outro";
  } catch (err) {
    console.warn("[inboundProcessor] Aviso na classificação IA, assumindo 'outro':", err);
  }

  // 4. Gerar resposta inteligente por categoria com IA e templates oficiais (in-process)
  let aiData = null;
  try {
    aiData = await generateCategoryResponse({
      categoria,
      email: { from: cleanFrom, subject, bodyText: textoEmail },
      contexto
    });
  } catch (err) {
    console.error("[inboundProcessor] Erro ao gerar resposta por categoria:", err);
  }

  const nomeRemetente = contexto?.nome || contexto?.proprietario || cleanFrom.split("@")[0] || "Condómino";

  // Identidade de remetente conforme configurado em Empresa Gestora
  // (EMPRESA vs. CONDOMINIO) e modo de autoresponder do prédio
  // (confirmacao_previa vs. totalmente_autonomo).
  const { fromAddress, replyTo, modoAutoresponder } = await obterContextoEnvio(contexto);

  // 5. Enviar Autoresponder imediato — mero aviso de receção ("recebemos o
  // seu contacto"), não uma resposta com conteúdo decidido pela IA, por
  // isso sai sempre de imediato mesmo em modo "confirmacao_previa". Exceto
  // para remetentes "noreply"/"automated" (semRespostaAutomatica) — enviar
  // uma resposta a um endereço que não recebe correio seria inútil/faria
  // ricochete, mas a extração/lançamento da fatura corre na mesma abaixo.
  if (!semRespostaAutomatica) {
    const htmlAutoresponder = gerarHtmlAutoresponder(nomeRemetente);
    await enviarEmailResend({
      to: cleanFrom,
      subject: `Recebemos o seu contacto - ${subject}`,
      html: htmlAutoresponder,
      fromAddress,
      replyTo
    });
  }

  // 6. Preparar Anexos da resposta institucional
  let anexosParaEnviar = [];

  if (aiData?.ficheiro?.url) {
    anexosParaEnviar.push({
      filename: aiData.ficheiro.filename || "documento.pdf",
      path: aiData.ficheiro.url
    });
  }

  if (Array.isArray(aiData?.documentos)) {
    for (const doc of aiData.documentos) {
      if (doc.url || doc.path) {
        anexosParaEnviar.push({
          filename: doc.filename || "documento.pdf",
          path: doc.url || doc.path
        });
      }
    }
  }

  if (aiData?.acao === "anexar_documentos" && contexto?.id_predio) {
    const docsPredio = await obterAnexosDoPredio(contexto.id_predio);
    anexosParaEnviar.push(...docsPredio);
  }

  // 7. Ler o conteúdo real dos anexos (até 3, para não disparar demasiadas
  // chamadas) e extrair dados estruturados via IA multimodal — lançamento
  // pendente em pagamentos/movimentos, e arquivo automático se for fatura
  let comprovativoUrl = null;
  let dadosExtraidos = null;
  let comprovativoRegisto = null;
  let comprovativoIgnoradoDuplicado = false;

  console.log(`[inboundProcessor] isRealResendWebhook=${isRealResendWebhook} | attachments (Resend)=${Array.isArray(attachments) ? attachments.length : "n/a"} | anexos (Gmail)=${anexosGmail.length}`);

  const temAnexoDetetado = (isRealResendWebhook && Array.isArray(attachments) && attachments.length > 0) || anexosGmail.length > 0;
  if (!temAnexoDetetado) {
    // Nenhum anexo foi sequer detetado no email (nem no payload do Gmail,
    // nem no webhook do Resend) — sem isto, um email que devia trazer um
    // comprovativo/fatura mas cujo anexo não chegou a ser reconhecido (ex:
    // encaminhado de forma a que o PDF ficasse embutido como
    // "mensagem reencaminhada" em vez de anexo direto) desaparecia por
    // completo, sem nenhum rasto de que sequer se tentou.
    try {
      await supabase.from("ai_auditoria").insert({
        origem: "email_inbound_sem_anexo_detetado",
        entidade: cleanFrom,
        referencia: subject,
        id_predio: contexto?.id_predio || null
      });
    } catch (errAud) {
      console.warn("[inboundProcessor] Aviso ao gravar rasto de email sem anexo:", errAud?.message || errAud);
    }
  }
  if (temAnexoDetetado) {
    let anexosComConteudo = [];
    if (anexosGmail.length > 0) {
      // Já vêm com o base64 embutido — só decodificar e calcular o hash,
      // sem nenhum pedido de rede adicional.
      anexosComConteudo = anexosGmail.slice(0, 3).map((a) => {
        const buffer = Buffer.from(a.base64, "base64");
        return {
          filename: a.filename || "anexo",
          mimeType: a.mimeType || "application/octet-stream",
          buffer,
          base64: a.base64,
          hash: createHash("sha256").update(buffer).digest("hex")
        };
      });
    } else {
      for (const anexo of attachments.slice(0, 3)) {
        const conteudo = await obterConteudoAnexo(webhookData.email_id, anexo.id);
        if (conteudo) anexosComConteudo.push(conteudo);
      }
    }
    console.log(`[inboundProcessor] Anexos com conteúdo obtido com sucesso: ${anexosComConteudo.length}`);

    if (anexosComConteudo.length > 0) {
      const hashesDupes = await hashesJaProcessados(anexosComConteudo.map((a) => a.hash));
      // Um email pode trazer vários anexos, cada um já processado ou não
      // independentemente uns dos outros — um duplicado não pode bloquear
      // os restantes que sejam mesmo novos.
      const anexosNovos = anexosComConteudo.filter((a) => !hashesDupes.has(a.hash));
      comprovativoIgnoradoDuplicado = anexosNovos.length === 0;

      if (anexosNovos.length > 0) {
        let documentosExtraidos = [];
        try {
          documentosExtraidos = await extrairDadosDocumento(
            anexosNovos.map((a) => ({ mimeType: a.mimeType, base64: a.base64 }))
          );
          console.log(`[inboundProcessor] ${documentosExtraidos.length} documento(s) extraído(s) dos anexos:`, JSON.stringify(documentosExtraidos));
        } catch (err) {
          console.warn("[inboundProcessor] Aviso na extração multimodal:", err?.message || err);
        }
        if (!Array.isArray(documentosExtraidos) || documentosExtraidos.length === 0) {
          // Falha total da IA a ler — regista pelo menos uma tentativa por
          // anexo novo, para nunca perder silenciosamente um documento que
          // chegou realmente (ver isComprovativo em registarComprovativoPendente).
          documentosExtraidos = anexosNovos.map(() => null);
        }

        // Corresponde cada documento extraído ao anexo físico respetivo —
        // normalmente 1:1, mas se o Gemini agrupar de forma diferente do
        // número de anexos enviados (ex: juntou páginas de forma
        // inesperada), associa tudo ao primeiro anexo novo como resguardo,
        // em vez de rebentar por um índice inexistente.
        const pares = documentosExtraidos.length === anexosNovos.length
          ? documentosExtraidos.map((d, i) => ({ dados: d, anexo: anexosNovos[i] }))
          : documentosExtraidos.map((d) => ({ dados: d, anexo: anexosNovos[0] }));

        const registosDesteEmail = [];

        for (const { dados: dadosExtraidosDoc, anexo } of pares) {
          dadosExtraidos = dadosExtraidosDoc; // última iteração fica disponível para o resumo final da função

          // O comprovativo pertence a quem PAGOU, não necessariamente a quem
          // enviou o email — um condómino pode reencaminhar o comprovativo de
          // outra fração a partir da sua própria conta (ex: administrador
          // interno a reencaminhar comprovativos que outros lhe enviaram).
          // Por isso o IBAN do ordenante (extraído por IA do próprio
          // documento) tem sempre prioridade sobre o contexto do remetente
          // quando disponível. Usa-se um contexto LOCAL a este documento
          // (nunca o `contexto` global, usado para a resposta ao
          // remetente) — num email com vários comprovativos de frações
          // diferentes, cada um tem de resolver a sua própria fração sem
          // contaminar os restantes.
          let contextoDocumento = contexto;
          let contextoIdentificadoPorDocumento = false;

          if (dadosExtraidosDoc?.ordenante_iban) {
            const contextoPorIban = await obterContextoPorIban(dadosExtraidosDoc.ordenante_iban);
            if (contextoPorIban) {
              if (contextoPorIban.id_fracao !== contexto?.id_fracao) {
                console.log(`[inboundProcessor] Fração identificada pelo IBAN do ordenante (${contextoPorIban.fracao}), diferente da fração do remetente do email (${contexto?.fracao || "nenhuma"}).`);
              }
              contextoDocumento = contextoPorIban;
              contextoIdentificadoPorDocumento = true;
            } else if (!contexto?.id_fracao) {
              console.log("[inboundProcessor] IBAN do ordenante não corresponde a nenhum condómino registado; a tentar por referência/nome.");
            }
          }

          // Referência individual BR23E escrita no descritivo da transferência
          // — segunda prioridade, usada quando o IBAN não vem no documento ou
          // não corresponde a nenhum proprietário conhecido.
          if (!contextoIdentificadoPorDocumento && dadosExtraidosDoc?.descritivo_transferencia) {
            const contextoPorRef = await obterContextoPorReferencia(dadosExtraidosDoc.descritivo_transferencia);
            if (contextoPorRef) {
              if (contextoPorRef.id_fracao !== contexto?.id_fracao) {
                console.log(`[inboundProcessor] Fração identificada pela referência BR23E no descritivo da transferência (${contextoPorRef.fracao}), diferente da fração do remetente do email (${contexto?.fracao || "nenhuma"}).`);
              }
              contextoDocumento = contextoPorRef;
              contextoIdentificadoPorDocumento = true;
            }
          }

          // Nome do titular/ordenante — última prioridade, só quando nem o
          // IBAN nem a referência permitiram identificar a fração.
          if (!contextoIdentificadoPorDocumento && dadosExtraidosDoc?.ordenante_nome) {
            const contextoPorNome = await obterContextoPorNome(dadosExtraidosDoc.ordenante_nome);
            if (contextoPorNome) {
              if (contextoPorNome.id_fracao !== contexto?.id_fracao) {
                console.log(`[inboundProcessor] Fração identificada pelo nome do titular/ordenante (${contextoPorNome.fracao}), diferente da fração do remetente do email (${contexto?.fracao || "nenhuma"}).`);
              }
              contextoDocumento = contextoPorNome;
            }
          }

          let comprovativoUrlDoc = anexo.filename;

          const tipoDocLower = (dadosExtraidosDoc?.tipo_documento || "").toLowerCase();
          const isFaturaDoc = tipoDocLower === "fatura";
          const isComprovativoDoc = tipoDocLower === "comprovativo";
          const mesDocumento = String(new Date(dadosExtraidosDoc?.data_documento || Date.now()).getMonth() + 1).padStart(2, "0");

          // Um extrato bancário não é um pagamento de ninguém (não tem
          // "ordenante" nem fração) — segue sempre o seu próprio fluxo
          // dedicado (arquivo em Extratos Bancários + reconciliação contra
          // os movimentos já lançados + aviso ao administrador do que
          // falta), nunca o caminho de fatura/comprovativo abaixo.
          if (tipoDocLower === "extrato") {
            await processarExtratoBancarioRecebido({ anexo, dadosExtraidosDoc });
            continue;
          }

          // Qualquer documento de seguradora (categoria_contabilistica
          // "Seguros") chegado da conta de email de um condómino é o
          // comprovativo do seguro de incêndio da PRÓPRIA fração, nunca uma
          // despesa do condomínio nem uma quota — segue o seu próprio fluxo
          // (anexa ao seguro da fração) em vez de cair no caminho de
          // fatura/comprovativo/despesa abaixo. Já não distingue por
          // tipo_documento (fatura/débito direto/comprovativo/recibo/...):
          // a IA classifica o mesmo tipo de documento de forma diferente
          // consoante a seguradora (confirmadas em produção pelo menos 3
          // variantes — "fatura", "debito_direto" e "recibo" — todas
          // passavam despercebidas por enumerar só algumas, e a Allianz
          // "recibo" acabou lançada como Receita/Quotas da fração, a
          // própria entrega do seguro a aparecer como se o condómino
          // tivesse pago a quota). categoria_contabilistica + fração
          // resolvida chega sozinho (extrato bancário já saiu mais acima).
          const isSeguroFracaoDoc = (dadosExtraidosDoc?.categoria_contabilistica || "").toLowerCase().includes("seguro") &&
            Boolean(contextoDocumento?.id_fracao);
          if (isSeguroFracaoDoc) {
            await processarSeguroFracaoRecebido({ anexo, dadosExtraidosDoc, contexto: contextoDocumento });
            continue;
          }

          // Para faturas, cruza já aqui com o fornecedor real (por IBAN → nº
          // ADC/referência de contrato → nome) — usado tanto para nomear a
          // pasta de arquivo como para lançar a dívida a pagar mais abaixo,
          // em vez de correr o mesmo cruzamento duas vezes.
          let fornecedorCruzado = null;

          // Uma fatura de fornecedor (ex: NOWO, EDP) vem sempre de uma
          // entidade externa, nunca de um condómino — nenhuma das
          // obterContexto* acima (que só procuram em frações/proprietários)
          // alguma vez a resolve, por isso contextoDocumento.id_predio ficava
          // sempre nulo e o cruzamento abaixo nunca chegava a correr (estava
          // condicionado a já existir um id_predio). Confirmado em produção:
          // 2 faturas reais da NOWO lidas corretamente pela IA (entidade,
          // valor) ficaram presas sem nenhum predio associado, nunca
          // chegaram a virar divida a pagar. Quando é mesmo uma fatura e
          // ainda não há nenhum predio identificado, procura agora o
          // fornecedor em TODOS os predios (por IBAN → referência de
          // contrato → nome) e usa o predio desse fornecedor como contexto.
          if (isFaturaDoc && !contextoDocumento?.id_predio) {
            const { data: todosFornecedores } = await supabase
              .from("fornecedores")
              .select("id_fornecedor, id_predio, nome, iban, referencias_contrato");
            if (todosFornecedores) {
              const cruzamentoGlobal = cruzarMovimentoComFornecedor(todosFornecedores, {
                iban_credor: dadosExtraidosDoc.iban_credor,
                numero_adc: dadosExtraidosDoc.numero_adc,
                referencia_credor: dadosExtraidosDoc.referencia_credor,
                entidade_credora: dadosExtraidosDoc.entidade_credora,
                entidade: dadosExtraidosDoc.entidade
              });
              if (cruzamentoGlobal?.fornecedor?.id_predio) {
                contextoDocumento = { id_predio: cruzamentoGlobal.fornecedor.id_predio, fracao: null };
                fornecedorCruzado = cruzamentoGlobal;
                console.log(`[inboundProcessor] Fatura sem contexto de condómino — prédio identificado pelo fornecedor "${cruzamentoGlobal.fornecedor.nome}" (cruzamento por ${cruzamentoGlobal.metodo}).`);
              }
            }
          }

          if (isFaturaDoc && contextoDocumento?.id_predio && !fornecedorCruzado) {
            const { data: fornecedoresPredio } = await supabase
              .from("fornecedores")
              .select("id_fornecedor, nome, iban, referencias_contrato")
              .eq("id_predio", contextoDocumento.id_predio);
            if (fornecedoresPredio) {
              fornecedorCruzado = cruzarMovimentoComFornecedor(fornecedoresPredio, {
                iban_credor: dadosExtraidosDoc.iban_credor,
                numero_adc: dadosExtraidosDoc.numero_adc,
                referencia_credor: dadosExtraidosDoc.referencia_credor,
                entidade_credora: dadosExtraidosDoc.entidade_credora,
                entidade: dadosExtraidosDoc.entidade
              });
            }
          }

          // Arquiva o ficheiro original no Arquivo Digital — cada tipo de
          // documento na pasta que realmente faz sentido para o encontrar
          // depois: Comprovativos de Transferências por ano/mês, Faturas de
          // Fornecedores pelo nome do fornecedor (não pela fração, que não se
          // aplica a uma fatura), Recibos/Extratos como antes.
          // "extrato" já saiu do loop mais acima (processarExtratoBancarioRecebido
          // trata do seu próprio arquivo) — nunca chega aqui.
          const TIPOS_ARQUIVAVEIS = { fatura: "Fatura de Fornecedor", comprovativo: "Comprovativo de Pagamento", recibo: "Recibo" };
          if (TIPOS_ARQUIVAVEIS[tipoDocLower]) {
            try {
              const caminhoArquivo = await arquivarAnexoOriginal({
                buffer: anexo.buffer,
                filename: anexo.filename,
                mimeType: anexo.mimeType,
                ano: new Date().getFullYear(),
                mes: isComprovativoDoc ? mesDocumento : undefined,
                tema: isComprovativoDoc ? "Comprovativos de Transferências" : isFaturaDoc ? "Faturas de Fornecedores" : "Faturas & Recibos",
                tipo: TIPOS_ARQUIVAVEIS[tipoDocLower],
                predio: contextoDocumento?.id_predio || null,
                fracao: isFaturaDoc ? null : (contextoDocumento?.fracao || null),
                fornecedor: isFaturaDoc ? (fornecedorCruzado?.fornecedor?.nome || dadosExtraidosDoc?.entidade || "Não Identificado") : undefined,
                fluxo: `${tipoDocLower}_email_inbound`
              });
              // "arquivarAnexoOriginal" devolve o caminho relativo dentro do
              // bucket (ex.: "2026/Faturas_de_Fornecedores/.../fatura.pdf"),
              // não um URL — é o que a tabela "documentos" precisa (resolvido
              // on-demand pelo visualizador do Arquivo Digital). Mas aqui o
              // resultado vai direto para "movimentos.comprovativo_url" /
              // "dividas_fornecedores.documento_anexo", que o frontend abre
              // como <a href> direto — sem assinar a URL aqui, o clique no
              // anexo nunca abria nada (caminho relativo, bucket privado).
              const { data: assinado, error: errAssinar } = await supabase.storage
                .from("documentos")
                .createSignedUrl(caminhoArquivo, 60 * 60 * 24 * 365 * 10);
              if (errAssinar) {
                console.warn("[inboundProcessor] Aviso ao assinar URL do anexo:", errAssinar.message);
              }
              comprovativoUrlDoc = assinado?.signedUrl || caminhoArquivo;
            } catch (errArquivo) {
              console.warn("[inboundProcessor] Aviso ao arquivar documento:", errArquivo?.message || errArquivo);
            }
          }
          comprovativoUrl = comprovativoUrlDoc;

          let faturaJaReconciliadaPeloExtrato = false;
          if (isFaturaDoc) {
            const resultadoFatura = await registarFaturaFornecedor({
              dadosExtraidos: dadosExtraidosDoc,
              comprovativoUrl: comprovativoUrlDoc,
              idPredio: contextoDocumento?.id_predio,
              fornecedorJaCruzado: fornecedorCruzado
            });
            faturaJaReconciliadaPeloExtrato = Boolean(resultadoFatura?.jaReconciliado);
          }

          // Se o extrato bancário já tinha reconciliado este pagamento antes
          // de a fatura chegar (registarFaturaFornecedor já anexou o
          // documento ao movimento real), não se cria aqui por cima um
          // "Movimento Cego / Por Justificar" + dívida pendente duplicados
          // do que já está pago — era exatamente isto que duplicava as
          // faturas da Iberdrola.
          const registo = faturaJaReconciliadaPeloExtrato ? null : await registarComprovativoPendente({
            categoria,
            dadosExtraidos: dadosExtraidosDoc,
            contexto: contextoDocumento,
            comprovativoUrl: comprovativoUrlDoc,
            remetenteEmail: cleanFrom,
            fileHash: anexo.hash,
            fornecedorCruzado
          });
          registosDesteEmail.push(registo);
        }

        comprovativoRegisto = registosDesteEmail.find((r) => r?.pagamento) || registosDesteEmail[0] || null;
      } else {
        console.log("[inboundProcessor] Todos os anexos já tinham sido processados anteriormente (hash duplicado) — a ignorar novo lançamento.");
      }
    }
  }
  // Nota: antes registava-se aqui um "pagamento pendente" fantasma sempre
  // que a categoria era "quotas", mesmo sem nenhum anexo/comprovativo real
  // (valor null, sem prova nenhuma) — só porque o assunto sugeria "quotas".
  // Isto fazia com que um simples pedido de texto ("enviem-me o recibo")
  // ficasse indevidamente bloqueado à espera de "confirmação de pagamento"
  // que nunca existiu. Sem anexo real, não há nada para confirmar — a
  // resposta (com o recibo já emitido, se existir) sai sempre de imediato.

  // 7.1 Categoria "quotas": ir buscar mesmo o recibo real da fração para
  // anexar — sem isto a resposta afirmava "enviamos em anexo o recibo" sem
  // nunca anexar nada. Sem recibo emitido, a mensagem é corrigida para não
  // afirmar um anexo que não existe.
  if (categoria === "quotas") {
    const reciboReal = await obterReciboMaisRecente(contexto);
    if (reciboReal) {
      anexosParaEnviar.push(reciboReal);
    } else if (aiData?.message) {
      aiData.message = `Assim que o seu pagamento for confirmado pela administração, o recibo oficial de pagamento ser-lhe-á enviado automaticamente por email. Se já efetuou o pagamento e ainda não recebeu confirmação, contacte a administração do condomínio.<br><br>Pode consultar também o estado da sua fração na aplicação.`;
    }
  }

  // 8. Enviar (ou colocar em fila de aprovação) a resposta institucional
  // redigida pela IA, se subject e mensagem tiverem sido gerados. A
  // aprovação manual em modo "confirmacao_previa" só se aplica quando este
  // email trouxe mesmo um comprovativo/pagamento novo a aguardar
  // confirmação da administração (comprovativoRegisto.pagamento) — nunca
  // para um simples pedido de texto (ex: "enviem-me o recibo"), que sai
  // sempre de imediato com o recibo já emitido (se existir).
  //
  // Exceção à exceção: categoria "quotas" nunca entra na fila, mesmo com
  // pagamento pendente. Pedido explícito do administrador — esta resposta
  // é sempre só o acknowledgement ("recebemos, aguarda confirmação" ou o
  // recibo já emitido, ver bloco 7.1 acima), nunca uma confirmação real do
  // pagamento em si (essa é feita à parte, em Movimentos, e já dispara o
  // seu próprio recibo oficial automaticamente ao confirmar). Exigir
  // aprovação manual aqui só duplicava trabalho administrativo sem
  // acrescentar nenhuma verificação real — 16 respostas em fila só com
  // "Envio de recibo / informação de quotas" sem nenhum conteúdo que
  // precisasse de revisão humana.
  let respostaEnviada = false;
  let respostaPendenteConfirmacao = false;
  const aguardaConfirmacaoPagamento = Boolean(comprovativoRegisto?.pagamento);
  if (aiData?.subject && aiData?.message && !semRespostaAutomatica) {
    const htmlInstitucional = gerarHtmlResposta(nomeRemetente, aiData.message);

    if (modoAutoresponder === "confirmacao_previa" && aguardaConfirmacaoPagamento && categoria !== "quotas") {
      try {
        await supabase.from("respostas_ia_pendentes").insert({
          id: `RESP-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
          id_predio: contexto?.id_predio || null,
          id_fracao: contexto?.id_fracao || null,
          destinatario_email: cleanFrom,
          destinatario_nome: nomeRemetente,
          assunto: aiData.subject,
          mensagem_html: htmlInstitucional,
          categoria,
          from_address: fromAddress,
          reply_to: replyTo || null,
          anexos: anexosParaEnviar
        });
        respostaPendenteConfirmacao = true;
      } catch (err) {
        console.error("[inboundProcessor] Erro ao colocar resposta da IA em fila de aprovação:", err);
      }
    } else {
      respostaEnviada = await enviarEmailResend({
        to: cleanFrom,
        subject: aiData.subject,
        html: htmlInstitucional,
        attachments: anexosParaEnviar,
        fromAddress,
        replyTo
      });
    }
  }

  return {
    ok: true,
    status: 200,
    categoria,
    autoresponder: true,
    respostaEnviada,
    respostaPendenteConfirmacao,
    comprovativoPendente: Boolean(comprovativoRegisto),
    comprovativoIgnoradoDuplicado,
    tipoDocumentoExtraido: dadosExtraidos?.tipo_documento || null,
    contexto: contexto ? { fracao: contexto.fracao, predio: contexto.id_predio } : null
  };
}

export default processInboundEmail;
