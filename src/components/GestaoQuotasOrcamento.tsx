import React, { useEffect, useMemo, useState } from "react";
import {
  Calculator,
  Landmark,
  FileText,
  CheckCircle2,
  AlertTriangle,
  Download,
  CreditCard,
  Layers,
  Save,
  FileSignature,
  HardHat
} from "lucide-react";
import { Predio, Fracao, Aviso, LoggedUser, Documento, RevisaoOrcamento, OrcamentoPrevisional, RubricaDespesaPrevista, Conta, Movimento, Reuniao } from "../types";
import type { ObraExtraordinaria } from "./GestaoManutencaoIntervencoes";
import { jsPDF } from "jspdf";
import { formatDatePT, formatQuotaReceiptNumber, parseValorMonetario, escolherIbanContaPorTipo, gerarReferenciaBR23E, exportarBalanceteMapaAnualXLS, exportarQuotasOrdinariasFCRXLS, exportToXLS, calcularRatesPredio, calcularQuotaOrdinariaFracao, isLojaExterior, generateAndDownloadPdf, mesReferenciaAviso, ehDividaAvulsaAnterior } from "../utils";
import { downloadOfficialReceiptPDF } from "../utils/receiptGenerator";
import { MoneyInput } from "./MoneyInput";
import { AccordionSection } from "./AccordionSection";
import { ColumnFilterDropdown } from "./ColumnFilterDropdown";
import { isSupabaseConfigured } from "@/lib/supabaseClient";
import {
  dbUpdate,
  dbDelete,
  dbInsert,
  dbInsertComDetalhe,
  dbSelect,
  saveAvisosToSupabase,
  saveContaToSupabase,
  ajustarSaldoContaReal,
  saveMovimentoToSupabase,
  registarLogAuditoria,
  fetchRevisoesOrcamentoFromSupabase,
  saveRevisaoOrcamentoToSupabase,
  deleteRevisaoOrcamentoFromSupabase,
  orcamentoVigente,
  fetchOrcamentosPrevisionaisFromSupabase,
  saveOrcamentoPrevisionalToSupabase,
  saveConfiguracaoQuotasToSupabase,
  fetchObrasExtraFromSupabase
} from "../lib/supabaseService";

interface GestaoQuotasOrcamentoProps {
  predio: Predio;
  fracoes: Fracao[];
  avisos: Aviso[];
  setAvisos: React.Dispatch<React.SetStateAction<Aviso[]>>;
  contas: Conta[];
  setContas: React.Dispatch<React.SetStateAction<Conta[]>>;
  movements: Movimento[];
  setMovements: React.Dispatch<React.SetStateAction<Movimento[]>>;
  documentos?: Documento[];
  setDocumentos?: React.Dispatch<React.SetStateAction<Documento[]>>;
  loggedUser: LoggedUser;
  reunioes?: Reuniao[];
  onVoltarRelatorios?: () => void;
}

// Fusão de "Cálculo e Emissão de Quotas" (CalculoQuotas.tsx) + "Emissão de
// Avisos e Orçamentos" (GestaoEmissao.tsx) num único ecrã por acordeão — os
// dois ficheiros originais ficam intactos no repositório (nada foi apagado),
// só deixam de ser usados no menu, que passa a apontar só para aqui.
export function GestaoQuotasOrcamento({
  predio,
  fracoes,
  avisos,
  setAvisos,
  contas,
  setContas,
  movements,
  setMovements,
  documentos,
  setDocumentos,
  loggedUser,
  reunioes = [],
  onVoltarRelatorios
}: GestaoQuotasOrcamentoProps) {
  const predioFracoes = useMemo(() => fracoes.filter((f) => f.id_predio === predio.id_predio), [fracoes, predio.id_predio]);
  const predioContas = useMemo(() => contas.filter((c) => c.id_predio === predio.id_predio), [contas, predio.id_predio]);
  const predioAvisos = useMemo(() => avisos.filter((a) => a.id_predio === predio.id_predio), [avisos, predio.id_predio]);

  const totalPermilagem = useMemo(
    () => predioFracoes.reduce((acc, curr) => acc + (Number(curr.permilagem) || 0), 0),
    [predioFracoes]
  );

  // ===========================================================================
  // BLOCO 1 — Orçamento Anual & Adendas (de GestaoEmissao.tsx)
  // ===========================================================================
  const atasEmitidas = reunioes.filter(r => r.id_predio === predio.id_predio && (r.numero_ata || r.ata)).sort((a, b) => b.data.localeCompare(a.data));
  const [orcamentoAnual, setOrcamentoAnual] = useState(() => {
    const guardado = (predio.patrimonio as any)?.orcamento_anual;
    return guardado ? String(guardado) : "";
  });
  const [mes, setMes] = useState("Janeiro");
  const [anoEmissao, setAnoEmissao] = useState(String(new Date().getFullYear()));

  // Reagia só a "mudar de prédio" (predio.id_predio), nunca ao valor do
  // orçamento em si mudar dentro do MESMO prédio — por isso, depois de uma
  // correção na base de dados (ex: eliminar uma adenda), este campo ficava
  // "congelado" no valor antigo desde que a página carregou, e qualquer
  // ação que gravasse este campo (ex: "Emitir Quotas em Lote") voltava a
  // escrever esse valor antigo por cima da correção. Reage agora ao valor
  // real guardado, não só ao prédio.
  const orcamentoAnualGuardadoReal = (predio.patrimonio as any)?.orcamento_anual;
  useEffect(() => {
    setOrcamentoAnual(orcamentoAnualGuardadoReal ? String(orcamentoAnualGuardadoReal) : "");
  }, [predio.id_predio, orcamentoAnualGuardadoReal]);

  const persistirOrcamentoNoSupabase = async (valor: number) => {
    if (!isSupabaseConfigured) return;
    try {
      await dbUpdate("predios", { patrimonio: { ...(predio.patrimonio || {}), orcamento_anual: valor } }, [["id_predio", "eq", predio.id_predio]]);
    } catch (err) {
      console.warn("[Supabase] Erro ao guardar orçamento anual:", err);
    }
  };

  // Guarda o valor ANTES de qualquer revisão (só na primeira vez, nunca
  // reescreve um já guardado) — sem isto, ao aplicar uma revisão o valor
  // original ficava perdido (sobrescrito no mesmo campo orcamento_anual), e
  // ao eliminar a última revisão que restava não havia para onde voltar.
  const persistirOrcamentoBaseSeNecessario = async () => {
    if ((predio.patrimonio as any)?.orcamento_anual_base !== undefined) return;
    const valorAtual = Number((predio.patrimonio as any)?.orcamento_anual) || 0;
    if (!valorAtual || !isSupabaseConfigured) return;
    try {
      await dbUpdate("predios", { patrimonio: { ...(predio.patrimonio || {}), orcamento_anual_base: valorAtual } }, [["id_predio", "eq", predio.id_predio]]);
    } catch (err) {
      console.warn("[Supabase] Erro ao guardar orçamento base:", err);
    }
  };

  const [revisoesOrcamento, setRevisoesOrcamento] = useState<RevisaoOrcamento[]>([]);
  const [novaRevisaoValor, setNovaRevisaoValor] = useState("");
  const [novaRevisaoData, setNovaRevisaoData] = useState(() => new Date().toISOString().split("T")[0]);
  const [novaRevisaoAssembleia, setNovaRevisaoAssembleia] = useState(false);
  const [novaRevisaoMotivo, setNovaRevisaoMotivo] = useState("");
  const [novaRevisaoAtaId, setNovaRevisaoAtaId] = useState("");

  useEffect(() => {
    fetchRevisoesOrcamentoFromSupabase(predio.id_predio).then(r => setRevisoesOrcamento(r || []));
  }, [predio.id_predio]);

  const revisaoEmVigor = orcamentoVigente(revisoesOrcamento);

  // ORÇAMENTO PREVISIONAL — rascunho justificativo do próximo exercício
  // (despesas fixas previstas + fundo de maneio + FCR), que antecede a
  // Adenda/Revisão formal acima. Pedido explícito do administrador: "temos
  // de ter um relatório das previsões de despesas fixas, fundo maneio,
  // receitas etc" para justificar aos condóminos o valor do orçamento anual
  // antes da assembleia — não é gerado por IA, é 100% determinístico a
  // partir de valores reais confirmados pelo próprio administrador.
  const [orcamentosPrevisionais, setOrcamentosPrevisionais] = useState<OrcamentoPrevisional[]>([]);
  const [opAnoExercicio, setOpAnoExercicio] = useState(() => String(new Date().getFullYear() + 1));
  const [opReceitaPrevista, setOpReceitaPrevista] = useState("");
  const [opDespesasFixas, setOpDespesasFixas] = useState<RubricaDespesaPrevista[]>([
    { categoria: "Elevadores (contrato de manutenção)", valor_anual: 1600 },
    { categoria: "Eletricidade (partes comuns)", valor_anual: 1380 },
    { categoria: "Comunicações (NOWO)", valor_anual: 95.88 },
    { categoria: "Limpezas", valor_anual: 1080 },
    { categoria: "Despesas Bancárias", valor_anual: 84 },
    { categoria: "Manutenção de Extintores", valor_anual: 12.30 }
  ]);
  const [opFundoManeio, setOpFundoManeio] = useState("1000");
  const [opObservacoes, setOpObservacoes] = useState("");
  const [opAtaId, setOpAtaId] = useState("");
  const [opAGravar, setOpAGravar] = useState(false);

  useEffect(() => {
    fetchOrcamentosPrevisionaisFromSupabase(predio.id_predio).then(r => setOrcamentosPrevisionais(r || []));
  }, [predio.id_predio]);

  const opExistente = orcamentosPrevisionais.find(o => String(o.ano_exercicio) === opAnoExercicio) || null;

  // Carrega o rascunho já guardado para o ano escolhido, se existir.
  useEffect(() => {
    if (!opExistente) return;
    setOpReceitaPrevista(String(opExistente.receita_prevista));
    if (opExistente.despesas_fixas.length > 0) setOpDespesasFixas(opExistente.despesas_fixas);
    setOpFundoManeio(String(opExistente.fundo_maneio_previsto));
    setOpObservacoes(opExistente.observacoes || "");
    setOpAtaId(opExistente.id_reuniao_ata || "");
  }, [opExistente?.id_orcamento]);

  // Sugestão de Receita Prevista = soma real das quotas (Ordinária + FCR) de
  // todas as frações no mês mais recente já emitido, × 12 — a mesma lógica
  // de "quota realmente em vigor" do Mapa de Pagamentos (FinanceiroAvancado),
  // em vez de recalcular pela fórmula de permilagem (que pode já não bater
  // certo com correções individuais aplicadas fração a fração).
  const receitaPrevistaSugerida = useMemo(() => {
    const porFracaoMes: Record<string, { soma: number; ts: number }> = {};
    avisos.forEach(a => {
      if (a.id_predio !== predio.id_predio) return;
      if (ehDividaAvulsaAnterior(a)) return;
      if (String(a.tipo || "").includes("Extraordinária")) return;
      const dRef = mesReferenciaAviso(a);
      if (isNaN(dRef.getTime())) return;
      const chave = `${a.id_fracao}|${dRef.getFullYear()}-${dRef.getMonth()}`;
      const existente = porFracaoMes[chave];
      if (!existente) porFracaoMes[chave] = { soma: Number(a.valor || 0), ts: dRef.getTime() };
      else existente.soma += Number(a.valor || 0);
    });
    const maisRecentePorFracao: Record<string, { valor: number; ts: number }> = {};
    Object.entries(porFracaoMes).forEach(([chave, info]) => {
      const idFracao = chave.split("|")[0];
      if (!maisRecentePorFracao[idFracao] || info.ts > maisRecentePorFracao[idFracao].ts) {
        maisRecentePorFracao[idFracao] = { valor: Math.round(info.soma * 100) / 100, ts: info.ts };
      }
    });
    const somaMensal = Object.values(maisRecentePorFracao).reduce((s, v) => s + v.valor, 0);
    return Math.round(somaMensal * 12 * 100) / 100;
  }, [avisos, predio.id_predio]);

  useEffect(() => {
    if (!opExistente && !opReceitaPrevista && receitaPrevistaSugerida > 0) {
      setOpReceitaPrevista(String(receitaPrevistaSugerida));
    }
  }, [opExistente, receitaPrevistaSugerida]);

  const opReceitaPrevistaNum = parseValorMonetario(opReceitaPrevista) || 0;
  const opFundoManeioNum = parseValorMonetario(opFundoManeio) || 0;
  const opTotalDespesasFixas = Math.round(opDespesasFixas.reduce((s, r) => s + (Number(r.valor_anual) || 0), 0) * 100) / 100;
  const opFcrPrevisto = Math.round(opReceitaPrevistaNum * 0.1 * 100) / 100;
  const opQuotaOrdinariaDisponivel = Math.round((opReceitaPrevistaNum - opFcrPrevisto) * 100) / 100;
  const opTotalDespesasPrevistas = Math.round((opTotalDespesasFixas + opFundoManeioNum) * 100) / 100;
  const opSaldoPrevisto = Math.round((opQuotaOrdinariaDisponivel - opTotalDespesasPrevistas) * 100) / 100;

  const handleAlterarRubricaOp = (idx: number, campo: "categoria" | "valor_anual", valor: string) => {
    setOpDespesasFixas(prev => prev.map((r, i) => i === idx ? { ...r, [campo]: campo === "valor_anual" ? (parseValorMonetario(valor) || 0) : valor } : r));
  };
  const handleAdicionarRubricaOp = () => setOpDespesasFixas(prev => [...prev, { categoria: "", valor_anual: 0 }]);
  const handleRemoverRubricaOp = (idx: number) => setOpDespesasFixas(prev => prev.filter((_, i) => i !== idx));

  const handleGravarOrcamentoPrevisional = async (estadoFinal: "rascunho" | "aprovado_assembleia") => {
    if (!opReceitaPrevista || opReceitaPrevistaNum <= 0) return alert("Indique a Receita Prevista (Quota + Fundo de Reserva).");
    if (estadoFinal === "aprovado_assembleia" && !opAtaId) return alert("Escolhe a Ata da assembleia para aprovar este orçamento.");
    setOpAGravar(true);
    const anoNum = Number(opAnoExercicio) || new Date().getFullYear() + 1;
    const idOrcamento = opExistente?.id_orcamento || "orc-prev-" + Date.now();
    const novo: OrcamentoPrevisional = {
      id_orcamento: idOrcamento,
      id_predio: predio.id_predio,
      ano_exercicio: anoNum,
      receita_prevista: opReceitaPrevistaNum,
      despesas_fixas: opDespesasFixas.filter(r => r.categoria.trim() && r.valor_anual > 0),
      fundo_maneio_previsto: opFundoManeioNum,
      fcr_previsto: opFcrPrevisto,
      percentagem_fcr: 10,
      observacoes: opObservacoes || undefined,
      estado: estadoFinal,
      id_reuniao_ata: opAtaId || undefined
    };
    const ok = await saveOrcamentoPrevisionalToSupabase(novo);
    if (!ok) {
      setOpAGravar(false);
      return alert("❌ Não foi possível gravar a previsão de orçamento no Supabase.");
    }
    setOrcamentosPrevisionais(prev => prev.some(o => o.id_orcamento === idOrcamento) ? prev.map(o => o.id_orcamento === idOrcamento ? novo : o) : [...prev, novo]);
    registarLogAuditoria(
      "Financeira",
      estadoFinal === "aprovado_assembleia" ? "Aprovou a previsão de orçamento em assembleia" : "Gravou um rascunho da previsão de orçamento",
      predio.id_predio,
      loggedUser,
      `Exercício ${anoNum}: receita prevista ${novo.receita_prevista.toFixed(2)} €`
    );

    if (estadoFinal === "aprovado_assembleia") {
      const dataVigenciaAlvo = `${anoNum}-01-01`;
      const revisaoExistente = revisoesOrcamento.find(r => r.data_vigencia === dataVigenciaAlvo);
      const ataSelecionada = atasEmitidas.find(r => r.id_reuniao === opAtaId);
      const motivoRevisao = ataSelecionada
        ? `Ata ${ataSelecionada.numero_ata || "s/nº"} — ${ataSelecionada.tema} (${formatDatePT(ataSelecionada.data)}) — Previsão de Orçamento para o Ano ${anoNum}`
        : `Previsão de Orçamento para o Ano ${anoNum}`;
      const novaRevisao: RevisaoOrcamento = {
        id_revisao: revisaoExistente?.id_revisao || "rev-" + Date.now(),
        id_predio: predio.id_predio,
        valor: opReceitaPrevistaNum,
        data_vigencia: dataVigenciaAlvo,
        aprovado_em_assembleia: true,
        motivo: motivoRevisao,
        id_reuniao_ata: opAtaId || undefined
      };
      const okRevisao = await saveRevisaoOrcamentoToSupabase(novaRevisao);
      if (okRevisao) {
        setRevisoesOrcamento(prev => revisaoExistente ? prev.map(r => r.id_revisao === novaRevisao.id_revisao ? novaRevisao : r) : [...prev, novaRevisao]);
      } else {
        alert("⚠️ A previsão de orçamento foi gravada, mas não foi possível criar/atualizar automaticamente a Adenda em 'Adendas & Revisões'. Regista-a manualmente.");
      }
    }
    setOpAGravar(false);
    alert(estadoFinal === "aprovado_assembleia" ? "✅ Previsão de orçamento aprovada e adenda registada/atualizada." : "✅ Rascunho da previsão de orçamento gravado.");
  };

  const handleExportarOrcamentoPrevisionalPDF = () => {
    const anoNum = Number(opAnoExercicio) || new Date().getFullYear() + 1;
    const sections: { heading?: string; content: string | string[] }[] = [
      {
        heading: "Resumo da Previsão de Orçamento",
        content: [
          `Receita Prevista (Quota Ordinária + Fundo de Reserva): ${opReceitaPrevistaNum.toFixed(2)} €/ano`,
          `Quota Ordinária Disponível para Despesas Correntes (90%): ${opQuotaOrdinariaDisponivel.toFixed(2)} €/ano`,
          `Fundo Comum de Reserva Previsto (10%): ${opFcrPrevisto.toFixed(2)} €/ano`,
          `Total de Despesas Fixas Previstas: ${opTotalDespesasFixas.toFixed(2)} €/ano`,
          `Fundo de Maneio Previsto: ${opFundoManeioNum.toFixed(2)} €/ano`,
          `Saldo Previsto: ${opSaldoPrevisto.toFixed(2)} €/ano`
        ]
      },
      {
        heading: "Despesas Fixas Previstas",
        content: opDespesasFixas.filter(r => r.categoria.trim()).map(r => `${r.categoria}: ${Number(r.valor_anual).toFixed(2)} €/ano`)
      },
      {
        heading: "Fundo de Maneio Previsto",
        content: `${opFundoManeioNum.toFixed(2)} €/ano reservados para despesas variáveis e esporádicas (ex: correspondência, taxas de registo, pequenas reparações pontuais) não incluídas nas despesas fixas acima.`
      },
      {
        heading: "Cálculo do Fundo Comum de Reserva (FCR)",
        content: `10% da receita total prevista (${opReceitaPrevistaNum.toFixed(2)} €) é destinado ao Fundo Comum de Reserva ao longo do exercício, totalizando ${opFcrPrevisto.toFixed(2)} €/ano, nos termos do Decreto-Lei 268/94.`
      },
      {
        heading: "Conclusão e Recomendação",
        content: opSaldoPrevisto >= 0
          ? `Com as despesas fixas e o fundo de maneio previstos, estima-se um saldo positivo de ${opSaldoPrevisto.toFixed(2)} €/ano face à quota ordinária disponível. Recomenda-se a aprovação do orçamento anual em ${opReceitaPrevistaNum.toFixed(2)} €.`
          : `Com as despesas fixas e o fundo de maneio previstos, estima-se um saldo NEGATIVO de ${Math.abs(opSaldoPrevisto).toFixed(2)} €/ano — recomenda-se rever o valor da quota para o próximo exercício antes da aprovação em assembleia.`
      },
      opObservacoes ? { heading: "Observações da Administração", content: opObservacoes } : null
    ].filter(Boolean) as { heading?: string; content: string | string[] }[];

    generateAndDownloadPdf(
      `Previsão de Orçamento para o Ano ${anoNum}`,
      sections,
      `Previsao_Orcamento_${anoNum}_${predio.nome.replace(/\s+/g, "_")}`,
      [
        { label: "Edifício", value: predio.nome },
        { label: "Exercício", value: String(anoNum) },
        { label: "Estado", value: opExistente?.estado === "aprovado_assembleia" ? "Aprovado em Assembleia" : "Rascunho — Sujeito a Aprovação em Assembleia" }
      ],
      { predio, administradorNome: loggedUser.nome }
    );
  };

  // Correção manual por fração + aplicação retroativa de uma revisão —
  // antes, uma revisão ao orçamento só mudava o "orçamento anual" guardado,
  // nunca recalculava os avisos já emitidos (pendentes ficavam com o valor
  // antigo, e quem já tinha pago um mês à quota antiga nunca via cobrada a
  // diferença). Guarda-se num Record (fracaoId -> valor em texto) para
  // permitir corrigir o valor calculado de qualquer fração à mão antes de
  // aplicar, e ainda aplicar regras em lote (ex: "+5€ em todas as frações").
  const [overridesQuotaFracao, setOverridesQuotaFracao] = useState<Record<string, string>>({});
  const [regraLoteTipoAlvo, setRegraLoteTipoAlvo] = useState<string>("todas");
  const [regraLoteDelta, setRegraLoteDelta] = useState<string>("");
  const [regraLotePercent, setRegraLotePercent] = useState<string>("");
  const [criarDiferencaMesesPagos, setCriarDiferencaMesesPagos] = useState(true);
  const [enviarEmailRevisao, setEnviarEmailRevisao] = useState(true);
  const [aAplicarRevisao, setAAplicarRevisao] = useState(false);
  const [editingRevisaoId, setEditingRevisaoId] = useState<string | null>(null);

  // Estado elevado das 3 secções/sub-secções do acordeão só para os
  // atalhos abaixo poderem forçá-las a abrir e fazer scroll até elas a
  // partir do ponto 1 (Orçamento Anual) — pedido explícito do administrador
  // para não ter de ir caçar manualmente a tabela de cálculo lá em baixo.
  const [secao2Aberta, setSecao2Aberta] = useState(false);
  const [subSecao21Aberta, setSubSecao21Aberta] = useState(false);
  const [subSecao22Aberta, setSubSecao22Aberta] = useState(false);
  const abrirTabelaCalculoOrdinaria = () => {
    setSecao2Aberta(true);
    setSubSecao21Aberta(true);
    setTimeout(() => document.getElementById("subseccao-2-1-tabela-calculo")?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
  };
  const abrirTabelaCalculoExtra = () => {
    setSecao2Aberta(true);
    setSubSecao22Aberta(true);
    setTimeout(() => document.getElementById("subseccao-2-2-tabela-extra")?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
  };

  const handleIniciarEdicaoRevisao = (r: RevisaoOrcamento) => {
    setEditingRevisaoId(r.id_revisao);
    setNovaRevisaoValor(String(r.valor));
    setNovaRevisaoData(r.data_vigencia);
    setNovaRevisaoAssembleia(r.aprovado_em_assembleia);
    setNovaRevisaoAtaId(r.id_reuniao_ata || "");
    setNovaRevisaoMotivo(r.id_reuniao_ata ? "" : (r.motivo || ""));
  };

  const handleCancelarEdicaoRevisao = () => {
    setEditingRevisaoId(null);
    setNovaRevisaoValor("");
    setNovaRevisaoMotivo("");
    setNovaRevisaoAssembleia(false);
    setNovaRevisaoAtaId("");
  };

  const handleAddRevisaoOrcamento = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loggedUser.role !== "ADMIN" && loggedUser.role !== "EMPRESA_GESTORA") {
      return alert("Apenas administradores podem registar revisões ao orçamento!");
    }
    if (!novaRevisaoValor || !novaRevisaoData) return alert("Preencha o novo valor e a data de vigência.");
    const novoValorRevisao = parseValorMonetario(novaRevisaoValor);
    if (novoValorRevisao <= 0) return alert("Indique um valor válido para a revisão do orçamento.");

    const ataSelecionada = atasEmitidas.find(r => r.id_reuniao === novaRevisaoAtaId);
    const motivoFinal = ataSelecionada
      ? `Ata ${ataSelecionada.numero_ata || "s/nº"} — ${ataSelecionada.tema} (${formatDatePT(ataSelecionada.data)})${novaRevisaoMotivo ? ` — ${novaRevisaoMotivo}` : ""}`
      : (novaRevisaoMotivo || undefined);

    const nova: RevisaoOrcamento = {
      id_revisao: editingRevisaoId || "rev-" + Date.now(),
      id_predio: predio.id_predio,
      valor: novoValorRevisao,
      data_vigencia: novaRevisaoData,
      aprovado_em_assembleia: novaRevisaoAssembleia || Boolean(ataSelecionada),
      motivo: motivoFinal,
      id_reuniao_ata: ataSelecionada?.id_reuniao || undefined
    };
    const ok = await saveRevisaoOrcamentoToSupabase(nova);
    if (!ok) return alert("❌ Não foi possível gravar a revisão no Supabase. Tente novamente.");

    const novaLista = editingRevisaoId
      ? revisoesOrcamento.map(r => r.id_revisao === editingRevisaoId ? nova : r)
      : [nova, ...revisoesOrcamento];
    setRevisoesOrcamento(novaLista);
    registarLogAuditoria("Financeira", editingRevisaoId ? "Editou uma revisão ao orçamento anual" : "Registou uma revisão ao orçamento anual", predio.id_predio, loggedUser, `Novo valor: ${nova.valor.toFixed(2)} € a partir de ${formatDatePT(nova.data_vigencia)}`);
    setEditingRevisaoId(null);

    const maisRecenteVigente = orcamentoVigente(novaLista);
    if (maisRecenteVigente && maisRecenteVigente.id_revisao === nova.id_revisao) {
      await persistirOrcamentoBaseSeNecessario();
      setOrcamentoAnual(String(nova.valor));
      await persistirOrcamentoNoSupabase(nova.valor);
    }

    // Não se limpa novaRevisaoValor/novaRevisaoData — é exatamente o que
    // mantém visível, logo a seguir, a tabela "Aplicar Revisão às Quotas por
    // Fração" (correção manual + regras em lote + aplicar). Antes limpava-se
    // logo o campo e a tabela desaparecia no mesmo instante em que a revisão
    // era registada, sem dar tempo a corrigir nenhuma fração nem a aplicar
    // nada — o administrador ficava sem conseguir terminar o processo.
    setNovaRevisaoMotivo("");
    setNovaRevisaoAssembleia(false);
    setNovaRevisaoAtaId("");
    alert(
      (maisRecenteVigente?.id_revisao === nova.id_revisao
        ? "✅ Revisão registada e já aplicada — o orçamento anual em vigor foi atualizado."
        : "✅ Revisão registada — entra em vigor automaticamente em " + formatDatePT(nova.data_vigencia) + ".")
      + "\n\nConfira/corrija agora o valor de cada fração na tabela abaixo e clique em \"Aplicar Revisão\" para relançar as quotas."
    );
  };

  const handleRemoverRevisaoOrcamento = async (revisao: RevisaoOrcamento) => {
    if (!window.confirm(`Eliminar a revisão de ${revisao.valor.toFixed(2)} € (vigência ${formatDatePT(revisao.data_vigencia)})?`)) return;
    const ok = await deleteRevisaoOrcamentoFromSupabase(revisao.id_revisao);
    if (!ok) return alert("❌ Não foi possível eliminar a revisão no Supabase.");
    const novaLista = revisoesOrcamento.filter(r => r.id_revisao !== revisao.id_revisao);
    setRevisoesOrcamento(novaLista);

    // Eliminar QUALQUER revisão recalcula sempre o orçamento anual a partir
    // do que sobra — antes só o fazia quando a eliminada era exatamente a
    // "revisão em vigor" (por data), o que nunca disparava em casos reais
    // com datas futuras/de teste, deixando o valor preso no da revisão já
    // apagada. Usa a vigente por data; se não houver nenhuma vigente (ex:
    // todas com data futura), usa a mais recente da lista como aproximação
    // — mais correto do que ficar parado num valor de uma revisão que já
    // não existe.
    const novaVigente = orcamentoVigente(novaLista)
      || [...novaLista].sort((a, b) => b.data_vigencia.localeCompare(a.data_vigencia))[0]
      || null;
    if (novaVigente) {
      setOrcamentoAnual(String(novaVigente.valor));
      await persistirOrcamentoNoSupabase(novaVigente.valor);
      alert(`✅ Revisão eliminada. O orçamento anual voltou a ${novaVigente.valor.toFixed(2)} € (revisão anterior).`);
    } else {
      // Já não sobra nenhuma revisão — volta ao valor guardado ANTES de
      // qualquer revisão ter sido aplicada (orcamento_anual_base), em vez
      // de deixar o campo parado no último valor de uma revisão já apagada.
      const base = Number((predio.patrimonio as any)?.orcamento_anual_base);
      if (base > 0) {
        setOrcamentoAnual(String(base));
        await persistirOrcamentoNoSupabase(base);
        alert(`✅ Revisão eliminada. O orçamento anual voltou ao valor original de ${base.toFixed(2)} €.`);
      } else {
        alert("✅ Revisão eliminada. Não há mais nenhuma revisão registada nem valor original guardado — confirme/corrija manualmente o Orçamento Anual.");
      }
    }
  };

  const MESES_INDEX: Record<string, number> = {
    "Janeiro": 0, "Fevereiro": 1, "Março": 2, "Abril": 3, "Maio": 4, "Junho": 5,
    "Julho": 6, "Agosto": 7, "Setembro": 8, "Outubro": 9, "Novembro": 10, "Dezembro": 11
  };

  const gerarOrcamentoMensal = (e: React.FormEvent) => {
    e.preventDefault();
    if (loggedUser.role !== 'ADMIN' && loggedUser.role !== 'EMPRESA_GESTORA') {
      return alert("Apenas administradores podem emitir quotas!");
    }
    if (!orcamentoAnual) return alert("Preencha o Orçamento Anual!");
    const orcamentoAnualNum = parseValorMonetario(orcamentoAnual);
    if (orcamentoAnualNum <= 0) return alert("Indique um valor válido para o Orçamento Anual!");
    const anoNum = parseInt(anoEmissao, 10);
    if (!anoNum || anoNum < 2000) return alert("Indique um ano de emissão válido!");

    persistirOrcamentoNoSupabase(orcamentoAnualNum);

    const d = new Date();
    const dataDoc = d.toISOString().split('T')[0];
    const mesIdx = MESES_INDEX[mes] ?? 0;
    const vencimento = `${anoNum}-${String(mesIdx + 1).padStart(2, "0")}-08`;
    // Fórmula de rateio partilhada (ver calcularRatesPredio em utils.ts) —
    // orcamentoAnualNum ainda não está refletido em predio.patrimonio aqui
    // (persistirOrcamentoNoSupabase acima é assíncrono), por isso passa-se
    // explicitamente em vez de confiar no valor (ainda antigo) do prop.
    const { rateNormal, rateLoja } = calcularRatesPredio(
      { ...predio, patrimonio: { ...predio.patrimonio, orcamento_anual: orcamentoAnualNum } as any },
      predioFracoes
    );

    // Mês/ano desta emissão, para o guarda de duplicados abaixo (comparação
    // por mês de vencimento, não pela data exata — os planos "pagos
    // adiantadamente" costumam ter o vencimento no dia 1, e a emissão
    // manual normal no dia 8).
    const mesAnoEmissao = vencimento.slice(0, 7); // "YYYY-MM"

    const novosAvisos: Aviso[] = [];
    let fracoesJaPagasIgnoradas = 0;
    predioFracoes.forEach(f => {
      // Guarda contra duplicados: se esta fração já tem uma Quota Ordinária
      // PAGA com vencimento no mesmo mês (ex: coberta por um plano de
      // pagamento adiantado/"dividido" criado à parte), não gera aqui mais
      // um aviso Pendente para o mesmo mês — era exatamente isto que estava
      // a criar dívida fantasma (frações como a P, B e F apareciam como
      // "Pendente" já depois de terem pago o ano inteiro adiantado).
      const jaPagaEsteMes = avisos.some(
        (a) => a.id_fracao === f.id_fracao && a.tipo === "Quota Ordinária" && a.estado === "Pago" && (a.vencimento || "").slice(0, 7) === mesAnoEmissao
      );
      if (jaPagaEsteMes) {
        fracoesJaPagasIgnoradas++;
        return;
      }

      const orcamentoMensalProporcional = f.permilagem * (isLojaExterior(f) ? rateLoja : rateNormal);

      const valorOrdinario = Math.round((orcamentoMensalProporcional * 0.9) * 100) / 100;
      const valorFCR = Math.round((orcamentoMensalProporcional * 0.1) * 100) / 100;
      const valorTotal = Math.round((valorOrdinario + valorFCR) * 100) / 100;

      const idAviso = "av-" + Date.now() + "-" + Math.floor(1000 + Math.random() * 9000);

      novosAvisos.push({
        id_aviso: idAviso,
        id_predio: predio.id_predio,
        id_fracao: f.id_fracao,
        tipo: "Quota Ordinária",
        data: dataDoc,
        vencimento,
        descricao: `Quota de Condomínio (Ordinária + Fundo de Reserva) - ${mes} / ${anoNum}`,
        valor: valorTotal,
        valor_fundo_reserva: valorFCR,
        estado: "Pendente",
        proprietario_nome: f.proprietario?.nome,
        proprietario_nif: f.proprietario?.nif
      });
    });

    setAvisos([...avisos, ...novosAvisos]);
    saveAvisosToSupabase(novosAvisos).catch(console.error);
    registarLogAuditoria(
      "Financeira",
      `Emitiu ${novosAvisos.length} notas de cobrança (Quota + FCR juntos) - ${mes}/${anoNum}`,
      predio.id_predio,
      loggedUser
    );

    if (setDocumentos) {
      const novosDocs: Documento[] = novosAvisos.map(a => {
        const frac = fracoes.find(f => f.id_fracao === a.id_fracao);
        return {
          id_doc: "doc-nc-" + a.id_aviso,
          id_predio: predio.id_predio,
          nome: `Nota_Cobranca_${a.id_aviso.toUpperCase()}_Fracao_${frac?.fracao_nome || "A"}.pdf`,
          tipo: "Nota de Cobrança",
          data_upload: dataDoc,
          tamanho: "280 KB",
          categoria: "Pasta Paga. Quotas",
          sub_pasta: "Notas de cobrança",
          descricao: `Nota de cobrança para ${a.descricao} - Fração ${frac?.fracao_nome}`,
          visibilidade: "Público",
          autor: loggedUser.nome || "Administração",
          tema: "Pasta Paga. Quotas",
          ano: dataDoc.substring(0, 4),
          tipo_arquivo: "documento",
          relevancia_perfis: ["ADMIN", "EMPRESA_GESTORA", "USER", "CONTABILISTA"]
        };
      });
      setDocumentos(prev => [...prev, ...novosDocs]);
    }

    if (novosAvisos.length === 0) {
      alert(`Todas as frações já têm a Quota Ordinária de ${mes}/${anoNum} como Paga — não foi criado nenhum aviso novo, para não gerar dívida duplicada.`);
    } else {
      alert(
        `Foram gerados e emitidos com sucesso ${novosAvisos.length} avisos de cobrança para ${mes}/${anoNum}! Arquivados na Pasta Paga. Quotas.` +
        (fracoesJaPagasIgnoradas > 0 ? `\n\n${fracoesJaPagasIgnoradas} fração(ões) já tinham este mês Pago e foram ignoradas, para não duplicar.` : "")
      );
    }
  };

  // ===========================================================================
  // BLOCO 2 — Cálculo de Quotas por Fração (de CalculoQuotas.tsx)
  // ===========================================================================
  const orcamentoRegular = String(Math.round(((Number((predio.patrimonio as any)?.orcamento_anual) || 0) / 12) * 100) / 100);
  const [dataLimiteRegular, setDataLimiteRegular] = useState<string>(() => {
    const d = new Date();
    d.setDate(8);
    d.setMonth(d.getMonth() + 1);
    return d.toISOString().split("T")[0];
  });
  const [contaOrdinariaId, setContaOrdinariaId] = useState<string>(() => {
    const ord = predioContas.find((c) => c.tipo === "Ordem" || c.tipo === "DO" || c.is_principal);
    return ord ? ord.id_conta : predioContas[0]?.id_conta || "";
  });

  const [orcamentoExtra, setOrcamentoExtra] = useState<string>("");
  const [numPrestacoesExtra, setNumPrestacoesExtra] = useState<number>(1);
  // Data de início do pagamento das prestações da quota extraordinária —
  // antes não existia nenhuma, só uma "data limite" solta, e o sistema só
  // chegava a criar UM aviso rotulado "(1/N)" mesmo quando N > 1 (as
  // prestações 2..N nunca eram geradas). A data final deixa de ser
  // escolhida à parte — é sempre a data de início + N meses, calculada
  // automaticamente (ver dataLimiteExtraCalculada mais abaixo).
  const [dataInicioExtra, setDataInicioExtra] = useState<string>(() => new Date().toISOString().split("T")[0]);
  const [descricaoExtra, setDescricaoExtra] = useState<string>("");

  // Envio da nota de cobrança desta emissão: imediato (como sempre foi) ou
  // agendado para uma data/hora à escolha do administrador — pedido
  // explícito: "podes definir envio imediato e programado?". Os avisos são
  // sempre criados de imediato (para o Mapa de Pagamentos/cálculos ficarem
  // logo corretos); só o envio da nota de cobrança + email é que fica para
  // a hora escolhida, via a tabela agendamentos_avisos.
  const [envioExtraModo, setEnvioExtraModo] = useState<"imediato" | "agendado">("imediato");
  const [dataHoraAgendadaExtra, setDataHoraAgendadaExtra] = useState<string>("");
  const [aEmitirExtra, setAEmitirExtra] = useState(false);

  const [obrasExtra, setObrasExtra] = useState<ObraExtraordinaria[]>([]);
  const [obraSelecionadaId, setObraSelecionadaId] = useState<string>("");
  useEffect(() => {
    fetchObrasExtraFromSupabase(predio.id_predio).then((dados) => setObrasExtra(dados || []));
  }, [predio.id_predio]);
  const obrasAdjudicadasParaQuota = obrasExtra.filter((o) => o.necessitaCotaExtra && !!o.id_divida);
  const obraSelecionada = obrasAdjudicadasParaQuota.find((o) => o.id === obraSelecionadaId) || null;

  const handleSelecionarObra = (id: string) => {
    setObraSelecionadaId(id);
    if (!id) return;
    const obra = obrasAdjudicadasParaQuota.find((o) => o.id === id);
    if (!obra) return;
    // Não inclui o nome do fornecedor que executa a obra — pedido explícito
    // do administrador: recibos e notas de cobrança devem mostrar só o
    // motivo da quota extra, nunca a empresa adjudicada.
    setDescricaoExtra(obra.descricao);
    setOrcamentoExtra(String(obra.custoTotal));
    if (obra.mesesFracionamento && obra.mesesFracionamento > 0) {
      setNumPrestacoesExtra(obra.mesesFracionamento);
    }
  };
  const [contaExtraId, setContaExtraId] = useState<string>(() => {
    const fcr = predioContas.find(
      (c) => c.tipo === "Poupanca" || c.tipo === "Fundo de Reserva" || c.descricao?.toLowerCase().includes("reserva")
    );
    return fcr ? fcr.id_conta : predioContas[0]?.id_conta || "";
  });

  const [sucessoEmissao, setSucessoEmissao] = useState<string | null>(null);

  const contaOrdinariaSel = useMemo(
    () => predioContas.find((c) => c.id_conta === contaOrdinariaId) || predioContas[0],
    [predioContas, contaOrdinariaId]
  );

  const contaExtraSel = useMemo(
    () => predioContas.find((c) => c.id_conta === contaExtraId) || predioContas[1] || predioContas[0],
    [predioContas, contaExtraId]
  );

  const extVal = parseValorMonetario(orcamentoExtra) || 0;
  const extraPorMesTotal = extVal / (numPrestacoesExtra || 1);
  // Data limite = data de início + (N prestações - 1) meses, ou seja, o mês
  // de vencimento da ÚLTIMA prestação. Deixou de ser escolhida à parte.
  const dataLimiteExtraCalculada = useMemo(() => {
    const inicio = new Date(dataInicioExtra);
    if (isNaN(inicio.getTime())) return "";
    const fim = new Date(Date.UTC(inicio.getUTCFullYear(), inicio.getUTCMonth() + Math.max(0, (numPrestacoesExtra || 1) - 1), inicio.getUTCDate()));
    return fim.toISOString().split("T")[0];
  }, [dataInicioExtra, numPrestacoesExtra]);

  // Pedido explícito: um botão "Calcular" próprio, em vez da tabela só
  // aparecer sozinha em silêncio à medida que se digita. Os valores em si
  // já eram sempre calculados ao vivo (não há nada "por trás" a recalcular),
  // mas a tabela de repartição por fração só fica visível depois de se
  // carregar em "Calcular Quotas Extra" — e volta a esconder-se assim que
  // qualquer um dos dados de entrada muda, para nunca mostrar um cálculo
  // desatualizado sem se dar conta.
  const [quotaExtraCalculada, setQuotaExtraCalculada] = useState(false);
  useEffect(() => {
    setQuotaExtraCalculada(false);
  }, [orcamentoExtra, numPrestacoesExtra, dataInicioExtra, obraSelecionadaId, contaExtraId]);

  // Ao emitir-se uma Quota Extraordinária com data de início já no passado,
  // as prestações desses meses ficavam "Pendente" para sempre sem nunca
  // gerar nota de cobrança nem email — o job diário (emitirQuotasMensais)
  // só olha para o mês seguinte a partir de hoje, nunca para trás. Este
  // botão dispara manualmente a apanha retroativa (mesma lógica que corre
  // sozinha todos os dias via /api/cron), para não obrigar a esperar pelo
  // cron seguinte depois de corrigir isto.
  const [aEmitirNotasExtraAtraso, setAEmitirNotasExtraAtraso] = useState(false);
  // Enviar agora ou agendar para depois — mesmo mecanismo (tabela
  // agendamentos_avisos) já usado na emissão da Quota Extraordinária acima;
  // pedido explícito do administrador para também poder agendar o aviso
  // manual de "Notas em Atraso".
  const [modoEnvioNotasExtraAtraso, setModoEnvioNotasExtraAtraso] = useState<"imediato" | "agendado">("imediato");
  const [dataHoraNotasExtraAtraso, setDataHoraNotasExtraAtraso] = useState<string>("");

  // Envios de Quota Extraordinária / Notas em Atraso ainda por disparar
  // (agendamentos_avisos, estado "Pendente" e data futura) — sinalética de
  // "Notificação Agendada" pedida pelo administrador, mesmo padrão já usado
  // em Seguros e em Frações. "imediato" cria um agendamento também, mas
  // resolve-se quase de imediato (processado na mesma chamada) — só os de
  // data futura interessam mostrar aqui.
  const [notasExtraAtrasoAgendada, setNotasExtraAtrasoAgendada] = useState<string | null>(null);
  const [quotaExtraAgendada, setQuotaExtraAgendada] = useState<string | null>(null);
  const recarregarAgendamentosQuotaExtra = React.useCallback(async () => {
    if (!predio?.id_predio) return;
    const linhas = await dbSelect("agendamentos_avisos", {
      filtros: [
        ["id_predio", "eq", predio.id_predio],
        ["estado", "eq", "Pendente"]
      ]
    });
    const agora = Date.now();
    let notasExtra: string | null = null;
    let quotaExtra: string | null = null;
    (linhas || []).forEach((l: any) => {
      if (new Date(l.data_hora_agendada).getTime() <= agora) return;
      if (l.tipo === "Notas em Atraso — Quota Extraordinária" && (!notasExtra || l.data_hora_agendada < notasExtra)) notasExtra = l.data_hora_agendada;
      if (l.tipo === "Quota Extraordinária" && (!quotaExtra || l.data_hora_agendada < quotaExtra)) quotaExtra = l.data_hora_agendada;
    });
    setNotasExtraAtrasoAgendada(notasExtra);
    setQuotaExtraAgendada(quotaExtra);
  }, [predio?.id_predio]);
  useEffect(() => { recarregarAgendamentosQuotaExtra(); }, [recarregarAgendamentosQuotaExtra]);

  const handleEmitirNotasExtraordinariasEmAtraso = async () => {
    if (modoEnvioNotasExtraAtraso === "agendado" && !dataHoraNotasExtraAtraso) {
      alert("Escolha a data/hora de envio, ou muda para \"Enviar Imediatamente\".");
      return;
    }
    setAEmitirNotasExtraAtraso(true);
    try {
      if (modoEnvioNotasExtraAtraso === "agendado") {
        const { ok, error } = await dbInsertComDetalhe("agendamentos_avisos", {
          id_agendamento: "ag-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
          id_predio: predio.id_predio,
          tipo: "Notas em Atraso — Quota Extraordinária",
          ids_avisos: [],
          data_hora_agendada: new Date(dataHoraNotasExtraAtraso).toISOString(),
          estado: "Pendente"
        });
        if (!ok) throw new Error(error || "Não foi possível agendar o envio");
        alert(`Envio das notas de cobrança em atraso agendado para ${new Date(dataHoraNotasExtraAtraso).toLocaleString("pt-PT")}.`);
        await recarregarAgendamentosQuotaExtra();
        return;
      }

      const resp = await fetch("/api/pagamento?acao=emitir-notas-extraordinarias-atraso", { method: "POST" });
      const resultado = await resp.json();
      if (!resp.ok || resultado?.error) throw new Error(resultado?.error || "Erro desconhecido");
      if (!resultado.total) {
        alert("Não há prestações de Quota Extraordinária em atraso por notificar — está tudo em dia.");
      } else {
        alert(`Emitidas e enviadas ${resultado.total} nota(s) de cobrança em atraso:\n\n${resultado.resultados.map((r: any) => `${r.fracao} — ${r.vencimento} — ${r.emailEnviado ? "email enviado" : "sem email (proprietário sem email)"}`).join("\n")}`);
      }
    } catch (err: any) {
      alert(`Erro ao emitir notas em atraso: ${err?.message || "erro desconhecido"}`);
    } finally {
      setAEmitirNotasExtraAtraso(false);
    }
  };

  // Fórmula de rateio partilhada (ver calcularRatesPredio em utils.ts) — o
  // orçamento mensal já em vigor (orcamentoRegular) é um estado separado do
  // prop predio, nunca a mesma fonte, por isso passa-se um predio sintético
  // com orcamento_anual = orcamentoRegular × 12 em vez do valor real do prop.
  const { rateNormal: rateNormalOrdinaria, rateLoja: rateLojaOrdinaria } = useMemo(
    () => calcularRatesPredio({ ...predio, patrimonio: { ...predio.patrimonio, orcamento_anual: (Number(orcamentoRegular) || 0) * 12 } as any }, predioFracoes),
    [predioFracoes, orcamentoRegular]
  );

  const calcularQuotaOrdinaria = (f: Fracao) => calcularQuotaOrdinariaFracao(f, { rateNormal: rateNormalOrdinaria, rateLoja: rateLojaOrdinaria });

  // Mesma fórmula de calcularQuotaOrdinaria, mas parametrizada pelo NOVO
  // orçamento anual da revisão em curso (em vez do orçamento atualmente em
  // vigor) — usada só na pré-visualização/aplicação da revisão abaixo.
  const { rateNormal: rateNormalRevisao, rateLoja: rateLojaRevisao } = useMemo(
    () => calcularRatesPredio({ ...predio, patrimonio: { ...predio.patrimonio, orcamento_anual: parseValorMonetario(novaRevisaoValor) || 0 } as any }, predioFracoes),
    [predioFracoes, novaRevisaoValor]
  );

  // "Valor Atual" — lê-se do aviso real mais recente já emitido por
  // fração (o mesmo critério do Mapa de Pagamentos), não de uma fórmula
  // recalculada a partir de "Orçamento Geral Anual". Duas fontes separadas
  // para o "mesmo" valor é como o orçamento e as quotas reais desalinharam
  // hoje: o campo do orçamento ficou preso num valor errado (uma adenda
  // registada e depois apagada) enquanto os avisos reais continuavam
  // corretos — mas esta tabela, ao recalcular pela fórmula, mostrava os
  // valores errados na mesma. Lendo sempre do aviso real, esta tabela
  // nunca pode divergir do que está realmente a ser cobrado a cada fração,
  // mesmo que o campo do orçamento anual fique temporariamente errado.
  const quotaRealAtualPorFracao = useMemo(() => {
    // Ver nota equivalente em FinanceiroAvancado.tsx (quotaMensalAtualPorFracao):
    // excluir por completo "paga adiantadamente"/"Diferença de Quota" fazia
    // cair numa taxa antiga, de antes da revisão, sempre que todos os
    // avisos recentes de uma fração fossem destes dois tipos. Agrupa por
    // fração+mês (soma o aviso "adiantado" + a sua "Diferença de Quota") e
    // usa o mês mais recente.
    const porFracaoMes: Record<string, { soma: number; ts: number }> = {};
    predioAvisos.forEach(a => {
      if (String(a.tipo || "").includes("Extraordinária")) return;
      const desc = String(a.descricao || "");
      // Usa o campo "estado" em vez de procurar "liquidad" na descrição —
      // ver nota em FinanceiroAvancado.tsx (mesma regra): uma dívida de
      // arranque ainda Pendente cuja nota refere que OUTROS meses já foram
      // liquidados escapava a este filtro e entrava na soma do mês errado.
      if (/administra[cç][aã]o anterior/i.test(desc) && a.estado !== "Pago") return;
      const d = new Date(a.vencimento || a.data);
      if (isNaN(d.getTime())) return;
      const chave = `${a.id_fracao}|${d.getFullYear()}-${d.getMonth()}`;
      const existente = porFracaoMes[chave];
      if (!existente) porFracaoMes[chave] = { soma: Number(a.valor || 0), ts: d.getTime() };
      else existente.soma += Number(a.valor || 0);
    });

    const mapa: Record<string, number> = {};
    const maisRecenteTs: Record<string, number> = {};
    Object.entries(porFracaoMes).forEach(([chave, info]) => {
      const idFracao = chave.split("|")[0];
      if (maisRecenteTs[idFracao] === undefined || info.ts > maisRecenteTs[idFracao]) {
        maisRecenteTs[idFracao] = info.ts;
        mapa[idFracao] = Math.round(info.soma * 100) / 100;
      }
    });
    return mapa;
  }, [predioAvisos]);

  const quotaCalculadaRevisao = (f: Fracao) => {
    const real = quotaRealAtualPorFracao[f.id_fracao];
    if (real !== undefined) return Math.round(real * 100) / 100;
    return Math.round(calcularQuotaOrdinaria(f) * 100) / 100;
  };
  const quotaFinalRevisao = (f: Fracao) => {
    const override = overridesQuotaFracao[f.id_fracao];
    if (override !== undefined && override.trim() !== "") {
      const parsed = parseValorMonetario(override);
      if (parsed > 0) return Math.round(parsed * 100) / 100;
    }
    return quotaCalculadaRevisao(f);
  };

  // Regra em lote: soma (ou subtrai, com valor negativo) um montante fixo,
  // e/ou uma percentagem, ao "Valor Atual" (ou a uma correção já feita) de
  // todas as frações do âmbito escolhido — ex: "+5€ em todas as frações" ou
  // "+3% só nas habitacionais", sem ter de escrever cada fração à mão.
  const handleAplicarRegraLote = () => {
    const delta = parseValorMonetario(regraLoteDelta);
    const percent = parseValorMonetario(regraLotePercent);
    if (!delta && !percent) return alert("Indique um valor a somar (€) e/ou uma percentagem a aumentar na regra em lote.");
    const alvo = (f: Fracao) => {
      if (regraLoteTipoAlvo === "todas") return true;
      if (regraLoteTipoAlvo === "lojas") return isLojaExterior(f) || f.tipologia === "Loja Comercial";
      if (regraLoteTipoAlvo === "habitacionais") return !isLojaExterior(f) && f.tipologia !== "Loja Comercial";
      return f.tipologia === regraLoteTipoAlvo;
    };
    setOverridesQuotaFracao(prev => {
      const novo = { ...prev };
      predioFracoes.filter(alvo).forEach(f => {
        const atual = quotaFinalRevisao(f);
        const comPercent = percent ? atual * (1 + percent / 100) : atual;
        const novoValor = comPercent + (delta || 0);
        novo[f.id_fracao] = (Math.round(novoValor * 100) / 100).toFixed(2);
      });
      return novo;
    });
    setRegraLoteDelta("");
    setRegraLotePercent("");
  };

  const tipologiasDisponiveis = useMemo(
    () => Array.from(new Set(predioFracoes.map(f => f.tipologia).filter(Boolean))),
    [predioFracoes]
  );

  // Aplica a revisão em vigor (ou o valor do formulário acima) aos avisos já
  // existentes a partir da data de vigência: atualiza os pendentes para o
  // valor novo e, quando marcado, cria um aviso extra "Diferença de Quota"
  // para quem já tinha pago esse mês à quota antiga — sem isto, uma subida
  // de quota a meio do ano nunca chegava a ser cobrada a quem já tinha
  // adiantado pagamentos.
  const handleExportarTabelaRevisaoXLS = () => {
    const headers = ["Fração", "Condómino", "Valor Atual (€)", `Nova Quota a partir de ${formatDatePT(novaRevisaoData)} (€)`, "Quota Mensal — 90% (€)", "Fundo de Reserva — 10% (€)"];
    const rows = predioFracoes.map(f => {
      const valorFinal = quotaFinalRevisao(f);
      const valorFCR = Math.round(valorFinal * 0.10 * 100) / 100;
      const valorOrdinaria = Math.round((valorFinal - valorFCR) * 100) / 100;
      return [
        f.fracao_nome,
        f.proprietario?.nome || "Vago",
        quotaCalculadaRevisao(f).toFixed(2),
        valorFinal.toFixed(2),
        valorOrdinaria.toFixed(2),
        valorFCR.toFixed(2)
      ];
    });
    exportToXLS(`Revisao_Quotas_${predio.nome.replace(/\s+/g, "_")}_${novaRevisaoData || ""}`, headers, rows);
  };

  const handleAplicarRevisaoQuotas = async () => {
    if (loggedUser.role !== "ADMIN" && loggedUser.role !== "EMPRESA_GESTORA") {
      return alert("Apenas administradores podem aplicar revisões de quota.");
    }
    const dataVigenciaAlvo = novaRevisaoData;
    if (!dataVigenciaAlvo) return alert("Indique a data de vigência da revisão (campo acima).");
    if (predioFracoes.some(f => quotaFinalRevisao(f) <= 0)) {
      return alert("Uma ou mais frações ficariam com a Nova Quota a 0€ — corrija manualmente essas frações antes de aplicar.");
    }
    if (!window.confirm(`Aplicar a revisão a partir de ${formatDatePT(dataVigenciaAlvo)}? Isto atualiza os avisos pendentes dessa data em diante e ${criarDiferencaMesesPagos ? "cria avisos de diferença para os meses já pagos" : "não mexe nos meses já pagos"}.`)) return;

    setAAplicarRevisao(true);
    try {
      const avisosParaGuardar: Aviso[] = [];
      let contadorAtualizados = 0;
      let contadorDiferencas = 0;
      let contadorIgnoradosPorValorInvalido = 0;

      for (const f of predioFracoes) {
        const novoValorTotal = quotaFinalRevisao(f);
        const novoValorFCR = Math.round(novoValorTotal * 0.10 * 100) / 100;
        const avisosOrdinariosFracao = predioAvisos.filter(
          a => a.id_fracao === f.id_fracao && a.tipo === "Quota Ordinária" && a.vencimento >= dataVigenciaAlvo && !a.id_aviso.startsWith("av-diferenca-")
        );
        for (const av of avisosOrdinariosFracao) {
          if (av.estado === "Pendente" || av.estado === "Paga Parcialmente") {
            avisosParaGuardar.push({ ...av, valor: novoValorTotal, valor_fundo_reserva: novoValorFCR });
            contadorAtualizados++;
          } else if (av.estado === "Pago" && criarDiferencaMesesPagos) {
            // Rede de segurança: um aviso real "Pago" nunca tem valor 0/negativo
            // — se tiver, é sinal de leitura desatualizada/corrida (confirmado
            // em produção: a Fração F ficou com uma "Diferença de Quota" de
            // 29,56€ em vez de ~5€, porque o valor do aviso original de
            // janeiro não estava disponível no momento do cálculo, lendo como
            // 0 e produzindo uma diferença igual ao valor total em vez de à
            // diferença real). Em vez de gravar uma diferença claramente
            // errada em silêncio, ignora-se esse aviso e conta-se à parte para
            // o administrador poder corrigir manualmente.
            if (!(av.valor > 0)) {
              contadorIgnoradosPorValorInvalido++;
              continue;
            }
            const diferenca = Math.round((novoValorTotal - av.valor) * 100) / 100;
            if (diferenca > 0.01) {
              avisosParaGuardar.push({
                id_aviso: `av-diferenca-${av.id_aviso}`,
                id_predio: predio.id_predio,
                id_fracao: f.id_fracao,
                tipo: "Quota Ordinária",
                data: new Date().toISOString().split("T")[0],
                vencimento: av.vencimento,
                descricao: `Diferença de Quota — ${av.descricao} (atualizada de ${av.valor.toFixed(2)}€ para ${novoValorTotal.toFixed(2)}€)`,
                valor: diferenca,
                valor_fundo_reserva: Math.round(diferenca * 0.10 * 100) / 100,
                estado: "Pendente",
                proprietario_nome: f.proprietario?.nome,
                proprietario_nif: f.proprietario?.nif
              });
              contadorDiferencas++;
            }
          }
        }
      }

      if (avisosParaGuardar.length > 0) {
        setAvisos(prev => {
          const porId = new Map(prev.map(a => [a.id_aviso, a]));
          avisosParaGuardar.forEach(a => porId.set(a.id_aviso, a));
          return Array.from(porId.values());
        });
        await saveAvisosToSupabase(avisosParaGuardar);
      }

      // Ao registar uma revisão, o "orçamento anual" guardado fica com o
      // valor em bruto introduzido nesse momento — mas aqui, ao aplicar,
      // pode já ter havido correções manuais por fração ou regras em lote
      // (overridesQuotaFracao/"+X€ em todas") que mudam o total realmente
      // lançado nos avisos. Sem isto, o orçamento guardado ficava
      // desatualizado em relação aos avisos reais, e qualquer ecrã que
      // recalcula a quota teórica a partir dele (ex: "2.1 Quotas Ordinárias
      // & Fundo de Reserva") continuava a mostrar o valor antigo, divergente
      // do que o condómino via realmente cobrado — exatamente o "os valores
      // não quadram" reportado pelo administrador.
      const novoTotalAnualReal = Math.round(predioFracoes.reduce((s, f) => s + quotaFinalRevisao(f), 0) * 12 * 100) / 100;
      if (novoTotalAnualReal > 0) {
        setOrcamentoAnual(String(novoTotalAnualReal));
        await persistirOrcamentoNoSupabase(novoTotalAnualReal);
      }

      registarLogAuditoria(
        "Financeira",
        "Aplicou uma revisão de quota às frações",
        predio.id_predio,
        loggedUser,
        `${contadorAtualizados} aviso(s) pendente(s) atualizado(s), ${contadorDiferencas} aviso(s) de diferença criado(s)${contadorIgnoradosPorValorInvalido > 0 ? `, ${contadorIgnoradosPorValorInvalido} ignorado(s) por valor original inválido (requer correção manual)` : ""}, a partir de ${formatDatePT(dataVigenciaAlvo)}`
      );

      let emailResumo = "";
      if (enviarEmailRevisao) {
        // Email individual por fração (não um broadcast genérico) — cada
        // condómino tem de ver o valor exato e a referência da SUA fração,
        // não uma mensagem igual para todos a mandá-los "consultar o
        // Portal". O IBAN vem da conta principal (contas.iban) — predio.iban
        // nunca chegou a ser preenchido, o que fazia o email sair sem IBAN.
        const contaPrincipalEmail = predioContas.find(c => c.is_principal) || predioContas[0];
        const ibanPredioEmail = contaPrincipalEmail?.iban || predio.iban || "—";
        const emailComprovativosEmail = (predio as any).email_condominio || predio.email || "bentorodrigues2@gmail.com";
        const destinatarios = predioFracoes.filter(f => f.proprietario?.email && f.proprietario.email.toUpperCase() !== "NA");
        let enviados = 0;
        for (const f of destinatarios) {
          const valorFinalFracao = quotaFinalRevisao(f);
          const valorFCRFracao = Math.round(valorFinalFracao * 0.10 * 100) / 100;
          const valorOrdinariaFracao = Math.round((valorFinalFracao - valorFCRFracao) * 100) / 100;
          try {
            const resp = await fetch("/api/email?acao=notificar", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                to: f.proprietario.email,
                nomeDestinatario: f.proprietario.nome,
                assunto: `Atualização da Quota Mensal — ${predio.nome}`,
                mensagem:
                  `Estimado(a) ${f.proprietario.nome},<br><br>Informamos que, a partir de <strong>${formatDatePT(dataVigenciaAlvo)}</strong>, entra em vigor um novo valor de quota mensal para a Fração ${f.fracao_nome}, aprovada${novaRevisaoAssembleia ? " em assembleia" : ""}.` +
                  `<br><br><strong>Quota Ordinária:</strong> ${valorOrdinariaFracao.toFixed(2)} €<br><strong>Fundo Comum de Reserva:</strong> ${valorFCRFracao.toFixed(2)} €<br><strong>Quota Total Mensal:</strong> ${valorFinalFracao.toFixed(2)} €` +
                  (criarDiferencaMesesPagos ? `<br><br>Se já tinha meses pagos a partir desta data à quota anterior, foi emitida uma nota de cobrança adicional só com a diferença — consulte o Portal do Condómino.` : "") +
                  `<br><br><strong>Dados para pagamento:</strong><br>IBAN: ${ibanPredioEmail}<br>Referência da fração: ${f.referencia_br23e || "—"}<br>Email para comprovativos: ${emailComprovativosEmail}`
              })
            });
            if (resp.ok) enviados++;
          } catch (errEmail) {
            console.warn(`Erro ao enviar email de revisão de quotas à fração ${f.fracao_nome}:`, errEmail);
          }
        }
        emailResumo = ` Email informativo enviado a ${enviados} de ${destinatarios.length} condómino(s).`;
      }

      alert(`✅ Revisão aplicada: ${contadorAtualizados} aviso(s) pendente(s) atualizado(s) e ${contadorDiferencas} aviso(s) de diferença criado(s).${emailResumo}${contadorIgnoradosPorValorInvalido > 0 ? `\n\n⚠️ ${contadorIgnoradosPorValorInvalido} aviso(s) já pago(s) foram IGNORADOS por terem um valor original inválido (0€) — não ficou nenhuma diferença criada para esses. Verifica manualmente no Mapa de Pagamentos.` : ""}`);
      setOverridesQuotaFracao({});
      // Limpa o campo que gera a tabela de pré-visualização — sem isto, o
      // valor ficava esquecido no campo depois de aplicado, e a tabela
      // continuava a mostrar (e a deixar corrigir) quotas calculadas a
      // partir desse valor antigo, mesmo já não havendo nenhuma revisão
      // pendente — foi isto que causou a confusão de "os valores continuam
      // errados" depois de já estar tudo corrigido na base de dados.
      setNovaRevisaoValor("");
    } finally {
      setAAplicarRevisao(false);
    }
  };

  const handleEmitirQuotasEmLote = async () => {
    if (totalPermilagem !== 1000) {
      alert(
        "Atenção: A soma das permilagens é de " +
          totalPermilagem +
          "‰ (deve somar 1000‰ para conformidade com o Código Civil). Pode emitir com caráter provisório ou retificar nas Frações."
      );
    }

    if (!setAvisos) {
      alert("Sistema de avisos não disponível de momento.");
      return;
    }

    if (extVal <= 0) {
      alert("Por favor defina um orçamento extraordinário superior a 0€!");
      return;
    }

    if (envioExtraModo === "agendado" && !dataHoraAgendadaExtra) {
      alert("Escolha a data/hora de envio, ou muda para \"Enviar Imediatamente\".");
      return;
    }

    setAEmitirExtra(true);

    const d = new Date();
    const dataEmissao = d.toISOString().split("T")[0];
    const inicio = new Date(dataInicioExtra);
    const novosAvisos: Aviso[] = [];
    const numPrestacoes = Math.max(1, numPrestacoesExtra || 1);

    // Antes, era criado sempre UM único aviso por fração rotulado "(1/N)",
    // mesmo com N prestações configuradas — as prestações 2..N nunca eram
    // lançadas, e por isso nunca cobradas. Gera agora mesmo as N
    // prestações, uma por mês a partir da data de início.
    predioFracoes.forEach((f) => {
      if (extVal <= 0) return;
      const valorExtraMensal = Math.round((extraPorMesTotal * (f.permilagem / 1000)) * 100) / 100;
      for (let i = 0; i < numPrestacoes; i++) {
        const vencimentoPrestacao = new Date(Date.UTC(inicio.getUTCFullYear(), inicio.getUTCMonth() + i, inicio.getUTCDate()))
          .toISOString().split("T")[0];
        novosAvisos.push({
          id_aviso: `av-ext-${Date.now()}-${f.id_fracao}-${i}`,
          id_predio: predio.id_predio,
          id_fracao: f.id_fracao,
          tipo: "Quota Extraordinária",
          data: dataEmissao,
          vencimento: vencimentoPrestacao,
          descricao: `Quota Extraordinária (${i + 1}/${numPrestacoes}): ${descricaoExtra} (IBAN: ${contaExtraSel?.iban || "FCR"})`,
          valor: valorExtraMensal,
          estado: "Pendente",
          id_obra: obraSelecionadaId || undefined,
          proprietario_nome: f.proprietario?.nome,
          proprietario_nif: f.proprietario?.nif,
        });
      }
    });

    setAvisos((prev) => [...novosAvisos, ...prev]);

    saveConfiguracaoQuotasToSupabase({
      id_predio: predio.id_predio,
      ano_exercicio: new Date().getFullYear(),
      orcamento_regular: Number(orcamentoRegular) || 0,
      data_limite_regular: dataLimiteRegular,
      id_conta_ordinaria: contaOrdinariaId,
      orcamento_extra: extVal,
      num_prestacoes_extra: numPrestacoesExtra,
      descricao_extra: descricaoExtra,
      data_inicio_extra: dataInicioExtra,
      data_limite_extra: dataLimiteExtraCalculada,
      id_conta_extraordinaria: contaExtraId
    }).catch(console.error);

    saveAvisosToSupabase(novosAvisos).catch(console.error);

    registarLogAuditoria(
      "Financeira",
      `Emitiu ${novosAvisos.length} avisos de quota extraordinária em lote`,
      predio.id_predio,
      loggedUser,
      `Extra: ${extVal}€`
    );

    // O envio da nota de cobrança real (PDF por fração + email) fica a
    // cargo de um agendamento — "Enviar Imediatamente" cria um agendamento
    // com a hora de agora e dispara-o já a seguir (feedback instantâneo,
    // sem esperar pelo cron diário); "Agendar para depois" só cria o
    // agendamento, disparado mais tarde pelo /api/cron. Substitui o antigo
    // email genérico em massa (sem PDF, sem valor por fração) por notas de
    // cobrança reais e individuais, tal como as da Quota Ordinária.
    let mensagemEnvio = "";
    if (extVal > 0 && novosAvisos.length > 0) {
      const idAgendamento = "ag-" + Date.now() + "-" + Math.floor(Math.random() * 1000);
      const { ok: agendamentoOk, error: erroAgendamento } = await dbInsertComDetalhe("agendamentos_avisos", {
        id_agendamento: idAgendamento,
        id_predio: predio.id_predio,
        tipo: "Quota Extraordinária",
        ids_avisos: novosAvisos.map(a => a.id_aviso),
        data_hora_agendada: envioExtraModo === "agendado" ? new Date(dataHoraAgendadaExtra).toISOString() : new Date().toISOString(),
        estado: "Pendente"
      });

      if (!agendamentoOk) {
        mensagemEnvio = ` Atenção: não foi possível agendar o envio das notas de cobrança (${erroAgendamento || "erro desconhecido"}) — tenta novamente ou usa o botão "Emitir Notas em Atraso".`;
      } else if (envioExtraModo === "agendado") {
        mensagemEnvio = ` Envio das notas de cobrança agendado para ${new Date(dataHoraAgendadaExtra).toLocaleString("pt-PT")}.`;
        await recarregarAgendamentosQuotaExtra();
      } else {
        try {
          const resp = await fetch("/api/pagamento?acao=processar-agendamento-avisos", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id_agendamento: idAgendamento })
          });
          const resultado = await resp.json();
          const enviados = resultado?.resultados?.[0]?.enviados ?? 0;
          mensagemEnvio = ` ${enviados} nota(s) de cobrança enviada(s) por email de imediato.`;
        } catch {
          mensagemEnvio = " As notas de cobrança ficaram agendadas e serão enviadas em breve (não foi possível confirmar o envio imediato).";
        }
      }
    }

    setSucessoEmissao(
      `Emitidos com sucesso ${novosAvisos.length} avisos e guardada configuração no Supabase interligada às contas (${contaOrdinariaSel?.banco || "Conta Principal"} / ${contaExtraSel?.banco || "Conta FCR"}).${mensagemEnvio}`
    );
    setAEmitirExtra(false);
    setTimeout(() => setSucessoEmissao(null), 9000);
  };

  // Elimina as prestações de quota extra já emitidas para a obra
  // selecionada — pedido explícito ("edição e eliminar"). Só apaga as
  // ainda Pendentes: uma prestação já Paga tem um recibo/movimento real
  // por trás, e desfazer isso aqui em massa seria perigoso — essas só se
  // corrigem uma a uma no Mapa de Pagamentos, como qualquer outro aviso.
  const [aEliminarQuotaExtra, setAEliminarQuotaExtra] = useState(false);
  const handleEliminarQuotaExtraDaObra = async () => {
    if (!obraSelecionadaId) return;
    const pendentesDestaObra = predioAvisos.filter(
      (a) => a.id_obra === obraSelecionadaId && a.tipo === "Quota Extraordinária" && a.estado === "Pendente"
    );
    if (pendentesDestaObra.length === 0) {
      alert("Não há prestações Pendentes desta obra para eliminar (as já Pagas só se corrigem uma a uma no Mapa de Pagamentos).");
      return;
    }
    if (!window.confirm(`Eliminar ${pendentesDestaObra.length} prestação(ões) Pendente(s) desta quota extra? Esta ação não pode ser desfeita.`)) return;

    setAEliminarQuotaExtra(true);
    try {
      const ok = await dbDelete("avisos", [
        ["id_obra", "eq", obraSelecionadaId],
        ["tipo", "eq", "Quota Extraordinária"],
        ["estado", "eq", "Pendente"]
      ]);
      if (!ok) {
        alert("❌ Não foi possível eliminar as prestações no Supabase. Tente novamente.");
        return;
      }
      const idsRemovidos = new Set(pendentesDestaObra.map((a) => a.id_aviso));
      setAvisos?.((prev) => prev.filter((a) => !idsRemovidos.has(a.id_aviso)));
      registarLogAuditoria(
        "Financeira",
        `Eliminou ${pendentesDestaObra.length} prestação(ões) Pendente(s) de quota extraordinária`,
        predio.id_predio,
        loggedUser,
        obraSelecionada?.descricao || obraSelecionadaId
      );
      alert(`✅ ${pendentesDestaObra.length} prestação(ões) eliminada(s). Pode reemitir com novos valores/datas quando quiser.`);
    } finally {
      setAEliminarQuotaExtra(false);
    }
  };

  const handleExportarPDF = () => {
    try {
      const doc = new jsPDF();
      const pageWidth = doc.internal.pageSize.getWidth();

      doc.setFillColor(15, 23, 42);
      doc.rect(0, 0, pageWidth, 28, "F");

      doc.setFont("helvetica", "bold");
      doc.setFontSize(14);
      doc.setTextColor(255, 255, 255);
      doc.text("MAPA DE CÁLCULO E REPARTIÇÃO DE QUOTAS", 14, 13);

      doc.setFontSize(9);
      doc.setFont("helvetica", "normal");
      doc.setTextColor(203, 213, 225);
      doc.text(
        `${predio.nome.toUpperCase()} • NIF: ${predio.nif || "N/A"} • ${new Date().toLocaleDateString("pt-PT")}`,
        14,
        21
      );

      doc.setTextColor(15, 23, 42);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(11);
      doc.text("Parâmetros Orçamentais & Contas Bancárias de Crédito", 14, 38);

      doc.setFontSize(8.5);
      doc.setFont("helvetica", "normal");
      doc.text(`• Orçamento Ordinário Mensal: ${Number(orcamentoRegular).toFixed(2)} €`, 14, 45);
      doc.text(`• Conta de Crédito (Ordinárias): ${contaOrdinariaSel?.banco || "Geral"} - IBAN: ${contaOrdinariaSel?.iban || "N/A"}`, 14, 50);
      doc.text(`• Data Limite Pagamento Ordinárias: ${dataLimiteRegular}`, 14, 55);

      doc.text(`• Orçamento Extraordinário: ${parseValorMonetario(orcamentoExtra).toFixed(2)} € (${numPrestacoesExtra} prestações de ${extraPorMesTotal.toFixed(2)} €/mês)`, 14, 62);
      doc.text(`• Finalidade: ${descricaoExtra}`, 14, 67);
      doc.text(`• Conta de Crédito (Extraordinárias): ${contaExtraSel?.banco || "FCR"} - IBAN: ${contaExtraSel?.iban || "N/A"}`, 14, 72);

      doc.setDrawColor(226, 232, 240);
      doc.line(14, 77, pageWidth - 14, 77);

      let y = 85;
      doc.setFillColor(241, 245, 249);
      doc.rect(14, y, pageWidth - 28, 8, "F");

      doc.setFont("helvetica", "bold");
      doc.setFontSize(8);
      doc.setTextColor(51, 65, 85);
      doc.text("FRAÇÃO", 16, y + 5.5);
      doc.text("CONDÓMINO", 45, y + 5.5);
      doc.text("PERM.", 95, y + 5.5);
      doc.text("Q. ORDINÁRIA", 115, y + 5.5);
      doc.text("Q. EXTRAORD.", 145, y + 5.5);
      doc.text("TOTAL / MÊS", 175, y + 5.5);

      y += 10;
      doc.setFont("helvetica", "normal");

      predioFracoes.forEach((f) => {
        const regShare = quotaCalculadaRevisao(f);
        const extShare = extraPorMesTotal * (f.permilagem / 1000);
        const totalShare = regShare + extShare;

        doc.text(`Fração ${f.fracao_nome}`, 16, y);
        doc.text((f.proprietario?.nome || "Vago").substring(0, 25), 45, y);
        doc.text(`${f.permilagem}‰`, 95, y);
        doc.text(`${regShare.toFixed(2)} €`, 115, y);
        doc.text(`${extShare.toFixed(2)} €`, 145, y);
        doc.setFont("helvetica", "bold");
        doc.text(`${totalShare.toFixed(2)} €`, 175, y);
        doc.setFont("helvetica", "normal");

        y += 7;
        if (y > 270) {
          doc.addPage();
          y = 20;
        }
      });

      doc.setFontSize(7.5);
      doc.setTextColor(100, 116, 139);
      doc.text(
        `Emitido pela Administração do Condomínio ${predio.nome} • Software de Gestão Certificado`,
        14,
        285
      );

      doc.save(`Mapa_Calculo_Quotas_${predio.nome.replace(/\s+/g, "_")}.pdf`);
    } catch (e) {
      console.error(e);
      alert("Erro ao exportar PDF do Mapa de Quotas.");
    }
  };

  // Filtro estilo Excel da Discriminação por Fração — conjunto vazio até à
  // primeira sincronização representa "tudo selecionado" (ver useEffect).
  const fracaoNomesUnicos = useMemo(() => Array.from(new Set(predioFracoes.map(f => f.fracao_nome))), [predioFracoes]);
  const condominoNomesUnicos = useMemo(() => Array.from(new Set(predioFracoes.map(f => f.proprietario?.nome || "Sem Proprietário"))), [predioFracoes]);
  const [filtroFracoesDiscrim, setFiltroFracoesDiscrim] = useState<Set<string>>(new Set());
  const [filtroCondominosDiscrim, setFiltroCondominosDiscrim] = useState<Set<string>>(new Set());

  useEffect(() => {
    setFiltroFracoesDiscrim(prev => (prev.size === 0 ? new Set(fracaoNomesUnicos) : prev));
  }, [fracaoNomesUnicos.join("|")]);
  useEffect(() => {
    setFiltroCondominosDiscrim(prev => (prev.size === 0 ? new Set(condominoNomesUnicos) : prev));
  }, [condominoNomesUnicos.join("|")]);

  const predioFracoesFiltradas = predioFracoes.filter(
    f => filtroFracoesDiscrim.has(f.fracao_nome) && filtroCondominosDiscrim.has(f.proprietario?.nome || "Sem Proprietário")
  );

  // ===========================================================================
  // BLOCO 3 — Avisos de Cobrança Emitidos (de GestaoEmissao.tsx)
  // ===========================================================================
  const [selectedAviso, setSelectedAviso] = useState<Aviso | null>(null);
  const [docType, setDocType] = useState<"RECIBO" | "NOTA_COBRANCA">("NOTA_COBRANCA");

  const [customIban, setCustomIban] = useState("");
  const [customDataLimite, setCustomDataLimite] = useState("");
  const [customDataPagamento, setCustomDataPagamento] = useState("");
  const [customQuotaMensal, setCustomQuotaMensal] = useState<number>(0);
  const [customQuotaExtra, setCustomQuotaExtra] = useState<number>(0);
  const [customDescritivo, setCustomDescritivo] = useState("");
  const [customCondomino, setCustomCondomino] = useState("");
  const [customNrecibo, setCustomNrecibo] = useState("");
  const [pagamentoContaId, setPagamentoContaId] = useState("");
  const [aRegistarPagamento, setARegistarPagamento] = useState(false);
  const [pagamentoValorInput, setPagamentoValorInput] = useState("");

  const [editingAviso, setEditingAviso] = useState<Aviso | null>(null);
  const [editValorTotal, setEditValorTotal] = useState("");
  const [editValorFCR, setEditValorFCR] = useState("");
  const [editVencimento, setEditVencimento] = useState("");
  const [editDescricao, setEditDescricao] = useState("");

  const abrirDocumento = (aviso: Aviso, tipoInicial: "RECIBO" | "NOTA_COBRANCA") => {
    const frac = fracoes.find(f => f.id_fracao === aviso.id_fracao);

    const hash = aviso.id_aviso.toUpperCase();
    const nRec = formatQuotaReceiptNumber(hash.replace("AV-", ""));

    setSelectedAviso(aviso);
    setDocType(tipoInicial);
    setCustomIban(predio.iban || "PT50 0033 0000 12345678901 23");
    setCustomDataLimite(aviso.vencimento);
    setCustomDataPagamento(aviso.data);

    if (aviso.tipo.includes("Ordinária")) {
      setCustomQuotaMensal(aviso.valor);
      setCustomQuotaExtra(0);
    } else if (aviso.tipo.includes("Extraordinária") || aviso.tipo.includes("Extra")) {
      setCustomQuotaMensal(0);
      setCustomQuotaExtra(aviso.valor);
    } else {
      setCustomQuotaMensal(aviso.valor);
      setCustomQuotaExtra(0);
    }

    setCustomDescritivo(aviso.descricao);
    setCustomCondomino(frac?.proprietario?.nome || "Condómino Registado");
    setCustomNrecibo(nRec);
  };

  const abrirEdicaoAviso = (aviso: Aviso) => {
    setEditingAviso(aviso);
    setEditValorTotal(String(aviso.valor));
    setEditValorFCR(aviso.valor_fundo_reserva !== undefined ? String(aviso.valor_fundo_reserva) : "");
    setEditVencimento(aviso.vencimento);
    setEditDescricao(aviso.descricao);
  };

  const guardarEdicaoAviso = () => {
    if (!editingAviso) return;
    const novoValor = parseValorMonetario(editValorTotal);
    if (novoValor <= 0) return alert("Indique um valor total válido.");
    const novoValorFCR = editValorFCR ? parseValorMonetario(editValorFCR) : undefined;
    if (novoValorFCR !== undefined && novoValorFCR >= novoValor) {
      return alert("O valor do Fundo de Reserva tem de ser menor do que o valor total.");
    }

    const atualizacao: Partial<Aviso> = {
      valor: novoValor,
      valor_fundo_reserva: novoValorFCR,
      vencimento: editVencimento,
      descricao: editDescricao
    };
    setAvisos(prev => prev.map(a => a.id_aviso === editingAviso.id_aviso ? { ...a, ...atualizacao } : a));
    dbUpdate("avisos", { ...atualizacao, valor_fundo_reserva: novoValorFCR ?? null }, [["id_aviso", "eq", editingAviso.id_aviso]]).catch(console.error);
    registarLogAuditoria("Financeira", `Editou o aviso ${editingAviso.id_aviso}`, predio.id_predio, loggedUser, `Novo valor: ${novoValor.toFixed(2)}€`);
    setEditingAviso(null);
  };

  const eliminarAviso = (aviso: Aviso) => {
    if (aviso.id_movimento) {
      alert("Este aviso já tem um depósito real registado na Tesouraria — não pode ser eliminado. Se foi um erro, corrija o movimento diretamente em Movimentos & Tesouraria.");
      return;
    }
    if (!window.confirm(`Eliminar o aviso ${aviso.id_aviso.toUpperCase()} (${aviso.valor.toFixed(2)}€)? Esta ação não pode ser desfeita.`)) return;
    setAvisos(prev => prev.filter(a => a.id_aviso !== aviso.id_aviso));
    dbDelete("avisos", [["id_aviso", "eq", aviso.id_aviso]]).catch(console.error);
    registarLogAuditoria("Financeira", `Eliminou o aviso ${aviso.id_aviso}`, predio.id_predio, loggedUser, `${aviso.valor.toFixed(2)}€`);
  };

  const alterarEstadoAviso = (id: string, novoEstado: string) => {
    setAvisos(prev => prev.map(a => a.id_aviso === id ? { ...a, estado: novoEstado } : a));
    if (selectedAviso && selectedAviso.id_aviso === id) {
      setSelectedAviso(prev => prev ? { ...prev, estado: novoEstado } : null);
    }
    dbUpdate("avisos", { estado: novoEstado }, [["id_aviso", "eq", id]]).catch(console.error);
    registarLogAuditoria("Financeira", `Alterou o estado do aviso ${id} para "${novoEstado}"`, predio.id_predio, loggedUser);
  };

  const handleMarcarPagoComMovimento = async (aviso: Aviso, idConta: string, valorInformado: number) => {
    if (!idConta) {
      alert("Selecione a conta bancária onde o valor foi recebido antes de marcar como pago.");
      return;
    }
    const contaAlvo = contas.find(c => c.id_conta === idConta);
    if (!contaAlvo) {
      alert("Conta bancária inválida.");
      return;
    }
    const saldoDevedor = Math.round((aviso.valor - (aviso.valor_pago || 0)) * 100) / 100;
    if (valorInformado <= 0 || valorInformado > saldoDevedor + 0.01) {
      alert(`Indique um valor entre 0,01€ e o saldo em dívida (${saldoDevedor.toFixed(2)}€).`);
      return;
    }

    const frac = fracoes.find(f => f.id_fracao === aviso.id_fracao);
    const ehQuitacaoTotal = valorInformado >= saldoDevedor - 0.01;
    const novoMovimento: Movimento = {
      id_mov: "mov-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
      id_predio: predio.id_predio,
      id_conta: idConta,
      id_fracao: aviso.id_fracao,
      data: customDataPagamento || new Date().toISOString().split("T")[0],
      tipo: "Receita",
      valor: valorInformado,
      descricao: `${aviso.tipo || "Quota"} — Fração ${frac?.fracao_nome || aviso.id_fracao} (Aviso ${aviso.id_aviso})${ehQuitacaoTotal ? "" : " (tranche)"}`,
      categoria: (aviso.tipo || "").toLowerCase().includes("extra") ? "Quota Extraordinária" : "Quota Mensal",
      estado: "Justificado",
      metodo_pagamento: "Transferência Bancária"
    };

    ajustarSaldoContaReal(contaAlvo.id_conta, valorInformado).then(contaReal => {
      if (contaReal) setContas(prev => prev.map(c => c.id_conta === idConta ? contaReal : c));
    }).catch(console.error);

    setMovements(prev => [novoMovimento, ...prev]);
    saveMovimentoToSupabase(novoMovimento).catch(console.error);

    const novoValorPago = Math.round(((aviso.valor_pago || 0) + valorInformado) * 100) / 100;
    const atualizacaoAviso = {
      // "avisos.estado" só aceita "Pendente"/"Pago" (check constraint) — um
      // pagamento parcial fica "Pendente" na mesma; valor_pago (abaixo) é
      // quem regista quanto já foi pago, sem precisar de um 3º estado.
      estado: ehQuitacaoTotal ? "Pago" : "Pendente",
      valor_pago: novoValorPago,
      id_movimento: novoMovimento.id_mov,
      id_conta: idConta
    };
    setAvisos(prev => prev.map(a => a.id_aviso === aviso.id_aviso ? { ...a, ...atualizacaoAviso } : a));
    if (selectedAviso && selectedAviso.id_aviso === aviso.id_aviso) {
      setSelectedAviso(prev => prev ? { ...prev, ...atualizacaoAviso } : null);
    }
    dbUpdate("avisos", atualizacaoAviso, [["id_aviso", "eq", aviso.id_aviso]]).catch(console.error);
    registarLogAuditoria(
      "Financeira",
      ehQuitacaoTotal ? `Liquidou o aviso ${aviso.id_aviso}` : `Registou um pagamento parcial do aviso ${aviso.id_aviso}`,
      predio.id_predio,
      loggedUser,
      `${valorInformado.toFixed(2)}€ via ${contaAlvo.banco}${ehQuitacaoTotal ? "" : ` — saldo em dívida: ${(saldoDevedor - valorInformado).toFixed(2)}€`}`
    );

    setARegistarPagamento(false);
    setPagamentoContaId("");
    setPagamentoValorInput("");
  };

  const fecharModal = () => {
    setSelectedAviso(null);
  };

  const handleDownloadDocumentoOficial = () => {
    if (!selectedAviso) return;
    const frac = fracoes.find(f => f.id_fracao === selectedAviso.id_fracao);
    const isExtra = selectedAviso.tipo.toLowerCase().includes("extra");
    const temFCR = typeof selectedAviso.valor_fundo_reserva === "number" && selectedAviso.valor_fundo_reserva > 0;

    const rubricas: import("../types").ReciboQuitacao["rubricas"] = [];
    if (temFCR) {
      const valorOrdinaria = Math.round((selectedAviso.valor - (selectedAviso.valor_fundo_reserva || 0)) * 100) / 100;
      rubricas.push({ descricao: "Quota de Condomínio Ordinária", valor: valorOrdinaria, tipo: "Quota Ordinária" });
      rubricas.push({ descricao: "Fundo Comum de Reserva (FCR)", valor: selectedAviso.valor_fundo_reserva || 0, tipo: "Fundo Comum de Reserva" });
    } else if (isExtra) {
      rubricas.push({ descricao: customDescritivo || selectedAviso.descricao, valor: selectedAviso.valor, tipo: "Quota Extraordinária" });
    } else {
      rubricas.push({ descricao: customDescritivo || selectedAviso.descricao, valor: selectedAviso.valor, tipo: "Quota Ordinária" });
    }

    const recNumStr = customNrecibo || formatQuotaReceiptNumber(selectedAviso.id_aviso.toUpperCase().replace("AV-", ""));
    const dtPag = customDataPagamento || selectedAviso.data || new Date().toISOString().split("T")[0];
    const dtEmissao = selectedAviso.data || dtPag;

    downloadOfficialReceiptPDF(
      {
        id_recibo: recNumStr,
        tipoDocumento: docType === "RECIBO" ? "recibo" : "nota_cobranca",
        numero_sequencial: 1,
        ano: Number(dtPag.substring(0, 4)) || new Date().getFullYear(),
        id_predio: predio.id_predio,
        id_fracao: selectedAviso.id_fracao,
        nome_condomino: customCondomino || selectedAviso.proprietario_nome || frac?.proprietario?.nome || "Condómino Registado",
        nif_condomino: selectedAviso.proprietario_nif || frac?.proprietario?.nif || "",
        fracao_nome: frac?.fracao_nome || "",
        permilagem: frac?.permilagem || 0,
        data_emissao: dtEmissao,
        data_pagamento: dtPag,
        metodo_pagamento: "Transferência Bancária",
        valor_total: selectedAviso.valor,
        rubricas,
        iban_predio: customIban || escolherIbanContaPorTipo(contas, selectedAviso.tipo) || predio.iban || "",
        codigo_verificacao_hash: selectedAviso.id_aviso.toUpperCase(),
        emitido_por: loggedUser.nome || "Administração do Condomínio",
        adminNome: loggedUser.nome ? `${loggedUser.nome} (Administração)` : "Administração do Condomínio",
        adminSignatureBase64: localStorage.getItem("admin_signature_digital") || undefined
      },
      predio,
      frac
    );

    if (setDocumentos) {
      const isRecibo = docType === "RECIBO";
      setDocumentos(prev => [
        ...prev,
        {
          id_doc: "doc-" + (isRecibo ? "rec-" : "nc-") + Math.floor(10000 + Math.random() * 90000),
          id_predio: predio.id_predio,
          nome: `${isRecibo ? "Recibo" : "Nota_Cobranca"}_${recNumStr.replace(/[^a-zA-Z0-9_-]/g, "_")}_Fracao_${frac?.fracao_nome || "A"}.pdf`,
          tipo: isRecibo ? "Recibo" : "Nota de Cobrança",
          data_upload: dtPag,
          tamanho: "220 KB",
          categoria: "Pasta Paga. Quotas",
          sub_pasta: isRecibo ? "Recibos" : "Notas de cobrança",
          descricao: `${isRecibo ? "Recibo" : "Nota de cobrança"} nº ${recNumStr} - Fração ${frac?.fracao_nome || "A"} - ${customDescritivo || selectedAviso.descricao}`,
          visibilidade: "Público",
          autor: loggedUser.nome || "Administração",
          tema: "Pasta Paga. Quotas",
          ano: dtPag.substring(0, 4),
          tipo_arquivo: "documento",
          relevancia_perfis: ["ADMIN", "EMPRESA_GESTORA", "USER", "CONTABILISTA"]
        }
      ]);
    }
  };

  // Filtro estilo Excel dos Avisos Emitidos
  const avisosTiposUnicos = useMemo(() => Array.from(new Set(predioAvisos.map(a => a.tipo))), [predioAvisos]);
  const avisosEstadosUnicos = useMemo(() => Array.from(new Set(predioAvisos.map(a => a.estado))), [predioAvisos]);
  const avisosFracoesUnicas = useMemo(() => Array.from(new Set(predioAvisos.map(a => fracoes.find(f => f.id_fracao === a.id_fracao)?.fracao_nome || "?"))), [predioAvisos, fracoes]);
  const [filtroTiposAvisos, setFiltroTiposAvisos] = useState<Set<string>>(new Set());
  const [filtroEstadosAvisos, setFiltroEstadosAvisos] = useState<Set<string>>(new Set());
  const [filtroFracoesAvisos, setFiltroFracoesAvisos] = useState<Set<string>>(new Set());

  useEffect(() => {
    setFiltroTiposAvisos(prev => (prev.size === 0 ? new Set(avisosTiposUnicos) : prev));
  }, [avisosTiposUnicos.join("|")]);
  useEffect(() => {
    setFiltroEstadosAvisos(prev => (prev.size === 0 ? new Set(avisosEstadosUnicos) : prev));
  }, [avisosEstadosUnicos.join("|")]);
  useEffect(() => {
    setFiltroFracoesAvisos(prev => (prev.size === 0 ? new Set(avisosFracoesUnicas) : prev));
  }, [avisosFracoesUnicas.join("|")]);

  // Pesquisa livre — id do aviso, descrição, fração ou nome do condómino,
  // para além dos filtros de coluna (mais rápida do que abrir o filtro de
  // cada coluna quando só se procura um termo, ex: "julho" ou "guerra").
  const [pesquisaAvisos, setPesquisaAvisos] = useState("");

  const predioAvisosFiltrados = predioAvisos.filter(a => {
    const frac = fracoes.find(f => f.id_fracao === a.id_fracao);
    const nomeFracao = frac?.fracao_nome || "?";
    if (!filtroTiposAvisos.has(a.tipo) || !filtroEstadosAvisos.has(a.estado) || !filtroFracoesAvisos.has(nomeFracao)) return false;
    const termo = pesquisaAvisos.trim().toLowerCase();
    if (!termo) return true;
    const alvo = `${a.id_aviso} ${a.descricao} ${nomeFracao} ${frac?.proprietario?.nome || ""}`.toLowerCase();
    return alvo.includes(termo);
  });

  const exportarAvisosXLS = () => {
    const headers = ["Doc ID", "Fração", "Condómino", "Data", "Vencimento", "Descrição", "Tipo", "Valor (€)", "Estado"];
    const rows = predioAvisosFiltrados.map(a => {
      const frac = fracoes.find(f => f.id_fracao === a.id_fracao);
      return [
        a.id_aviso.toUpperCase(),
        frac?.fracao_nome || "?",
        frac?.proprietario?.nome || "",
        formatDatePT(a.data),
        formatDatePT(a.vencimento),
        a.descricao,
        a.tipo,
        a.valor.toFixed(2),
        a.estado
      ];
    });
    exportToXLS(`Avisos_Cobranca_${predio.nome.replace(/\s+/g, "_")}`, headers, rows);
  };

  return (
    <div className="space-y-4 animate-fadeIn">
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
      {/* Header Principal do Módulo */}
      <div className="bg-white p-6 rounded-2xl border border-slate-200 shadow-sm flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1 bg-emerald-50 text-emerald-700 rounded-lg text-xs font-bold mb-2 border border-emerald-200">
            <Calculator className="w-3.5 h-3.5" />
            <span>Módulo Financeiro Oficial</span>
          </div>
          <h2 className="text-xl font-black text-slate-900">Quotas & Orçamento Anual</h2>
          <p className="text-xs text-slate-600 mt-1">
            Orçamento anual e adendas, cálculo e emissão de quotas (ordinárias e extraordinárias) e avisos de cobrança já emitidos — tudo interligado às contas bancárias do edifício. Clique em cada secção para abrir.
          </p>
        </div>
      </div>

      {/* Banner de Validação de Permilagem Legal — sempre visível, é o alerta jurídico mais importante do módulo */}
      <div
        className={`p-4 rounded-xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 ${
          totalPermilagem === 1000
            ? "bg-emerald-50/70 border-emerald-200 text-emerald-900"
            : "bg-amber-50/80 border-amber-200 text-amber-900"
        }`}
      >
        <div className="flex items-center gap-3">
          <div className={`p-2 rounded-lg shrink-0 ${totalPermilagem === 1000 ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}`}>
            {totalPermilagem === 1000 ? <CheckCircle2 className="w-4 h-4" /> : <AlertTriangle className="w-4 h-4" />}
          </div>
          <div>
            <h4 className="text-xs font-black uppercase tracking-wider">
              {totalPermilagem === 1000 ? "Integridade Jurídica Conforme (Art. 1418.º do Código Civil)" : "Aviso de Permilagem do Edifício"}
            </h4>
            <p className="text-[11px] text-slate-600 mt-0.5">
              {totalPermilagem === 1000
                ? "A soma das permilagens totaliza exatamente 1000‰ legais. A partilha de encargos é estritamente proporcional."
                : `A soma das frações é de ${totalPermilagem}‰. Recomenda-se retificar para 1000‰ para validade fiscal plena.`}
            </p>
          </div>
        </div>
        <span className="font-mono font-black text-sm px-3 py-1 bg-white rounded-lg border border-slate-200 shadow-xs shrink-0">
          {totalPermilagem}‰ / 1000‰
        </span>
      </div>

      {sucessoEmissao && (
        <div className="bg-emerald-50 border border-emerald-300 text-emerald-900 p-4 rounded-xl flex items-center gap-3 animate-fadeIn shadow-xs">
          <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
          <p className="text-xs font-bold">{sucessoEmissao}</p>
        </div>
      )}

      {/* SECÇÃO 1 — ORÇAMENTO ANUAL & ADENDAS */}
      {(loggedUser.role === 'ADMIN' || loggedUser.role === 'EMPRESA_GESTORA') && (
        <AccordionSection
          title="1. Orçamento Anual & Adendas"
          aria-label="1. Orçamento Anual & Adendas"
          subtitle="Define o orçamento anual em vigor, regista revisões aprovadas em assembleia e emite as quotas mensais em lote"
          icon={<FileSignature className="w-4 h-4" />}
        >
          <form onSubmit={gerarOrcamentoMensal} className="space-y-4 no-print">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div className="flex flex-col">
                <label className="text-xs font-semibold text-slate-600 mb-1">Orçamento Geral Anual (€) *</label>
                <input
                  type="text"
                  inputMode="decimal"
                  required
                  value={orcamentoAnual}
                  onChange={e => setOrcamentoAnual(e.target.value)}
                  placeholder="Ex: 5000"
                  className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-emerald-500 font-mono"
                />
              </div>
              <div className="flex flex-col">
                <label className="text-xs font-semibold text-slate-600 mb-1">Mês de Emissão *</label>
                <select value={mes} onChange={e => setMes(e.target.value)} className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-emerald-500 bg-white text-slate-900">
                  <option value="Janeiro">Janeiro</option>
                  <option value="Fevereiro">Fevereiro</option>
                  <option value="Março">Março</option>
                  <option value="Abril">Abril</option>
                  <option value="Maio">Maio</option>
                  <option value="Junho">Junho</option>
                  <option value="Julho">Julho</option>
                  <option value="Agosto">Agosto</option>
                  <option value="Setembro">Setembro</option>
                  <option value="Outubro">Outubro</option>
                  <option value="Novembro">Novembro</option>
                  <option value="Dezembro">Dezembro</option>
                </select>
              </div>
              <div className="flex flex-col">
                <label className="text-xs font-semibold text-slate-600 mb-1">Ano de Emissão *</label>
                <input
                  type="text"
                  inputMode="numeric"
                  required
                  value={anoEmissao}
                  onChange={e => setAnoEmissao(e.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
                  placeholder={String(new Date().getFullYear())}
                  className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-emerald-500 font-mono"
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="submit" className="bg-emerald-600 text-white px-4 py-2 rounded-lg text-xs font-semibold hover:bg-emerald-700 transition-colors cursor-pointer flex items-center space-x-2">
                <i className="fa-solid fa-paper-plane"></i>
                <span>Emitir Quotas em Lote Proporcional</span>
              </button>
              <button
                type="button"
                onClick={abrirTabelaCalculoOrdinaria}
                title="Mostra a tabela de cálculo por fração (Quota Mensal + Fundo de Reserva = Quota Ordinária) e permite exportar"
                aria-label="Mostra a tabela de cálculo por fração (Quota Mensal + Fundo de Reserva = Quota Ordinária) e permite exportar"
                className="bg-white border border-slate-300 text-slate-700 px-4 py-2 rounded-lg text-xs font-semibold hover:bg-slate-50 transition-colors cursor-pointer flex items-center space-x-2"
              >
                <Calculator className="w-3.5 h-3.5" />
                <span>Ver Tabela de Cálculo (Quota + FCR) por Fração</span>
              </button>
            </div>
          </form>

          <div className="border-t border-slate-100 pt-4 space-y-4">
            <div className="flex items-center space-x-2">
              <span className="p-1.5 bg-blue-50 text-blue-600 rounded-lg">
                <i className="fa-solid fa-chart-pie text-sm"></i>
              </span>
              <div>
                <h3 className="text-sm font-bold text-slate-800">Previsão de Orçamento para o Ano {opAnoExercicio}</h3>
                <p className="text-xs text-slate-600">Justifica o valor do orçamento aos condóminos: receita prevista, despesas fixas, fundo de maneio e fundo de reserva (FCR) previstos, antes de aprovar a adenda abaixo.</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="flex flex-col">
                <label className="text-xs font-semibold text-slate-600 mb-1">Ano do Exercício *</label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={opAnoExercicio}
                  onChange={e => setOpAnoExercicio(e.target.value.replace(/[^0-9]/g, "").slice(0, 4))}
                  className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-blue-500 font-mono"
                />
              </div>
              <div className="flex flex-col md:col-span-2">
                <label className="text-xs font-semibold text-slate-600 mb-1">
                  Receita Prevista — Quota + Fundo de Reserva (€/ano) *
                  {receitaPrevistaSugerida > 0 && (
                    <button
                      type="button"
                      onClick={() => setOpReceitaPrevista(String(receitaPrevistaSugerida))}
                      className="ml-2 text-[10px] font-bold text-blue-600 hover:text-blue-800 cursor-pointer"
                      title="Preenche com a soma real das quotas atuais de todas as frações × 12 meses"
                    >
                      usar sugestão: {receitaPrevistaSugerida.toFixed(2)} €
                    </button>
                  )}
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={opReceitaPrevista}
                  onChange={e => setOpReceitaPrevista(e.target.value)}
                  placeholder="Ex: 7691,40"
                  className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-blue-500 font-mono"
                />
              </div>
            </div>

            <div className="bg-slate-50 border border-slate-100 rounded-xl p-3 space-y-2">
              <div className="flex items-center justify-between">
                <h4 className="text-xs font-bold text-slate-800">Despesas Fixas Previstas</h4>
                <button type="button" onClick={handleAdicionarRubricaOp} className="text-[11px] font-semibold text-blue-600 hover:text-blue-800 cursor-pointer flex items-center gap-1">
                  <i className="fa-solid fa-plus"></i> Adicionar rubrica
                </button>
              </div>
              {opDespesasFixas.map((r, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <input
                    type="text"
                    value={r.categoria}
                    onChange={e => handleAlterarRubricaOp(idx, "categoria", e.target.value)}
                    placeholder="Categoria (ex: Elevadores)"
                    className="border border-slate-200 px-2.5 py-1.5 text-xs rounded-lg flex-1"
                  />
                  <input
                    type="text"
                    inputMode="decimal"
                    value={r.valor_anual === 0 ? "" : String(r.valor_anual)}
                    onChange={e => handleAlterarRubricaOp(idx, "valor_anual", e.target.value)}
                    placeholder="€/ano"
                    className="border border-slate-200 px-2.5 py-1.5 text-xs rounded-lg font-mono w-28 text-right"
                  />
                  <button type="button" onClick={() => handleRemoverRubricaOp(idx)} className="text-slate-400 hover:text-red-500 cursor-pointer shrink-0" title="Remover rubrica">
                    <i className="fa-solid fa-trash-can"></i>
                  </button>
                </div>
              ))}
              <div className="text-right text-xs font-bold text-slate-700 pt-1 border-t border-slate-200">
                Total Despesas Fixas: {opTotalDespesasFixas.toFixed(2)} €/ano
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="flex flex-col">
                <label className="text-xs font-semibold text-slate-600 mb-1">Fundo de Maneio Previsto (€/ano)</label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={opFundoManeio}
                  onChange={e => setOpFundoManeio(e.target.value)}
                  placeholder="Ex: 1000"
                  className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-blue-500 font-mono"
                />
              </div>
              <div className="flex flex-col">
                <label className="text-xs font-semibold text-slate-600 mb-1">Observações (opcional)</label>
                <input
                  type="text"
                  value={opObservacoes}
                  onChange={e => setOpObservacoes(e.target.value)}
                  placeholder="Nota para a assembleia"
                  className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-blue-500"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
              <div className="bg-indigo-50 border border-indigo-200 rounded-lg p-2.5">
                <p className="text-[10px] font-bold text-indigo-700 uppercase">Quota Ordinária (90%)</p>
                <p className="font-mono font-black text-indigo-900">{opQuotaOrdinariaDisponivel.toFixed(2)} €</p>
              </div>
              <div className="bg-violet-50 border border-violet-200 rounded-lg p-2.5">
                <p className="text-[10px] font-bold text-violet-700 uppercase">FCR Previsto (10%)</p>
                <p className="font-mono font-black text-violet-900">{opFcrPrevisto.toFixed(2)} €</p>
              </div>
              <div className="bg-slate-100 border border-slate-200 rounded-lg p-2.5">
                <p className="text-[10px] font-bold text-slate-700 uppercase">Total Despesas Previstas</p>
                <p className="font-mono font-black text-slate-900">{opTotalDespesasPrevistas.toFixed(2)} €</p>
              </div>
              <div className={`rounded-lg p-2.5 border ${opSaldoPrevisto >= 0 ? "bg-emerald-50 border-emerald-200" : "bg-red-50 border-red-200"}`}>
                <p className={`text-[10px] font-bold uppercase ${opSaldoPrevisto >= 0 ? "text-emerald-700" : "text-red-700"}`}>Saldo Previsto</p>
                <p className={`font-mono font-black ${opSaldoPrevisto >= 0 ? "text-emerald-900" : "text-red-900"}`}>{opSaldoPrevisto.toFixed(2)} €</p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <select
                value={opAtaId}
                onChange={e => setOpAtaId(e.target.value)}
                className="border border-slate-200 px-3 py-2 text-xs rounded-lg focus:outline-blue-500 bg-white"
              >
                <option value="">— Ata da assembleia (necessária para aprovar) —</option>
                {atasEmitidas.map(r => (
                  <option key={r.id_reuniao} value={r.id_reuniao}>
                    Ata {r.numero_ata || "s/nº"} — {r.tema} ({formatDatePT(r.data)})
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={opAGravar}
                onClick={() => handleGravarOrcamentoPrevisional("rascunho")}
                className="bg-white border border-slate-300 text-slate-700 px-3.5 py-2 rounded-lg text-xs font-bold hover:bg-slate-50 transition-colors cursor-pointer disabled:opacity-50"
              >
                Gravar Rascunho
              </button>
              <button
                type="button"
                disabled={opAGravar}
                onClick={() => handleGravarOrcamentoPrevisional("aprovado_assembleia")}
                className="bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
              >
                Aprovar em Assembleia e Criar Adenda
              </button>
              <button
                type="button"
                onClick={handleExportarOrcamentoPrevisionalPDF}
                className="bg-white border border-slate-300 text-slate-700 px-3.5 py-2 rounded-lg text-xs font-bold hover:bg-slate-50 transition-colors cursor-pointer flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                Exportar PDF
              </button>
              {opExistente && (
                <span className={`px-2.5 py-1 rounded-full text-[10px] font-bold ${opExistente.estado === "aprovado_assembleia" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>
                  {opExistente.estado === "aprovado_assembleia" ? "Aprovado em Assembleia" : "Rascunho"}
                </span>
              )}
            </div>
          </div>

          <div className="border-t border-slate-100 pt-4 space-y-4">
            <div className="flex items-center space-x-2">
              <span className="p-1.5 bg-indigo-50 text-indigo-600 rounded-lg">
                <i className="fa-solid fa-file-signature text-sm"></i>
              </span>
              <div>
                <h3 className="text-sm font-bold text-slate-800">Adendas & Revisões ao Orçamento Anual</h3>
                <p className="text-xs text-slate-600">Regista uma revisão aprovada em assembleia a meio do ano (mantém o histórico do valor anterior, entra em vigor sozinha na data indicada).</p>
              </div>
            </div>

            {revisaoEmVigor && (
              <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200 text-xs text-indigo-800">
                <strong>Em vigor desde {formatDatePT(revisaoEmVigor.data_vigencia)}:</strong> {revisaoEmVigor.valor.toFixed(2)} € /ano
                {revisaoEmVigor.aprovado_em_assembleia ? " (aprovado em assembleia)" : ""}
                {revisaoEmVigor.motivo ? ` — ${revisaoEmVigor.motivo}` : ""}
              </div>
            )}

            <form onSubmit={handleAddRevisaoOrcamento} className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
              <div className="flex flex-col">
                <label className="text-xs font-semibold text-slate-600 mb-1">Novo Valor Anual (€) *</label>
                <input type="text" inputMode="decimal" value={novaRevisaoValor} onChange={e => setNovaRevisaoValor(e.target.value)} placeholder="Ex: 12000" className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-emerald-500 font-mono" />
              </div>
              <div className="flex flex-col">
                <label className="text-xs font-semibold text-slate-600 mb-1">Vigência a partir de *</label>
                <input type="date" value={novaRevisaoData} onChange={e => setNovaRevisaoData(e.target.value)} className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-emerald-500" />
              </div>
              <div className="flex flex-col">
                <label className="text-xs font-semibold text-slate-600 mb-1">Ata da Decisão</label>
                <select
                  value={novaRevisaoAtaId}
                  onChange={e => setNovaRevisaoAtaId(e.target.value)}
                  className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-emerald-500 bg-white"
                >
                  <option value="">— Sem ata associada —</option>
                  {atasEmitidas.map(r => (
                    <option key={r.id_reuniao} value={r.id_reuniao}>
                      Ata {r.numero_ata || "s/nº"} — {r.tema} ({formatDatePT(r.data)})
                    </option>
                  ))}
                </select>
                {atasEmitidas.length === 0 && (
                  <span className="text-[10px] text-amber-600 mt-0.5">Nenhuma ata emitida ainda em Assembleias — pode continuar sem associar.</span>
                )}
                <input
                  type="text"
                  value={novaRevisaoMotivo}
                  onChange={e => setNovaRevisaoMotivo(e.target.value)}
                  placeholder="Nota adicional (opcional)"
                  className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-emerald-500 mt-1.5"
                />
              </div>
              <div className="flex items-center gap-3">
                <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 cursor-pointer">
                  <input type="checkbox" checked={novaRevisaoAssembleia} onChange={e => setNovaRevisaoAssembleia(e.target.checked)} className="cursor-pointer" />
                  Aprovado em assembleia
                </label>
                <button type="submit" className="bg-indigo-600 hover:bg-indigo-700 text-white px-3.5 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer shrink-0">
                  {editingRevisaoId ? "Guardar Alterações" : "Registar Revisão"}
                </button>
                {editingRevisaoId && (
                  <button type="button" onClick={handleCancelarEdicaoRevisao} className="bg-slate-100 hover:bg-slate-200 text-slate-600 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer shrink-0">
                    Cancelar
                  </button>
                )}
              </div>
            </form>

            {revisoesOrcamento.length > 0 && (
              <div className="overflow-x-auto border border-slate-100 rounded-xl">
                <table className="w-full text-xs text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
                      <th className="p-2.5">Vigência</th>
                      <th className="p-2.5 text-right">Valor Anual</th>
                      <th className="p-2.5">Motivo</th>
                      <th className="p-2.5 text-center">Assembleia</th>
                      <th className="p-2.5 text-center">Estado</th>
                      <th className="p-2.5"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {revisoesOrcamento.map(r => (
                      <tr key={r.id_revisao} className={`border-b border-slate-100 hover:bg-slate-50/50 ${r.id_revisao === revisaoEmVigor?.id_revisao ? "bg-indigo-50/40" : ""}`}>
                        <td className="p-2.5 font-mono text-slate-600">{formatDatePT(r.data_vigencia)}</td>
                        <td className="p-2.5 text-right font-bold font-mono text-slate-800">{r.valor.toFixed(2)} €</td>
                        <td className="p-2.5 text-slate-600">{r.motivo || "—"}</td>
                        <td className="p-2.5 text-center">{r.aprovado_em_assembleia ? "✅" : "—"}</td>
                        <td className="p-2.5 text-center">
                          {r.id_revisao === revisaoEmVigor?.id_revisao ? (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[9px] font-bold">Em Vigor</span>
                          ) : r.data_vigencia > new Date().toISOString().split("T")[0] ? (
                            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[9px] font-bold">Agendada</span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 text-[9px] font-bold">Histórico</span>
                          )}
                        </td>
                        <td className="p-2.5 text-right">
                          {loggedUser.role === "ADMIN" && (
                            <div className="flex items-center justify-end gap-2.5">
                              <button onClick={() => handleIniciarEdicaoRevisao(r)} className="text-slate-600 hover:text-indigo-600 cursor-pointer" title="Editar">
                                <i className="fa-solid fa-pen"></i>
                              </button>
                              <button onClick={() => handleRemoverRevisaoOrcamento(r)} className="text-slate-600 hover:text-red-500 cursor-pointer" title="Eliminar">
                                <i className="fa-solid fa-trash-can"></i>
                              </button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Aplicar a revisão às quotas por fração — corrige manualmente,
                aplica regras em lote e recalcula os avisos já emitidos. */}
            {novaRevisaoValor && parseValorMonetario(novaRevisaoValor) > 0 && (
              <div className="border-t border-slate-100 pt-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-bold text-slate-800">Aplicar Revisão às Quotas por Fração</h4>
                  </div>
                  <button
                    type="button"
                    onClick={() => { setNovaRevisaoValor(""); setOverridesQuotaFracao({}); }}
                    title="Fecha esta pré-visualização sem aplicar nada"
                    aria-label="Fecha esta pré-visualização sem aplicar nada"
                    className="text-[11px] font-semibold text-slate-600 hover:text-red-600 shrink-0 cursor-pointer flex items-center gap-1"
                  >
                    <i className="fa-solid fa-xmark"></i> Fechar
                  </button>
                </div>

                <div className="bg-amber-50 border-2 border-amber-300 rounded-xl px-3 py-2.5 flex items-start gap-2">
                  <i className="fa-solid fa-triangle-exclamation text-amber-600 mt-0.5"></i>
                  <p className="text-[11px] text-amber-900 font-semibold leading-snug">
                    "Valor Atual" é a quota realmente em vigor agora. "Nova Quota" é esse valor + a regra de aumento
                    aplicada abaixo (ou editada à mão) — ainda NADA foi alterado nos avisos.
                    Só muda depois de clicar em "Aplicar Revisão" mais abaixo, e só a partir de {formatDatePT(novaRevisaoData)}.
                  </p>
                </div>

                <div className="flex flex-wrap items-end gap-2 bg-slate-50 border border-slate-100 rounded-xl p-3">
                  <div className="flex flex-col">
                    <label className="text-[10px] font-semibold text-slate-600 mb-1">Aplicar regra em lote a</label>
                    <select value={regraLoteTipoAlvo} onChange={e => setRegraLoteTipoAlvo(e.target.value)} className="border border-slate-200 px-2.5 py-1.5 text-xs rounded-lg bg-white text-slate-900">
                      <option value="todas">Todas as Frações</option>
                      <option value="habitacionais">Frações Habitacionais (T1, T2, T3...)</option>
                      <option value="lojas">Só Lojas Comerciais</option>
                      {tipologiasDisponiveis.map(t => <option key={t} value={t}>Só {t}</option>)}
                    </select>
                  </div>
                  <div className="flex flex-col">
                    <label className="text-[10px] font-semibold text-slate-600 mb-1">Somar (€, negativo para subtrair)</label>
                    <input type="text" inputMode="decimal" value={regraLoteDelta} onChange={e => setRegraLoteDelta(e.target.value)} placeholder="Ex: 5 ou -2,50" className="border border-slate-200 px-2.5 py-1.5 text-xs rounded-lg font-mono w-32" />
                  </div>
                  <div className="flex flex-col">
                    <label className="text-[10px] font-semibold text-slate-600 mb-1">Aumentar (%, negativo para reduzir)</label>
                    <input type="text" inputMode="decimal" value={regraLotePercent} onChange={e => setRegraLotePercent(e.target.value)} placeholder="Ex: 3 ou -1,5" className="border border-slate-200 px-2.5 py-1.5 text-xs rounded-lg font-mono w-28" />
                  </div>
                  <button type="button" onClick={handleAplicarRegraLote} className="bg-slate-700 hover:bg-slate-800 text-white px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer">
                    Aplicar Regra
                  </button>
                  {Object.keys(overridesQuotaFracao).length > 0 && (
                    <button type="button" onClick={() => setOverridesQuotaFracao({})} className="text-xs font-semibold text-slate-600 hover:text-red-600 cursor-pointer">
                      Repor valores atuais
                    </button>
                  )}
                </div>

                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={handleExportarTabelaRevisaoXLS}
                    className="text-xs font-bold text-emerald-700 hover:text-emerald-900 hover:bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-1.5 transition-colors cursor-pointer flex items-center gap-1.5"
                  >
                    <i className="fa-solid fa-file-excel"></i> Exportar Tabela (XLS)
                  </button>
                </div>

                <div className="overflow-x-auto border border-slate-100 rounded-xl max-h-72 overflow-y-auto">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead className="sticky top-0 bg-slate-50">
                      <tr className="border-b border-slate-200 text-slate-600 font-bold">
                        <th className="p-2.5">Fração</th>
                        <th className="p-2.5">Condómino</th>
                        <th className="p-2.5 text-right">Valor Atual</th>
                        <th className="p-2.5 text-right">Nova Quota — a partir de {formatDatePT(novaRevisaoData)} (editável)</th>
                        <th className="p-2.5 text-right">Quota Mensal (90%)</th>
                        <th className="p-2.5 text-right">Fundo de Reserva (10%)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {predioFracoes.map(f => {
                        const valorFinal = quotaFinalRevisao(f);
                        const valorFCR = Math.round(valorFinal * 0.10 * 100) / 100;
                        const valorOrdinaria = Math.round((valorFinal - valorFCR) * 100) / 100;
                        return (
                        <tr key={f.id_fracao} className="border-b border-slate-100">
                          <td className="p-2.5 font-bold text-slate-700">{f.fracao_nome}</td>
                          <td className="p-2.5 text-slate-600">{f.proprietario?.nome || "Vago"}</td>
                          <td className="p-2.5 text-right font-mono text-slate-600">{quotaCalculadaRevisao(f).toFixed(2)} €</td>
                          <td className="p-2.5 text-right">
                            <input
                              type="text"
                              inputMode="decimal"
                              value={overridesQuotaFracao[f.id_fracao] ?? ""}
                              placeholder={quotaCalculadaRevisao(f).toFixed(2)}
                              onChange={e => setOverridesQuotaFracao(prev => ({ ...prev, [f.id_fracao]: e.target.value }))}
                              className="w-24 border border-slate-200 px-2 py-1 text-right text-xs rounded-lg font-mono focus:outline-indigo-500"
                            />
                          </td>
                          <td className="p-2.5 text-right font-mono text-slate-600">{valorOrdinaria.toFixed(2)} €</td>
                          <td className="p-2.5 text-right font-mono text-slate-600">{valorFCR.toFixed(2)} €</td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>

                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 cursor-pointer">
                    <input type="checkbox" checked={criarDiferencaMesesPagos} onChange={e => setCriarDiferencaMesesPagos(e.target.checked)} className="cursor-pointer" />
                    Cobrar diferença a quem já pagou meses a partir da vigência
                  </label>
                  <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 cursor-pointer">
                    <input type="checkbox" checked={enviarEmailRevisao} onChange={e => setEnviarEmailRevisao(e.target.checked)} className="cursor-pointer" />
                    Enviar email a todos os condóminos
                  </label>
                </div>

                <button
                  type="button"
                  onClick={handleAplicarRevisaoQuotas}
                  disabled={aAplicarRevisao}
                  className="bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white px-4 py-2 rounded-lg text-xs font-bold transition-colors cursor-pointer flex items-center gap-2"
                >
                  <i className={`fa-solid ${aAplicarRevisao ? "fa-spinner fa-spin" : "fa-rotate"}`}></i>
                  {aAplicarRevisao ? "A aplicar..." : `Aplicar Revisão a partir de ${novaRevisaoData ? formatDatePT(novaRevisaoData) : "—"}`}
                </button>
              </div>
            )}
          </div>
        </AccordionSection>
      )}

      {/* SECÇÃO 2 — CÁLCULO DE QUOTAS POR FRAÇÃO */}
      <AccordionSection
        id="seccao-2-calculo-quotas"
        open={secao2Aberta}
        onToggle={setSecao2Aberta}
        title="2. Cálculo de Quotas por Fração"
        aria-label="2. Cálculo de Quotas por Fração"
        subtitle={`Repartição proporcional pela permilagem, quotas extraordinárias (obras/FCR) e discriminação das ${predioFracoes.length} frações`}
        icon={<Calculator className="w-4 h-4" />}
        badge={
          loggedUser.role === "ADMIN" && (
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); handleExportarPDF(); }}
              className="px-2.5 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-[10px] font-bold transition-all flex items-center gap-1.5 cursor-pointer border border-slate-300"
            >
              <Download className="w-3 h-3 text-slate-600" />
              <span>Mapa PDF</span>
            </button>
          )
        }
      >
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-slate-50/70 p-5 rounded-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-emerald-50 text-emerald-600 rounded-xl">
                  <CreditCard className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-800">Quotas Ordinárias Mensais</h3>
                  <p className="text-[10px] text-slate-600">Despesas correntes (limpeza, eletricidade, elevadores, seguro)</p>
                </div>
              </div>
              <span className="text-[10px] font-black uppercase px-2 py-0.5 bg-emerald-100 text-emerald-800 rounded">Corrente</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-600 block mb-1">Orçamento Mensal Global (€)</label>
                <input
                  type="number"
                  value={orcamentoRegular}
                  readOnly
                  disabled
                  title="Valor real em vigor, vindo do Orçamento Anual definido acima — não editável aqui para nunca duplicar a emissão automática mensal (dia 25)."
                  aria-label="Valor real em vigor, vindo do Orçamento Anual definido acima — não editável aqui para nunca duplicar a emissão automática mensal (dia 25)."
                  className="w-full border border-slate-200 px-3 py-2 text-xs rounded-xl bg-slate-100 font-mono font-bold text-slate-600 cursor-not-allowed"
                />
                <p className="text-[9.5px] text-slate-600 mt-1">Vem do Orçamento Anual (secção 1 acima). A quota ordinária é sempre emitida automaticamente no dia 25 — aqui só se emite a extraordinária.</p>
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-600 block mb-1">Dia Limite de Pagamento Mensal</label>
                <input
                  type="date"
                  value={dataLimiteRegular}
                  onChange={(e) => setDataLimiteRegular(e.target.value)}
                  className="w-full border border-slate-200 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 bg-white font-medium"
                />
              </div>
            </div>

            <div className="p-3.5 bg-white rounded-xl border border-slate-200 space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                  <Landmark className="w-3.5 h-3.5 text-emerald-600" />
                  <span>Conta Bancária de Destino (Ordinárias)</span>
                </label>
                <span className="text-[9px] font-bold text-slate-600">{predioContas.length} Contas Registadas</span>
              </div>
              {predioContas.length === 0 ? (
                <p className="text-xs text-amber-700 font-medium">Nenhuma conta bancária registada para este condomínio. Vá ao menu "Contas Bancárias" para registar.</p>
              ) : (
                <select
                  value={contaOrdinariaId}
                  onChange={(e) => setContaOrdinariaId(e.target.value)}
                  className="w-full border border-slate-200 px-3 py-2 text-xs rounded-xl bg-white font-bold text-slate-800 cursor-pointer focus:outline-emerald-500"
                >
                  {predioContas.map((c) => (
                    <option key={c.id_conta} value={c.id_conta}>
                      {c.banco} • {c.descricao || c.tipo} ({c.saldo_atual?.toFixed(2) || 0} €)
                    </option>
                  ))}
                </select>
              )}
              {contaOrdinariaSel && (
                <div className="pt-1 flex flex-wrap items-center justify-between text-[11px] text-slate-600">
                  <span className="font-mono font-semibold">IBAN: {contaOrdinariaSel.iban}</span>
                  <span className="font-bold text-emerald-700">Saldo: {contaOrdinariaSel.saldo_atual?.toFixed(2) || 0} €</span>
                </div>
              )}
            </div>
          </div>

          <div className="bg-slate-50/70 p-5 rounded-2xl border border-slate-200 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="p-2 bg-sky-50 text-sky-600 rounded-xl">
                  <Layers className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-800">Quotas Extraordinárias (Obras / FCR)</h3>
                  <p className="text-[10px] text-slate-600">Encargos com conservação excecional e obras deliberadas em assembleia</p>
                </div>
              </div>
              <span className="text-[10px] font-black uppercase px-2 py-0.5 bg-sky-100 text-sky-800 rounded">Extraordinária</span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-600 block mb-1">Valor Total Orçado (€)</label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={orcamentoExtra}
                  onChange={(e) => setOrcamentoExtra(e.target.value)}
                  className="w-full border border-slate-200 px-3 py-2 text-xs rounded-xl focus:outline-sky-500 bg-white font-mono font-bold"
                  placeholder="Ex: 5000"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-600 block mb-1">N.º de Prestações</label>
                <select
                  value={numPrestacoesExtra}
                  onChange={(e) => setNumPrestacoesExtra(Number(e.target.value))}
                  className="w-full border border-slate-200 px-3 py-2 text-xs rounded-xl focus:outline-sky-500 bg-white font-bold"
                >
                  <option value={1}>1x (Pagamento Único)</option>
                  <option value={2}>2x Prestações</option>
                  <option value={3}>3x Prestações</option>
                  <option value={5}>5x Prestações</option>
                  <option value={6}>6x Prestações</option>
                  <option value={10}>10x Prestações</option>
                  <option value={12}>12x Prestações</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-600 block mb-1">Data de Início do Pagamento</label>
                <input
                  type="date"
                  value={dataInicioExtra}
                  onChange={(e) => setDataInicioExtra(e.target.value)}
                  className="w-full border border-slate-200 px-3 py-2 text-xs rounded-xl focus:outline-sky-500 bg-white font-medium"
                />
                <span className="text-[10px] text-slate-600 mt-0.5 block">
                  {numPrestacoesExtra > 1
                    ? `Última prestação em ${new Date(dataLimiteExtraCalculada).toLocaleDateString("pt-PT")} (${numPrestacoesExtra} meses a partir daqui).`
                    : "Pagamento único, sem prestações seguintes."}
                </span>
              </div>
            </div>

            <div>
              <label className="text-[10px] font-bold uppercase tracking-wider text-slate-600 block mb-1">Obra Adjudicada</label>
              <select
                value={obraSelecionadaId}
                onChange={(e) => handleSelecionarObra(e.target.value)}
                className="w-full border border-slate-200 px-3 py-2 text-xs rounded-xl focus:outline-sky-500 bg-white font-bold text-slate-800 cursor-pointer"
              >
                <option value="">-- Sem obra ligada (finalidade livre, ex: reforço geral do FCR) --</option>
                {obrasAdjudicadasParaQuota.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.descricao} — {o.fornecedorNome} ({o.custoTotal.toFixed(2)} €) [{o.estado}]
                  </option>
                ))}
              </select>
              {obrasAdjudicadasParaQuota.length === 0 && (
                <p className="text-[10px] text-slate-600 mt-1">Nenhuma obra adjudicada a pedir quota extra de momento (Concursos & Adjudicação → Concursos & Orçamentos → adjudicar uma proposta).</p>
              )}
              {/* Aviso de segurança: reemitir uma obra que já tenha prestações
                  lançadas cria avisos duplicados (soma-se, não substitui) — não
                  bloqueia (pode ser mesmo intencional, ex: corrigir um valor),
                  só avisa antes de carregar em "Calcular & Emitir". Dá também
                  a opção de eliminar as prestações Pendentes já emitidas, para
                  corrigir valores/datas e reemitir de raiz em vez de acumular. */}
              {obraSelecionadaId && predioAvisos.some((a) => a.id_obra === obraSelecionadaId) && (
                <div className="text-[10px] text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5 mt-1.5 space-y-1.5">
                  <p>⚠️ Esta obra já tem prestações emitidas anteriormente. Emitir de novo cria avisos adicionais (não substitui os já emitidos).</p>
                  <button
                    type="button"
                    onClick={handleEliminarQuotaExtraDaObra}
                    disabled={aEliminarQuotaExtra}
                    className="text-red-700 hover:text-red-800 font-bold underline disabled:opacity-50 cursor-pointer"
                  >
                    {aEliminarQuotaExtra ? "A eliminar..." : "Eliminar prestações Pendentes desta obra e recomeçar"}
                  </button>
                </div>
              )}
            </div>

            <div>
              <label className="text-[10px] font-bold uppercase tracking-wider text-slate-600 block mb-1">
                Finalidade / Descrição {obraSelecionada && <span className="text-sky-600 normal-case font-medium">(preenchida a partir da obra selecionada, pode ajustar)</span>}
              </label>
              <input
                type="text"
                value={descricaoExtra}
                onChange={(e) => setDescricaoExtra(e.target.value)}
                className="w-full border border-slate-200 px-3 py-2 text-xs rounded-xl focus:outline-sky-500 bg-white font-medium text-slate-800"
                placeholder="Ex: Impermeabilização da cobertura e reparação de caleiras"
              />
            </div>

            <div className="p-3.5 bg-white rounded-xl border border-slate-200 space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-[10px] font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                  <Landmark className="w-3.5 h-3.5 text-sky-600" />
                  <span>Conta Bancária de Destino (FCR / Obras)</span>
                </label>
                <span className="text-[9px] font-bold text-sky-700 bg-sky-50 px-2 py-0.5 rounded border border-sky-200">{extraPorMesTotal.toFixed(2)} €/mês total</span>
              </div>
              {predioContas.length === 0 ? (
                <p className="text-xs text-amber-700 font-medium">Sem conta bancária registada para afetação extraordinária.</p>
              ) : (
                <select
                  value={contaExtraId}
                  onChange={(e) => setContaExtraId(e.target.value)}
                  className="w-full border border-slate-200 px-3 py-2 text-xs rounded-xl bg-white font-bold text-slate-800 cursor-pointer focus:outline-sky-500"
                >
                  {predioContas.map((c) => (
                    <option key={c.id_conta} value={c.id_conta}>
                      {c.banco} • {c.descricao || c.tipo} ({c.saldo_atual?.toFixed(2) || 0} €)
                    </option>
                  ))}
                </select>
              )}
              {contaExtraSel && (
                <div className="pt-1 flex flex-wrap items-center justify-between text-[11px] text-slate-600">
                  <span className="font-mono font-semibold">IBAN: {contaExtraSel.iban}</span>
                  <span className="font-bold text-sky-700">Saldo: {contaExtraSel.saldo_atual?.toFixed(2) || 0} €</span>
                </div>
              )}
            </div>

            {loggedUser.role === "ADMIN" && (
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => { setQuotaExtraCalculada(true); abrirTabelaCalculoExtra(); }}
                  disabled={(parseValorMonetario(orcamentoExtra) || 0) <= 0}
                  title={(parseValorMonetario(orcamentoExtra) || 0) <= 0 ? "Define um Orçamento Extraordinário para calcular." : "Calcula e abre a tabela de cálculo por fração (2.2), pronta a exportar"}
                  className="w-full px-4 py-2.5 bg-sky-700 hover:bg-sky-800 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-xl text-xs font-black transition-all flex items-center justify-center gap-2 cursor-pointer shadow-md"
                >
                  <Calculator className="w-3.5 h-3.5" />
                  <span>Calcular Quotas Extra</span>
                </button>

                {/* Envio da nota de cobrança: imediato (como sempre foi) ou
                    agendado para uma data/hora à escolha — pedido explícito
                    do administrador. Os avisos são sempre criados na hora;
                    só o envio da nota + email é que respeita esta escolha. */}
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 space-y-2">
                  <div className="flex gap-1.5 text-[10px] font-bold">
                    <button
                      type="button"
                      onClick={() => setEnvioExtraModo("imediato")}
                      className={`flex-1 px-2 py-1.5 rounded-lg transition-colors cursor-pointer ${envioExtraModo === "imediato" ? "bg-emerald-600 text-white" : "bg-white text-slate-600 border border-slate-200"}`}
                    >
                      <i className="fa-solid fa-bolt mr-1"></i>Enviar Imediatamente
                    </button>
                    <button
                      type="button"
                      onClick={() => setEnvioExtraModo("agendado")}
                      className={`flex-1 px-2 py-1.5 rounded-lg transition-colors cursor-pointer ${envioExtraModo === "agendado" ? "bg-indigo-600 text-white" : "bg-white text-slate-600 border border-slate-200"}`}
                    >
                      <i className="fa-solid fa-clock mr-1"></i>Agendar para Depois
                    </button>
                  </div>
                  {envioExtraModo === "agendado" && (
                    <input
                      type="datetime-local"
                      value={dataHoraAgendadaExtra}
                      onChange={(e) => setDataHoraAgendadaExtra(e.target.value)}
                      min={new Date().toISOString().slice(0, 16)}
                      className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-[11px] focus:outline-indigo-500"
                    />
                  )}
                </div>

                <button
                  type="button"
                  id="btn-guardar-quotas-supabase"
                  onClick={handleEmitirQuotasEmLote}
                  disabled={(parseValorMonetario(orcamentoExtra) || 0) <= 0 || !quotaExtraCalculada || aEmitirExtra}
                  title={
                    (parseValorMonetario(orcamentoExtra) || 0) <= 0
                      ? "Define um Orçamento Extraordinário para emitir — a quota ordinária é sempre automática (dia 25)."
                      : !quotaExtraCalculada
                      ? "Calcula primeiro para reveres a tabela por fração antes de emitir."
                      : undefined
                  }
                  className="w-full px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed text-white rounded-xl text-xs font-black transition-all flex items-center justify-center gap-2 cursor-pointer shadow-md"
                >
                  {aEmitirExtra ? <i className="fa-solid fa-spinner animate-spin w-3.5 h-3.5"></i> : <Save className="w-3.5 h-3.5" />}
                  <span>{aEmitirExtra ? "A emitir..." : "Emitir Quota Extraordinária"}</span>
                </button>
                {quotaExtraAgendada && (
                  <div className="bg-indigo-50 border border-indigo-200 text-indigo-700 rounded-xl px-3 py-2 text-[11px] font-bold flex items-center gap-1.5">
                    <i className="fa-solid fa-clock"></i>
                    <span>Notificação Agendada — envio de notas de cobrança previsto para {new Date(quotaExtraAgendada).toLocaleString("pt-PT")}</span>
                  </div>
                )}
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 space-y-2">
                  <div className="flex gap-1.5 text-[10px] font-bold">
                    <button
                      type="button"
                      onClick={() => setModoEnvioNotasExtraAtraso("imediato")}
                      className={`flex-1 px-2 py-1.5 rounded-lg transition-colors cursor-pointer ${modoEnvioNotasExtraAtraso === "imediato" ? "bg-emerald-600 text-white" : "bg-white text-slate-900 border border-slate-200"}`}
                    >
                      <i className="fa-solid fa-bolt mr-1"></i>Enviar Imediatamente
                    </button>
                    <button
                      type="button"
                      onClick={() => setModoEnvioNotasExtraAtraso("agendado")}
                      className={`flex-1 px-2 py-1.5 rounded-lg transition-colors cursor-pointer ${modoEnvioNotasExtraAtraso === "agendado" ? "bg-indigo-600 text-white" : "bg-white text-slate-900 border border-slate-200"}`}
                    >
                      <i className="fa-solid fa-clock mr-1"></i>Agendar para Depois
                    </button>
                  </div>
                  {modoEnvioNotasExtraAtraso === "agendado" && (
                    <input
                      type="datetime-local"
                      value={dataHoraNotasExtraAtraso}
                      onChange={(e) => setDataHoraNotasExtraAtraso(e.target.value)}
                      min={new Date().toISOString().slice(0, 16)}
                      className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-[11px] focus:outline-indigo-500 bg-white text-slate-900"
                    />
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleEmitirNotasExtraordinariasEmAtraso}
                  disabled={aEmitirNotasExtraAtraso}
                  title="Emite (ou agenda) a nota de cobrança + email de qualquer prestação de Quota Extraordinária já vencida e ainda sem notificação — cobre datas de início já no passado."
                  aria-label="Emite (ou agenda) a nota de cobrança + email de qualquer prestação de Quota Extraordinária já vencida e ainda sem notificação — cobre datas de início já no passado."
                  className="w-full px-4 py-2 bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white rounded-xl text-[11px] font-black transition-all flex items-center justify-center gap-2 cursor-pointer shadow-md"
                >
                  <i className={`fa-solid ${aEmitirNotasExtraAtraso ? "fa-spinner animate-spin" : "fa-clock-rotate-left"}`}></i>
                  <span>{aEmitirNotasExtraAtraso ? "A processar..." : modoEnvioNotasExtraAtraso === "agendado" ? "Agendar Notas em Atraso (meses já vencidos)" : "Emitir Notas em Atraso (meses já vencidos)"}</span>
                </button>
                {notasExtraAtrasoAgendada && (
                  <div className="bg-indigo-50 border border-indigo-200 text-indigo-700 rounded-xl px-3 py-2 text-[11px] font-bold flex items-center gap-1.5">
                    <i className="fa-solid fa-clock"></i>
                    <span>Notificação Agendada — envio das notas em atraso previsto para {new Date(notasExtraAtrasoAgendada).toLocaleString("pt-PT")}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Duas tabelas separadas (pedido explícito) — antes era uma só
            tabela combinada com colunas de Quota Ordinária/FCR misturadas
            com colunas de Quota Extra, mesmo para quem só queria ver uma
            das duas. Cada uma só mostra o que lhe diz respeito. */}
        <AccordionSection
          id="subseccao-2-1-tabela-calculo"
          open={subSecao21Aberta}
          onToggle={setSubSecao21Aberta}
          title={`2.1 Quotas Ordinárias & Fundo de Reserva (${predioFracoes.length} Frações)`}
          subtitle="Cálculo proporcional exato pela permilagem, associado ao IBAN de crédito e referência de pagamento"
          icon={<FileText className="w-4 h-4" />}
          badge={
            <span className="text-[10px] font-mono font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-lg">
              {predioFracoes.length === 0 ? "0.00" : (Number(orcamentoRegular) || 0).toFixed(2)} €/mês
            </span>
          }
        >
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => exportarQuotasOrdinariasFCRXLS(predio, predioFracoesFiltradas.map(f => {
                const quotaTotal = quotaCalculadaRevisao(f);
                const quotaOrdinariaPart = Math.round(quotaTotal * 0.9 * 100) / 100;
                const quotaFCRPart = Math.round(quotaTotal * 0.1 * 100) / 100;
                const referenciaReal = f.referencia_br23e || f.proprietario?.referencia_br23e || gerarReferenciaBR23E(f.fracao_nome, f.id_fracao);
                return {
                  fracao: f.fracao_nome,
                  piso: f.piso || "",
                  condomino: f.proprietario?.nome || "",
                  email: f.proprietario?.email || "",
                  permilagem: f.permilagem || 0,
                  quotaOrdinaria: quotaOrdinariaPart,
                  fundoReserva: quotaFCRPart,
                  banco: contaOrdinariaSel?.banco || "",
                  iban: contaOrdinariaSel?.iban || "",
                  referencia: referenciaReal
                };
              }))}
              className="bg-slate-800 hover:bg-slate-900 text-white px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-all"
              title="Descarregar exatamente a tabela apresentada no ecrã (Quota Ordinária, Fundo de Reserva e Total a Pagar por fração) em Excel"
              aria-label="Descarregar exatamente a tabela apresentada no ecrã (Quota Ordinária, Fundo de Reserva e Total a Pagar por fração) em Excel"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Exportar Excel</span>
            </button>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                  <th className="p-3">
                    <span className="inline-flex items-center">Fração / Piso <ColumnFilterDropdown label="Fração" options={fracaoNomesUnicos} selected={filtroFracoesDiscrim} onChange={setFiltroFracoesDiscrim} /></span>
                  </th>
                  <th className="p-3">
                    <span className="inline-flex items-center">Condómino <ColumnFilterDropdown label="Condómino" options={condominoNomesUnicos} selected={filtroCondominosDiscrim} onChange={setFiltroCondominosDiscrim} /></span>
                  </th>
                  <th className="p-3 text-center">Permilagem</th>
                  <th className="p-3 text-right">Quota Ordinária</th>
                  <th className="p-3 text-right">Fundo de Reserva</th>
                  <th className="p-3 text-right font-black">Total a Pagar</th>
                  <th className="p-3">Conta / IBAN Crédito</th>
                  <th className="p-3 text-center">Referência Pagamento</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {predioFracoesFiltradas.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-8 text-center text-slate-600">
                      {predioFracoes.length === 0 ? "Nenhuma fração registada neste condomínio." : "Nenhuma fração corresponde ao filtro selecionado."}
                    </td>
                  </tr>
                ) : (
                  predioFracoesFiltradas.map((f) => {
                    // Usa sempre o valor real já lançado em avisos quando
                    // existe (quotaCalculadaRevisao já tem esta preferência),
                    // só caindo para a fórmula teórica do orçamento quando
                    // não há nenhum aviso real para a fração — sem isto, esta
                    // tabela ficava dessincronizada de qualquer correção
                    // manual por fração ou revisão aplicada que não tivesse
                    // atualizado também o orçamento anual guardado.
                    const quotaTotal = quotaCalculadaRevisao(f);
                    const quotaOrdinariaPart = Math.round(quotaTotal * 0.9 * 100) / 100;
                    const quotaFCRPart = Math.round(quotaTotal * 0.1 * 100) / 100;
                    const totalShare = quotaOrdinariaPart + quotaFCRPart;
                    const referenciaReal = f.referencia_br23e || f.proprietario?.referencia_br23e || gerarReferenciaBR23E(f.fracao_nome, f.id_fracao);
                    const partesNome = (f.proprietario?.nome || "").trim().split(/\s+/).filter(Boolean);
                    const nomeCurto = partesNome.length > 1 ? `${partesNome[0]} ${partesNome[partesNome.length - 1]}` : (partesNome[0] || "Sem Proprietário");

                    return (
                      <tr key={f.id_fracao} className="hover:bg-slate-50/70 transition-colors">
                        <td className="p-3">
                          <span className="font-bold text-slate-900 bg-slate-100 px-2 py-0.5 rounded font-mono">Fração {f.fracao_nome}</span>
                          <span className="text-[10px] text-slate-600 block mt-0.5">{f.piso}</span>
                        </td>
                        <td className="p-3">
                          <span className="font-semibold text-slate-800">{nomeCurto}</span>
                          {f.proprietario?.email && (
                            <span className="text-[10px] text-slate-600 block truncate max-w-[150px]">{f.proprietario.email}</span>
                          )}
                        </td>
                        <td className="p-3 text-center font-mono font-bold text-slate-700">{f.permilagem}‰</td>
                        <td className="p-3 text-right font-mono font-bold text-emerald-700">{quotaOrdinariaPart.toFixed(2)} €</td>
                        <td className="p-3 text-right font-mono font-bold text-amber-700">{quotaFCRPart.toFixed(2)} €</td>
                        <td className="p-3 text-right font-mono font-black text-slate-900 bg-slate-50/70 text-sm">{totalShare.toFixed(2)} €</td>
                        <td className="p-3">
                          <span className="text-[10px] text-slate-700 font-bold block truncate max-w-[180px]">{contaOrdinariaSel?.banco || "Conta Geral"}</span>
                          <span className="text-[9px] font-mono text-slate-600 block truncate max-w-[180px]">{contaOrdinariaSel?.iban || "PT50..."}</span>
                        </td>
                        <td className="p-3 text-center">
                          <span className="font-mono text-[10px] font-bold bg-slate-100 text-slate-700 px-2 py-1 rounded border border-slate-200 block">{referenciaReal}</span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
              {predioFracoesFiltradas.length > 0 && (
                <tfoot>
                  <tr className="bg-slate-100/80 font-bold border-t-2 border-slate-300 text-slate-800">
                    <td colSpan={2} className="p-3 uppercase text-[10px] tracking-wider">Total ({predioFracoesFiltradas.length === predioFracoes.length ? "Global" : "Filtrado"})</td>
                    <td className="p-3 text-center font-mono font-black">{predioFracoesFiltradas.reduce((acc, f) => acc + (Number(f.permilagem) || 0), 0)}‰</td>
                    <td className="p-3 text-right font-mono font-black text-emerald-800">
                      {predioFracoesFiltradas.reduce((acc, f) => acc + Math.round(quotaCalculadaRevisao(f) * 0.9 * 100) / 100, 0).toFixed(2)} €
                    </td>
                    <td className="p-3 text-right font-mono font-black text-amber-800">
                      {predioFracoesFiltradas.reduce((acc, f) => acc + Math.round(quotaCalculadaRevisao(f) * 0.1 * 100) / 100, 0).toFixed(2)} €
                    </td>
                    <td className="p-3 text-right font-mono font-black text-slate-950 text-sm">
                      {predioFracoesFiltradas.reduce((acc, f) => {
                        const qt = quotaCalculadaRevisao(f);
                        return acc + Math.round(qt * 0.9 * 100) / 100 + Math.round(qt * 0.1 * 100) / 100;
                      }, 0).toFixed(2)} €
                    </td>
                    <td colSpan={2} className="p-3 text-right text-[10px] text-slate-600">Calculado e interligado com a conta bancária</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </AccordionSection>

        <AccordionSection
          id="subseccao-2-2-tabela-extra"
          open={subSecao22Aberta}
          onToggle={setSubSecao22Aberta}
          title={`2.2 Quota Extraordinária (${predioFracoes.length} Frações)`}
          subtitle="Só a repartição da obra/FCR extra selecionada — sem misturar com a quota ordinária mensal"
          icon={<HardHat className="w-4 h-4" />}
          badge={
            <span className="text-[10px] font-mono font-bold text-sky-700 bg-sky-50 border border-sky-200 px-2 py-0.5 rounded-lg">
              {extraPorMesTotal.toFixed(2)} €/mês
            </span>
          }
        >
          {extVal <= 0 ? (
            <div className="p-8 text-center text-slate-600 text-xs border border-dashed border-slate-200 rounded-xl">
              Nenhuma quota extraordinária configurada de momento — define um Orçamento Extraordinário acima para ver aqui a repartição por fração.
            </div>
          ) : !quotaExtraCalculada ? (
            <div className="p-8 text-center text-slate-600 text-xs border border-dashed border-sky-200 bg-sky-50/40 rounded-xl">
              Carrega em "Calcular Quotas Extra" acima para gerar a repartição por fração antes de emitir.
            </div>
          ) : (
            <>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    const headers = ["Fração", "Descrição", "Nome", "Permilagem", "Valor Total (€)", "Valor Mensal (€)", "Mês Início", "Mês Final"];
                    const rows = predioFracoesFiltradas.map((f) => {
                      const partesNome = (f.proprietario?.nome || "").trim().split(/\s+/).filter(Boolean);
                      const nomeCurto = partesNome.length > 1 ? `${partesNome[0]} ${partesNome[partesNome.length - 1]}` : (partesNome[0] || "Sem Proprietário");
                      return [
                        f.fracao_nome,
                        descricaoExtra || "—",
                        nomeCurto,
                        `${f.permilagem}‰`,
                        (extVal * (f.permilagem / 1000)).toFixed(2),
                        (extraPorMesTotal * (f.permilagem / 1000)).toFixed(2),
                        new Date(dataInicioExtra).toLocaleDateString("pt-PT", { month: "long", year: "numeric" }),
                        new Date(dataLimiteExtraCalculada).toLocaleDateString("pt-PT", { month: "long", year: "numeric" })
                      ];
                    });
                    exportToXLS(`Quota_Extra_${predio.nome.replace(/\s+/g, "_")}`, headers, rows);
                  }}
                  className="bg-sky-700 hover:bg-sky-800 text-white px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-all"
                  title="Descarregar a tabela de cálculo da quota extraordinária (Fração, Nome, Valores, Mês Início/Final) em Excel/CSV"
                  aria-label="Descarregar a tabela de cálculo da quota extraordinária (Fração, Nome, Valores, Mês Início/Final) em Excel/CSV"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Exportar Quota Extra (XLS)</span>
                </button>
              </div>

              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-sky-50 text-slate-600 font-bold border-b border-slate-200">
                      <th className="p-3">Fração / Piso</th>
                      <th className="p-3">Descrição</th>
                      <th className="p-3">Condómino</th>
                      <th className="p-3 text-center">Permilagem</th>
                      <th className="p-3 text-right">Valor Total</th>
                      <th className="p-3 text-right">Quota Extra (1/{numPrestacoesExtra})</th>
                      <th className="p-3 text-center">Mês Início</th>
                      <th className="p-3 text-center">Mês Final</th>
                      <th className="p-3">Conta / IBAN Extra</th>
                      <th className="p-3 text-center">Referência Extra</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {predioFracoesFiltradas.map((f) => {
                      const extShare = extraPorMesTotal * (f.permilagem / 1000);
                      const extShareTotal = extVal * (f.permilagem / 1000);
                      const partesNome = (f.proprietario?.nome || "").trim().split(/\s+/).filter(Boolean);
                      const nomeCurto = partesNome.length > 1 ? `${partesNome[0]} ${partesNome[partesNome.length - 1]}` : (partesNome[0] || "Sem Proprietário");
                      const referenciaExtra = `EXT23E-FR-${(f.fracao_nome || f.id_fracao || "").toString().trim().toUpperCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Z0-9]/g, "") || "01"}`;

                      return (
                        <tr key={f.id_fracao} className="hover:bg-sky-50/50 transition-colors">
                          <td className="p-3">
                            <span className="font-bold text-slate-900 bg-slate-100 px-2 py-0.5 rounded font-mono">Fração {f.fracao_nome}</span>
                            <span className="text-[10px] text-slate-600 block mt-0.5">{f.piso}</span>
                          </td>
                          <td className="p-3 text-slate-600 max-w-[180px] truncate">{descricaoExtra || "—"}</td>
                          <td className="p-3">
                            <span className="font-semibold text-slate-800">{nomeCurto}</span>
                          </td>
                          <td className="p-3 text-center font-mono font-bold text-slate-700">{f.permilagem}‰</td>
                          <td className="p-3 text-right font-mono font-bold text-slate-800">{extShareTotal.toFixed(2)} €</td>
                          <td className="p-3 text-right font-mono font-black text-sky-800">{extShare.toFixed(2)} €</td>
                          <td className="p-3 text-center font-mono text-[10px] text-slate-600">{new Date(dataInicioExtra).toLocaleDateString("pt-PT", { month: "short", year: "numeric" })}</td>
                          <td className="p-3 text-center font-mono text-[10px] text-slate-600">{new Date(dataLimiteExtraCalculada).toLocaleDateString("pt-PT", { month: "short", year: "numeric" })}</td>
                          <td className="p-3">
                            <span className="text-[10px] text-sky-700 font-bold block truncate max-w-[180px]">{contaExtraSel?.banco || "Conta Geral"}</span>
                            <span className="text-[9px] font-mono text-sky-500 block truncate max-w-[180px]">{contaExtraSel?.iban || "PT50..."}</span>
                          </td>
                          <td className="p-3 text-center">
                            <span className="font-mono text-[9px] font-bold bg-sky-50 text-sky-700 px-2 py-1 rounded border border-sky-200 block">{referenciaExtra}</span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="bg-sky-100/60 font-bold border-t-2 border-sky-300 text-slate-800">
                      <td colSpan={4} className="p-3 uppercase text-[10px] tracking-wider">Total ({predioFracoesFiltradas.length === predioFracoes.length ? "Global" : "Filtrado"})</td>
                      <td className="p-3 text-right font-mono font-black">
                        {predioFracoesFiltradas.reduce((acc, f) => acc + extVal * (f.permilagem / 1000), 0).toFixed(2)} €
                      </td>
                      <td className="p-3 text-right font-mono font-black text-sky-900">
                        {predioFracoesFiltradas.reduce((acc, f) => acc + extraPorMesTotal * (f.permilagem / 1000), 0).toFixed(2)} €
                      </td>
                      <td colSpan={4} className="p-3 text-right text-[10px] text-slate-600">Calculado e interligado com a conta extra</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </>
          )}
        </AccordionSection>
      </AccordionSection>

      {/* SECÇÃO 3 — AVISOS DE COBRANÇA EMITIDOS */}
      <AccordionSection
        title="3. Avisos de Cobrança Emitidos"
        aria-label="3. Avisos de Cobrança Emitidos"
        subtitle="Notas de cobrança e recibos já emitidos — gerar documentos, editar ou eliminar"
        icon={<FileText className="w-4 h-4" />}
        badge={<span className="text-[10px] bg-slate-200 text-slate-600 font-bold px-2 py-0.5 rounded-full">Total: {predioAvisos.length} docs</span>}
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="relative w-full sm:max-w-xs">
            <i className="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-slate-600 text-[10px]"></i>
            <input
              type="text"
              value={pesquisaAvisos}
              onChange={(e) => setPesquisaAvisos(e.target.value)}
              placeholder="Pesquisar por ID, fração, condómino ou descrição..."
              className="w-full border border-slate-200 pl-8 pr-3 py-1.5 text-xs rounded-lg focus:outline-emerald-500 bg-white"
            />
          </div>
          <button
            type="button"
            onClick={exportarAvisosXLS}
            className="bg-slate-800 hover:bg-slate-900 text-white px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer transition-all shrink-0"
            title="Descarregar a lista filtrada em Excel/CSV"
            aria-label="Descarregar a lista filtrada em Excel/CSV"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Exportar ({predioAvisosFiltrados.length})</span>
          </button>
        </div>

        <div className="overflow-x-auto overflow-y-auto max-h-[480px] border border-slate-200 rounded-xl">
          <table className="w-full text-left text-xs border-collapse">
            <thead className="sticky top-0 z-10">
              <tr className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                <th className="p-3">Doc ID</th>
                <th className="p-3"><span className="inline-flex items-center">Fração <ColumnFilterDropdown label="Fração" options={avisosFracoesUnicas} selected={filtroFracoesAvisos} onChange={setFiltroFracoesAvisos} /></span></th>
                <th className="p-3">Data</th>
                <th className="p-3">Vencimento</th>
                <th className="p-3">Descrição do Aviso</th>
                <th className="p-3"><span className="inline-flex items-center">Tipo <ColumnFilterDropdown label="Tipo" options={avisosTiposUnicos} selected={filtroTiposAvisos} onChange={setFiltroTiposAvisos} /></span></th>
                <th className="p-3 text-right">Valor</th>
                <th className="p-3 text-center"><span className="inline-flex items-center justify-center">Estado <ColumnFilterDropdown label="Estado" options={avisosEstadosUnicos} selected={filtroEstadosAvisos} onChange={setFiltroEstadosAvisos} /></span></th>
                <th className="p-3 text-center no-print">Gerar Docs</th>
              </tr>
            </thead>
            <tbody>
              {predioAvisosFiltrados.length === 0 ? (
                <tr>
                  <td colSpan={9} className="p-6 text-center text-slate-600 italic">
                    {predioAvisos.length === 0 ? "Nenhum aviso emitido para este condomínio." : "Nenhum aviso corresponde ao filtro selecionado."}
                  </td>
                </tr>
              ) : (
                predioAvisosFiltrados.map(a => {
                  const frac = fracoes.find(f => f.id_fracao === a.id_fracao);
                  return (
                    <tr key={a.id_aviso} className="border-b border-slate-100 hover:bg-slate-50/50">
                      <td className="p-3 font-mono text-indigo-600 font-bold">{a.id_aviso.toUpperCase()}</td>
                      <td className="p-3 font-bold text-slate-800">Fração {frac?.fracao_nome || "?"} ({frac?.piso || "N/A"})</td>
                      <td className="p-3 font-mono">{formatDatePT(a.data)}</td>
                      <td className="p-3 font-mono">{formatDatePT(a.vencimento)}</td>
                      <td className="p-3 text-slate-600">{a.descricao}</td>
                      <td className="p-3">
                        <span className={`text-[9px] font-bold px-2 py-0.5 rounded border ${
                          a.tipo === 'Quota Ordinária'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-100'
                            : a.tipo.includes('Extra')
                            ? 'bg-amber-50 text-amber-700 border-amber-100'
                            : 'bg-indigo-50 text-indigo-700 border-indigo-100'
                        }`}>
                          {a.tipo}
                        </span>
                      </td>
                      <td className="p-3 text-right font-bold font-mono">{a.valor.toFixed(2)}€</td>
                      <td className="p-3 text-center">
                        <span className={`px-2 py-0.5 rounded font-bold text-[10px] ${
                          a.estado === 'Pago'
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-100'
                            : (a.valor_pago || 0) > 0
                            ? 'bg-sky-50 text-sky-700 border border-sky-100'
                            : 'bg-amber-50 text-amber-700 border border-amber-100'
                        }`}>
                          {a.estado === 'Pago' ? 'Pago' : (a.valor_pago || 0) > 0 ? 'Paga Parcialmente' : a.estado}
                        </span>
                      </td>
                      <td className="p-3 text-center no-print">
                        <div className="flex items-center justify-center space-x-1.5">
                          <button onClick={() => abrirDocumento(a, "NOTA_COBRANCA")} title="Nota de Cobrança" className="p-1 px-2 bg-slate-100 hover:bg-indigo-50 hover:text-indigo-600 border border-slate-200 text-slate-600 rounded text-[10px] font-bold cursor-pointer transition-colors">
                            <i className="fa-solid fa-file-invoice mr-1"></i> Nota
                          </button>
                          <button onClick={() => abrirDocumento(a, "RECIBO")} title="Emitir Recibo Oficial" className="p-1 px-2 bg-slate-100 hover:bg-emerald-50 hover:text-emerald-600 border border-slate-200 text-slate-600 rounded text-[10px] font-bold cursor-pointer transition-colors">
                            <i className="fa-solid fa-receipt mr-1"></i> Recibo
                          </button>
                          <button onClick={() => abrirEdicaoAviso(a)} title="Editar Aviso" className="p-1 px-2 bg-slate-100 hover:bg-amber-50 hover:text-amber-600 border border-slate-200 text-slate-600 rounded text-[10px] font-bold cursor-pointer transition-colors">
                            <i className="fa-solid fa-pen"></i>
                          </button>
                          <button onClick={() => eliminarAviso(a)} title="Eliminar Aviso" className="p-1 px-2 bg-slate-100 hover:bg-red-50 hover:text-red-600 border border-slate-200 text-slate-600 rounded text-[10px] font-bold cursor-pointer transition-colors">
                            <i className="fa-solid fa-trash-can"></i>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </AccordionSection>

      {/* DOCUMENT GENERATOR MODAL */}
      {selectedAviso && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4 overflow-y-auto no-print">
          <div className="bg-slate-50 dark:bg-slate-900 rounded-2xl w-full max-w-5xl shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col md:flex-row h-[90vh] max-h-[800px] overflow-hidden">
            <div className="w-full md:w-80 bg-white dark:bg-slate-950 border-r border-slate-200 dark:border-slate-800 p-5 flex flex-col justify-between overflow-y-auto shrink-0">
              <div className="space-y-4">
                <div className="flex justify-between items-center pb-2 border-b border-slate-100 dark:border-slate-800">
                  <h3 className="font-bold text-xs uppercase tracking-wider text-slate-600">Editor do Documento</h3>
                  <button onClick={fecharModal} className="text-slate-600 hover:text-slate-600 text-sm cursor-pointer">
                    <i className="fa-solid fa-xmark"></i>
                  </button>
                </div>

                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-600 uppercase tracking-wide">Tipo de Documento</label>
                  <div className="grid grid-cols-2 gap-1.5 p-0.5 bg-slate-100 dark:bg-slate-900 rounded-lg">
                    <button type="button" onClick={() => setDocType("NOTA_COBRANCA")} className={`py-1 text-[10px] font-bold rounded-md transition-all ${docType === "NOTA_COBRANCA" ? "bg-indigo-600 text-white shadow" : "text-slate-600 hover:text-slate-700"}`}>
                      Nota Cobrança
                    </button>
                    <button type="button" onClick={() => setDocType("RECIBO")} className={`py-1 text-[10px] font-bold rounded-md transition-all ${docType === "RECIBO" ? "bg-emerald-600 text-white shadow" : "text-slate-600 hover:text-slate-700"}`}>
                      Recibo Pago
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5 pt-1">
                  <label className="text-[10px] font-bold text-slate-600 uppercase tracking-wide">Condómino / Proprietário</label>
                  <input type="text" value={customCondomino} onChange={e => setCustomCondomino(e.target.value)} className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-900 text-xs px-2.5 py-1.5 rounded-lg focus:outline-indigo-500 dark:text-white font-medium" />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-bold text-slate-600 uppercase tracking-wide">Descritivo Oficial</label>
                  <textarea rows={2} value={customDescritivo} onChange={e => setCustomDescritivo(e.target.value)} className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-900 text-xs p-2.5 rounded-lg focus:outline-indigo-500 dark:text-white font-medium" />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-slate-600 uppercase tracking-wide">Quota Mensal (€)</label>
                    <MoneyInput value={customQuotaMensal} onChange={setCustomQuotaMensal} className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-900 text-xs px-2 py-1.5 rounded-lg focus:outline-indigo-500 dark:text-white font-mono" />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold text-slate-600 uppercase tracking-wide">Quota Extra (€)</label>
                    <MoneyInput value={customQuotaExtra} onChange={setCustomQuotaExtra} className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-900 text-xs px-2 py-1.5 rounded-lg focus:outline-indigo-500 dark:text-white font-mono" />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-bold text-slate-600 uppercase tracking-wide">IBAN do Prédio</label>
                  <input
                    type="text"
                    value={customIban}
                    onChange={e => setCustomIban(e.target.value)}
                    placeholder={selectedAviso ? `Automático: ${escolherIbanContaPorTipo(contas, selectedAviso.tipo) || predio.iban || "—"}` : "Automático conforme o tipo de aviso"}
                    className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-900 text-xs px-2.5 py-1.5 rounded-lg focus:outline-indigo-500 dark:text-white font-mono"
                  />
                </div>

                {docType === "RECIBO" ? (
                  <div className="grid grid-cols-1 gap-2 border-t border-slate-100 dark:border-slate-800 pt-3">
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-slate-600 uppercase tracking-wide">Data de Liquidação</label>
                      <input type="date" value={customDataPagamento} onChange={e => setCustomDataPagamento(e.target.value)} className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-900 text-xs px-2 py-1.5 rounded-lg focus:outline-indigo-500 dark:text-white" />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[10px] font-bold text-slate-600 uppercase tracking-wide">Nº Recibo</label>
                      <input type="text" value={customNrecibo} onChange={e => setCustomNrecibo(e.target.value)} className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-900 text-xs px-2.5 py-1.5 rounded-lg focus:outline-indigo-500 dark:text-white font-mono" />
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1 border-t border-slate-100 dark:border-slate-800 pt-3">
                    <label className="text-[10px] font-bold text-slate-600 uppercase tracking-wide">Data Limite de Pagamento</label>
                    <input type="date" value={customDataLimite} onChange={e => setCustomDataLimite(e.target.value)} className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-900 text-xs px-2 py-1.5 rounded-lg focus:outline-indigo-500 dark:text-white" />
                  </div>
                )}

                <div className="space-y-1 pt-2">
                  <label className="text-[10px] font-bold text-slate-600 uppercase tracking-wide">Estado do Aviso Global</label>
                  <div className="flex space-x-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        if (selectedAviso.id_movimento && !confirm("Este aviso já tem um depósito real registado na Tesouraria. Marcar como Pendente NÃO apaga esse movimento nem o saldo já creditado — se foi um erro, corrija/elimine o movimento diretamente em Movimentos & Tesouraria. Continuar?")) {
                          return;
                        }
                        setARegistarPagamento(false);
                        alterarEstadoAviso(selectedAviso.id_aviso, "Pendente");
                      }}
                      className={`flex-1 py-1 text-[9px] font-extrabold rounded-md border ${selectedAviso.estado === "Pendente" ? "bg-amber-100 text-amber-800 border-amber-300" : "bg-slate-50 border-slate-200 text-slate-600"}`}
                    >
                      Marcar Pendente
                    </button>
                    <button
                      type="button"
                      disabled={selectedAviso.estado === "Pago"}
                      onClick={() => {
                        const saldoDevedor = Math.round((selectedAviso.valor - (selectedAviso.valor_pago || 0)) * 100) / 100;
                        setPagamentoValorInput(saldoDevedor.toFixed(2).replace(".", ","));
                        setARegistarPagamento(true);
                      }}
                      className={`flex-1 py-1 text-[9px] font-extrabold rounded-md border disabled:cursor-not-allowed ${selectedAviso.estado === "Pago" ? "bg-emerald-100 text-emerald-800 border-emerald-300" : "bg-slate-50 border-slate-200 text-slate-600"}`}
                    >
                      Marcar Pago
                    </button>
                  </div>
                  {selectedAviso.estado === "Pago" && selectedAviso.id_movimento && (
                    <p className="text-[9px] text-emerald-600 dark:text-emerald-400 pt-0.5">
                      <i className="fa-solid fa-check-circle mr-1"></i>Depósito registado na Tesouraria ({movements.find(m => m.id_mov === selectedAviso.id_movimento)?.categoria || "Movimento"})
                    </p>
                  )}
                  {selectedAviso.estado === "Pendente" && (selectedAviso.valor_pago || 0) > 0 && (
                    <p className="text-[9px] text-amber-600 dark:text-amber-400 pt-0.5">
                      <i className="fa-solid fa-hourglass-half mr-1"></i>Pago {((selectedAviso.valor_pago || 0)).toFixed(2)}€ de {selectedAviso.valor.toFixed(2)}€ — falta {(selectedAviso.valor - (selectedAviso.valor_pago || 0)).toFixed(2)}€
                    </p>
                  )}

                  {aRegistarPagamento && (
                    <div className="mt-2 p-2.5 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800/60 rounded-lg space-y-2">
                      <label className="text-[9px] font-bold text-emerald-800 dark:text-emerald-300 uppercase tracking-wide">Conta Bancária de Entrada *</label>
                      <select value={pagamentoContaId} onChange={e => setPagamentoContaId(e.target.value)} className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[10px] px-2 py-1.5 rounded-lg focus:outline-emerald-500 dark:text-white">
                        <option value="">Selecione a conta...</option>
                        {predioContas.map(c => (
                          <option key={c.id_conta} value={c.id_conta}>{c.banco} ({c.tipo}) - Saldo: {c.saldo?.toFixed(2)}€</option>
                        ))}
                      </select>
                      <label className="text-[9px] font-bold text-emerald-800 dark:text-emerald-300 uppercase tracking-wide">
                        Valor Recebido Agora (€) * — em dívida: {(selectedAviso.valor - (selectedAviso.valor_pago || 0)).toFixed(2)}€
                      </label>
                      <input type="text" inputMode="decimal" value={pagamentoValorInput} onChange={e => setPagamentoValorInput(e.target.value)} placeholder="0,00" className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[10px] px-2 py-1.5 rounded-lg focus:outline-emerald-500 dark:text-white" />
                      <p className="text-[8px] text-emerald-700 dark:text-emerald-400">Pode indicar um valor inferior ao total em dívida para registar um pagamento parcial (o aviso fica "Paga Parcialmente" até liquidar o resto).</p>
                      <div className="flex space-x-1.5">
                        <button type="button" onClick={() => { setARegistarPagamento(false); setPagamentoContaId(""); setPagamentoValorInput(""); }} className="flex-1 py-1 text-[9px] font-extrabold rounded-md border border-slate-200 bg-white text-slate-600 hover:bg-slate-50">
                          Cancelar
                        </button>
                        <button type="button" onClick={() => handleMarcarPagoComMovimento(selectedAviso, pagamentoContaId, parseValorMonetario(pagamentoValorInput))} className="flex-1 py-1 text-[9px] font-extrabold rounded-md border border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700">
                          Confirmar Recebimento
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-2 border-t border-slate-100 dark:border-slate-800 pt-4 mt-4">
                <button type="button" onClick={handleDownloadDocumentoOficial} className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2.5 rounded-xl text-xs transition-colors flex items-center justify-center space-x-2 cursor-pointer shadow-md">
                  <i className="fa-solid fa-file-pdf"></i>
                  <span>Descarregar PDF Oficial (A5)</span>
                </button>
                <button type="button" onClick={fecharModal} className="w-full bg-slate-100 text-slate-600 font-bold py-2 rounded-xl text-xs hover:bg-slate-200 transition-colors cursor-pointer">
                  Voltar à Lista
                </button>
              </div>
            </div>

            <div className="flex-1 bg-slate-100 dark:bg-slate-900/40 p-6 md:p-10 overflow-y-auto flex flex-col items-center">
              <div className="w-full max-w-md bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm p-6 space-y-5">
                <div className="text-center space-y-1 pb-3 border-b border-slate-100 dark:border-slate-800">
                  <p className="text-[10px] font-bold text-slate-600 uppercase tracking-wider">Pré-visualização de Dados</p>
                  <h3 className="text-sm font-black text-slate-800 dark:text-white uppercase">
                    {docType === "RECIBO" ? `Recibo Nº ${customNrecibo}` : "Nota de Cobrança"}
                  </h3>
                  <p className="text-[10px] text-slate-600">
                    Fração {fracoes.find(f => f.id_fracao === selectedAviso.id_fracao)?.fracao_nome || "?"} — {customCondomino}
                  </p>
                </div>

                <div className="space-y-2">
                  {(() => {
                    const temFCR = typeof selectedAviso.valor_fundo_reserva === "number" && (selectedAviso.valor_fundo_reserva || 0) > 0;
                    const isExtra = selectedAviso.tipo.toLowerCase().includes("extra");
                    const linhas: { label: string; valor: number }[] = temFCR
                      ? [
                          { label: "Quota de Condomínio Ordinária", valor: Math.round((selectedAviso.valor - (selectedAviso.valor_fundo_reserva || 0)) * 100) / 100 },
                          { label: "Fundo Comum de Reserva (FCR)", valor: selectedAviso.valor_fundo_reserva || 0 }
                        ]
                      : [{ label: isExtra ? "Quota Extraordinária" : "Quota de Condomínio", valor: selectedAviso.valor }];
                    return linhas.map((l, i) => (
                      <div key={i} className="flex justify-between items-center text-xs">
                        <span className="text-slate-600 dark:text-slate-300">{l.label}</span>
                        <span className="font-mono font-bold text-slate-800 dark:text-white">{l.valor.toFixed(2)} €</span>
                      </div>
                    ));
                  })()}
                </div>

                <div className="flex justify-between items-center pt-3 border-t border-slate-200 dark:border-slate-800">
                  <span className="text-xs font-black uppercase text-slate-700 dark:text-slate-200">Total</span>
                  <span className="font-mono font-black text-emerald-600 text-base">{selectedAviso.valor.toFixed(2)} €</span>
                </div>

                <div className="bg-slate-50 dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-lg p-3 text-[10px] text-slate-600 dark:text-slate-400 space-y-1">
                  <p><strong className="text-slate-700 dark:text-slate-300">Emissão:</strong> {formatDatePT(selectedAviso.data)}</p>
                  <p><strong className="text-slate-700 dark:text-slate-300">{docType === "RECIBO" ? "Data de Liquidação" : "Limite de Pagamento"}:</strong> {formatDatePT(docType === "RECIBO" ? customDataPagamento : customDataLimite)}</p>
                  <p><strong className="text-slate-700 dark:text-slate-300">IBAN:</strong> {customIban || escolherIbanContaPorTipo(contas, selectedAviso.tipo) || predio.iban || "—"}</p>
                </div>

                <p className="text-[9px] text-slate-600 text-center leading-relaxed">
                  Isto é apenas um resumo dos dados. O documento oficial (PDF em A5, com marca de água, numeração e assinatura da administração) é gerado no botão "Descarregar PDF Oficial" ao lado.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: EDITAR AVISO */}
      {editingAviso && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4 no-print">
          <div className="bg-white dark:bg-slate-900 rounded-2xl w-full max-w-md shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            <div className="bg-slate-900 text-white p-4 flex items-center justify-between">
              <h3 className="text-sm font-bold">Editar Aviso {editingAviso.id_aviso.toUpperCase()}</h3>
              <button onClick={() => setEditingAviso(null)} className="text-slate-600 hover:text-white cursor-pointer">
                <i className="fa-solid fa-xmark"></i>
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs">
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-600 uppercase tracking-wide">Descrição</label>
                <input type="text" value={editDescricao} onChange={e => setEditDescricao(e.target.value)} className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 rounded-lg text-xs" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-600 uppercase tracking-wide">Valor Total (€) *</label>
                  <input type="text" inputMode="decimal" value={editValorTotal} onChange={e => setEditValorTotal(e.target.value)} className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 rounded-lg text-xs font-mono" />
                </div>
                <div className="space-y-1">
                  <label className="text-[10px] font-bold text-slate-600 uppercase tracking-wide">Fundo de Reserva (€)</label>
                  <input type="text" inputMode="decimal" placeholder="Sem FCR" value={editValorFCR} onChange={e => setEditValorFCR(e.target.value)} className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 rounded-lg text-xs font-mono" />
                </div>
              </div>
              <div className="space-y-1">
                <label className="text-[10px] font-bold text-slate-600 uppercase tracking-wide">Vencimento</label>
                <input type="date" value={editVencimento} onChange={e => setEditVencimento(e.target.value)} className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 rounded-lg text-xs" />
              </div>
              <div className="flex space-x-2 pt-2">
                <button type="button" onClick={() => setEditingAviso(null)} className="flex-1 py-2 text-xs font-bold rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer">
                  Cancelar
                </button>
                <button type="button" onClick={guardarEdicaoAviso} className="flex-1 py-2 text-xs font-bold rounded-lg border border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer">
                  Guardar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
