import React, { useState, useEffect } from "react";
import { Predio, LoggedUser, Movimento, Fracao, Documento, Aviso, Conta, Fornecedor, DividaFornecedor } from "../types";
import { generateAndDownloadPdf, exportarBalanceteMapaAnualXLS, getPendentesReaisDaFracao, ehDividaAvulsaAnterior, mesReferenciaAviso } from "../utils";
import { FiltroRelatoriosPDFModal } from "./FiltroRelatoriosPDFModal";
import { registarLogAuditoria, fetchDividasFornecedoresFromSupabase } from "../lib/supabaseService";

interface GestaoRelatoriosProps {
  predio: Predio;
  loggedUser: LoggedUser;
  movimentos?: Movimento[];
  fracoes?: Fracao[];
  avisos?: Aviso[];
  contas?: Conta[];
  fornecedores?: Fornecedor[];
  onAddDocumento?: (doc: Documento) => void;
  onVoltarRelatorios?: () => void;
}

// Várias categorias de despesa acabam lançadas com grafias diferentes para a
// MESMA coisa (maiúsculas/minúsculas, singular/plural, acentos, ou até
// palavras diferentes) — ex: "Limpeza" e "Limpezas", "Eletricidade" e
// "eletricidade", "Comunicações" e "Telecomunicações", "Manutenção de
// Elevadores" e "manutenção e conservação de elevadores". Isto fazia os
// relatórios de prestação de contas mostrarem a mesma rubrica duplicada em 2
// linhas diferentes, em vez de somada numa só — confirmado real num relatório
// já emitido para apresentação aos condóminos. Agrupa por uma chave
// normalizada (sem acentos, minúsculas, sem espaços a mais) e mostra sempre o
// mesmo rótulo "oficial" para cada grupo conhecido; o que não estiver
// mapeado mantém o texto original (só com os espaços a mais removidos).
const NORMALIZACAO_CATEGORIAS: Record<string, string> = {
  "limpeza": "Limpeza",
  "limpezas": "Limpeza",
  "eletricidade": "Eletricidade",
  "comunicacoes": "Telecomunicações",
  "telecomunicacoes": "Telecomunicações",
  "manutencao de elevadores": "Manutenção de Elevadores",
  "manutencao e conservacao de elevadores": "Manutenção de Elevadores",
  "agua": "Água"
};
const chaveNormalizada = (s: string) => s.trim().toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const normalizarCategoria = (catOriginal: string): string => {
  const original = (catOriginal || "Outro").trim();
  return NORMALIZACAO_CATEGORIAS[chaveNormalizada(original)] || original;
};

// Agrupa despesas por rubrica (categoria normalizada) ou por fornecedor real
// (nome, via id_fornecedor) — movimentos sem fornecedor associado ficam
// visíveis à parte, nunca escondidos dentro de um total sem explicação.
const agruparDespesasPorCategoria = (despesas: Movimento[]): Record<string, number> => {
  const porCategoria: Record<string, number> = {};
  despesas.forEach(m => {
    const cat = normalizarCategoria(m.categoria);
    porCategoria[cat] = Math.round(((porCategoria[cat] || 0) + m.valor) * 100) / 100;
  });
  return porCategoria;
};
const SEM_FORNECEDOR = "Sem Fornecedor Associado";
// Pagamentos de dívidas a fornecedores (GestaoFornecedores → "Pagar Dívida")
// nem sempre gravam o id_fornecedor no MOVIMENTO resultante, mesmo quando a
// dívida de origem já sabia perfeitamente quem era o fornecedor — bug real
// confirmado: um pagamento de 12,30€ à Expressofogo (recarga de extintor)
// aparecia em "Sem Fornecedor Associado", enquanto só as taxas bancárias
// residuais da mesma transferência (1,30€, auto-ligadas pelo extrato) é que
// apareciam corretamente atribuídas à Expressofogo — dando a entender,
// numa apresentação de contas, que a fatura real tinha sido de 1,30€. Por
// isso tenta-se sempre, por esta ordem: 1) id_fornecedor do movimento; 2) o
// nome da dívida a fornecedor cujo pagamento gerou este movimento
// (id_movimento_pagamento, fonte mais fiável para pagamentos sem
// id_fornecedor); 3) o nome extraído da própria descrição quando segue o
// padrão "Pagamento a <Nome> — <motivo>" (usado por pagamentos avulsos sem
// fornecedor registado, ex: reembolsos ao próprio administrador); só o que
// sobrar destas 3 tentativas é que fica em "Sem Fornecedor Associado".
const extrairNomeDaDescricaoPagamento = (descricao: string): string | null => {
  const m = /^Pagamento a ([^—-]+)[—-]/i.exec((descricao || "").trim());
  return m ? m[1].trim() : null;
};
// Receitas de "Quotas" misturam, na mesma categoria em bruto, as quotas
// ordinárias (Gestão Corrente) e as extraordinárias que financiam obras
// (Conta Poupança/Obras) — são contas bancárias diferentes por desenho da
// aplicação (nunca a mesma conta recebe os dois tipos), por isso o rótulo
// amigável usa o tipo da conta para distinguir, em vez de inventar uma
// categoria nova nos movimentos. "Recuperação de Dívida de Exercícios
// Anteriores" já vem com esse nome explícito da categoria, sem precisar de
// tradução — pedido explícito do administrador para deixar de ficar
// escondida dentro do total de Receitas sem discriminação.
const labelReceitaCategoria = (categoria: string, isPrincipal: boolean): string => {
  const cat = (categoria || "Outro").trim();
  if (cat === "Quotas") {
    return isPrincipal ? "Quotas Ordinárias (Jan-Dez)" : "Quotas Extraordinárias (Obras)";
  }
  return cat;
};
const agruparReceitasPorCategoria = (receitas: Movimento[], isPrincipal: boolean): Record<string, number> => {
  const porCategoria: Record<string, number> = {};
  receitas.forEach(m => {
    const label = labelReceitaCategoria(m.categoria, isPrincipal);
    porCategoria[label] = Math.round(((porCategoria[label] || 0) + m.valor) * 100) / 100;
  });
  return porCategoria;
};
const agruparDespesasPorFornecedor = (despesas: Movimento[], fornecedores: Fornecedor[], dividas: DividaFornecedor[]): Record<string, number> => {
  const nomePorId: Record<string, string> = {};
  fornecedores.forEach(f => { nomePorId[f.id_fornecedor] = f.nome.trim(); });
  const nomePorMovimentoPagamento: Record<string, string> = {};
  dividas.forEach(d => {
    if (d.id_movimento_pagamento && d.fornecedor_nome) nomePorMovimentoPagamento[d.id_movimento_pagamento] = d.fornecedor_nome.trim();
  });
  const porFornecedor: Record<string, number> = {};
  despesas.forEach(m => {
    const nome =
      (m.id_fornecedor && nomePorId[m.id_fornecedor]) ||
      nomePorMovimentoPagamento[m.id_mov] ||
      extrairNomeDaDescricaoPagamento(m.descricao) ||
      SEM_FORNECEDOR;
    porFornecedor[nome] = Math.round(((porFornecedor[nome] || 0) + m.valor) * 100) / 100;
  });
  return porFornecedor;
};

// Dívida pendente de uma fração pode ser quota ordinária, quota
// extraordinária (obras) ou "outras situações" (acerto/diferença de
// quota, dívida avulsa de administração anterior, Fundo Comum de Reserva
// lançado à parte) — pedido explícito do administrador para a Prestação
// de Contas nunca mais mostrar só um valor agregado sem dizer que tipo
// de dívida é cada um.
const classificarTipoDividaPendente = (a: Aviso): "ordinaria" | "extraordinaria" | "outras" => {
  if (ehDividaAvulsaAnterior(a)) return "outras";
  if (String(a.descricao || "").startsWith("Diferença de Quota")) return "outras";
  if (String(a.tipo || "").includes("Fundo Comum de Reserva")) return "outras";
  if (String(a.tipo || "").includes("Extraordinária")) return "extraordinaria";
  return "ordinaria";
};

export function GestaoRelatorios({ predio, loggedUser, movimentos = [], fracoes = [], avisos = [], contas = [], fornecedores = [], onAddDocumento, onVoltarRelatorios }: GestaoRelatoriosProps) {
  const [isPublicando, setIsPublicando] = useState(false);
  const [tipoRelatorio, setTipoRelatorio] = useState<"mensal" | "trimestral" | "anual" | "acumulado">("acumulado");
  const hoje = new Date();
  const [mesSelecionado, setMesSelecionado] = useState<string>(String(hoje.getMonth() + 1).padStart(2, "0"));
  const [trimestreSelecionado, setTrimestreSelecionado] = useState<string>(`T${Math.ceil((hoje.getMonth() + 1) / 3)}`);
  const [anoSelecionado, setAnoSelecionado] = useState<string>(String(hoje.getFullYear()));
  const [isCompiling, setIsCompiling] = useState(false);
  const [compiledReport, setCompiledReport] = useState<any | null>(null);
  const [isFiltroModalOpen, setIsFiltroModalOpen] = useState(false);

  // Dívidas a fornecedores — não chegam como prop (só o total já aparecia
  // noutros ecrãs); um relatório de prestação de contas de final de
  // exercício tem de mostrar TODAS as dívidas pendentes, tanto as dos
  // condóminos (quotas) como as dos fornecedores (faturas por pagar), nunca
  // só o que já foi efetivamente recebido/pago em caixa.
  const [dividasFornecedores, setDividasFornecedores] = useState<DividaFornecedor[]>([]);
  useEffect(() => {
    if (!predio?.id_predio) return;
    fetchDividasFornecedoresFromSupabase(predio.id_predio).then(dados => { if (dados) setDividasFornecedores(dados); });
  }, [predio?.id_predio]);

  const handleCompilarRelatorio = () => {
    setIsCompiling(true);
    setCompiledReport(null);

    setTimeout(() => {
      // Compile data
      const filterYear = parseInt(anoSelecionado);
      // "movimentos" chega aqui sem filtro de prédio (App.tsx passa a lista
      // global) — sem isto, um administrador com mais do que um condomínio
      // via "Isolamento Multi-Prédio" via receitas/despesas de OUTRO prédio
      // misturadas no mesmo relatório.
      const movimentosPredio = movimentos.filter(m => m.id_predio === predio.id_predio);
      const anoRealAtual = new Date().getFullYear();
      const mesRealAtual = new Date().getMonth() + 1;

      const filtered = movimentosPredio.filter(m => {
        const parts = m.data.split("-");
        const movYear = parts[0].length === 4 ? parseInt(parts[0]) : parseInt(parts[2]);
        const movMonth = parts[0].length === 4 ? parts[1] : parts[1];

        if (movYear !== filterYear) return false;

        if (tipoRelatorio === "mensal") {
          return movMonth === mesSelecionado;
        } else if (tipoRelatorio === "trimestral") {
          const mInt = parseInt(movMonth);
          if (trimestreSelecionado === "T1") return mInt >= 1 && mInt <= 3;
          if (trimestreSelecionado === "T2") return mInt >= 4 && mInt <= 6;
          if (trimestreSelecionado === "T3") return mInt >= 7 && mInt <= 9;
          if (trimestreSelecionado === "T4") return mInt >= 10 && mInt <= 12;
        } else if (tipoRelatorio === "acumulado") {
          // Desde 1 de Janeiro até ao último mês corrente — pedido explícito
          // ("informações reais desde o dia 1 de Janeiro até ao ultimo mês
          // corrente"). Só limita ao mês atual quando o ano escolhido é o
          // ano corrente; um ano já fechado no passado mostra-se por inteiro.
          if (filterYear === anoRealAtual) return parseInt(movMonth) <= mesRealAtual;
          return true;
        }
        return true; // Anual
      });

      const totalReceitas = filtered.filter(m => m.tipo === "Receita").reduce((acc, curr) => acc + curr.valor, 0);
      const totalDespesas = filtered.filter(m => m.tipo === "Despesa").reduce((acc, curr) => acc + curr.valor, 0);
      const saldoPeriodo = totalReceitas - totalDespesas;
      const despesasFiltradas = filtered.filter(m => m.tipo === "Despesa");

      // Combinado (todas as contas juntas) — já deduplicado por categoria,
      // continua a existir para as Recomendações e a visão geral, mas a
      // apresentação principal do relatório passa a ser SEMPRE por conta (ver
      // porConta abaixo), nunca só este total: o "Resultado Líquido"
      // combinado soma contas completamente diferentes (conta à ordem +
      // poupança) e nunca vai bater certo com o saldo de nenhuma delas a
      // solo — foi exactamente isso que gerou a dúvida "não bate com o
      // Santander" num relatório já emitido para apresentação aos
      // condóminos.
      const despesasPorCategoria = agruparDespesasPorCategoria(despesasFiltradas);
      const despesasPorFornecedor = agruparDespesasPorFornecedor(despesasFiltradas, fornecedores, dividasFornecedores);

      // Precisam de existir antes de "porConta" porque o cálculo do
      // adiantamento de quotas para o exercício seguinte (ver abaixo) usa os
      // avisos do prédio para saber a que mês real cada receita de quota
      // corresponde.
      const predioFracoes = fracoes.filter(f => f.id_predio === predio.id_predio);
      const predioAvisos = avisos.filter(a => a.id_predio === predio.id_predio);
      const anoSeguinte = filterYear + 1;

      // Pedido explícito: análise sempre por conta, nunca só um total
      // conjunto — cada conta bancária (tipo) mostra as suas próprias
      // receitas/despesas/saldo reais do período, não a soma de todas, e
      // agora também discriminadas por fornecedor/categoria (deduplicada)
      // dentro de cada conta — "saldoAtual" é o saldo bancário REAL de hoje
      // (de `contas`), sempre distinto de "saldoPeriodo" (o fluxo líquido só
      // do período escolhido); nunca se espera que sejam o mesmo número.
      const porConta = contas.filter(c => c.id_predio === predio.id_predio).map(c => {
        const movsConta = filtered.filter(m => m.id_conta === c.id_conta);
        const despesasConta = movsConta.filter(m => m.tipo === "Despesa");
        const receitasContaMovs = movsConta.filter(m => m.tipo === "Receita");
        const receitasConta = receitasContaMovs.reduce((s, m) => s + m.valor, 0);
        const totalDespesasConta = despesasConta.reduce((s, m) => s + m.valor, 0);

        // Mensalidades pagas adiantadamente referentes ao exercício
        // SEGUINTE (ex: condómino paga em dezembro já incluindo janeiro do
        // ano a seguir) — pedido explícito do administrador para a
        // Prestação de Contas deixar de esconder este valor dentro do total
        // de "Quotas" recebidas, já que não é receita real deste exercício.
        // Liga-se a receita ao(s) aviso(s) que ela liquidou via
        // `id_movimento` (gravado em cada aviso fechado por um pagamento) e
        // olha-se ao mês de referência real desse aviso (vencimento), não à
        // data em que o dinheiro entrou.
        const idsMovsReceitaConta = new Set(receitasContaMovs.map(m => m.id_mov));
        const avisosAdiantadosProximoAno = predioAvisos.filter(a =>
          a.estado === "Pago" &&
          a.id_movimento &&
          idsMovsReceitaConta.has(a.id_movimento) &&
          !ehDividaAvulsaAnterior(a) &&
          !isNaN(mesReferenciaAviso(a).getTime()) &&
          mesReferenciaAviso(a).getFullYear() > filterYear
        );
        const receitaAdiantadaProximoAno = Math.round(avisosAdiantadosProximoAno.reduce((s, a) => s + Number(a.valor), 0) * 100) / 100;

        return {
          id_conta: c.id_conta,
          banco: c.banco,
          tipo: c.tipo,
          isPrincipal: !!c.is_principal,
          saldoAtual: c.saldo,
          receitas: Math.round(receitasConta * 100) / 100,
          despesas: Math.round(totalDespesasConta * 100) / 100,
          saldoPeriodo: Math.round((receitasConta - totalDespesasConta) * 100) / 100,
          receitasPorCategoria: agruparReceitasPorCategoria(receitasContaMovs, !!c.is_principal),
          receitaAdiantadaProximoAno,
          despesasPorCategoria: agruparDespesasPorCategoria(despesasConta),
          despesasPorFornecedor: agruparDespesasPorFornecedor(despesasConta, fornecedores, dividasFornecedores),
          movimentos: movsConta
        };
      }).sort((a, b) => (b.isPrincipal ? 1 : 0) - (a.isPrincipal ? 1 : 0));

      // Um relatório de prestação de contas de final de exercício tem de
      // mostrar TODAS as dívidas pendentes à data, não só o que já foi
      // efetivamente recebido/pago em caixa no período — pedido explícito do
      // administrador. Quotas de condóminos usa a mesma função partilhada do
      // Mapa de Pagamentos (getPendentesReaisDaFracao), para nunca mais
      // mostrar um número diferente do mesmo dado noutro ecrã da aplicação.
      // "À data de hoje", não limitado ao período do relatório, porque uma
      // dívida antiga continua em dívida mesmo fora do período escolhido.
      // Discriminada por tipo (ordinária / extraordinária / outras
      // situações) — pedido explícito do administrador, para nunca mais
      // mostrar só um valor agregado sem dizer que tipo de dívida é.
      const quotasPendentesPorFracao = predioFracoes.map(f => {
        const pendentes = getPendentesReaisDaFracao(predioAvisos, f.id_fracao);
        let ordinaria = 0, extraordinaria = 0, outras = 0;
        pendentes.forEach(a => {
          const valorPend = Number(a.valor) - (Number(a.valor_pago) || 0);
          const tipo = classificarTipoDividaPendente(a);
          if (tipo === "extraordinaria") extraordinaria += valorPend;
          else if (tipo === "outras") outras += valorPend;
          else ordinaria += valorPend;
        });
        ordinaria = Math.round(ordinaria * 100) / 100;
        extraordinaria = Math.round(extraordinaria * 100) / 100;
        outras = Math.round(outras * 100) / 100;
        const valorPendente = Math.round((ordinaria + extraordinaria + outras) * 100) / 100;
        return { fracao_nome: f.fracao_nome, proprietario_nome: f.proprietario?.nome || "—", nMeses: pendentes.length, valorPendente, ordinaria, extraordinaria, outras };
      }).filter(f => f.valorPendente > 0.005).sort((a, b) => b.valorPendente - a.valorPendente);
      const quotasPendentesTotal = Math.round(quotasPendentesPorFracao.reduce((s, f) => s + f.valorPendente, 0) * 100) / 100;

      const dividasFornecedoresPendentesLista = dividasFornecedores
        .filter(d => d.estado === "Pendente" || d.estado === "Paga Parcialmente")
        .map(d => ({ fornecedor_nome: d.fornecedor_nome, descricao: d.descricao, valorPendente: Math.round(((Number(d.valor) || 0) - (Number(d.valor_pago) || 0)) * 100) / 100, estado: d.estado }))
        .filter(d => d.valorPendente > 0.005)
        .sort((a, b) => b.valorPendente - a.valorPendente);
      const dividasFornecedoresTotal = Math.round(dividasFornecedoresPendentesLista.reduce((s, d) => s + d.valorPendente, 0) * 100) / 100;

      // Posição Patrimonial = dinheiro real em contas + quotas a receber −
      // dívidas a pagar a fornecedores. Distinto do "Resultado do Período"
      // (que é só o fluxo de caixa do período escolhido) — este número
      // responde a "quanto vale hoje o património do condomínio", incluindo
      // o que ainda não entrou/saiu de caixa.
      const saldoTotalContas = Math.round(contas.filter(c => c.id_predio === predio.id_predio).reduce((s, c) => s + (Number(c.saldo) || 0), 0) * 100) / 100;
      const posicaoPatrimonial = Math.round((saldoTotalContas + quotasPendentesTotal - dividasFornecedoresTotal) * 100) / 100;

      const periodo = tipoRelatorio === "mensal" ? `${getMonthName(mesSelecionado)} de ${anoSelecionado}`
        : tipoRelatorio === "trimestral" ? `${trimestreSelecionado} de ${anoSelecionado}`
        : tipoRelatorio === "acumulado" ? `1 de Janeiro a ${filterYear === anoRealAtual ? getMonthName(String(mesRealAtual).padStart(2, "0")) : "Dezembro"} de ${anoSelecionado}`
        : `Ano de ${anoSelecionado}`;

      setCompiledReport({
        id: `REP-${anoSelecionado}-${tipoRelatorio.slice(0,1).toUpperCase()}-${tipoRelatorio === "mensal" ? mesSelecionado : tipoRelatorio === "trimestral" ? trimestreSelecionado : "CONSOL"}`,
        titulo: `Relatório de Gestão ${tipoRelatorio === "mensal" ? `Mensal - Mes ${mesSelecionado}` : tipoRelatorio === "trimestral" ? `Trimestral - ${trimestreSelecionado}` : tipoRelatorio === "acumulado" ? "Acumulado no Ano" : "Anual Consolidado"}`,
        periodo,
        dataEmissao: new Date().toLocaleDateString("pt-PT"),
        movimentos: filtered,
        totalReceitas,
        totalDespesas,
        saldoPeriodo,
        resultadoLiquido: saldoPeriodo,
        despesasPorCategoria,
        despesasPorFornecedor,
        porConta,
        quotasPendentesPorFracao,
        quotasPendentesTotal,
        dividasFornecedoresPendentesLista,
        dividasFornecedoresTotal,
        saldoTotalContas,
        posicaoPatrimonial,
        totalFracoes: fracoes.length,
        anoSeguinte
      });

      setIsCompiling(false);
    }, 1200);
  };

  const handlePublicarNoPortal = () => {
    if (!compiledReport || !onAddDocumento) {
      alert("Não é possível publicar: gere primeiro um relatório.");
      return;
    }
    if (compiledReport.movimentos.length === 0) {
      const confirmar = window.confirm(
        "Este período não tem nenhum movimento financeiro registado — o relatório ficaria com Receitas, Despesas e Saldo a 0,00€.\n\nIsto pode significar que ainda não há dados lançados para este período (e não que as contas estão mesmo a zero). Publicar mesmo assim no Portal, visível aos condóminos?"
      );
      if (!confirmar) return;
    }
    setIsPublicando(true);
    const novoDoc: Documento = {
      id_doc: `doc-rel-${Date.now()}`,
      id_predio: predio.id_predio,
      nome: `${compiledReport.titulo}.pdf`,
      tipo: "Relatório de Gestão",
      data_upload: new Date().toISOString().split("T")[0],
      tamanho: "",
      categoria: "Relatórios de Gestão",
      descricao: `Receitas: ${formatCurrency(compiledReport.totalReceitas)} | Despesas: ${formatCurrency(compiledReport.totalDespesas)} | Saldo: ${formatCurrency(compiledReport.saldoPeriodo)}`,
      visibilidade: "Público",
      autor: loggedUser.nome || "Administração",
      tema: "Relatórios de Gestão",
      ano: anoSelecionado
    };
    onAddDocumento(novoDoc);
    registarLogAuditoria("Financeira", `Publicou o relatório "${compiledReport.titulo}" no Portal`, predio.id_predio, loggedUser);
    setIsPublicando(false);
    alert(`Relatório publicado com sucesso no Arquivo Documental — visível aos condóminos em "Relatórios de Gestão".`);
  };

  const formatCurrency = (val: number) => `${val.toFixed(2)}€`;

  // Recomendações reais, derivadas só do que o relatório já calculou (saldo,
  // despesas por categoria) e dos avisos reais em dívida — nunca texto
  // genérico nem conselhos inventados sem números concretos a sustentá-los.
  const gerarRecomendacoes = (report: any): { tipo: "alerta" | "info" | "positivo"; texto: string }[] => {
    const recomendacoes: { tipo: "alerta" | "info" | "positivo"; texto: string }[] = [];

    if (report.saldoPeriodo < 0) {
      const categorias = Object.entries(report.despesasPorCategoria) as [string, number][];
      const maiorCategoria = categorias.sort((a, b) => b[1] - a[1])[0];
      recomendacoes.push({
        tipo: "alerta",
        texto: `Défice operacional de ${formatCurrency(Math.abs(report.saldoPeriodo))} no período — as despesas excederam as receitas.${maiorCategoria ? ` A categoria com maior peso foi "${maiorCategoria[0]}" (${formatCurrency(maiorCategoria[1])}, ${((maiorCategoria[1] / report.totalDespesas) * 100).toFixed(0)}% do total de despesas).` : ""} Recomenda-se rever o orçamento anual ou considerar uma quota extraordinária se o défice persistir nos próximos períodos.`
      });
    } else if (report.totalReceitas > 0) {
      recomendacoes.push({
        tipo: "positivo",
        texto: `Saldo operacional positivo de ${formatCurrency(report.saldoPeriodo)} no período — as receitas cobriram as despesas com uma margem de ${((report.saldoPeriodo / report.totalReceitas) * 100).toFixed(0)}%.`
      });
    }

    const categoriasOrdenadas = (Object.entries(report.despesasPorCategoria) as [string, number][]).sort((a, b) => b[1] - a[1]);
    if (categoriasOrdenadas.length > 0 && report.totalDespesas > 0) {
      const [catTop, valTop] = categoriasOrdenadas[0];
      const pctTop = (valTop / report.totalDespesas) * 100;
      if (pctTop >= 40) {
        // Quando a categoria dominante é uma rubrica genérica ("Outro" e
        // afins), identifica logo o fornecedor real por trás da maior fatia
        // — sem isto, "a categoria 'Outro' concentra 66%" não dizia nada de
        // concreto a quem lê o relatório (ex: condóminos em assembleia),
        // obrigando a ir investigar os movimentos um a um.
        const ehGenerica = /^outro(s)?$/i.test(catTop.trim());
        let notaFornecedor = "";
        if (ehGenerica) {
          const fornecedoresOrdenados = (Object.entries(report.despesasPorFornecedor || {}) as [string, number][]).sort((a, b) => b[1] - a[1]);
          const [fornTop, valFornTop] = fornecedoresOrdenados[0] || [];
          if (fornTop && fornTop !== SEM_FORNECEDOR) {
            notaFornecedor = ` Quase todo este valor (${formatCurrency(valFornTop)}) é de um único fornecedor, "${fornTop}" — considere corrigir a categoria desses movimentos em Movimentos (ex: para "Obras") para o relatório deixar de o mostrar como "${catTop}".`;
          }
        }
        recomendacoes.push({
          tipo: "info",
          texto: `A categoria "${catTop}" concentra ${pctTop.toFixed(0)}% de todas as despesas do período (${formatCurrency(valTop)}).${notaFornecedor} Avalie se este peso é esperado (ex: obra pontual) ou se vale a pena pedir orçamentos alternativos para reduzir este custo recorrente.`
        });
      }
    }

    const avisosPredio = avisos.filter(a => a.id_predio === predio.id_predio);
    const avisosEmDivida = avisosPredio.filter(a => a.estado === "Pendente" || a.estado === "Paga Parcialmente");
    const valorEmDivida = avisosEmDivida.reduce((s, a) => s + ((Number(a.valor) || 0) - (Number(a.valor_pago) || 0)), 0);
    if (valorEmDivida > 0.01) {
      recomendacoes.push({
        tipo: "alerta",
        texto: `${avisosEmDivida.length} aviso(s) de quota em dívida (todo o histórico, não só este período), no total de ${formatCurrency(valorEmDivida)}. Recomenda-se rever o Mapa de Pagamentos e, se aplicável, enviar os avisos de mora às frações em atraso.`
      });
    }

    if (recomendacoes.length === 0) {
      recomendacoes.push({ tipo: "positivo", texto: "Sem anomalias financeiras a assinalar neste período: receitas e despesas equilibradas, sem concentração excessiva numa categoria e sem avisos de quota em dívida." });
    }

    return recomendacoes;
  };

  const getMonthName = (mStr: string) => {
    const months: { [k: string]: string } = {
      "01": "Janeiro", "02": "Fevereiro", "03": "Março", "04": "Abril", "05": "Maio", "06": "Junho",
      "07": "Julho", "08": "Agosto", "09": "Setembro", "10": "Outubro", "11": "Novembro", "12": "Dezembro"
    };
    return months[mStr] || mStr;
  };

  return (
    <div className="space-y-6 animate-fadeIn" id="relatorios-module">
      {onVoltarRelatorios && (
        <button
          type="button"
          onClick={onVoltarRelatorios}
          className="flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-emerald-700 transition-colors cursor-pointer"
        >
          <i className="fa-solid fa-arrow-left text-[10px]"></i>
          <span>Voltar aos Relatórios</span>
        </button>
      )}
      {/* Description header */}
      <div className="bg-gradient-to-r from-blue-500/10 to-emerald-500/10 p-6 rounded-2xl border border-blue-500/15 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="flex items-start space-x-3.5">
          <div className="p-3 bg-blue-600 text-white rounded-xl shadow-md shrink-0">
            <i className="fa-solid fa-file-invoice-dollar text-xl"></i>
          </div>
          <div>
            <h3 className="text-base font-bold text-slate-800">Emissão de Relatórios Financeiros Automáticos</h3>
            <p className="text-xs text-slate-600 mt-1 leading-relaxed">
              Compile relatórios de prestação de contas com gráficos agregados e fechos de saldos mensais, trimestrais ou anuais. O sistema consolida os movimentos reais do período e permite publicar o relatório no Arquivo Documental, visível aos condóminos.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              exportarBalanceteMapaAnualXLS(predio, fracoes, parseInt(anoSelecionado) || 2026, avisos, movimentos);
            }}
            className="bg-emerald-700 hover:bg-emerald-800 text-white font-bold px-4 py-2.5 rounded-xl text-xs transition-all cursor-pointer flex items-center gap-2 shadow-sm"
            title="Exportar Grelha das 12 Quotas Mensais de todas as Frações num único ficheiro Excel/CSV"
            aria-label="Exportar Grelha das 12 Quotas Mensais de todas as Frações num único ficheiro Excel/CSV"
          >
            <img src="/modulos/66-exportacao-financeira.png" alt="Excel" className="h-4 w-4 object-contain" onError={(e) => { e.currentTarget.src = "/marca/18-pdf.png"; }} />
            <span>📊 Mapa Anual 12 Quotas (.XLSX/.CSV)</span>
          </button>
          <button
            type="button"
            onClick={() => setIsFiltroModalOpen(true)}
            className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-4 py-2.5 rounded-xl text-xs transition-all cursor-pointer flex items-center gap-2 shadow-sm shrink-0"
          >
            <img src="/marca/18-pdf.png" alt="PDF" className="h-4 w-4 object-contain" />
            <span>Filtro Dinâmico PDF</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Compilation panel */}
        <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm space-y-4 h-fit">
          <h4 className="text-xs font-black uppercase tracking-wider text-slate-600 border-b border-slate-100 pb-2">Gerador de Relatórios</h4>
          
          <div className="space-y-3">
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wide text-slate-600 mb-1">Tipo de Prestação de Contas</label>
              <div className="grid grid-cols-2 gap-1.5 p-1 bg-slate-50 rounded-xl border border-slate-100">
                {(["acumulado", "mensal", "trimestral", "anual"] as const).map(t => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTipoRelatorio(t)}
                    title={t === "acumulado" ? "Desde 1 de Janeiro até ao último mês corrente" : undefined}
                    className={`py-1.5 text-[10px] font-bold rounded-lg border-none capitalize transition-all cursor-pointer ${
                      tipoRelatorio === t ? "bg-blue-600 text-white shadow-sm" : "bg-transparent text-slate-600 hover:text-slate-800"
                    }`}
                  >
                    {t === "acumulado" ? "Acumulado (Jan → atual)" : t}
                  </button>
                ))}
              </div>
            </div>

            {tipoRelatorio === "mensal" && (
              <div className="flex flex-col animate-slideDown">
                <label className="text-[10px] font-bold uppercase tracking-wide text-slate-600 mb-1">Mês de Referência</label>
                <select
                  value={mesSelecionado}
                  onChange={e => setMesSelecionado(e.target.value)}
                  className="border border-slate-200 px-3 py-2 text-xs rounded-lg focus:outline-blue-500 bg-slate-50/50 cursor-pointer"
                >
                  {Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0")).map(m => (
                    <option key={m} value={m}>{getMonthName(m)}</option>
                  ))}
                </select>
              </div>
            )}

            {tipoRelatorio === "trimestral" && (
              <div className="flex flex-col animate-slideDown">
                <label className="text-[10px] font-bold uppercase tracking-wide text-slate-600 mb-1">Trimestre</label>
                <select
                  value={trimestreSelecionado}
                  onChange={e => setTrimestreSelecionado(e.target.value)}
                  className="border border-slate-200 px-3 py-2 text-xs rounded-lg focus:outline-blue-500 bg-slate-50/50 cursor-pointer"
                >
                  <option value="T1">1º Trimestre (Jan - Mar)</option>
                  <option value="T2">2º Trimestre (Abr - Jun)</option>
                  <option value="T3">3º Trimestre (Jul - Set)</option>
                  <option value="T4">4º Trimestre (Out - Dez)</option>
                </select>
              </div>
            )}

            <div className="flex flex-col">
              <label className="text-[10px] font-bold uppercase tracking-wide text-slate-600 mb-1">Ano Económico</label>
              <select
                value={anoSelecionado}
                onChange={e => setAnoSelecionado(e.target.value)}
                className="border border-slate-200 px-3 py-2 text-xs rounded-lg focus:outline-blue-500 bg-slate-50/50 cursor-pointer"
              >
                <option value="2026">2026</option>
                <option value="2025">2025</option>
                <option value="2024">2024</option>
              </select>
            </div>

            <div className="bg-slate-50 p-3 rounded-xl border border-slate-100 text-[10px] text-slate-600 leading-relaxed space-y-1">
              <div className="flex items-center text-slate-700 font-bold uppercase tracking-wide text-[9px] mb-1">
                <i className="fa-solid fa-gears mr-1.5 text-blue-500"></i>Configurações de Automatização
              </div>
              <div className="flex items-center"><i className="fa-solid fa-circle-check text-emerald-600 mr-1.5"></i>Gráficos agregados automáticos</div>
              <div className="flex items-center"><i className="fa-solid fa-circle-check text-emerald-600 mr-1.5"></i>Publicação real no Arquivo Documental</div>
            </div>

            <button
              onClick={handleCompilarRelatorio}
              disabled={isCompiling}
              className="w-full bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white font-bold py-2.5 px-4 rounded-xl text-xs transition-all shadow-sm flex items-center justify-center cursor-pointer"
            >
              {isCompiling ? (
                <>
                  <i className="fa-solid fa-circle-notch mr-2 animate-spin"></i> A Compilar Dados...
                </>
              ) : (
                <>
                  <i className="fa-solid fa-rotate-left mr-2"></i> Compilar Relatório e Anexos
                </>
              )}
            </button>
          </div>
        </div>

        {/* Content Area for report preview and charts */}
        <div className="lg:col-span-2 space-y-6">
          {!compiledReport ? (
            <div className="bg-slate-50 p-12 rounded-2xl border border-dashed border-slate-200 text-center flex flex-col items-center justify-center space-y-3">
              <div className="text-slate-600 text-3xl"><i className="fa-solid fa-file-contract"></i></div>
              <div className="max-w-md">
                <h4 className="text-xs font-bold text-slate-700">Nenhum relatório compilado no momento</h4>
                <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                  Defina o tipo, o mês ou trimestre pretendido no painel esquerdo e clique em "Compilar" para gerar um balanço contábil completo com anotações estatísticas e anexos reconciliados automaticamente.
                </p>
              </div>
            </div>
          ) : (
            <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm animate-fadeIn relative overflow-hidden">
              {/* Marca de Água Subtil */}
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none opacity-[0.06] select-none z-0">
                <img src="/marca/19-marca-dagua-logo-cinza-claro.png" alt="" className="w-80 h-80 object-contain" />
              </div>

              <div className="relative z-10 space-y-6">
                {/* Official Document Branding Header */}
                <div className="border-b border-slate-200 pb-4 flex items-center justify-between">
                  <div className="bg-slate-900 px-3.5 py-1.5 rounded-xl border border-slate-800 shadow-sm inline-flex items-center">
                    <img src="/marca/20-Logotipo Horizontal com fundo.png" alt="CondoManager AI" className="h-7 object-contain" />
                  </div>
                  <div className="text-right">
                    <span className="text-[10px] font-black uppercase text-slate-700 tracking-wider block">Documento Oficial de Gestão</span>
                    <span className="text-xs font-bold text-slate-800 block">Condomínio {predio?.nome || predio?.morada_linha1 || "Geral"}</span>
                  </div>
                </div>

              {/* Report header */}
              <div className="flex flex-wrap justify-between items-start gap-4 border-b border-slate-100 pb-4">
                <div>
                  <div className="flex items-center space-x-2">
                    <span className="text-[9px] uppercase tracking-wider font-extrabold px-2 py-0.5 rounded-full bg-blue-50 text-blue-700 border border-blue-200">
                      CÓDIGO: {compiledReport.id}
                    </span>
                    <span className="text-[9px] uppercase tracking-wider font-extrabold px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 font-mono">
                      Oficial CondoManager
                    </span>
                  </div>
                  <h3 className="text-base font-extrabold text-slate-800 mt-2">{compiledReport.titulo}</h3>
                  <p className="text-[11px] text-slate-600 mt-1 flex items-center">
                    <i className="fa-solid fa-building mr-1.5"></i>Condomínio: {predio?.nome || predio?.morada_linha1 || "Geral"} | Emitido em: {compiledReport.dataEmissao}
                  </p>
                </div>
                <div className="flex space-x-2 no-print">
                  <button
                    onClick={() => {
                      // Linhas de texto simples (sem discriminação em colunas) — usado só
                      // para a rubrica "Receitas por Categoria", que continua como lista
                      // (com a nota de adiantamento acrescentada quando aplicável).
                      const linhasOrdenadas = (obj: Record<string, number>) =>
                        Object.entries(obj).sort((a, b) => b[1] - a[1]).map(([nome, val]) => `${nome}: ${formatCurrency(val)}`);

                      const COL_VALOR_LARGO: { label: string; largura: number; alinhamento: "left" | "right" } = { label: "VALOR", largura: 52, alinhamento: "right" };

                      // Cada conta bancária é uma parte própria e autónoma do
                      // relatório — pedido explícito do administrador, para
                      // nunca mais confundir o "Resultado Líquido" combinado
                      // (soma de TODAS as contas) com o saldo de uma única
                      // conta real (ex: Santander). "Saldo Atual Real" é o
                      // saldo bancário de hoje; "Resultado do Período" é só o
                      // fluxo (receitas−despesas) DESTE período — nunca se
                      // espera que sejam o mesmo número, e o relatório deixa
                      // isso explícito em vez de insinuar que deviam bater.
                      //
                      // "Despesas por Fornecedor" e "Despesas por Categoria" saem
                      // agora como tabelas (coluna + valor alinhado à direita), em
                      // vez de uma lista simples de texto — pedido explícito do
                      // administrador para uma apresentação de contas mais
                      // profissional.
                      const seccoesPorConta = (compiledReport.porConta || []).flatMap((c: any, idx: number) => {
                        const linhasReceitas = linhasOrdenadas(c.receitasPorCategoria);
                        if (c.receitaAdiantadaProximoAno > 0.005) {
                          // "↳" (seta Unicode) não existe no conjunto de
                          // caracteres das fontes base do jsPDF (Helvetica) —
                          // confirmado em produção: fazia o texto sair
                          // completamente desalinhado, letra a letra, com um
                          // símbolo estranho no início. Usa-se só texto comum.
                          linhasReceitas.push(`Nota: inclui ${formatCurrency(c.receitaAdiantadaProximoAno)} de mensalidades já pagas referentes a ${compiledReport.anoSeguinte} (adiantamento para o exercício seguinte, não é receita deste exercício)`);
                        }
                        const linhasFornecedor: string[][] = Object.entries(c.despesasPorFornecedor as Record<string, number>).sort((a, b) => b[1] - a[1]).map(([nome, val]) => [nome, formatCurrency(val)]);
                        const linhasCategoria: string[][] = Object.entries(c.despesasPorCategoria as Record<string, number>).sort((a, b) => b[1] - a[1]).map(([cat, val]) => [cat, formatCurrency(val)]);

                        return [
                          {
                            heading: `PARTE ${idx + 1} — ${c.isPrincipal ? "CONTA PRINCIPAL" : "CONTA POUPANÇA"}: ${c.banco}${c.tipo ? ` (${c.tipo})` : ""}`,
                            content: `Saldo Atual Real da Conta (hoje): ${formatCurrency(c.saldoAtual)}\nReceitas do Período: ${formatCurrency(c.receitas)}\nDespesas do Período: ${formatCurrency(c.despesas)}\nResultado do Período (não é o saldo da conta — é só o fluxo deste período): ${formatCurrency(c.saldoPeriodo)}`
                          },
                          { heading: `Receitas por Categoria — ${c.banco}`, content: linhasReceitas.length > 0 ? linhasReceitas : ["Sem receitas registadas neste período."] },
                          linhasFornecedor.length === 0
                            ? { heading: `Despesas por Fornecedor — ${c.banco}`, content: "Sem despesas registadas neste período." }
                            : { heading: `Despesas por Fornecedor — ${c.banco}`, table: { colunas: [{ label: "FORNECEDOR", largura: 130, alinhamento: "left" as const }, COL_VALOR_LARGO], linhas: linhasFornecedor } },
                          linhasCategoria.length === 0
                            ? { heading: `Despesas por Categoria — ${c.banco}`, content: "Sem despesas registadas neste período." }
                            : { heading: `Despesas por Categoria — ${c.banco}`, table: { colunas: [{ label: "CATEGORIA", largura: 130, alinhamento: "left" as const }, COL_VALOR_LARGO], linhas: linhasCategoria } }
                        ];
                      });

                      // "Quotas de Condóminos Pendentes" sai agora como tabela,
                      // discriminando se a dívida é de Quota Ordinária, Quota
                      // Extraordinária ou Outras Situações (acerto de quota,
                      // dívida avulsa de administração anterior, etc.) — pedido
                      // explícito do administrador.
                      const linhasQuotasPendentesTabela: string[][] = compiledReport.quotasPendentesPorFracao.map((f: any) => [
                        f.fracao_nome,
                        f.proprietario_nome,
                        String(f.nMeses),
                        f.ordinaria > 0.005 ? formatCurrency(f.ordinaria) : "—",
                        f.extraordinaria > 0.005 ? formatCurrency(f.extraordinaria) : "—",
                        f.outras > 0.005 ? formatCurrency(f.outras) : "—",
                        formatCurrency(f.valorPendente)
                      ]);
                      const linhasDividasFornecedores = compiledReport.dividasFornecedoresPendentesLista.length === 0
                        ? "Nenhuma dívida a fornecedores pendente."
                        : compiledReport.dividasFornecedoresPendentesLista.map((d: any) => `${d.fornecedor_nome} — ${d.descricao}${d.estado === "Paga Parcialmente" ? " (paga parcialmente)" : ""}: ${formatCurrency(d.valorPendente)}`).join("\n");

                      // Mesmos dois blocos que já existem no ecrã ("Gráficos
                      // de Repartição de Despesas" e "Detalhe dos Movimentos
                      // Consolidados") — pedido explícito do administrador
                      // para o PDF sair "tal como aparece na plataforma, com
                      // gráficos movimentos etc".
                      const itensGrafico = Object.entries(compiledReport.despesasPorCategoria as Record<string, number>).map(([cat, val]) => ({
                        label: cat,
                        valorTexto: formatCurrency(val),
                        pct: compiledReport.totalDespesas > 0 ? (val / compiledReport.totalDespesas) * 100 : 0
                      }));
                      const pctEficiencia = compiledReport.totalReceitas > 0 ? (1 - compiledReport.totalDespesas / compiledReport.totalReceitas) * 100 : 100;

                      const linhasMovimentos: string[][] = compiledReport.movimentos.map((m: Movimento) => [
                        m.data,
                        m.descricao,
                        m.categoria,
                        `${m.tipo === "Receita" ? "+" : "-"}${formatCurrency(m.valor)}`
                      ]);

                      generateAndDownloadPdf(
                        compiledReport.titulo,
                        [
                          { heading: "Resumo Executivo Financeiro (Todas as Contas)", content: `Total de Receitas: ${formatCurrency(compiledReport.totalReceitas)}\nTotal de Despesas: ${formatCurrency(compiledReport.totalDespesas)}\nResultado Líquido Combinado do Período: ${formatCurrency(compiledReport.resultadoLiquido)}\n\nEste total combina TODAS as contas bancárias do condomínio — para o saldo real de cada conta, ver as partes seguintes, discriminadas por conta.` },
                          {
                            heading: `Situação Patrimonial & Dívidas Pendentes (à data de hoje, ${new Date().toLocaleDateString("pt-PT")})`,
                            content: `Saldo em Contas (hoje): ${formatCurrency(compiledReport.saldoTotalContas)}\n+ Quotas de Condóminos a Receber: ${formatCurrency(compiledReport.quotasPendentesTotal)}\n− Dívidas a Fornecedores por Pagar: ${formatCurrency(compiledReport.dividasFornecedoresTotal)}\n= Posição Patrimonial: ${formatCurrency(compiledReport.posicaoPatrimonial)}`
                          },
                          linhasQuotasPendentesTabela.length === 0
                            ? { heading: "Quotas de Condóminos Pendentes (por fração)", content: "Nenhuma fração com quotas em dívida." }
                            : {
                                heading: "Quotas de Condóminos Pendentes (por fração)",
                                table: {
                                  colunas: [
                                    { label: "FRAÇÃO", largura: 12, alinhamento: "left" as const },
                                    { label: "PROPRIETÁRIO", largura: 42, alinhamento: "left" as const },
                                    { label: "MESES", largura: 12, alinhamento: "right" as const },
                                    { label: "QUOTA ORDINÁRIA", largura: 30, alinhamento: "right" as const },
                                    { label: "QUOTA EXTRAORD.", largura: 30, alinhamento: "right" as const },
                                    { label: "OUTROS", largura: 26, alinhamento: "right" as const },
                                    { label: "TOTAL", largura: 30, alinhamento: "right" as const }
                                  ],
                                  linhas: linhasQuotasPendentesTabela
                                }
                              },
                          { heading: "Dívidas a Fornecedores Pendentes", content: linhasDividasFornecedores },
                          ...seccoesPorConta,
                          itensGrafico.length === 0
                            ? { heading: "Gráficos de Repartição de Despesas", content: "Nenhuma despesa registada neste período para segmentar." }
                            : {
                                heading: "Gráficos de Repartição de Despesas",
                                barras: {
                                  itens: itensGrafico,
                                  eficiencia: { pct: pctEficiencia, descricao: "Taxa de retenção de capital das receitas de quotas arrecadadas no período de referência." }
                                }
                              },
                          { heading: "Recomendações", content: gerarRecomendacoes(compiledReport).map(r => `• ${r.texto}`).join("\n\n") },
                          linhasMovimentos.length === 0
                            ? { heading: "Detalhe dos Movimentos Consolidados", content: "Nenhum movimento registado neste período." }
                            : {
                                heading: "Detalhe dos Movimentos Consolidados",
                                table: {
                                  colunas: [
                                    { label: "DATA", largura: 20, alinhamento: "left" as const },
                                    { label: "DESCRIÇÃO", largura: 92, alinhamento: "left" as const },
                                    { label: "CATEGORIA", largura: 35, alinhamento: "left" as const },
                                    { label: "VALOR", largura: 35, alinhamento: "right" as const }
                                  ],
                                  linhas: linhasMovimentos
                                }
                              }
                        ],
                        `Relatorio_Financeiro_${predio.nome.replace(/\s+/g, '_')}.pdf`,
                        [{ label: "Edifício", value: predio.nome }, { label: "Período", value: compiledReport.periodo }],
                        { predio, administradorNome: loggedUser.nome || "Administrador do Condomínio" }
                      );
                    }}
                    className="bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-200 font-bold text-[10px] px-3 py-1.5 rounded-lg transition-colors cursor-pointer flex items-center gap-1.5"
                  >
                    <img src="/marca/18-pdf.png" alt="PDF" className="w-4 h-4 object-contain shrink-0" /> Descarregar PDF
                  </button>
                  <button
                    onClick={handlePublicarNoPortal}
                    disabled={isPublicando}
                    className="bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white font-bold text-[10px] px-3 py-1.5 rounded-lg transition-colors shadow-sm cursor-pointer"
                  >
                    <i className="fa-solid fa-file-signature mr-1"></i> {isPublicando ? "A publicar..." : "Publicar no Portal"}
                  </button>
                </div>
              </div>

              {/* Financial Summary KPIs */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="bg-emerald-50/50 p-4 rounded-xl border border-emerald-100">
                  <span className="text-[9px] font-bold text-emerald-800 uppercase tracking-wider">Total de Receitas</span>
                  <h3 className="text-base font-black text-emerald-950 font-mono mt-1">{formatCurrency(compiledReport.totalReceitas)}</h3>
                  <p className="text-[9px] text-emerald-600 mt-1 leading-tight">Quotas recolhidas e proventos.</p>
                </div>

                <div className="bg-red-50/50 p-4 rounded-xl border border-red-100">
                  <span className="text-[9px] font-bold text-red-800 uppercase tracking-wider">Total de Despesas</span>
                  <h3 className="text-base font-black text-red-950 font-mono mt-1">{formatCurrency(compiledReport.totalDespesas)}</h3>
                  <p className="text-[9px] text-red-600 mt-1 leading-tight">Serviços, contratos e manutenção.</p>
                </div>

                <div className={`p-4 rounded-xl border ${compiledReport.saldoPeriodo >= 0 ? "bg-blue-50/50 border-blue-100 text-blue-950" : "bg-rose-50 border-rose-100 text-rose-950"}`}>
                  <span className="text-[9px] font-bold uppercase tracking-wider">Saldo do Período (Todas as Contas)</span>
                  <h3 className="text-base font-black font-mono mt-1">{formatCurrency(compiledReport.saldoPeriodo)}</h3>
                  <p className="text-[9px] mt-1 leading-tight">
                    {compiledReport.saldoPeriodo >= 0 ? "Resultado operacional líquido positivo." : "Balanço operacional deficitário."} Soma todas as contas — nunca compare este valor com o saldo bancário de uma única conta (ver discriminação por conta abaixo).
                  </p>
                </div>
              </div>

              {/* SITUAÇÃO PATRIMONIAL & DÍVIDAS PENDENTES — pedido explícito:
                  um relatório de prestação de contas de final de exercício
                  tem de mostrar TODAS as dívidas pendentes à data de hoje
                  (quotas de condóminos por cobrar E faturas de fornecedores
                  por pagar), nunca só o que já foi efetivamente
                  recebido/pago em caixa no período. */}
              <div className="bg-amber-50/60 p-5 rounded-xl border border-amber-200 space-y-3">
                <span className="text-[10px] font-bold text-amber-800 uppercase tracking-wider block border-b border-amber-200 pb-2">
                  <i className="fa-solid fa-scale-balanced mr-1 text-amber-600"></i> Situação Patrimonial & Dívidas Pendentes (à data de hoje, {new Date().toLocaleDateString("pt-PT")})
                </span>

                <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                  <div className="bg-white p-3 rounded-lg border border-slate-200">
                    <p className="text-[8.5px] font-bold text-slate-600 uppercase">Saldo em Contas (hoje)</p>
                    <p className="text-sm font-black text-slate-800 font-mono mt-0.5">{formatCurrency(compiledReport.saldoTotalContas)}</p>
                  </div>
                  <div className="bg-white p-3 rounded-lg border border-slate-200">
                    <p className="text-[8.5px] font-bold text-emerald-700 uppercase">+ Quotas a Receber</p>
                    <p className="text-sm font-black text-emerald-700 font-mono mt-0.5">{formatCurrency(compiledReport.quotasPendentesTotal)}</p>
                  </div>
                  <div className="bg-white p-3 rounded-lg border border-slate-200">
                    <p className="text-[8.5px] font-bold text-red-700 uppercase">− Dívidas a Fornecedores</p>
                    <p className="text-sm font-black text-red-700 font-mono mt-0.5">{formatCurrency(compiledReport.dividasFornecedoresTotal)}</p>
                  </div>
                  <div className={`p-3 rounded-lg border ${compiledReport.posicaoPatrimonial >= 0 ? "bg-blue-600 border-blue-700" : "bg-rose-600 border-rose-700"}`}>
                    <p className="text-[8.5px] font-bold text-white/80 uppercase">= Posição Patrimonial</p>
                    <p className="text-sm font-black text-white font-mono mt-0.5">{formatCurrency(compiledReport.posicaoPatrimonial)}</p>
                  </div>
                </div>

                <div className="space-y-3 pt-1">
                  {/* Discriminada por tipo de dívida (ordinária / extraordinária /
                      outras situações, ex: acerto de quota) — pedido explícito do
                      administrador, para nunca mais mostrar só um valor agregado
                      sem dizer que tipo de dívida é cada um. */}
                  <div className="bg-white rounded-lg border border-slate-200 overflow-hidden">
                    <p className="text-[9px] font-bold text-slate-700 uppercase tracking-wider px-3 pt-3 pb-1.5">
                      Quotas de Condóminos Pendentes ({compiledReport.quotasPendentesPorFracao.length} fração(ões))
                    </p>
                    {compiledReport.quotasPendentesPorFracao.length === 0 ? (
                      <p className="text-[10.5px] text-emerald-700 py-1 px-3 pb-3">Nenhuma fração com quotas em dívida.</p>
                    ) : (
                      <div className="overflow-x-auto">
                        <table className="w-full text-[10.5px] text-left border-collapse">
                          <thead>
                            <tr className="bg-slate-50 border-y border-slate-200 text-slate-600 font-bold">
                              <th className="p-2">Fração</th>
                              <th className="p-2">Proprietário</th>
                              <th className="p-2 text-center">Meses</th>
                              <th className="p-2 text-right">Quota Ordinária</th>
                              <th className="p-2 text-right">Quota Extraord.</th>
                              <th className="p-2 text-right">Outros</th>
                              <th className="p-2 text-right">Total</th>
                            </tr>
                          </thead>
                          <tbody>
                            {compiledReport.quotasPendentesPorFracao.map((f: any) => (
                              <tr key={f.fracao_nome} className="border-b border-slate-100 last:border-0">
                                <td className="p-2 font-bold text-slate-700">{f.fracao_nome}</td>
                                <td className="p-2 text-slate-600 truncate max-w-[160px]">{f.proprietario_nome}</td>
                                <td className="p-2 text-center text-slate-600">{f.nMeses}</td>
                                <td className="p-2 text-right font-mono text-slate-600">{f.ordinaria > 0.005 ? formatCurrency(f.ordinaria) : "—"}</td>
                                <td className="p-2 text-right font-mono text-slate-600">{f.extraordinaria > 0.005 ? formatCurrency(f.extraordinaria) : "—"}</td>
                                <td className="p-2 text-right font-mono text-slate-600">{f.outras > 0.005 ? formatCurrency(f.outras) : "—"}</td>
                                <td className="p-2 text-right font-mono font-bold text-red-700">{formatCurrency(f.valorPendente)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                  <div className="bg-white p-3 rounded-lg border border-slate-200 space-y-1.5">
                    <p className="text-[9px] font-bold text-slate-700 uppercase tracking-wider">
                      Dívidas a Fornecedores Pendentes ({compiledReport.dividasFornecedoresPendentesLista.length})
                    </p>
                    {compiledReport.dividasFornecedoresPendentesLista.length === 0 ? (
                      <p className="text-[10.5px] text-emerald-700 py-1">Nenhuma dívida a fornecedores pendente.</p>
                    ) : compiledReport.dividasFornecedoresPendentesLista.map((d: any, i: number) => (
                      <div key={i} className="flex justify-between text-[10.5px] text-slate-700">
                        <span className="truncate pr-2">{d.fornecedor_nome} — {d.descricao} {d.estado === "Paga Parcialmente" ? "(parcial)" : ""}</span>
                        <span className="font-mono font-bold shrink-0 text-red-700">{formatCurrency(d.valorPendente)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* FINANCIAL SUMMARY BY ACCOUNT — pedido explícito: nunca só
                  um total conjunto, sempre discriminado por conta, cada uma
                  como uma "parte" própria do relatório (Parte 1 = conta
                  principal, Parte 2 = conta poupança, etc.), com o saldo
                  bancário REAL de hoje sempre visível ao lado do fluxo do
                  período — nunca se espera que sejam o mesmo número; o
                  "Resultado Líquido" combinado acima soma as duas contas
                  juntas, por isso nunca bate com o saldo de nenhuma delas a
                  solo (ex: Santander). */}
              <div className="bg-slate-50 p-5 rounded-xl border border-slate-200 space-y-3">
                <span className="text-[10px] font-bold text-slate-600 uppercase tracking-wider block border-b border-slate-200 pb-2">
                  <i className="fa-solid fa-building-columns mr-1 text-indigo-500"></i> Discriminação por Conta Bancária (cada conta é uma parte própria do relatório)
                </span>
                {(!compiledReport.porConta || compiledReport.porConta.length === 0) ? (
                  <p className="text-xs text-slate-600 py-2 text-center">Nenhuma conta bancária registada.</p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
                    {compiledReport.porConta.map((c: any, idx: number) => (
                      <div key={c.id_conta} className="bg-white p-3.5 rounded-xl border border-slate-200 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-[8px] font-black uppercase tracking-wider text-indigo-600 bg-indigo-50 border border-indigo-200 rounded-full px-1.5 py-0.5">
                              Parte {idx + 1} — {c.isPrincipal ? "Conta Principal" : "Conta Poupança"}
                            </span>
                            <p className="text-xs font-black text-slate-800 truncate mt-1">{c.banco}</p>
                            <p className="text-[10px] text-slate-600 truncate">{c.tipo}</p>
                          </div>
                        </div>
                        <div className="bg-slate-50 rounded-lg p-2 flex justify-between items-center">
                          <span className="text-[9px] font-bold text-slate-600 uppercase">Saldo Atual Real (hoje)</span>
                          <span className="text-xs font-black text-slate-800 font-mono">{formatCurrency(c.saldoAtual)}</span>
                        </div>
                        <div className="grid grid-cols-3 gap-2 text-center">
                          <div className="bg-emerald-50/60 p-1.5 rounded-lg">
                            <p className="text-[8.5px] font-bold text-emerald-700 uppercase">Receitas</p>
                            <p className="text-[11px] font-bold text-emerald-600">{formatCurrency(c.receitas)}</p>
                          </div>
                          <div className="bg-red-50/60 p-1.5 rounded-lg">
                            <p className="text-[8.5px] font-bold text-red-700 uppercase">Despesas</p>
                            <p className="text-[11px] font-bold text-red-600">{formatCurrency(c.despesas)}</p>
                          </div>
                          <div className={`p-1.5 rounded-lg ${c.saldoPeriodo >= 0 ? "bg-blue-50/60" : "bg-rose-50"}`}>
                            <p className="text-[8.5px] font-bold uppercase text-slate-700">Result. Período</p>
                            <p className={`text-[11px] font-bold ${c.saldoPeriodo >= 0 ? "text-blue-600" : "text-rose-600"}`}>{formatCurrency(c.saldoPeriodo)}</p>
                          </div>
                        </div>
                        {Object.keys(c.receitasPorCategoria || {}).length > 0 && (
                          <div className="pt-1.5 border-t border-slate-100 space-y-1">
                            <span className="text-[8.5px] font-bold text-slate-600 uppercase tracking-wider">Receitas por Categoria — {c.banco}</span>
                            {Object.entries(c.receitasPorCategoria as Record<string, number>).sort((a, b) => b[1] - a[1]).map(([nome, val]) => (
                              <div key={nome} className="flex justify-between text-[10.5px] text-slate-700">
                                <span className="truncate pr-2">{nome}</span>
                                <span className="font-mono font-bold shrink-0 text-emerald-700">{formatCurrency(val)}</span>
                              </div>
                            ))}
                            {/* Mensalidades pagas adiantadamente referentes ao
                                exercício seguinte — pedido explícito do
                                administrador, para nunca mais ficarem escondidas
                                dentro do total de "Quotas" recebidas, já que não
                                são receita real deste exercício. */}
                            {c.receitaAdiantadaProximoAno > 0.005 && (
                              <div className="flex justify-between text-[10px] bg-amber-50 border border-amber-200 rounded-md px-2 py-1.5 mt-1 gap-2">
                                <span className="text-amber-800 font-semibold leading-tight">
                                  ↳ Inclui mensalidades já pagas referentes a {compiledReport.anoSeguinte} (adiantamento para o exercício seguinte)
                                </span>
                                <span className="font-mono font-bold shrink-0 text-amber-800">{formatCurrency(c.receitaAdiantadaProximoAno)}</span>
                              </div>
                            )}
                          </div>
                        )}
                        {Object.keys(c.despesasPorFornecedor || {}).length > 0 && (
                          <div className="pt-1.5 border-t border-slate-100">
                            <span className="text-[8.5px] font-bold text-slate-600 uppercase tracking-wider block mb-1">Despesas por Fornecedor — {c.banco}</span>
                            <div className="overflow-x-auto rounded-md border border-slate-100">
                              <table className="w-full text-[10px] text-left border-collapse">
                                <thead>
                                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
                                    <th className="p-1.5">Fornecedor</th>
                                    <th className="p-1.5 text-right">Valor</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {Object.entries(c.despesasPorFornecedor as Record<string, number>).sort((a, b) => b[1] - a[1]).map(([nome, val]) => (
                                    <tr key={nome} className="border-b border-slate-100 last:border-0">
                                      <td className="p-1.5 text-slate-700 truncate max-w-[150px]">{nome}</td>
                                      <td className="p-1.5 text-right font-mono font-bold text-slate-800">{formatCurrency(val)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}
                        {Object.keys(c.despesasPorCategoria || {}).length > 0 && (
                          <div className="pt-1.5 border-t border-slate-100">
                            <span className="text-[8.5px] font-bold text-slate-600 uppercase tracking-wider block mb-1">Despesas por Categoria — {c.banco}</span>
                            <div className="overflow-x-auto rounded-md border border-slate-100">
                              <table className="w-full text-[10px] text-left border-collapse">
                                <thead>
                                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
                                    <th className="p-1.5">Categoria</th>
                                    <th className="p-1.5 text-right">Valor</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {Object.entries(c.despesasPorCategoria as Record<string, number>).sort((a, b) => b[1] - a[1]).map(([cat, val]) => (
                                    <tr key={cat} className="border-b border-slate-100 last:border-0">
                                      <td className="p-1.5 text-slate-700">{cat}</td>
                                      <td className="p-1.5 text-right font-mono font-bold text-slate-800">{formatCurrency(val)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* AUTOMATIC GRAPHS SECTION */}
              <div className="bg-slate-50 p-5 rounded-xl border border-slate-200">
                <span className="text-[10px] font-bold text-slate-600 uppercase tracking-wider block border-b border-slate-200 pb-2">
                  <i className="fa-solid fa-chart-column mr-1 text-blue-500"></i> Gráficos de Repartição de Despesas
                </span>
                
                {Object.keys(compiledReport.despesasPorCategoria).length === 0 ? (
                  <p className="text-xs text-slate-600 py-4 text-center">Nenhuma despesa registada neste período para segmentar.</p>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4">
                    {/* Visual Progress bar bars */}
                    <div className="space-y-3">
                      <span className="text-[9px] font-bold text-slate-600 uppercase tracking-wider">Despesas por Categoria</span>
                      {Object.entries(compiledReport.despesasPorCategoria).map(([cat, val]: any) => {
                        const pct = compiledReport.totalDespesas > 0 ? (val / compiledReport.totalDespesas) * 100 : 0;
                        return (
                          <div key={cat} className="space-y-1">
                            <div className="flex justify-between text-[11px] font-medium text-slate-700">
                              <span>{cat}</span>
                              <span className="font-mono font-bold">{formatCurrency(val)} ({pct.toFixed(0)}%)</span>
                            </div>
                            <div className="w-full bg-slate-200 rounded-full h-2">
                              <div className="bg-blue-600 h-2 rounded-full" style={{ width: `${pct}%` }}></div>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* CSS Pie Donut Simulation representation */}
                    <div className="flex flex-col items-center justify-center p-4 border border-slate-200 rounded-lg bg-white">
                      <div className="relative h-24 w-24 rounded-full border-8 border-blue-500 flex items-center justify-center">
                        <div className="text-center">
                          <span className="text-[9px] text-slate-600 uppercase block font-bold tracking-wider">Eficiência</span>
                          <span className="text-xs font-black text-slate-800">
                            {compiledReport.totalReceitas > 0 ? ((1 - compiledReport.totalDespesas / compiledReport.totalReceitas) * 100).toFixed(0) : "100"}%
                          </span>
                        </div>
                      </div>
                      <p className="text-[9px] text-slate-600 mt-3 text-center">
                        Taxa de retenção de capital das receitas de quotas arrecadadas no período de referência.
                      </p>
                    </div>
                  </div>
                )}
              </div>

              {/* RECOMENDAÇÕES — derivadas em tempo real dos números acima
                  (nunca texto genérico), ver gerarRecomendacoes. */}
              <div className="bg-slate-50 p-5 rounded-xl border border-slate-200 space-y-3">
                <span className="text-[10px] font-bold text-slate-600 uppercase tracking-wider block border-b border-slate-200 pb-2">
                  <i className="fa-solid fa-lightbulb mr-1 text-amber-500"></i> Recomendações
                </span>
                <div className="space-y-2 pt-1">
                  {gerarRecomendacoes(compiledReport).map((r, i) => (
                    <div
                      key={i}
                      className={`p-3 rounded-lg text-[11px] leading-relaxed border flex items-start gap-2 ${
                        r.tipo === "alerta" ? "bg-red-50/60 border-red-200 text-red-800" :
                        r.tipo === "positivo" ? "bg-emerald-50/60 border-emerald-200 text-emerald-800" :
                        "bg-blue-50/60 border-blue-200 text-blue-800"
                      }`}
                    >
                      <i className={`fa-solid ${r.tipo === "alerta" ? "fa-triangle-exclamation" : r.tipo === "positivo" ? "fa-circle-check" : "fa-circle-info"} mt-0.5 shrink-0`}></i>
                      <span>{r.texto}</span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Transactions list in report */}
              <div className="space-y-2">
                <span className="text-[10px] font-bold text-slate-600 uppercase tracking-wider block">Detalhe dos Movimentos Consolidados</span>
                <div className="overflow-x-auto border border-slate-100 rounded-xl">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
                        <th className="p-3">Data</th>
                        <th className="p-3">Descrição</th>
                        <th className="p-3">Categoria</th>
                        <th className="p-3 text-right">Valor</th>
                      </tr>
                    </thead>
                    <tbody>
                      {compiledReport.movimentos.map((m: Movimento) => (
                        <tr key={m.id_mov} className="border-b border-slate-100 hover:bg-slate-50/50">
                          <td className="p-3 font-mono text-slate-600">{m.data}</td>
                          <td className="p-3 font-bold text-slate-700">{m.descricao}</td>
                          <td className="p-3 text-slate-600">
                            <span className="px-2 py-0.5 rounded bg-slate-100 text-[10px]">{m.categoria}</span>
                          </td>
                          <td className={`p-3 text-right font-mono font-bold ${m.tipo === "Receita" ? "text-emerald-600" : "text-rose-600"}`}>
                            {m.tipo === "Receita" ? "+" : "-"}{formatCurrency(m.valor)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Identificação da Administração & Assinatura Digital — pedido
                  explícito do administrador, para o relatório de
                  apresentação de contas terminar sempre a identificar quem o
                  emite, com a mesma assinatura (predio.patrimonio.assinatura_admin_base64)
                  já usada em recibos, convocatórias e cartas oficiais. */}
              <div className="border-t-2 border-emerald-600 pt-4 flex flex-wrap items-end justify-between gap-4">
                <div>
                  <span className="text-[10px] font-bold text-slate-600 uppercase tracking-wider block mb-1">
                    <i className="fa-solid fa-stamp mr-1 text-emerald-600"></i> Emissão Oficial da Administração do Condomínio
                  </span>
                  <p className="text-[11px] text-slate-600">Plataforma CondoManager AI — Edifício {predio?.nome || predio?.morada_linha1}</p>
                  <p className="text-[11px] text-slate-600">Emitido em: {new Date().toLocaleString("pt-PT")}</p>
                </div>
                <div className="text-center">
                  <span className="text-[10px] font-bold text-slate-600 uppercase tracking-wider block mb-1">Assinatura da Administração</span>
                  {(predio?.patrimonio as any)?.assinatura_admin_base64 ? (
                    <img src={(predio.patrimonio as any).assinatura_admin_base64} alt="Assinatura digital da administração" className="h-10 mx-auto mix-blend-multiply" />
                  ) : (
                    <div className="h-10 flex items-center justify-center text-[10px] text-slate-400 italic px-2">Assinatura digital não configurada</div>
                  )}
                  <div className="w-44 border-t border-slate-300 mt-1 pt-1">
                    <span className="text-[11px] font-semibold text-slate-700">{loggedUser.nome || "Administrador do Condomínio"}</span>
                  </div>
                </div>
              </div>

              </div>
            </div>
          )}
        </div>
      </div>

      {/* Modal para Filtro Dinâmico de Relatórios PDF */}
      <FiltroRelatoriosPDFModal
        isOpen={isFiltroModalOpen}
        onClose={() => setIsFiltroModalOpen(false)}
        predio={predio}
        fracoes={fracoes}
        movimentos={movimentos}
        avisos={avisos}
      />
    </div>
  );
}
