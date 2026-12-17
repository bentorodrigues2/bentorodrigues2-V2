import React, { useState, useEffect, useRef } from "react";
import { Predio, Conta, Movimento, LoggedUser, Fracao, Aviso, Fornecedor, DividaFornecedor, PagamentoDivida, Documento } from "../types";
import { formatDatePT, parseValorMonetario, exportToXLS, exportarTabelaParaPDF } from "../utils";
import { saveMovimentoToSupabase, deleteMovimentoFromSupabase, saveContaToSupabase, ajustarSaldoContaReal, saveAvisosToSupabase, saveFornecedorToSupabase, registarLogAuditoria, fetchMovimentosFromSupabase, fetchPagamentosPendentesInfoFromSupabase, dbInsert, dbUpdate, fetchDividasFornecedoresFromSupabase, saveDividaFornecedorToSupabase, savePagamentoDividaToSupabase, uploadDocumentoToStorage, saveDocumentoToSupabase } from "../lib/supabaseService";
import { cruzarMovimentoComFornecedor } from "../lib/fornecedorMatching";
import { matchBankTransactions, selecionarAvisosCobertosPeloValor } from "../utils/bankStatementParser";
import { Save, CheckCircle2 } from "lucide-react";
import { MoneyInput } from "./MoneyInput";

// Quem pode lançar movimentos financeiros manualmente — espelha a exceção
// equivalente em api/data.js (TABELAS_ESCRITA_SO_GESTAO), que é quem
// realmente impõe a permissão no servidor.
const PAPEIS_PODEM_LANCAR_MOVIMENTOS = ["ADMIN", "GESTOR", "EMPRESA_GESTORA", "CONTABILISTA"];

interface GestaoMovimentosProps {
  predio: Predio;
  contas: Conta[];
  setContas?: React.Dispatch<React.SetStateAction<Conta[]>>;
  movements: Movimento[];
  setMovements: React.Dispatch<React.SetStateAction<Movimento[]>>;
  fracoes?: Fracao[];
  avisos?: Aviso[];
  setAvisos?: React.Dispatch<React.SetStateAction<Aviso[]>>;
  fornecedores?: Fornecedor[];
  setFornecedores?: React.Dispatch<React.SetStateAction<Fornecedor[]>>;
  onAddDocumento?: (doc: Documento) => void;
  loggedUser: LoggedUser;
}

interface SimulatedEmail {
  id: string;
  sender: string;
  subject: string;
  date: string;
  body: string;
  attachment: string;
  extractedData: {
    fornecedor: string;
    valor: number;
    descricao: string;
    categoria: string;
  };
  imported: boolean;
}

// A IA que lê comprovativos por email devolve categorias em texto livre
// (ex: "condominio") em vez de um rótulo pronto a mostrar — abrevia os
// casos conhecidos para o extrato ficar legível sem alterar o valor
// gravado na BD (usado também para filtros/relatórios).
function formatarCategoriaMovimento(categoria?: string): string {
  const normalizada = (categoria || "").trim().toLowerCase();
  if (normalizada === "condominio" || normalizada === "condomínio") return "Quotas";
  if (!categoria) return "—";
  return categoria;
}

export function GestaoMovimentos({ predio, contas, setContas, movements, setMovements, fracoes = [], avisos = [], setAvisos, fornecedores = [], setFornecedores, onAddDocumento, loggedUser }: GestaoMovimentosProps) {
  // Espelho síncrono de "contas" — quando se lança vários movimentos em
  // sequência (ex: "Lançar Todos os Movimentos", ou várias parcelas do
  // mesmo extrato), cada chamada tinha de saber o saldo já atualizado
  // pela chamada anterior, mas este componente só recebe "contas" como
  // prop (sem setContas antes) e o React só atualiza esse valor no
  // próximo render — nunca a tempo da 2ª/3ª chamada da mesma função. O
  // resultado real em produção: só a ÚLTIMA dedução de um lote
  // sobrevivia na base de dados, as anteriores eram silenciosamente
  // substituídas (ex: fatura de limpeza com comissão+imposto de selo
  // lançada em 3 linhas — só ~0,04€ ficava realmente descontado em vez
  // dos ~90,94€ reais). O ref é atualizado de forma síncrona a cada
  // ajuste, antes de qualquer await, para a chamada seguinte ler sempre o
  // valor correto independentemente da velocidade de re-render do React.
  const contasRef = useRef<Conta[]>(contas);
  useEffect(() => { contasRef.current = contas; }, [contas]);
  // Lançamento Manual / Movimento Cego Form States
  const [contaId, setContaId] = useState("");
  const [valor, setValor] = useState("");
  const [descricao, setDescricao] = useState("");
  const [categoria, setCategoria] = useState("Manutenção");
  const [justificacaoOutros, setJustificacaoOutros] = useState("");
  const [tipo, setTipo] = useState("Despesa");
  const [isCegoChecked, setIsCegoChecked] = useState(false);
  const [uploadedFotos, setUploadedFotos] = useState<string[]>([]);
  const [justifyingMovId, setJustifyingMovId] = useState<string | null>(null);

  // Modal de Regularização / Recebimento de Valores Pendentes de Exercícios Anteriores
  const [modalDividaAnteriorOpen, setModalDividaAnteriorOpen] = useState(false);
  const [dividaFracaoId, setDividaFracaoId] = useState("");
  const [dividaContaDestinoId, setDividaContaDestinoId] = useState("");
  const [dividaValor, setDividaValor] = useState("");
  const [dividaData, setDividaData] = useState(() => new Date().toISOString().split("T")[0]);
  const [dividaRef, setDividaRef] = useState("");
  const [dividaObs, setDividaObs] = useState("");

  // Modal de Registo Manual de E-mail de Fatura (em vez de simulação)
  const [manualEmailModalOpen, setManualEmailModalOpen] = useState(false);
  const [manualSender, setManualSender] = useState("");
  const [manualSubject, setManualSubject] = useState("");
  const [manualBody, setManualBody] = useState("");
  const [manualValor, setManualValor] = useState("");
  const [manualCategoria, setManualCategoria] = useState("Manutenção");
  const [manualFornecedor, setManualFornecedor] = useState("");
  const [sincronizandoEmails, setSincronizandoEmails] = useState(false);

  // Automatically pre-select the primary bank account of the active building
  React.useEffect(() => {
    const predioContas = contas.filter(c => c.id_predio === predio.id_predio);
    const principalConta = predioContas.find(c => c.is_principal) || predioContas[0];
    if (principalConta) {
      setContaId(principalConta.id_conta);
    } else {
      setContaId("");
    }
  }, [predio.id_predio, contas]);

  // Extrator de Extratos States — lê ficheiros reais (PDF/foto/Excel/CSV/TXT)
  // com o mesmo motor de IA já usado no Assistente de Arranque, em vez do
  // simulador anterior (setTimeout com dados inventados por palavra-chave).
  //
  // Cada conta bancária tem agora o seu próprio separador, com o seu
  // próprio ficheiro, pré-visualização e erro — nunca partilhados entre
  // contas. Causa raiz confirmada de um extrato ter "misturado" com o de
  // outra conta: antes havia um ÚNICO conjunto de estado partilhado por
  // todas as contas do prédio (pré-selecionado na conta principal e nunca
  // limpo sozinho ao trocar); se o admin importasse um extrato do
  // ActivoBank sem voltar a mexer manualmente no dropdown, os movimentos
  // podiam acabar lançados na conta errada. Agora são contas, extratos e
  // contabilidades fisicamente separados por separador (aba) — trocar de
  // aba nunca apaga nem mistura o que já estava a meio noutra conta, e o
  // lançamento de cada linha usa sempre a conta da aba ativa, nunca uma
  // escolhida à parte.
  const [extratosPorConta, setExtratosPorConta] = useState<Record<string, { ficheiros: File[]; items: any[]; erro: string | null }>>({});
  const [isExtracting, setIsExtracting] = useState(false);
  const extratoFileInputRef = React.useRef<HTMLInputElement>(null);
  // "Movimentos Detetados pela IA" abre como popup dinâmica (maior, letra
  // maior) em vez de ficar sempre espremida numa caixa fixa pequena.
  const [showMovimentosDetetadosModal, setShowMovimentosDetetadosModal] = useState(false);

  // Conta bancária cujo separador está ativo — arranca vazia, o admin tem
  // de escolher sempre o separador certo antes de anexar ficheiros.
  const [contaExtratoId, setContaExtratoId] = useState<string>("");

  const extratoAtivo = extratosPorConta[contaExtratoId] || { ficheiros: [] as File[], items: [] as any[], erro: null as string | null };
  const extratoFicheiros = extratoAtivo.ficheiros;
  const extractedItems = extratoAtivo.items;
  const erroExtrato = extratoAtivo.erro;
  const setExtratoFicheiros = (val: File[] | ((prev: File[]) => File[])) => {
    if (!contaExtratoId) return;
    setExtratosPorConta(prev => {
      const atual = prev[contaExtratoId] || { ficheiros: [], items: [], erro: null };
      const novosFicheiros = typeof val === "function" ? (val as (p: File[]) => File[])(atual.ficheiros) : val;
      return { ...prev, [contaExtratoId]: { ...atual, ficheiros: novosFicheiros } };
    });
  };
  const setExtractedItems = (val: any[] | ((prev: any[]) => any[])) => {
    if (!contaExtratoId) return;
    setExtratosPorConta(prev => {
      const atual = prev[contaExtratoId] || { ficheiros: [], items: [], erro: null };
      const novosItems = typeof val === "function" ? (val as (p: any[]) => any[])(atual.items) : val;
      return { ...prev, [contaExtratoId]: { ...atual, items: novosItems } };
    });
  };
  const setErroExtrato = (val: string | null) => {
    if (!contaExtratoId) return;
    setExtratosPorConta(prev => {
      const atual = prev[contaExtratoId] || { ficheiros: [], items: [], erro: null };
      return { ...prev, [contaExtratoId]: { ...atual, erro: val } };
    });
  };

  const [aprovandoCondominoIndex, setAprovandoCondominoIndex] = useState<number | null>(null);
  const [aprovandoTodosCondominos, setAprovandoTodosCondominos] = useState(false);
  // Bug real confirmado em produção: o botão "Lançar" de uma despesa do
  // extrato não tinha nenhuma proteção contra duplo-clique — duas chamadas
  // a lancarItemExtraido quase simultâneas corriam ambas até ao fim antes
  // de o item sair de extractedItems (só acontece no fim da cadeia async),
  // lançando o mesmo pagamento duas vezes (ex: NOWO debitado 2x na mesma
  // conta). Desativa o botão enquanto este índice específico está a lançar.
  const [lancandoItemIndex, setLancandoItemIndex] = useState<number | null>(null);

  // Caixa de Entrada IA (Gmail) States - Base limpa sem dados de simulação
  const [emails, setEmails] = useState<SimulatedEmail[]>([]);
  const [showGmailSimulator, setShowGmailSimulator] = useState(true);

  const predioContas = contas.filter(c => c.id_predio === predio.id_predio);
  const predioMovements = movements.filter(m => m.id_predio === predio.id_predio);

  // Um aviso "pertence" à conta ativa do Assistente de Extração quando o seu
  // tipo bate certo com o papel real dessa conta — mesma regra usada em toda
  // a app (escolherIbanContaPorTipo/escolherContaPorTipo, src/utils.ts e
  // server/lib/cronService.js): a conta principal (is_principal) só lida com
  // Quota Ordinária/Fundo de Reserva; qualquer outra conta (ex: ActivoBank
  // "Poupança Intervenções & Obras") só lida com Quota Extraordinária. Sem
  // isto, processar o extrato do ActivoBank podia oferecer para fechar
  // Quotas Ordinárias — que essa conta nunca recebe — misturando as 2
  // realidades na mesma checklist/cruzamento automático.
  const avisoPertenceAContaExtrato = (a: Aviso): boolean => {
    const contaAtiva = contas.find(c => c.id_conta === contaExtratoId);
    if (!contaAtiva) return true; // sem conta escolhida ainda, não filtra (evita esconder tudo por engano)
    // Num prédio com 1 só conta, essa conta é sempre "principal" — sem isto,
    // avisos de Quota Extraordinária nunca passavam o filtro e ficavam
    // impossíveis de cruzar com o extrato bancário real nesses prédios.
    if (predioContas.length <= 1) return true;
    const ehExtraordinaria = String(a.tipo || "").toLowerCase().includes("extra");
    return contaAtiva.is_principal ? !ehExtraordinaria : ehExtraordinaria;
  };

  // Extrato Consolidado — filtros tipo Excel (só mostram valores realmente
  // presentes nos dados), tabela em acordeão (linha resumida, expande para
  // o detalhe) e exportação PDF/Excel do que estiver filtrado.
  const [filtroExtratoBusca, setFiltroExtratoBusca] = useState("");
  const [filtroExtratoTipo, setFiltroExtratoTipo] = useState<"TODOS" | "Receita" | "Despesa">("TODOS");
  const [filtroExtratoCategoria, setFiltroExtratoCategoria] = useState("TODAS");
  const [filtroExtratoFracao, setFiltroExtratoFracao] = useState("TODAS");
  const [filtroExtratoFornecedor, setFiltroExtratoFornecedor] = useState("TODOS");
  // Extratos são independentes por conta — pedido explícito, repetido várias
  // vezes: nunca começar com tudo misturado ("TODAS"). Arranca sempre na
  // conta principal (ou na primeira conta real do prédio), nunca na vista
  // combinada — quem quiser mesmo ver tudo junto escolhe isso à parte.
  const [filtroExtratoConta, setFiltroExtratoConta] = useState<string>("");
  const [filtroExtratoEstado, setFiltroExtratoEstado] = useState<"TODOS" | "Justificado" | "Por Justificar">("TODOS");
  const [filtroExtratoDataDe, setFiltroExtratoDataDe] = useState("");
  const [filtroExtratoDataAte, setFiltroExtratoDataAte] = useState("");
  const [linhaExtratoExpandida, setLinhaExtratoExpandida] = useState<string | null>(null);

  // Assim que as contas do prédio ficam disponíveis, escolhe logo a
  // principal como separador ativo — nunca arranca na vista combinada.
  useEffect(() => {
    if (!filtroExtratoConta && predioContas.length > 0) {
      const principal = predioContas.find(c => c.is_principal) || predioContas[0];
      setFiltroExtratoConta(principal.id_conta);
    }
  }, [predio.id_predio, predioContas.length]);

  const categoriasExtratoDisponiveis = Array.from(new Set(predioMovements.map(m => formatarCategoriaMovimento(m.categoria)))).sort();
  const fracoesExtratoDisponiveis = fracoes.filter(f => f.id_predio === predio.id_predio && predioMovements.some(m => m.id_fracao === f.id_fracao));
  const fornecedoresExtratoDisponiveis = fornecedores.filter(f => f.id_predio === predio.id_predio && predioMovements.some(m => m.id_fornecedor === f.id_fornecedor));

  const extratoConsolidadoFiltrado = predioMovements.filter(m => {
    if (filtroExtratoBusca && !m.descricao.toLowerCase().includes(filtroExtratoBusca.toLowerCase())) return false;
    if (filtroExtratoTipo !== "TODOS" && m.tipo !== filtroExtratoTipo) return false;
    if (filtroExtratoCategoria !== "TODAS" && formatarCategoriaMovimento(m.categoria) !== filtroExtratoCategoria) return false;
    if (filtroExtratoFracao !== "TODAS" && m.id_fracao !== filtroExtratoFracao) return false;
    if (filtroExtratoFornecedor !== "TODOS" && m.id_fornecedor !== filtroExtratoFornecedor) return false;
    if (filtroExtratoConta !== "TODAS" && m.id_conta !== filtroExtratoConta) return false;
    if (filtroExtratoEstado !== "TODOS") {
      const isCegoLinha = m.is_movimento_cego || m.estado === "Movimento Cego / Por Justificar";
      if (filtroExtratoEstado === "Justificado" && isCegoLinha) return false;
      if (filtroExtratoEstado === "Por Justificar" && !isCegoLinha) return false;
    }
    if (filtroExtratoDataDe && m.data < filtroExtratoDataDe) return false;
    if (filtroExtratoDataAte && m.data > filtroExtratoDataAte) return false;
    return true;
  }).sort((a, b) => (a.data < b.data ? 1 : a.data > b.data ? -1 : 0));

  // Não mexe em filtroExtratoConta — o separador de conta ativo mantém-se,
  // "limpar filtros" só limpa os filtros secundários (nunca volta a
  // misturar contas sozinho).
  const limparFiltrosExtrato = () => {
    setFiltroExtratoBusca(""); setFiltroExtratoTipo("TODOS"); setFiltroExtratoCategoria("TODAS");
    setFiltroExtratoFracao("TODAS"); setFiltroExtratoFornecedor("TODOS");
    setFiltroExtratoEstado("TODOS"); setFiltroExtratoDataDe(""); setFiltroExtratoDataAte("");
  };

  const exportarExtratoParaExcel = () => {
    const headers = ["Data", "Banco", "Tipo", "Descrição", "Categoria", "Fração", "Fornecedor", "Estado", "Valor (€)"];
    const rows = extratoConsolidadoFiltrado.map(m => {
      const cta = contas.find(c => c.id_conta === m.id_conta);
      const frac = fracoes.find(f => f.id_fracao === m.id_fracao);
      const forn = fornecedores.find(f => f.id_fornecedor === m.id_fornecedor);
      const isCegoLinha = m.is_movimento_cego || m.estado === "Movimento Cego / Por Justificar";
      return [
        formatDatePT(m.data), cta?.banco || "", m.tipo, m.descricao,
        formatarCategoriaMovimento(m.categoria), frac?.fracao_nome || "", forn?.nome || "",
        isCegoLinha ? "Por Justificar" : "Justificado",
        `${m.tipo === "Receita" ? "+" : "-"}${m.valor.toFixed(2)}`
      ];
    });
    exportToXLS(`extrato_${(predio.nome || "condominio").trim().replace(/\s+/g, "_")}_${new Date().toISOString().split("T")[0]}`, headers, rows);
  };

  const exportarExtratoParaPDFDoc = () => {
    const colunas = [
      { label: "Data", largura: 22 },
      { label: "Tipo", largura: 18 },
      { label: "Descrição", largura: 95 },
      { label: "Categoria", largura: 32 },
      { label: "Fração", largura: 18 },
      { label: "Estado", largura: 28 },
      { label: "Valor", largura: 26, alinhamento: "right" as const }
    ];
    const linhas = extratoConsolidadoFiltrado.map(m => {
      const frac = fracoes.find(f => f.id_fracao === m.id_fracao);
      const isCegoLinha = m.is_movimento_cego || m.estado === "Movimento Cego / Por Justificar";
      return [
        formatDatePT(m.data), m.tipo, m.descricao, formatarCategoriaMovimento(m.categoria),
        frac?.fracao_nome || "—", isCegoLinha ? "Por Justificar" : "Justificado",
        `${m.tipo === "Receita" ? "+" : "-"}${m.valor.toFixed(2)}€`
      ];
    });
    exportarTabelaParaPDF(
      "Extrato Consolidado do Condomínio",
      `${predio.nome || "Condomínio"} — ${extratoConsolidadoFiltrado.length} movimento(s) filtrado(s) de ${predioMovements.length} total`,
      colunas,
      linhas,
      `extrato_${(predio.nome || "condominio").trim().replace(/\s+/g, "_")}_${new Date().toISOString().split("T")[0]}`,
      predio.nome || undefined
    );
  };

  // Process uploaded files and silently convert to WebP
  const handleMultipleFilesChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;

    const remainingSlots = 4 - uploadedFotos.length;
    const selectedFiles = Array.from(files).slice(0, remainingSlots);

    selectedFiles.forEach((file: File) => {
      const reader = new FileReader();
      reader.onload = (event) => {
        const img = new Image();
        img.onload = () => {
          const canvas = document.createElement("canvas");
          const ctx = canvas.getContext("2d");
          const MAX_WIDTH = 500;
          let width = img.width;
          let height = img.height;

          if (width > MAX_WIDTH) {
            height *= MAX_WIDTH / width;
            width = MAX_WIDTH;
          }

          canvas.width = width;
          canvas.height = height;
          ctx?.drawImage(img, 0, 0, width, height);

          // Silent conversion to WebP
          const webpDataUrl = canvas.toDataURL("image/webp", 0.8);
          setUploadedFotos(prev => [...prev, webpDataUrl].slice(0, 4));
        };
        img.src = event.target?.result as string;
      };
      reader.readAsDataURL(file);
    });
  };

  const [confirmandoPagamentoMovId, setConfirmandoPagamentoMovId] = useState<string | null>(null);

  // Deteção de pagamento de vários meses adiantados (ex: fração paga
  // 10€/mês mas envia de uma vez um comprovativo de 120€) — o backend
  // (inboundProcessor.js) já grava o indício no campo "descricao" da
  // tabela pagamentos; aqui só se lê e mostra, a divisão em si fica
  // sempre sujeita a esta confirmação explícita do administrador.
  const [pagamentosInfo, setPagamentosInfo] = useState<Record<string, { mesesDetectados: number; quotaMensal: number; mesInicioSugerido: string }>>({});
  // Incrementado depois de "Recalcular Meses" manual (ver recalcularMesesPagamento,
  // abaixo), para forçar a releitura da tabela sem depender de "movements" ter
  // mudado (recalcular não altera o movimento, só a descrição do pagamento).
  const [refreshPagamentosInfoTick, setRefreshPagamentosInfoTick] = useState(0);
  useEffect(() => {
    const idsFracoesPredio = fracoes.filter(f => f.id_predio === predio.id_predio).map(f => f.id_fracao);
    if (idsFracoesPredio.length === 0) { setPagamentosInfo({}); return; }
    fetchPagamentosPendentesInfoFromSupabase(idsFracoesPredio).then(lista => {
      const mapa: Record<string, { mesesDetectados: number; quotaMensal: number; mesInicioSugerido: string }> = {};
      lista.forEach(p => {
        const m = p.descricao?.match(/^MESES_DETECTADOS:(\d+)\|QUOTA:([\d.]+)$/);
        if (m) {
          // Sugere como mês inicial o mês do próprio comprovativo (a data que
          // o condómino indicou como referência do pagamento), não o mês
          // corrente — evita o administrador ter de adivinhar/corrigir
          // sempre manualmente a que meses o pagamento se refere.
          const dataValida = p.data_pagamento && !isNaN(new Date(p.data_pagamento).getTime());
          const mesInicioSugerido = dataValida ? p.data_pagamento!.slice(0, 7) : new Date().toISOString().slice(0, 7);
          mapa[p.id] = { mesesDetectados: parseInt(m[1], 10), quotaMensal: parseFloat(m[2]), mesInicioSugerido };
        }
      });
      setPagamentosInfo(mapa);
    });
  }, [predio.id_predio, fracoes, movements, refreshPagamentosInfoTick]);

  // Nomes dos meses cobertos por uma divisão, a partir do mês inicial (AAAA-MM)
  // e do número de prestações — mostrado no aviso para o administrador ver
  // logo a que meses o pagamento vai ficar associado, sem ter de adivinhar.
  const nomesDosMesesCobertos = (mesInicioAAAAMM: string, numMeses: number): string => {
    const [ano, mes] = mesInicioAAAAMM.split("-").map(Number);
    if (!ano || !mes) return "";
    const nomes: string[] = [];
    for (let i = 0; i < numMeses; i++) {
      const d = new Date(Date.UTC(ano, mes - 1 + i, 1));
      nomes.push(d.toLocaleDateString("pt-PT", { month: "long", year: "numeric", timeZone: "UTC" }));
    }
    return nomes.join(", ");
  };

  const [dividindoMesesMovId, setDividindoMesesMovId] = useState<string | null>(null);
  const [mesInicioDivisao, setMesInicioDivisao] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [aDividirMeses, setADividirMeses] = useState(false);
  // Divisão manual — disponível mesmo quando a deteção automática não
  // aciona (ex: o comprovativo cobre meses antigos, a taxas antigas, que
  // já não batem certo com a quota mensal atual usada na heurística).
  const [numMesesManual, setNumMesesManual] = useState<string>("2");
  const [jaReconciliadoDivisao, setJaReconciliadoDivisao] = useState(false);

  const confirmarDivisaoEmMeses = async (idPagamento: string, numMeses: number, jaReconciliado: boolean = false) => {
    setADividirMeses(true);
    try {
      const resp = await fetch("/api/pagamento?acao=dividir-pagamento-meses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id_pagamento: idPagamento, num_meses: numMeses, mes_inicio: mesInicioDivisao, ja_reconciliado: jaReconciliado })
      });
      const data = await resp.json();
      if (!resp.ok) {
        alert(`Erro ao dividir o pagamento: ${data?.error || "erro desconhecido"}`);
        return;
      }
      const novos = await fetchMovimentosFromSupabase(predio.id_predio);
      if (novos) setMovements(novos);
      setDividindoMesesMovId(null);
      setDetalheMovId(null);
      setJaReconciliadoDivisao(false);
      const notaSaldo = jaReconciliado ? " O saldo da conta não foi alterado (valor já estava refletido)." : "";
      alert((data.email_enviado
        ? `✅ Pagamento dividido em ${numMeses} meses! O recibo único (com uma rubrica por mês) foi gerado e enviado por email ao condómino.`
        : `✅ Pagamento dividido em ${numMeses} meses e recibo gerado. (O condómino não tem email registado — o recibo está disponível no Arquivo Digital.)`) + notaSaldo);
    } catch (err: any) {
      alert(`Erro ao dividir o pagamento: ${err?.message || "erro desconhecido"}`);
    } finally {
      setADividirMeses(false);
    }
  };

  // Ligar um pagamento a notas de cobrança (avisos) específicas já
  // existentes — útil quando o valor não corresponde a "N meses seguidos
  // a partir de uma data" (ver confirmarDivisaoEmMeses) mas sim a um
  // conjunto disperso já identificado (ex: correções de "Diferença de
  // Quota" de uma revisão de orçamento). O recibo emitido tem uma rubrica
  // por aviso escolhido; o saldo da conta NÃO é creditado outra vez (o
  // backend salta esse passo sempre que avisos_ids é indicado).
  const [ligandoAvisosMovId, setLigandoAvisosMovId] = useState<string | null>(null);
  const [avisosSelecionadosParaLigar, setAvisosSelecionadosParaLigar] = useState<string[]>([]);
  const [aLigarAvisos, setALigarAvisos] = useState(false);

  const confirmarPagamentoComAvisos = async (idPagamento: string, avisosIds: string[]) => {
    if (avisosIds.length === 0) {
      alert("Escolha pelo menos uma nota de cobrança para ligar a este pagamento.");
      return;
    }
    setALigarAvisos(true);
    try {
      const resp = await fetch("/api/pagamento?acao=confirmar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id_pagamento: idPagamento, avisos_ids: avisosIds })
      });
      const data = await resp.json();
      if (!resp.ok) {
        alert(`Erro ao confirmar o pagamento: ${data?.error || "erro desconhecido"}`);
        return;
      }
      const novos = await fetchMovimentosFromSupabase(predio.id_predio);
      if (novos) setMovements(novos);
      setLigandoAvisosMovId(null);
      setDetalheMovId(null);
      setAvisosSelecionadosParaLigar([]);
      registarLogAuditoria("Financeira", "Confirmou pagamento ligado a notas de cobrança específicas", predio.id_predio, loggedUser, `${avisosIds.length} nota(s) de cobrança`);
      alert(data.email_enviado
        ? `✅ Pagamento confirmado e ligado a ${avisosIds.length} nota(s) de cobrança! O recibo corrigido (com uma rubrica por nota) foi gerado e enviado por email ao condómino. O saldo da conta não foi alterado (valor já estava refletido).`
        : `✅ Pagamento confirmado e recibo gerado. (O condómino não tem email registado — o recibo está disponível no Arquivo Digital.) O saldo da conta não foi alterado.`);
    } catch (err: any) {
      alert(`Erro ao confirmar o pagamento: ${err?.message || "erro desconhecido"}`);
    } finally {
      setALigarAvisos(false);
    }
  };

  const confirmarPagamentoEEnviarRecibo = async (mov: Movimento, vencimentoAlvo?: string) => {
    let idPagamento = mov.descricao?.match(/\[pagamento:([^\]]+)\]/)?.[1];

    setConfirmandoPagamentoMovId(mov.id_mov);
    try {
      if (!idPagamento) {
        // Este movimento nunca chegou a ter um registo em "pagamentos"
        // ligado (ex: falha pontual nessa gravação no momento em que o
        // email foi reconhecido) — cria-se agora, a partir dos próprios
        // dados do movimento, para o fluxo de confirmação/recibo
        // funcionar da mesma forma que para os que já têm a ligação.
        idPagamento = crypto.randomUUID();
        const fracaoRef = fracoes.find(f => f.id_fracao === mov.id_fracao);
        const ok = await dbInsert("pagamentos", {
          id: idPagamento,
          referencia: `MOV-${mov.id_mov}`,
          estado: "pendente",
          fracao: fracaoRef?.fracao_nome || "",
          id_fracao: mov.id_fracao || null,
          valor: mov.valor,
          data_pagamento: mov.data,
          entidade: mov.descricao,
          tipo: "quota_mensal",
          criado_em: new Date().toISOString()
        });
        if (!ok) {
          alert("❌ Não foi possível preparar este pagamento para confirmação. Tente novamente.");
          return;
        }
      }

      const resp = await fetch("/api/pagamento?acao=confirmar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id_pagamento: idPagamento, ...(vencimentoAlvo ? { vencimento_alvo: vencimentoAlvo } : {}) })
      });
      const data = await resp.json();

      if (!resp.ok) {
        alert(`Erro ao confirmar pagamento: ${data?.error || "erro desconhecido"}`);
        return;
      }

      setMovements(prev => prev.map(m => m.id_mov === mov.id_mov ? { ...m, estado: "Justificado", is_movimento_cego: false } : m));
      registarLogAuditoria("Financeira", "Confirmou pagamento e emitiu recibo de pagamento", predio.id_predio, loggedUser, mov.descricao);
      alert(data.email_enviado
        ? "✅ Pagamento confirmado! O recibo oficial de pagamento foi gerado e enviado por email ao condómino."
        : "✅ Pagamento confirmado e recibo gerado. (O condómino não tem email registado, por isso o recibo não foi enviado por email — está disponível no Arquivo Digital.)");
    } catch (err: any) {
      alert(`Erro ao confirmar pagamento: ${err?.message || "erro desconhecido"}`);
    } finally {
      setConfirmandoPagamentoMovId(null);
    }
  };

  // Desfaz uma confirmação mal processada (ex: fração errada, devia ter
  // sido dividida em vários meses, ou nem sequer era uma quota normal) —
  // volta a colocar o pagamento e o movimento em "por confirmar", para se
  // poder corrigir e voltar a processar corretamente.
  const [aDesfazerConfirmacaoMovId, setADesfazerConfirmacaoMovId] = useState<string | null>(null);
  const desfazerConfirmacaoPagamento = async (mov: Movimento) => {
    const idPagamento = mov.descricao?.match(/\[pagamento:([^\]]+)\]/)?.[1];
    if (!idPagamento) {
      alert("Este movimento não tem nenhum pagamento ligado para desfazer.");
      return;
    }
    if (!confirm("Desfazer a confirmação deste pagamento? O recibo já emitido mantém-se no Arquivo Digital, mas o pagamento volta a \"por confirmar\" para poderes corrigir e voltar a processar.")) return;

    setADesfazerConfirmacaoMovId(mov.id_mov);
    try {
      const resp = await fetch("/api/pagamento?acao=desfazer-confirmacao", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id_pagamento: idPagamento })
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        alert(`Não foi possível desfazer a confirmação: ${data?.error || "erro desconhecido"}`);
        return;
      }
      setMovements(prev => prev.map(m => m.id_mov === mov.id_mov ? { ...m, estado: "Movimento Cego / Por Justificar", is_movimento_cego: true } : m));
      registarLogAuditoria("Financeira", "Desfez a confirmação de um pagamento", predio.id_predio, loggedUser, mov.descricao);
      alert("✅ Confirmação desfeita. O pagamento voltou a aparecer em \"Pagamentos por Confirmar\" — corrige o que for preciso (fração, dividir em vários meses, etc.) e confirma outra vez.");
    } catch (err: any) {
      alert(`Não foi possível desfazer a confirmação: ${err?.message || "erro de rede"}`);
    } finally {
      setADesfazerConfirmacaoMovId(null);
    }
  };

  // Força a releitura de "quantos meses este pagamento cobre" com a quota
  // atual da fração — só acontecia sozinho ao corrigir a fração no "Detalhe
  // do Movimento" (ver handleGuardarDetalheMov), o que não ajuda quando a
  // fração já estava certa desde o início (ex: a quota ficou desatualizada
  // entretanto). Útil depois de "Desfazer Confirmação", antes de voltar a
  // confirmar/dividir.
  const [aRecalcularMesesMovId, setARecalcularMesesMovId] = useState<string | null>(null);
  const recalcularMesesPagamento = async (mov: Movimento) => {
    const idPagamento = mov.descricao?.match(/\[pagamento:([^\]]+)\]/)?.[1];
    if (!idPagamento) {
      alert("Este movimento não tem nenhum pagamento ligado para recalcular.");
      return;
    }
    setARecalcularMesesMovId(mov.id_mov);
    try {
      const resp = await fetch("/api/pagamento?acao=recalcular-meses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id_pagamento: idPagamento })
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        alert(`Não foi possível recalcular: ${data?.error || "erro desconhecido"}`);
        return;
      }
      setRefreshPagamentosInfoTick(t => t + 1);
      if (data.mesesDetectados) {
        alert(`✅ Recalculado: este pagamento equivale a ${data.mesesDetectados} meses (quota atual ${Number(data.quotaMensal).toFixed(2)}€/mês). Se o pagamento estiver "por confirmar", a opção de dividir em recibos mensais já deve aparecer abaixo.`);
      } else {
        alert("Recalculado, mas não foi detetado nenhum número exato de meses com a quota atual desta fração.");
      }
    } catch (err: any) {
      alert(`Não foi possível recalcular: ${err?.message || "erro de rede"}`);
    } finally {
      setARecalcularMesesMovId(null);
    }
  };

  // Alternativa manual ao cruzamento automático (candidatoCego, acima) —
  // pedido explícito do administrador depois de confirmar um caso real em
  // que o cruzamento automático falhou (fatura THYSSENKRUPP/TKElevators
  // recebida de um remetente não reconhecido): quando a fatura pendente
  // ("Movimento Cego / Por Justificar") não se associa sozinha ao pagamento
  // real entretanto já lançado (datas/valores fora da janela automática,
  // fornecedor não identificado nos dois lados, etc.), o administrador
  // escolhe aqui manualmente a qual pagamento já lançado ela corresponde.
  // A fatura anexa move-se para o movimento escolhido (só se este ainda não
  // tiver nenhuma) e o movimento cego fica fundido (0€, "Justificado", já
  // não conta a despesa a dobro) — mesmo resultado que o cruzamento
  // automático produziria.
  const [fundindoCegoId, setFundindoCegoId] = useState<string | null>(null);
  const [alvoFusaoId, setAlvoFusaoId] = useState<string>("");
  const [aFundirCego, setAFundirCego] = useState<string | null>(null);
  const fundirMovimentoCegoComPagamento = async (movCego: Movimento, idAlvo: string) => {
    const alvo = predioMovements.find(m => m.id_mov === idAlvo);
    if (!alvo) return;
    if (!confirm(`Associar a fatura pendente "${movCego.descricao}" ao movimento já pago "${alvo.descricao}" (${formatDatePT(alvo.data)}, ${alvo.valor.toFixed(2)}€)?\n\nA fatura anexa (se existir) move-se para esse movimento; o registo pendente fica fundido e deixa de aparecer como "Aguarda Pagamento".`)) return;
    setAFundirCego(movCego.id_mov);
    try {
      const alvoAtualizado: Movimento = {
        ...alvo,
        comprovativo_url: alvo.comprovativo_url || movCego.comprovativo_url
      };
      const cegoAtualizado: Movimento = {
        ...movCego,
        estado: "Justificado",
        is_movimento_cego: false,
        valor: 0,
        comprovativo_url: undefined,
        descricao: `${movCego.descricao} — fundido manualmente com o movimento "${alvo.descricao}" (${formatDatePT(alvo.data)}); fatura anexa movida para esse registo, valor zerado aqui para não duplicar a despesa`
      };
      const [ok1, ok2] = await Promise.all([
        saveMovimentoToSupabase(alvoAtualizado),
        saveMovimentoToSupabase(cegoAtualizado)
      ]);
      if (!ok1 || !ok2) {
        alert("❌ Não foi possível gravar a associação. Tente novamente.");
        return;
      }
      setMovements(prev => prev.map(m => m.id_mov === alvo.id_mov ? alvoAtualizado : m.id_mov === movCego.id_mov ? cegoAtualizado : m));
      registarLogAuditoria("Financeira", "Associou manualmente uma fatura pendente a um pagamento já lançado", predio.id_predio, loggedUser, `${movCego.descricao} → ${alvo.descricao}`);
      setFundindoCegoId(null);
      setAlvoFusaoId("");
      alert("✅ Fatura associada ao pagamento com sucesso!");
    } finally {
      setAFundirCego(null);
    }
  };

  const handleJustificationFileChange = (e: React.ChangeEvent<HTMLInputElement>, movId: string) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;

    const aplicarAnexo = (dataUrl: string) => {
      let movimentoAtualizado: Movimento | null = null;
      setMovements(prev => prev.map(m => {
        if (m.id_mov === movId) {
          movimentoAtualizado = {
            ...m,
            estado: "Justificado",
            fotos: [...(m.fotos || []), dataUrl],
            is_movimento_cego: false
          };
          return movimentoAtualizado;
        }
        return m;
      }));
      if (movimentoAtualizado) {
        saveMovimentoToSupabase(movimentoAtualizado).catch(console.error);
        registarLogAuditoria("Financeira", "Justificou um movimento cego com comprovativo", predio.id_predio, loggedUser, movimentoAtualizado.descricao);
        // Um Movimento Cego lançado à mão (sem "origem" automática) nunca
        // tinha o seu valor refletido no saldo da conta enquanto esperava
        // justificação — só ao ser justificado é que passa a contar como
        // entrada/saída real confirmada. MAS um movimento com "origem"
        // automática já teve o saldo tratado no momento em que nasceu:
        // "extrato_bancario_email_inbound" já ajustou o saldo logo na
        // criação (é um extrato bancário real, o dinheiro já saiu) — ajustar
        // outra vez aqui duplicava a saída. "email_inbound" (fatura
        // reconhecida por email, sem confirmação bancária nenhuma) nunca
        // deveria ajustar o saldo só por se anexar mais um documento — o
        // dinheiro só sai mesmo quando a dívida associada for paga de facto
        // em Fornecedores. Foi isto que causou a fatura da TK Elevadores a
        // ficar marcada como paga sem o ter sido.
        const origemAutomaticaJaAjustouSaldo =
          movimentoAtualizado.origem === "extrato_bancario_email_inbound" || movimentoAtualizado.origem === "email_inbound";
        const contaAlvo = origemAutomaticaJaAjustouSaldo ? null : contasRef.current.find(c => c.id_conta === movimentoAtualizado!.id_conta);
        if (contaAlvo) {
          const deltaSaldo = movimentoAtualizado.tipo === "Receita" ? movimentoAtualizado.valor : -movimentoAtualizado.valor;
          ajustarSaldoContaReal(contaAlvo.id_conta, deltaSaldo).then(contaReal => {
            if (!contaReal) return;
            contasRef.current = contasRef.current.map(c => c.id_conta === contaReal.id_conta ? contaReal : c);
            if (setContas) setContas(prev => prev.map(c => c.id_conta === contaReal.id_conta ? contaReal : c));
          }).catch(console.error);
        }
      }
      setJustifyingMovId(null);
      alert("Fatura/Comprovativo anexado com sucesso! O Movimento Cego foi devidamente justificado.");
    };

    // PDF vai direto para base64, sem passar pelo canvas de compressão de
    // imagem (que só sabe processar formatos que o <img> consegue abrir).
    const ehPdf = file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
    if (ehPdf) {
      const reader = new FileReader();
      reader.onload = (event) => aplicarAnexo(event.target?.result as string);
      reader.readAsDataURL(file);
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        const MAX_WIDTH = 500;
        let width = img.width;
        let height = img.height;

        if (width > MAX_WIDTH) {
          height *= MAX_WIDTH / width;
          width = MAX_WIDTH;
        }

        canvas.width = width;
        canvas.height = height;
        ctx?.drawImage(img, 0, 0, width, height);

        const webpDataUrl = canvas.toDataURL("image/webp", 0.8);
        aplicarAnexo(webpDataUrl);
      };
      img.src = event.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  // Anexar SÓ o documento a um Movimento Cego sem fatura, sem o marcar como
  // pago — distinto de "Regularizar"/handleJustificationFileChange, que
  // confirma logo o pagamento (marca "Justificado" e ajusta o saldo real da
  // conta). Nem todo o documento é prova de pagamento: uma fatura/contrato
  // de um fornecedor (ex. proposta de obra adjudicada) só prova que a
  // dívida é real, não que já foi paga — continua "Movimento Cego / Por
  // Justificar" (mostrado como "Aguarda Pagamento", tal como a NOWO ou a
  // Iberdrola, cujo anexo chega assim mesmo por email) até o pagamento real
  // acontecer de facto em Fornecedores. Bug real confirmado em produção:
  // uma obra adjudicada pelo Portal de Orçamentos, sem via nenhuma para
  // anexar o documento sem confirmar logo o pagamento, só tinha
  // "Regularizar" disponível — ia marcar como paga uma dívida que ainda
  // estava só a aguardar pagamento.
  const [aAnexarApenasId, setAAnexarApenasId] = useState<string | null>(null);
  const handleAnexarApenasComprovativo = async (e: React.ChangeEvent<HTMLInputElement>, movId: string) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const mov = predioMovements.find(m => m.id_mov === movId);
    if (!mov) return;
    setAAnexarApenasId(movId);
    try {
      const ano = (mov.data || new Date().toISOString()).slice(0, 4);
      const caminhoStorage = `${ano}/Fornecedores/${predio.id_predio}/${Date.now()}-${file.name}`;
      const urlReal = await uploadDocumentoToStorage(file, caminhoStorage);
      if (!urlReal) {
        alert("❌ Não foi possível carregar o ficheiro para o Storage. Tente novamente.");
        return;
      }
      const movimentoAtualizado: Movimento = { ...mov, comprovativo_url: urlReal };
      const ok = await saveMovimentoToSupabase(movimentoAtualizado);
      if (!ok) {
        alert("❌ Não foi possível gravar o documento no Supabase. Tente novamente.");
        return;
      }
      setMovements(prev => prev.map(m => m.id_mov === movId ? movimentoAtualizado : m));
      registarLogAuditoria("Financeira", "Anexou o documento/fatura a um Movimento Cego, sem confirmar o pagamento", predio.id_predio, loggedUser, mov.descricao);
      setJustifyingMovId(null);
      alert("✅ Documento anexado — continua \"Aguarda Pagamento\" até o pagamento real acontecer.");
    } finally {
      setAAnexarApenasId(null);
    }
  };

  // Lançamento Manual / Cego
  const lancarMovimento = async (e: React.FormEvent) => {
    e.preventDefault();
    // Antes só "ADMIN" literal passava — bloqueava também GESTOR e
    // EMPRESA_GESTORA (que têm acesso total em todo o resto da app) e o
    // Contabilista (perfil externo cuja função central é exatamente esta,
    // decisão confirmada com o administrador — ver também a mesma exceção
    // em api/data.js, que é quem realmente impõe a permissão no servidor).
    if (!PAPEIS_PODEM_LANCAR_MOVIMENTOS.includes(loggedUser.role)) return alert("Apenas Administradores, Gestores, Empresas Gestoras ou Contabilistas podem lançar movimentos financeiros!");
    if (!contaId || !valor || !descricao || !categoria) return alert("Preencha todos os campos obrigatórios (*)");
    if (categoria === "Outros" && !justificacaoOutros.trim()) {
      return alert("Categoria \"Outros\" exige uma justificação do motivo.");
    }

    const valorNumerico = parseValorMonetario(valor);
    if (valorNumerico <= 0) {
      return alert("Indique um valor válido para o movimento.");
    }

    const isCego = tipo === "Despesa" && isCegoChecked;
    const descricaoFinal = categoria === "Outros" ? `${descricao} — Motivo: ${justificacaoOutros.trim()}` : descricao;

    const novo: Movimento = {
      id_mov: "mov-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
      id_predio: predio.id_predio,
      id_conta: contaId,
      data: new Date().toISOString().split('T')[0],
      tipo,
      valor: valorNumerico,
      descricao: descricaoFinal,
      categoria,
      fotos: uploadedFotos,
      estado: isCego ? "Movimento Cego / Por Justificar" : "Justificado",
      is_movimento_cego: isCego
    };

    // Grava o movimento primeiro e confirma o sucesso antes de tocar no
    // saldo — nunca creditar/debitar uma conta real com base num
    // movimento que afinal não ficou gravado (ex: sessão expirada, ou um
    // papel sem permissão nesta tabela). Ver também [[falhas_silenciosas_dbupsert]].
    const okMov = await saveMovimentoToSupabase(novo);
    if (!okMov) {
      alert("❌ Não foi possível gravar o movimento no Supabase. A sua sessão pode ter expirado ou não tem permissão — tente novamente ou contacte a administração.");
      return;
    }

    const contaAlvo = contasRef.current.find(c => c.id_conta === contaId);
    if (contaAlvo) {
      const deltaSaldo = tipo === 'Receita' ? valorNumerico : -valorNumerico;
      ajustarSaldoContaReal(contaAlvo.id_conta, deltaSaldo).then(contaReal => {
        if (!contaReal) return;
        contasRef.current = contasRef.current.map(c => c.id_conta === contaReal.id_conta ? contaReal : c);
        if (setContas) setContas(prev => prev.map(c => c.id_conta === contaReal.id_conta ? contaReal : c));
      }).catch(console.error);
    }

    setMovements([novo, ...movements]);
    registarLogAuditoria("Financeira", `Lançou manualmente um movimento de ${tipo.toLowerCase()}`, predio.id_predio, loggedUser, `${descricao} — ${valorNumerico.toFixed(2)}€`);
    setValor("");
    setDescricao("");
    setJustificacaoOutros("");
    setUploadedFotos([]);
    setIsCegoChecked(false);
    alert(isCego ? "Movimento Cego lançado e guardado no Supabase! Necessita de justificar posteriormente com fatura." : "Movimento lançado e guardado no Supabase com sucesso!");
  };

  // Sincronização Real de Caixa de Correio (sem simulações fictícias)
  // Antes, isto era 100% decorativo: um setTimeout de 800ms que mostrava
  // sempre a mesma mensagem fixa "Não existem novas faturas pendentes",
  // sem nunca ligar à caixa de correio real. O botão "Sincronizar" passa a
  // chamar mesmo o /api/gmail-reader (o mesmo endpoint que o gmail-cron da
  // Cloudflare chama a cada 4 minutos) — útil para forçar uma leitura
  // imediata sem esperar pelo próximo ciclo automático. Os movimentos
  // reconhecidos já são criados diretamente pelo backend (Movimento Cego /
  // Por Justificar); aqui só se recarrega a lista para os mostrar de
  // imediato, sem precisar de F5.
  const sincronizarEmailsReais = async () => {
    setSincronizandoEmails(true);
    try {
      const resp = await fetch("/api/gmail-reader");
      const data = await resp.json();
      if (!resp.ok || !data?.ok) {
        throw new Error(data?.error || `Erro ${resp.status} ao ligar à caixa de correio.`);
      }
      const total = Array.isArray(data.emails) ? data.emails.length : 0;
      const novos = await fetchMovimentosFromSupabase(predio.id_predio);
      if (novos) setMovements(novos);
      alert(
        total === 0
          ? `✓ Caixa de correio "${predio.email_condominio || predio.email || "—"}" sincronizada. Não há e-mails novos por ler.`
          : `✓ Sincronizado: ${total} e-mail${total === 1 ? "" : "s"} lido${total === 1 ? "" : "s"}. Verifique "Lançamentos por Confirmar" para os que foram reconhecidos automaticamente.`
      );
    } catch (err: any) {
      alert(`❌ Não foi possível sincronizar a caixa de correio: ${err?.message || "erro desconhecido"}. Tente novamente dentro de momentos.`);
    } finally {
      setSincronizandoEmails(false);
    }
  };

  // Registo Manual de E-mail de Fatura de Fornecedor
  const handleCriarEmailManual = (e: React.FormEvent) => {
    e.preventDefault();
    const val = parseValorMonetario(manualValor);
    if (!val || val <= 0) {
      alert("Introduza um valor válido para a fatura.");
      return;
    }
    const novoEmail: SimulatedEmail = {
      id: "email-" + Date.now(),
      sender: manualSender || "fornecedor@empresa.pt",
      subject: manualSubject || "Fatura Fornecedor",
      date: "Hoje, " + new Date().toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' }),
      body: manualBody || "Segue em anexo fatura para liquidação dos serviços prestados ao condomínio.",
      attachment: `fatura_${manualFornecedor ? manualFornecedor.toLowerCase().replace(/\s+/g, '_') : 'fornecedor'}.pdf`,
      extractedData: {
        fornecedor: manualFornecedor || "Fornecedor Registado",
        valor: val,
        descricao: manualSubject || "Despesa de Fornecedor",
        categoria: manualCategoria
      },
      imported: false
    };

    setEmails([novoEmail, ...emails]);
    setManualEmailModalOpen(false);
    setManualSender("");
    setManualSubject("");
    setManualBody("");
    setManualValor("");
    setManualFornecedor("");
  };

  // Handler de Regularização de Quotas / Dívidas de Exercícios Anteriores
  const handleRegistarRecebimentoExercicioAnterior = (e: React.FormEvent) => {
    e.preventDefault();
    if (!dividaFracaoId || !dividaContaDestinoId) {
      alert("Selecione a fração e a conta bancária de destino.");
      return;
    }
    const val = parseValorMonetario(dividaValor);
    if (!val || val <= 0) {
      alert("Introduza um valor válido recebido.");
      return;
    }

    const fracaoAlvo = fracoes.find(f => f.id_fracao === dividaFracaoId);
    const contaAlvo = contasRef.current.find(c => c.id_conta === dividaContaDestinoId);
    const fracaoNome = fracaoAlvo?.fracao_nome ? `Fração ${fracaoAlvo.fracao_nome}` : "Fração";

    // 1. Criar Movimento de Receita
    const novoMov: Movimento = {
      id_mov: `mov-ant-${Date.now()}`,
      id_predio: predio.id_predio,
      id_conta: dividaContaDestinoId,
      data: dividaData,
      tipo: "Receita",
      valor: val,
      descricao: `Regularização de Quota de Exercício Anterior - ${fracaoNome} (${fracaoAlvo?.proprietario?.nome || "Condómino"}). Ref: ${dividaRef || "Transf. Bancária"} ${dividaObs ? `- ${dividaObs}` : ''}`,
      categoria: "Quotas de Exercícios Anteriores / Dívidas Transitadas",
      fotos: [],
      estado: "Justificado",
      is_movimento_cego: false
    };

    // 2. Creditar o saldo da conta selecionada
    if (contaAlvo) {
      ajustarSaldoContaReal(contaAlvo.id_conta, val).then(contaReal => {
        if (!contaReal) return;
        contasRef.current = contasRef.current.map(c => c.id_conta === contaReal.id_conta ? contaReal : c);
        if (setContas) setContas(prev => prev.map(c => c.id_conta === contaReal.id_conta ? contaReal : c));
      }).catch(console.error);
    }

    // 3. Se existirem avisos de dívida transitada, atualizar/liquidar
    if (setAvisos && avisos.length > 0) {
      let restanteParaAbater = val;
      const avisosAtualizados: Aviso[] = [];
      setAvisos(prev => prev.map(aviso => {
        if (aviso.id_fracao === dividaFracaoId && aviso.estado === "Pendente" && (aviso.tipo?.includes("Dívida") || aviso.tipo?.includes("Transição") || aviso.tipo?.includes("Anterior") || aviso.descricao?.includes("Anterior") || aviso.descricao?.includes("Transição"))) {
          if (restanteParaAbater >= aviso.valor) {
            restanteParaAbater -= aviso.valor;
            // "avisos.estado" só aceita "Pendente"/"Pago" (check constraint
            // na base de dados) — "Paga" era sempre rejeitado em silêncio.
            const atualizado = { ...aviso, estado: "Pago" as const };
            avisosAtualizados.push(atualizado);
            return atualizado;
          } else if (restanteParaAbater > 0) {
            const novoValorRestante = aviso.valor - restanteParaAbater;
            restanteParaAbater = 0;
            const atualizado = { ...aviso, valor: novoValorRestante, descricao: `${aviso.descricao} (Parcialmente regularizado: ${val.toFixed(2)}€)` };
            avisosAtualizados.push(atualizado);
            return atualizado;
          }
        }
        return aviso;
      }));
      if (avisosAtualizados.length > 0) {
        saveAvisosToSupabase(avisosAtualizados).catch(console.error);
      }
    }

    setMovements([novoMov, ...movements]);
    saveMovimentoToSupabase(novoMov).catch(console.error);
    registarLogAuditoria("Financeira", "Regularizou dívida de exercício anterior", predio.id_predio, loggedUser, novoMov.descricao);
    setModalDividaAnteriorOpen(false);
    setDividaValor("");
    setDividaRef("");
    setDividaObs("");
    alert(`✓ Recebimento de ${val.toFixed(2)}€ registado com sucesso em "${contaAlvo?.banco || 'Conta'}"!\nMovimento classificado como "Quotas de Exercícios Anteriores / Dívidas Transitadas".`);
  };

  // Importar fatura do Gmail para as despesas (Validação Humana obrigatória)
  const importarFaturaGmail = (emailId: string, targetContaId: string) => {
    if (!targetContaId) {
      alert("Por favor, selecione a conta bancária afetada antes de importar!");
      return;
    }
    
    const email = emails.find(e => e.id === emailId);
    if (!email) return;

    // Criar movimento financeiro validado
    const novo: Movimento = {
      id_mov: "mov-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
      id_predio: predio.id_predio,
      id_conta: targetContaId,
      data: new Date().toISOString().split('T')[0],
      tipo: "Despesa",
      valor: email.extractedData.valor,
      descricao: `[IA Import] ${email.extractedData.descricao}`,
      categoria: email.extractedData.categoria,
      fotos: [], // No actual real photos but marked as documented
      estado: "Justificado",
      is_movimento_cego: false
    };

    const contaAlvo = contasRef.current.find(c => c.id_conta === targetContaId);
    if (contaAlvo) {
      ajustarSaldoContaReal(contaAlvo.id_conta, -email.extractedData.valor).then(contaReal => {
        if (!contaReal) return;
        contasRef.current = contasRef.current.map(c => c.id_conta === contaReal.id_conta ? contaReal : c);
        if (setContas) setContas(prev => prev.map(c => c.id_conta === contaReal.id_conta ? contaReal : c));
      }).catch(console.error);
    }

    setMovements([novo, ...movements]);
    saveMovimentoToSupabase(novo).catch(console.error);
    registarLogAuditoria("Financeira", "Validou e lançou uma fatura importada", predio.id_predio, loggedUser, novo.descricao);
    setEmails(prev => prev.map(e => e.id === emailId ? { ...e, imported: true } : e));
    alert(`Fatura de ${email.extractedData.fornecedor} validada pelo utilizador e lançada como Despesa!`);
  };

  const lerFicheiroComoBase64Movimentos = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  };

  const lerFicheiroComoTextoMovimentos = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = reject;
      reader.readAsText(file);
    });
  };

  const lerFicheiroExcelComoTextoMovimentos = async (file: File): Promise<string> => {
    const XLSX = await import("xlsx");
    const buffer = await file.arrayBuffer();
    const workbook = XLSX.read(buffer, { type: "array" });
    return workbook.SheetNames.map((nomeFolha) => {
      const folha = workbook.Sheets[nomeFolha];
      return `--- Folha: ${nomeFolha} ---\n${XLSX.utils.sheet_to_csv(folha)}`;
    }).join("\n\n");
  };

  // Mesma verificação de "soma de 2 movimentos já lançados" usada em
  // jaLancadoAntes (dentro de extrairExtratoIA), mas reutilizável a partir
  // do próprio ecrã — para quando o cruzamento automático por nome falhou
  // (ex: nome de fatura/banco completamente diferente do registado, como
  // "Casimiro Marques" vs "António Fernandes Marques") e o administrador
  // tem de escolher a fração à mão: assim que escolhe, verifica-se logo se
  // o valor já está coberto por dois movimentos existentes dessa fração,
  // em vez de deixar criar sempre um pagamento novo potencialmente
  // duplicado. JANELA_DUPLICADO_MS replicado aqui (10 dias), mesmo valor
  // usado em jaLancadoAntes.
  const pagamentoJaCobertoPelaFracao = (idFracao: string, valor: number, data: string): boolean => {
    const tData = new Date(data).getTime();
    const janela = 10 * 24 * 60 * 60 * 1000;
    const movsFracaoNaJanela = predioMovements.filter(mv => {
      if (mv.tipo !== "Receita" || mv.id_fracao !== idFracao) return false;
      const dm = new Date(mv.data).getTime();
      return !isNaN(dm) && !isNaN(tData) && Math.abs(dm - tData) <= janela;
    });
    if (movsFracaoNaJanela.some(mv => Math.abs(mv.valor - valor) < 0.05)) return true;
    for (let i = 0; i < movsFracaoNaJanela.length; i++) {
      for (let j = i + 1; j < movsFracaoNaJanela.length; j++) {
        if (Math.abs(movsFracaoNaJanela[i].valor + movsFracaoNaJanela[j].valor - valor) < 0.05) return true;
      }
    }
    return false;
  };

  // .docx é um ficheiro ZIP com XML lá dentro (word/document.xml) — a IA
  // multimodal não lê bem este formato como "documento" (não é PDF nem
  // imagem), por isso extrai-se o texto real aqui, tal como já acontece com
  // Excel/CSV/TXT acima. O .doc antigo (binário, pré-2007) não é um ZIP —
  // o JSZip falha a abri-lo, e sem uma dependência pesada só para esse
  // formato raro, avisa-se o utilizador em vez de tentar adivinhar o texto.
  const lerFicheiroWordComoTextoMovimentos = async (file: File): Promise<string> => {
    try {
      const JSZip = (await import("jszip")).default;
      const zip = await JSZip.loadAsync(file);
      const xml = await zip.file("word/document.xml")?.async("string");
      if (!xml) throw new Error("sem word/document.xml");
      return xml
        .replace(/<\/w:p>/g, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'");
    } catch {
      throw new Error(`Não foi possível ler "${file.name}" — só é suportado o formato .docx (Word 2007 ou mais recente). Se for um .doc antigo, grave-o primeiro como .docx ou PDF.`);
    }
  };

  // Extrai transações reais com IA (PDF/foto/Excel/CSV/TXT) — antes disto
  // era uma simulação por palavras-chave com dados inventados (Ana Silva,
  // EDP, OTIS...), sem ligação nenhuma a IA real nem aos fornecedores
  // registados. Cada movimento extraído tenta agora cruzar-se sozinho com
  // um fornecedor já registado (por IBAN, referência de contrato/ADC ou
  // nome), para não teres de transcrever nem associar tudo à mão.
  const extrairExtratoIA = async () => {
    if (extratoFicheiros.length === 0) {
      setErroExtrato("Anexe pelo menos um ficheiro (PDF, foto, Excel, CSV, TXT ou Word).");
      return;
    }
    setIsExtracting(true);
    setErroExtrato(null);
    try {
      const anexos: { base64: string; mimeType: string }[] = [];
      const textosExtrato: string[] = [];

      for (const file of extratoFicheiros) {
        const nomeExt = file.name.toLowerCase();
        if (nomeExt.endsWith(".xlsx") || nomeExt.endsWith(".xls")) {
          textosExtrato.push(await lerFicheiroExcelComoTextoMovimentos(file));
        } else if (nomeExt.endsWith(".csv") || nomeExt.endsWith(".txt") || file.type === "text/csv" || file.type === "text/plain") {
          textosExtrato.push(await lerFicheiroComoTextoMovimentos(file));
        } else if (nomeExt.endsWith(".docx") || nomeExt.endsWith(".doc")) {
          textosExtrato.push(await lerFicheiroWordComoTextoMovimentos(file));
        } else {
          anexos.push({ base64: await lerFicheiroComoBase64Movimentos(file), mimeType: file.type || "application/pdf" });
        }
      }

      const resp = await fetch("/api/ai?acao=extrair-movimentos-historicos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          anexos,
          textoExtrato: textosExtrato.length > 0 ? textosExtrato.join("\n\n") : undefined
        })
      });
      const data = await resp.json();
      if (!resp.ok || !data.ok) throw new Error(data?.error || "Não foi possível analisar o(s) ficheiro(s).");

      const predioFornecedores = fornecedores.filter(f => f.id_predio === predio.id_predio);
      const predioFracoesAtual = fracoes.filter(f => f.id_predio === predio.id_predio);
      // Só os avisos ainda por pagar entram na correspondência — um aviso já
      // liquidado não deve voltar a "encontrar" um crédito do extrato.
      //
      // E só os avisos do MESMO TIPO da conta deste extrato (ver
      // avisoPertenceAContaExtrato) — sem isto, um pagamento reconhecido no
      // extrato do ActivoBank podia "encontrar" e fechar uma Quota Ordinária
      // pendente, que essa conta nunca recebe.
      const predioAvisosPendentesAtual = avisos.filter(a =>
        a.id_predio === predio.id_predio && (a.estado === "Pendente" || a.estado === "Paga Parcialmente") && avisoPertenceAContaExtrato(a)
      );

      // Cruzamento com condóminos/avisos — mesma lógica já usada e testada
      // em "Conciliação Bancária" (bankStatementParser.ts), aplicada agora
      // aos movimentos extraídos pela IA em vez de só a ficheiros OFX/CSV.
      // Só faz sentido para receitas (pagamentos recebidos), nunca despesas.
      const receitasParaCruzarFracao = (data.movimentos || [])
        .filter((m: any) => String(m.tipo || "").toLowerCase().startsWith("rec"))
        .map((m: any) => ({ data: m.data, tipo: "CREDITO" as const, valor: Math.abs(Number(m.valor) || 0), descricao: m.descricao }));
      const matchesFracao = matchBankTransactions(receitasParaCruzarFracao, predioFracoesAtual, predioAvisosPendentesAtual);
      let idxReceita = 0;

      // Deteção de duplicados — nem este assistente nem o antigo "Conciliação
      // Bancária" verificavam se o movimento já tinha sido lançado por outra
      // via (ex: um comprovativo já reconhecido por email). Importar um
      // extrato histórico arriscava sempre duplicar pagamentos já registados.
      // Considera "já lançado" quando há um movimento muito semelhante (mesmo
      // tipo, valor a ±0,05€, dentro de 10 dias da data) já existente, ou —
      // para receitas — quando já existe um aviso PAGO com o mesmo valor.
      const JANELA_DUPLICADO_MS = 10 * 24 * 60 * 60 * 1000;
      // confiancaFracaoMatch: quando a fração sugerida para ESTE movimento
      // vem só da coincidência de valor (confiança baixa, ex: 45 — "pode ser
      // coincidência"), não há motivo nenhum para confiar nela ao restringir
      // a procura de duplicados a essa fração. Foi exatamente isto que
      // deixou passar duplicados reais: um pagamento de André Filipe S.
      // Fradinho (Fração L) truncado pelo banco ("...FRADINHO MA-09600130")
      // já não batia com o nome do proprietário, caía no ramo de "valor
      // coincide" e sugeria uma fração errada (O, depois I) só por aquele
      // valor bater com a quota pendente dessas frações — e a verificação de
      // duplicado, restrita a essa fração errada, nunca encontrava o
      // movimento real já lançado (esse sim da Fração L).
      const jaLancadoAntes = (dataMov: string, valorMov: number, tipoMov: "Receita" | "Despesa", idFracaoMatch?: string, confiancaFracaoMatch?: number, descricaoMov?: string, idFornecedorMatch?: string): boolean => {
        const tData = new Date(dataMov).getTime();
        const restringirPorFracao = tipoMov === "Receita" && !!idFracaoMatch && (confiancaFracaoMatch ?? 0) >= 65;
        // Normaliza para comparar descrições sem distinguir maiúsculas/
        // espaços a mais — usado só nas despesas (ver nota abaixo). Remove
        // também o prefixo "[Extraído por IA] " que este mesmo assistente
        // acrescenta ao lançar (ver descricaoFinal mais abaixo) — sem isto,
        // um movimento já lançado por aqui numa importação anterior nunca
        // mais era reconhecido como duplicado ao reimportar o mesmo
        // extrato, porque a descrição nova (crua, sem prefixo) nunca batia
        // com a já gravada (com prefixo). Bug real confirmado em produção:
        // "Empresa de Limpezas-E18825895" continuava a aparecer como
        // pendente mesmo já lançado.
        const normalizarDescricao = (s?: string) => (s || "").toLowerCase().trim().replace(/\s+/g, " ").replace(/^\[extraído por ia\]\s*/, "");
        const descricaoMovNormalizada = normalizarDescricao(descricaoMov);
        const movDuplicado = predioMovements.some(mv => {
          if (mv.tipo !== tipoMov || Math.abs(mv.valor - valorMov) > 0.05) return false;
          // Despesas fixas recorrentes (imposto de selo, comissão bancária)
          // têm sempre o MESMO valor em TODAS as transferências — "mesmo
          // valor + data próxima" nunca chega para as distinguir, porque
          // isso acontece de propósito a cada transferência real, não só ao
          // reimportar o mesmo extrato por engano. Cada uma tem a sua
          // própria referência na descrição (ex: "...-E18394042" vs.
          // "...-E18394041"), por isso para despesas exige-se também que a
          // descrição seja igual — um duplicado genuíno (reimportar o mesmo
          // extrato) continua com a descrição toda igual; uma taxa nova de
          // uma transferência diferente já não bate.
          //
          // Mas uma despesa já paga a um fornecedor por "Pagar Dívida"
          // (GestaoFornecedores) nunca tem a mesma descrição do extrato —
          // "Pagamento a Carlos Madureira — agua p/obras" vs. "Pag. Agua das
          // Obras-E18394042" são o MESMO pagamento real, só com texto
          // diferente consoante a via. Por isso aceita-se também como
          // duplicado quando o fornecedor cruzado para este item do extrato
          // é o mesmo do movimento já lançado — confirmado em produção: sem
          // isto, pagar primeiro pelo Fornecedores e trazer depois o
          // extrato duplicava sempre a despesa.
          const mesmaDescricao = Boolean(descricaoMovNormalizada) && normalizarDescricao(mv.descricao) === descricaoMovNormalizada;
          const mesmoFornecedor = Boolean(idFornecedorMatch) && mv.id_fornecedor === idFornecedorMatch;
          if (tipoMov === "Despesa" && descricaoMovNormalizada && !mesmaDescricao && !mesmoFornecedor) return false;
          // Para receitas com fração identificada com confiança suficiente, o
          // movimento só conta como o MESMO pagamento se for da MESMA fração
          // — sem isto, duas quotas de frações diferentes com o valor
          // arredondado igual por coincidência (ex: 51.13€ da Fração E e
          // 51.13€ da Fração K, muito comum depois de uma revisão de
          // orçamento uniforme) davam-se por "já lançadas" uma à outra, mesmo
          // sendo pessoas e pagamentos completamente diferentes. Bug
          // confirmado em produção: a transferência real do administrador
          // (Fração K) foi descartada como duplicada só por já existir um
          // pagamento da Fração E com o valor igual. Quando a fração sugerida
          // é só um palpite fraco (ver nota acima), não se restringe —
          // procura-se o duplicado em qualquer fração.
          if (restringirPorFracao && mv.id_fracao && mv.id_fracao !== idFracaoMatch) return false;
          const dm = new Date(mv.data).getTime();
          return !isNaN(dm) && !isNaN(tData) && Math.abs(dm - tData) <= JANELA_DUPLICADO_MS;
        });
        if (movDuplicado) return true;
        // Terceiro teste: o próprio administrador por vezes lança um único
        // pagamento real do condómino como DOIS movimentos separados (ex:
        // quota do mês + recuperação de dívida de meses anteriores, ambos
        // com a mesma data, resultado de uma só transferência) — nenhum
        // movimento isolado bate certo com o valor total do extrato, por
        // isso nunca era apanhado como duplicado pelo teste acima. Bug real
        // confirmado em produção: Fração C 186,14€ = 12,76€ + 173,38€;
        // Fração I 934,81€ = 247,13€ + 687,68€ — ambos já lançados, mas
        // continuavam a aparecer "por lançar" ao reimportar o extrato. Só
        // testa quando há mesmo uma fração candidata (mesmo que a
        // confiança seja baixa) — sem nenhuma fração identificada, somar
        // valores à toa dava demasiados falsos positivos.
        if (tipoMov === "Receita" && idFracaoMatch) {
          const movsFracaoNaJanela = predioMovements.filter(mv => {
            if (mv.tipo !== tipoMov || mv.id_fracao !== idFracaoMatch) return false;
            const dm = new Date(mv.data).getTime();
            return !isNaN(dm) && Math.abs(dm - tData) <= JANELA_DUPLICADO_MS;
          });
          for (let i = 0; i < movsFracaoNaJanela.length; i++) {
            for (let j = i + 1; j < movsFracaoNaJanela.length; j++) {
              if (Math.abs(movsFracaoNaJanela[i].valor + movsFracaoNaJanela[j].valor - valorMov) < 0.05) return true;
            }
          }
        }
        // Este segundo teste existe para apanhar pagamentos já lançados por
        // OUTRA via (ex: aviso marcado "Pago" manualmente, sem passar por
        // aqui) — mas tinha de ficar restrito à MESMA fração e a um
        // vencimento próximo da data deste movimento. Sem isso, qualquer
        // quota mensal de valor fixo (a norma neste prédio: a mesma fração
        // paga sempre o mesmo valor todos os meses) coincidia sempre com
        // algum aviso já pago de um mês anterior, e o extrato inteiro era
        // ignorado como "já lançado" mesmo sem nenhum movimento real
        // correspondente — foi isto que fez o saldo da conta deixar de bater
        // certo com extratos reais importados.
        if (tipoMov === "Receita" && idFracaoMatch) {
          return avisos.some(a =>
            a.id_predio === predio.id_predio &&
            a.id_fracao === idFracaoMatch &&
            ["Paga", "Pago", "Liquidado"].includes(a.estado) &&
            Math.abs(a.valor - valorMov) < 0.05 &&
            Math.abs(new Date(a.vencimento || a.data).getTime() - tData) <= JANELA_DUPLICADO_MS
          );
        }
        return false;
      };

      const comCruzamento = (data.movimentos || []).map((m: any) => {
        const ehReceita = String(m.tipo || "").toLowerCase().startsWith("rec");
        const valorAbs = Math.abs(Number(m.valor) || 0);
        const matchFracao = ehReceita ? matchesFracao[idxReceita++] : undefined;
        const ehPagamentoCondomino = !!matchFracao && matchFracao.confianca_percent >= 65 && !!matchFracao.fracao_sugerida_id;

        // Calculado antes de jaLancadoAntes (ver nota aí) — para despesas, o
        // fornecedor cruzado permite reconhecer como duplicado um pagamento
        // já lançado por "Pagar Dívida" com descrição totalmente diferente.
        const resultado = ehPagamentoCondomino ? null : cruzarMovimentoComFornecedor(predioFornecedores, {
          iban_credor: m.iban_credor,
          numero_adc: m.numero_adc,
          entidade_credora: m.entidade_credora,
          descricao: m.descricao
        });
        const jaLancado = jaLancadoAntes(m.data, valorAbs, ehReceita ? "Receita" : "Despesa", matchFracao?.fracao_sugerida_id, matchFracao?.confianca_percent, m.descricao, resultado?.fornecedor.id_fornecedor);
        return {
          data: m.data,
          descricao: m.descricao,
          valor: valorAbs,
          tipo: ehReceita ? "Receita" : "Despesa",
          categoria: m.categoria || "Outro",
          id_fornecedor: resultado?.fornecedor.id_fornecedor,
          fornecedor_nome_sugerido: resultado?.fornecedor.nome,
          metodo_cruzamento: resultado?.metodo,
          // Guardados para, se o admin associar manualmente um fornecedor a
          // um movimento sem correspondência automática, aprendermos essa
          // referência/IBAN para a próxima vez (ver handleAssociarFornecedorAprendido).
          numero_adc: m.numero_adc || undefined,
          iban_credor: m.iban_credor || undefined,
          entidade_credora: m.entidade_credora || undefined,
          jaLancado,
          // Pagamento de condómino reconhecido (fração + aviso pendente) —
          // fecha o aviso e emite o recibo oficial, em vez de só lançar um
          // movimento simples como as despesas de fornecedor.
          ehPagamentoCondomino,
          fracaoSugeridaId: matchFracao?.fracao_sugerida_id || undefined,
          fracaoSugeridaNome: matchFracao?.fracao_sugerida_nome || undefined,
          confiancaFracao: matchFracao?.confianca_percent,
          motivoCorrespondenciaFracao: matchFracao?.motivo_correspondencia,
          avisosPendentesIds: matchFracao?.avisos_pendentes_ids || []
        };
      });

      if (comCruzamento.length === 0) {
        setErroExtrato("Não foram identificados movimentos neste ficheiro.");
      } else {
        // Abre logo em popup dinâmica para rever/validar — nunca fica
        // escondido numa caixa pequena depois de uma extração.
        setShowMovimentosDetetadosModal(true);
      }
      setExtractedItems(comCruzamento);
    } catch (err: any) {
      setErroExtrato(err?.message || "Erro ao analisar o(s) ficheiro(s).");
    } finally {
      setIsExtracting(false);
    }
  };

  // Quando um pagamento a um fornecedor é reconhecido no extrato bancário
  // (Assistente de Extração) e esse fornecedor tem uma ou mais dívidas em
  // aberto, o saldo em dívida tem de descer sozinho — sem isto, o
  // administrador tinha sempre de ir a Fornecedores repetir manualmente
  // "Pagar em Tranche" para o mesmo pagamento que acabou de lançar aqui, e
  // era fácil esquecer, deixando a dívida "presa" mesmo depois de paga.
  // Aplica o valor às dívidas mais antigas primeiro (ordem de emissão), tal
  // como uma tranche manual — nunca cria uma dívida nova, só abate as que já existem.
  const reconciliarDividasFornecedor = async (idFornecedor: string, valorPago: number, dataPagamento: string, idMovimento: string, idConta: string) => {
    try {
      const todasDividas = await fetchDividasFornecedoresFromSupabase(predio.id_predio);
      const dividasAbertas = (todasDividas || [])
        .filter(d => d.id_fornecedor === idFornecedor && (d.estado === "Pendente" || d.estado === "Paga Parcialmente"))
        .sort((a, b) => (a.data_emissao || "").localeCompare(b.data_emissao || ""));

      let restante = valorPago;
      for (const divida of dividasAbertas) {
        if (restante <= 0.005) break;
        const saldoDevedor = Math.max(0, divida.valor - (divida.valor_pago || 0));
        if (saldoDevedor <= 0.005) continue;
        const valorAplicado = Math.round(Math.min(restante, saldoDevedor) * 100) / 100;

        const novoPagamentoDivida: PagamentoDivida = {
          id_pagamento: "pagdiv-auto-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
          id_divida: divida.id_divida,
          id_predio: predio.id_predio,
          id_fornecedor: divida.id_fornecedor,
          valor: valorAplicado,
          data: dataPagamento,
          id_conta: idConta,
          id_movimento: idMovimento,
          observacoes: "Reconciliado automaticamente a partir do extrato bancário"
        };
        await savePagamentoDividaToSupabase(novoPagamentoDivida);

        const novoValorPago = Math.round(((divida.valor_pago || 0) + valorAplicado) * 100) / 100;
        const dividaAtualizada: DividaFornecedor = {
          ...divida,
          valor_pago: novoValorPago,
          estado: novoValorPago >= divida.valor - 0.01 ? "Paga" : "Paga Parcialmente",
          data_pagamento: dataPagamento,
          id_conta_pagamento: idConta,
          id_movimento_pagamento: idMovimento
        };
        await saveDividaFornecedorToSupabase(dividaAtualizada);

        restante = Math.round((restante - valorAplicado) * 100) / 100;
      }
    } catch (errDivida) {
      console.error("Erro ao reconciliar dívidas do fornecedor:", errDivida);
    }
  };

  const lancarItemExtraido = async (item: any, selectedContaId: string, fornecedorIdOverride?: string, mostrarAlerta: boolean = true, motivoManual?: string, faturaFile?: File) => {
    if (!selectedContaId) {
      alert("Escolha a conta bancária para receber ou pagar este movimento!");
      return;
    }

    const idFornecedorFinal = fornecedorIdOverride || item.id_fornecedor || undefined;
    // Registo manual de fornecedor/motivo quando não há nenhuma ficha de
    // fornecedor que sirva (ex: CTT, selos, pequenas despesas avulsas) —
    // sem isto, o único registo do motivo era o descritivo em bruto do
    // banco, por vezes pouco claro (ex: "Ctt + Copias Ata N 30-E18128278").
    const descricaoFinal = motivoManual ? `[Extraído por IA] ${item.descricao} — ${motivoManual}` : `[Extraído por IA] ${item.descricao}`;

    // Antes de lançar um movimento NOVO, procura um "Movimento Cego / Por
    // Justificar" já existente para a MESMA despesa — ex: a fatura da NOWO
    // chegou por email dia 1, criou logo um movimento "Aguarda Pagamento"
    // com a fatura anexada; o extrato bancário só traz o débito direto
    // real dia 21. Sem isto, os dois ficavam para sempre como 2 movimentos
    // paralelos desligados um do outro (bug real confirmado em produção) —
    // a fatura original nunca saía de "Aguarda Pagamento" e a despesa
    // acabava contabilizada a dobrar. Corresponde por fornecedor (mais
    // fiável) ou, na falta de fornecedor identificado, por valor igual e
    // data dentro de 45 dias.
    const candidatoCego = item.tipo === "Despesa"
      ? predioMovements.find(mv => {
          if (mv.tipo !== "Despesa" || !mv.is_movimento_cego || mv.estado !== "Movimento Cego / Por Justificar") return false;
          if (idFornecedorFinal && mv.id_fornecedor) return mv.id_fornecedor === idFornecedorFinal;
          if (Math.abs(mv.valor - item.valor) > 0.05) return false;
          const dm = new Date(mv.data).getTime();
          const di = new Date(item.data).getTime();
          return !isNaN(dm) && !isNaN(di) && Math.abs(dm - di) <= 45 * 24 * 60 * 60 * 1000;
        })
      : undefined;

    const novo: Movimento = candidatoCego
      ? {
          ...candidatoCego,
          id_conta: selectedContaId,
          data: item.data,
          valor: item.valor,
          descricao: `${candidatoCego.descricao} — pago (${descricaoFinal})`,
          estado: "Justificado",
          is_movimento_cego: false,
          id_fornecedor: idFornecedorFinal || candidatoCego.id_fornecedor
        }
      : {
          id_mov: "mov-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
          id_predio: predio.id_predio,
          id_conta: selectedContaId,
          data: item.data,
          tipo: item.tipo,
          valor: item.valor,
          descricao: descricaoFinal,
          categoria: item.categoria,
          fotos: [],
          estado: "Justificado",
          is_movimento_cego: false,
          id_fornecedor: idFornecedorFinal
        };

    const contaAlvo = contasRef.current.find(c => c.id_conta === selectedContaId);
    if (contaAlvo) {
      // Ajuste sempre atómico e relativo no servidor (ajustarSaldoContaReal)
      // — nunca ler+somar+gravar em memória. Dentro de um lote ("Lançar
      // Todos"), cada chamada aguarda a sua própria resposta real do
      // servidor antes de prosseguir (await), por isso continuam a
      // acumular corretamente mesmo sem o cálculo síncrono local que havia
      // antes.
      const deltaSaldo = item.tipo === "Receita" ? item.valor : -item.valor;
      const contaReal = await ajustarSaldoContaReal(contaAlvo.id_conta, deltaSaldo);
      if (contaReal) {
        contasRef.current = contasRef.current.map(c => c.id_conta === contaReal.id_conta ? contaReal : c);
        if (setContas) setContas(prev => prev.map(c => c.id_conta === contaReal.id_conta ? contaReal : c));
      }
    }

    if (candidatoCego) {
      setMovements(prev => prev.map(m => m.id_mov === novo.id_mov ? novo : m));
    } else {
      setMovements([novo, ...movements]);
    }
    await saveMovimentoToSupabase(novo).catch(console.error);
    registarLogAuditoria(
      "Financeira",
      candidatoCego ? "Associou um pagamento do extrato a uma fatura já registada (Aguarda Pagamento)" : "Lançou um item extraído do extrato bancário",
      predio.id_predio, loggedUser, novo.descricao
    );

    // Fatura/comprovativo anexado já no momento do lançamento, em vez de
    // obrigar a voltar depois a "Ver Detalhe" — mesmo arquivo organizado
    // por fornecedor e ano já usado em handleAnexarFaturaDespesa.
    if (faturaFile && item.tipo === "Despesa") {
      try {
        const fornecedorNomeFatura = fornecedores.find(f => f.id_fornecedor === idFornecedorFinal)?.nome || motivoManual?.trim() || "Fornecedor Não Identificado";
        const ano = (item.data || new Date().toISOString()).slice(0, 4);
        const caminhoStorage = `${ano}/Fornecedores/${predio.id_predio}/${Date.now()}-${faturaFile.name}`;
        const urlFatura = await uploadDocumentoToStorage(faturaFile, caminhoStorage);
        if (urlFatura) {
          const novoDoc: Documento = {
            id_doc: "doc-fatura-mov-" + Date.now(),
            id_predio: predio.id_predio,
            nome: `Fatura - ${fornecedorNomeFatura} (${formatDatePT(item.data)})`,
            tipo: faturaFile.type.includes("pdf") ? "PDF" : "Imagem",
            data_upload: new Date().toISOString().split("T")[0],
            tamanho: `${(faturaFile.size / 1024).toFixed(0)} KB`,
            categoria: "Fornecedores",
            descricao: `Fatura/comprovativo da despesa: ${novo.descricao}`,
            visibilidade: "Administração",
            autor: loggedUser.nome,
            tema: "Faturas de Fornecedores",
            ano,
            sub_pasta: fornecedorNomeFatura,
            fornecedor: fornecedorNomeFatura,
            caminho: urlFatura,
            arquivado: true,
            data_arquivamento: new Date().toISOString().split("T")[0],
            tipo_arquivo: "documento",
            relevancia_perfis: ["ADMIN", "EMPRESA_GESTORA", "CONTABILISTA"]
          };
          const guardado = await saveDocumentoToSupabase(novoDoc);
          if (guardado) {
            onAddDocumento?.(novoDoc);
            const movComFatura: Movimento = { ...novo, fotos: [urlFatura] };
            setMovements(prev => prev.map(m => m.id_mov === novo.id_mov ? movComFatura : m));
            await saveMovimentoToSupabase(movComFatura).catch(console.error);
          }
        }
      } catch (errFatura) {
        console.error("[GestaoMovimentos] Erro ao anexar fatura ao lançar item extraído:", errFatura);
      }
    }

    // Era fire-and-forget (sem await) — ao lançar em lote vários pagamentos
    // ao MESMO fornecedor (ex: 2 transferências ao Luís Ventura no mesmo
    // extrato), o item seguinte do ciclo começava antes de esta função
    // terminar de ler+gravar a dívida, e ambas liam o mesmo valor_pago
    // desatualizado — a segunda gravação apagava a primeira em vez de somar
    // (condição de corrida clássica). Confirmado em produção: só ficava
    // registada uma das duas prestações no valor_pago da dívida, apesar de
    // ambas as tranches existirem corretamente em pagamentos_dividas_fornecedores.
    if (item.tipo === "Despesa" && idFornecedorFinal) {
      await reconciliarDividasFornecedor(idFornecedorFinal, item.valor, item.data, novo.id_mov, selectedContaId).catch(console.error);
    }

    // Aprendizagem: se o admin associou manualmente um fornecedor a um
    // movimento que a IA não tinha conseguido cruzar sozinha, guarda a
    // referência/ADC (ou o IBAN, se a ficha ainda não tiver nenhum) nessa
    // ficha — da próxima vez que aparecer o mesmo débito direto, o
    // cruzamento automático já reconhece.
    if (fornecedorIdOverride && !item.id_fornecedor && setFornecedores) {
      const fornecedorEscolhido = fornecedores.find(f => f.id_fornecedor === fornecedorIdOverride);
      if (fornecedorEscolhido) {
        const jaTemReferencia = (fornecedorEscolhido.referencias_contrato || []).some(rc => rc.referencia === item.numero_adc);
        const referenciasAtualizadas = item.numero_adc && !jaTemReferencia
          ? [...(fornecedorEscolhido.referencias_contrato || []), { referencia: String(item.numero_adc), descricao: item.entidade_credora || undefined }]
          : fornecedorEscolhido.referencias_contrato;
        const ibanAtualizado = !fornecedorEscolhido.iban && item.iban_credor ? item.iban_credor : fornecedorEscolhido.iban;

        if (referenciasAtualizadas !== fornecedorEscolhido.referencias_contrato || ibanAtualizado !== fornecedorEscolhido.iban) {
          const fornecedorAtualizado: Fornecedor = { ...fornecedorEscolhido, referencias_contrato: referenciasAtualizadas, iban: ibanAtualizado };
          const okAprendizagem = await saveFornecedorToSupabase(fornecedorAtualizado);
          if (okAprendizagem) {
            setFornecedores(prev => prev.map(f => f.id_fornecedor === fornecedorAtualizado.id_fornecedor ? fornecedorAtualizado : f));
          }
        }
      }
    }

    setExtractedItems(prev => prev.filter(x => x.descricao !== item.descricao));
    // Só mostra o alerta individual quando lançado uma linha de cada vez —
    // em lote (lancarTodosOsMovimentos) fica só 1 resumo no fim, em vez de 1
    // alerta bloqueante por cada movimento (era preciso clicar "OK" dezenas
    // de vezes para lançar um extrato inteiro).
    if (mostrarAlerta) {
      alert(`Movimento financeiro de ${item.valor.toFixed(2)}€ lançado com sucesso!${fornecedorIdOverride && !item.id_fornecedor ? "\n\n🧠 A associação a este fornecedor foi memorizada — da próxima vez o mesmo débito é reconhecido automaticamente." : ""}`);
    }
  };

  // Fecha um pagamento de condómino reconhecido no extrato: liquida o(s)
  // aviso(s) correspondente(s), lança o movimento, e emite o recibo oficial
  // (PDF + email ao condómino) através do mesmo pipeline real já usado em
  // toda a app (/api/pagamento?acao=confirmar) — antes só existia esta
  // capacidade no ecrã "Conciliação Bancária", à parte deste assistente.
  const aprovarPagamentoCondomino = async (item: any, index: number, mostrarAlerta: boolean = true, vencimentoAdiantamento?: string) => {
    const semAvisoCorrespondente = Boolean(vencimentoAdiantamento);
    if (!setAvisos) {
      alert("Sistema de avisos não disponível de momento.");
      return;
    }
    const contaAlvo = contasRef.current.find(c => c.id_conta === contaExtratoId);
    if (!contaAlvo) {
      alert("Escolha a conta bancária do extrato antes de aprovar pagamentos.");
      return;
    }
    const fracao = fracoes.find(f => f.id_fracao === item.fracaoSugeridaId);

    setAprovandoCondominoIndex(index);
    try {
      // Gerado já aqui (antes do passo 1, não só no passo 3 como antes) para
      // poder ligar desde já "id_movimento" aos avisos liquidados no passo
      // 1 — sem isto, os avisos marcados "Pago" por cobrirem um mês inteiro
      // (ao contrário do mês parcialmente coberto, que já tinha o seu
      // próprio id_movimento) ficavam sem nenhuma ligação ao movimento/
      // pagamento real que os liquidou, impossibilitando auditar depois
      // "que pagamento pagou este mês" (foi assim que se tornou tão difícil
      // de investigar o caso real da Fração D em que 42,01€ de um pagamento
      // de 59€ ficaram por aplicar a nenhum mês em dívida).
      const idPagamento = crypto.randomUUID();
      const idMovNovo = "mov-extrato-" + Date.now() + "-" + Math.floor(Math.random() * 1000);

      // 1. Liquidar os avisos correspondentes
      //
      // Bug crítico confirmado em produção (Fração D, 17-11-2026): esta
      // gravação nunca verificava o valor devolvido por
      // saveAvisosToSupabase — se a escrita na BD falhasse silenciosamente
      // (padrão "falhas silenciosas dbUpsert" já conhecido nesta app), o
      // estado local em React continuava a mostrar os avisos como "Pago"
      // (dando a aparência de sucesso, recibo emitido e tudo), mas a BD
      // mantinha-os "Pendente" — na aprovação seguinte, esses mesmos meses
      // voltavam a aparecer como pendentes e o algoritmo de pagamento
      // parcial consumia-os de novo, deixando o dinheiro do pagamento
      // ANTERIOR sem nenhum mês a que ficar associado. Agora aborta e avisa
      // claramente em vez de continuar como se tivesse corrido bem — e
      // regista valor_pago + id_movimento em cada aviso fechado por inteiro,
      // tal como já acontecia no mês parcialmente coberto.
      if (item.avisosPendentesIds?.length) {
        const avisosPagos: Aviso[] = [];
        item.avisosPendentesIds.forEach((idAvisoAlvo: string) => {
          const original = avisos.find(a => a.id_aviso === idAvisoAlvo);
          if (!original) return;
          avisosPagos.push({ ...original, estado: "Pago", valor_pago: original.valor, id_movimento: idMovNovo });
        });
        const okAvisosFechados = await saveAvisosToSupabase(avisosPagos);
        if (!okAvisosFechados) {
          alert("❌ Não foi possível gravar a liquidação destes avisos na base de dados. O pagamento NÃO foi confirmado — tenta novamente antes de prosseguir, para não perderes a ligação entre este dinheiro e os meses que cobre.");
          return;
        }
        setAvisos(prev => prev.map(a => {
          const atualizado = avisosPagos.find(ap => ap.id_aviso === a.id_aviso);
          return atualizado || a;
        }));
      }

      // 2. Atualizar saldo da conta — síncrono via contasRef (ver nota em
      // lancarItemExtraido) para aprovações em lote acumularem certo.
      //
      // Exceção: pagamento SEM nenhum aviso correspondente (ex: adiantamento
      // de um mês cuja nota de cobrança ainda nem foi emitida — só sai no dia
      // 25 do mês anterior). Nesse caso /api/pagamento?acao=confirmar, mais
      // abaixo, já credita o saldo sozinho (ver "2.2" nesse ficheiro) — é o
      // mesmo fallback já construído para quando nenhum aviso pendente bate
      // certo. Creditar aqui também duplicava o valor no saldo.
      if (!semAvisoCorrespondente) {
        ajustarSaldoContaReal(contaAlvo.id_conta, item.valor).then(contaReal => {
          if (!contaReal) return;
          contasRef.current = contasRef.current.map(c => c.id_conta === contaReal.id_conta ? contaReal : c);
          if (setContas) setContas(prev => prev.map(c => c.id_conta === contaReal.id_conta ? contaReal : c));
        }).catch(console.error);
      }

      // 3. Lançar o movimento
      //
      // Bug crítico confirmado em produção: o "id" gerado aqui
      // ("pag-extrato-...") NUNCA foi um UUID válido, e a coluna
      // "pagamentos.id" é do tipo uuid — o INSERT falhava sempre, para
      // TODAS as frações, sem exceção. Como o código a seguir não verificava
      // "okPagamento" antes de mostrar o alerta final, a aprovação parecia
      // sempre ter tido sucesso ("Pagamento confirmado e recibo gerado")
      // quando na realidade nunca chegou a existir nenhum registo em
      // "pagamentos", nenhum recibo foi gerado e nenhum email foi sequer
      // tentado — daí "sem email enviado" aparecer em frações que têm mesmo
      // email registado (o motivo real nunca chegou a ser esse). Usa-se
      // agora crypto.randomUUID() (mesmo gerador já usado em
      // confirmarPagamentoEEnviarRecibo, linha ~363), gerado já aqui (antes
      // de construir o movimento) para poder marcar "[pagamento:<id>]" na
      // descrição do movimento — sem essa marca, nem o passo 2.2 do backend
      // (confirmar-pagamento.js, caso semAvisoCorrespondente) nem o desfazer
      // (desfazer-confirmacao-pagamento.js) conseguiam encontrar a conta
      // REAL deste pagamento, e caíam sempre na adivinhação por tipo — bug
      // real confirmado em produção: desfazer uma confirmação deste fluxo
      // debitava a conta errada, deixando a conta certa por reverter.
      // (idPagamento e id_mov já gerados no topo desta função, para o passo
      // 1 poder ligar os avisos fechados por inteiro a este mesmo movimento)
      const novoMov: Movimento = {
        id_mov: idMovNovo,
        id_predio: predio.id_predio,
        id_conta: contaExtratoId,
        id_fracao: item.fracaoSugeridaId,
        data: item.data,
        tipo: "Receita",
        valor: item.valor,
        descricao: `[Extraído por IA] ${item.descricao} [pagamento:${idPagamento}]`,
        categoria: "Quotas",
        estado: "Justificado",
        is_movimento_cego: false,
        metodo_pagamento: "Transferência Bancária"
      };
      setMovements(prev => [novoMov, ...prev]);
      saveMovimentoToSupabase(novoMov).catch(console.error);

      // 4. Pagamento real + recibo oficial (PDF, arquivo, email) — mesmo
      // pipeline usado em toda a app para confirmar pagamentos.
      const okPagamento = await dbInsert("pagamentos", {
        id: idPagamento,
        referencia: `EXTRATO-${novoMov.id_mov}`,
        id_proprietario: fracao?.proprietario?.id_proprietario || null,
        id_fracao: item.fracaoSugeridaId || null,
        valor: item.valor,
        descricao: `Extrato bancário: ${item.descricao}`,
        estado: "pendente",
        data_pagamento: item.data
      });

      let emailEnviado = false;
      let erroRecibo: string | null = null;
      if (okPagamento) {
        // Passa os avisos reais que este pagamento fecha (1 ou vários meses,
        // ver selecionarAvisosCobertosPeloValor) para o recibo sair com a
        // discriminação certa — 1 único recibo pelo TOTAL pago, com 1 linha
        // por mês/prestação incluída, em vez de assumir sempre "Quota
        // Ordinária + 10% Fundo de Reserva" mesmo quando é Quota
        // Extraordinária (pedido explícito: "não encher a caixa de correio
        // com 1 recibo por mês — 1 só, com o total pago").
        const resp = await fetch("/api/pagamento?acao=confirmar", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            id_pagamento: idPagamento,
            avisos_ids: item.avisosPendentesIds || [],
            // Diz ao backend que o saldo da conta já foi creditado aqui em
            // cima (passo 2, exceto quando semAvisoCorrespondente, caso em
            // que o próprio backend credita) — sem isto, o backend creditava
            // outra vez e duplicava o valor.
            saldo_ja_creditado: !semAvisoCorrespondente,
            ...(vencimentoAdiantamento ? { vencimento_alvo: vencimentoAdiantamento } : {})
          })
        });
        const resultado = await resp.json();
        if (resp.ok && resultado?.status === "ok") {
          emailEnviado = Boolean(resultado.email_enviado);
        } else {
          erroRecibo = resultado?.error || "erro desconhecido";
        }
      } else {
        erroRecibo = "não foi possível gravar o registo do pagamento";
      }

      registarLogAuditoria("Financeira", "Aprovou um pagamento de condómino reconhecido no extrato bancário", predio.id_predio, loggedUser, novoMov.descricao);
      setExtractedItems(prev => prev.filter((_, i) => i !== index));
      // Só mostra o alerta individual quando aprovado um pagamento de cada
      // vez — em lote (aprovarTodosPagamentosCondominos) fica só 1 resumo no
      // fim, em vez de 1 alerta bloqueante por cada pagamento aprovado.
      if (mostrarAlerta) {
        if (erroRecibo) {
          alert(`⚠️ O aviso foi marcado como pago e o movimento lançado, mas houve um erro ao emitir o recibo oficial: ${erroRecibo}. Verifica em Documentos/Recibos se é preciso reemitir manualmente.`);
        } else {
          const sufixoAdiantamento = semAvisoCorrespondente ? " Como ainda não havia nota de cobrança emitida para este mês, foi criada automaticamente já como paga." : "";
          alert(emailEnviado
            ? `✅ Pagamento de ${item.valor.toFixed(2)}€ confirmado (Fração ${item.fracaoSugeridaNome || fracao?.fracao_nome || "?"}) e recibo oficial enviado por email.${sufixoAdiantamento}`
            : `✅ Pagamento de ${item.valor.toFixed(2)}€ confirmado e recibo gerado. (Sem email enviado — condómino sem email registado ou associado.)${sufixoAdiantamento}`);
        }
      }
    } catch (err: any) {
      alert(`Erro ao aprovar este pagamento: ${err?.message || "erro desconhecido"}`);
    } finally {
      setAprovandoCondominoIndex(null);
    }
  };

  // Aceita um pagamento que cobre alguns meses completos + uma PARTE do mês
  // seguinte (ex: condómino paga 2 meses e vai completar o 3º mais tarde) —
  // pedido explícito do administrador para não obrigar o valor pago a bater
  // EXATAMENTE certo com uma combinação de meses inteiros. Divide o mês
  // parcialmente coberto em dois avisos reais (o valor realmente recebido,
  // já "Pago", e o saldo que continua em dívida nesse mês, "Pendente") —
  // mesma técnica já usada manualmente noutros pagamentos parciais deste
  // prédio — e depois reaproveita aprovarPagamentoCondomino sem alterações,
  // já com a lista de avisos a fechar a somar exatamente ao valor pago.
  const aprovarPagamentoCondominoParcial = async (item: any, index: number) => {
    if (!setAvisos) {
      alert("Sistema de avisos não disponível de momento.");
      return;
    }
    const avisosFracaoPendentes = avisos
      .filter(a => a.id_fracao === item.fracaoSugeridaId && a.estado === "Pendente" && avisoPertenceAContaExtrato(a))
      .sort((a, b) => (a.vencimento || a.data).localeCompare(b.vencimento || b.data));

    let restante = item.valor;
    const idsTotalmenteCobertos: string[] = [];
    let avisoAlvo: Aviso | null = null;
    for (const a of avisosFracaoPendentes) {
      if (restante <= 0.004) break;
      if (a.valor <= restante + 0.004) {
        idsTotalmenteCobertos.push(a.id_aviso);
        restante = Math.round((restante - a.valor) * 100) / 100;
      } else {
        avisoAlvo = a;
        break;
      }
    }

    if (!avisoAlvo || restante <= 0) {
      alert("Este valor não deixa nenhum mês parcialmente coberto depois dos meses completos — confirma se o valor está certo ou usa a seleção normal de meses acima.");
      return;
    }

    const valorParcial = restante;

    // Verificação de segurança: a soma dos meses inteiros + o parcial tem de
    // bater exatamente certo com o valor realmente recebido — antes não
    // havia nenhuma confirmação disto, e um dos dois lados podia ficar
    // silenciosamente mal gravado sem ninguém reparar (ver nota em
    // aprovarPagamentoCondomino sobre o caso real da Fração D onde 42,01€
    // de um pagamento de 59€ nunca ficaram ligados a nenhum mês em dívida).
    const somaTotalmenteCobertos = avisosFracaoPendentes
      .filter(a => idsTotalmenteCobertos.includes(a.id_aviso))
      .reduce((s, a) => s + a.valor, 0);
    const somaPlaneada = Math.round((somaTotalmenteCobertos + valorParcial) * 100) / 100;
    if (Math.abs(somaPlaneada - item.valor) > 0.02) {
      alert(`❌ A divisão calculada (${somaPlaneada.toFixed(2)}€) não bate certo com o valor realmente recebido (${item.valor.toFixed(2)}€) — por segurança este pagamento NÃO foi aplicado a nenhum mês. Recarrega a página e tenta novamente.`);
      return;
    }
    const proporcao = valorParcial / avisoAlvo.valor;
    const fcrParcial = avisoAlvo.valor_fundo_reserva ? Math.round(avisoAlvo.valor_fundo_reserva * proporcao * 100) / 100 : undefined;
    const idAvisoParcial = `aviso-parcial-${avisoAlvo.id_aviso}-${Date.now()}`;
    const avisoParcialPago: Aviso = {
      ...avisoAlvo,
      id_aviso: idAvisoParcial,
      valor: valorParcial,
      valor_fundo_reserva: fcrParcial,
      descricao: `${avisoAlvo.descricao} — pagamento parcial de ${valorParcial.toFixed(2)}€ (de ${avisoAlvo.valor.toFixed(2)}€), recebido em ${formatDatePT(item.data)}`,
      estado: "Pago",
      data: item.data
    };
    const valorRestanteAviso = Math.round((avisoAlvo.valor - valorParcial) * 100) / 100;
    const avisoAlvoAtualizado: Aviso = {
      ...avisoAlvo,
      valor: valorRestanteAviso,
      valor_fundo_reserva: avisoAlvo.valor_fundo_reserva ? Math.round((avisoAlvo.valor_fundo_reserva - (fcrParcial || 0)) * 100) / 100 : undefined,
      descricao: `${avisoAlvo.descricao} — saldo em dívida após pagamento parcial de ${valorParcial.toFixed(2)}€ em ${formatDatePT(item.data)}`
    };

    setAvisos(prev => [
      ...prev.map(a => a.id_aviso === avisoAlvo!.id_aviso ? avisoAlvoAtualizado : a),
      avisoParcialPago
    ]);
    const okAvisos = await saveAvisosToSupabase([avisoAlvoAtualizado, avisoParcialPago]);
    if (!okAvisos) {
      alert("❌ Não foi possível gravar a divisão deste mês em dívida. Tente novamente.");
      return;
    }

    await aprovarPagamentoCondomino({ ...item, avisosPendentesIds: [...idsTotalmenteCobertos, idAvisoParcial] }, index);
  };

  // Aprova em lote todos os pagamentos de condóminos detetados com boa
  // confiança — equivalente ao "Conciliar Todas as Quotas (1-Clique)" que
  // existia só no ecrã "Conciliação Bancária".
  const aprovarTodosPagamentosCondominos = async () => {
    // Só entram no "Aprovar Todos" os itens em que o cruzamento automático já
    // decidiu com segurança quais os meses cobertos (avisosPendentesIds
    // preenchido) — os casos ambíguos (confiança 80, valor não bate certo com
    // nenhuma combinação de meses) ficam de fora e têm de ser confirmados um a
    // um, para nunca se marcar um mês errado como pago em lote.
    const pendentes = extractedItems
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => item.ehPagamentoCondomino && !item.jaLancado && item.fracaoSugeridaId && (item.avisosPendentesIds || []).length > 0);
    if (pendentes.length === 0) {
      alert("Não há pagamentos de condóminos prontos a aprovar.");
      return;
    }
    setAprovandoTodosCondominos(true);
    // Do fim para o início, para os índices não desalinharem à medida que
    // cada aprovação remove o item de extractedItems.
    for (const { item, index } of [...pendentes].reverse()) {
      await aprovarPagamentoCondomino(item, index, false);
    }
    setAprovandoTodosCondominos(false);
    alert(`${pendentes.length} pagamento(s) de condómino aprovado(s) e recibo(s) emitido(s) com sucesso.`);
  };

  // Descartar a leitura inteira (limpa a pré-visualização, sem tocar em
  // nada já gravado — nada aqui chega à BD enquanto não for aprovado/
  // lançado) — útil para recomeçar um teste ou uma importação errada.
  const [aLancarTodosDespesas, setALancarTodosDespesas] = useState(false);
  const descartarLeituraExtrato = () => {
    setExtractedItems([]);
    setExtratoFicheiros([]);
    setErroExtrato(null);
  };

  // Remove uma única linha da pré-visualização, sem a lançar.
  const descartarItemExtraido = (index: number) => {
    setExtractedItems(prev => prev.filter((_, i) => i !== index));
  };

  // Distinto de "Remover da lista" — este mantém o item visível (com o
  // mesmo estilo cinzento de "Já Lançado" automático), em vez de o fazer
  // desaparecer sem explicação. Para quando a deteção automática de
  // duplicados (jaLancadoAntes) não reconheceu um movimento que o
  // administrador já lançou manualmente por outra via (ex: confirmado
  // através de Fornecedores ou de uma Nota de Cobrança, com descrição
  // demasiado diferente para o cruzamento automático apanhar).
  const marcarItemComoJaLancado = (index: number) => {
    setExtractedItems(prev => prev.map((x, i) => i === index ? { ...x, jaLancado: true } : x));
  };

  // Lança em lote todos os movimentos que não são pagamentos de condómino
  // (despesas de fornecedor e receitas sem fração reconhecida) — antes só
  // era possível lançar um de cada vez, obrigando a repetir a ação linha a
  // linha para um extrato inteiro.
  const lancarTodosOsMovimentos = async () => {
    const alvos = extractedItems
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !item.jaLancado && !item.ehPagamentoCondomino);
    if (alvos.length === 0) {
      alert("Não há movimentos por lançar (só faltam pagamentos de condóminos ou itens já lançados).");
      return;
    }
    if (!contaExtratoId) {
      alert("Escolha a conta bancária do extrato antes de lançar todos os movimentos.");
      return;
    }
    setALancarTodosDespesas(true);
    // Usa sempre a correspondência automática de fornecedor já feita (se
    // houver) — a associação manual por linha continua disponível para
    // corrigir um item antes de usar este botão de lote.
    for (const { item } of [...alvos].reverse()) {
      await lancarItemExtraido(item, contaExtratoId, undefined, false);
    }
    setALancarTodosDespesas(false);
    alert(`${alvos.length} movimento(s) lançado(s) com sucesso.`);
  };

  // Contabilizar movimentos cegos não justificados
  const todosCegosPendentes = predioMovements.filter(m => m.is_movimento_cego && m.estado === "Movimento Cego / Por Justificar");
  // Antes, esta separação dependia só da marca "[pagamento:<id>]" na
  // descrição (gravada por server/lib/inboundProcessor.js quando o
  // registo em "pagamentos" tinha sucesso) — se esse registo falhasse por
  // qualquer motivo pontual, o movimento ficava sem a marca e caía na
  // secção errada, mostrado como se fosse uma despesa cega genuína (sinal
  // errado incluído). Usa-se agora sempre o tipo real do movimento:
  // Receita = comprovativo de condómino a confirmar, Despesa = precisa
  // mesmo de fatura anexada. A marca continua a ser usada, quando existe,
  // para ligar ao pagamento certo ao confirmar (ver confirmarPagamentoEEnviarRecibo).
  const cegosPendentesPagamento = todosCegosPendentes.filter(m => m.tipo === "Receita");
  // Uma fatura já reconhecida e anexada automaticamente por email
  // (comprovativo_url preenchido) não está "sem fatura justificativa" —
  // já tem a fatura, só falta é o pagamento real acontecer (fica como
  // Dívida Pendente em Fornecedores). Mostrá-la aqui, com o botão
  // "Regularizar" a oferecer anexar OUTRO documento e a marcar logo como
  // paga, levava a confirmar como pago algo que ainda não foi — foi
  // exatamente isto que aconteceu com a fatura da TK Elevadores.
  const cegosPendentes = todosCegosPendentes.filter(m => m.tipo !== "Receita" && !m.comprovativo_url);

  // Ver detalhe / corrigir valor / eliminar um movimento cego reconhecido
  // automaticamente por email — antes só era possível anexar um comprovativo
  // ("Regularizar"), sem forma de ver o que a IA reconheceu, corrigir um
  // valor errado (ex: extração falhada, veio a 0€) ou eliminar duplicados.
  const [detalheMovId, setDetalheMovId] = useState<string | null>(null);
  const [editValorMov, setEditValorMov] = useState<number>(0);
  const [editDescricaoMov, setEditDescricaoMov] = useState("");
  // Fração e data de referência do pagamento — antes só se conseguia
  // corrigir descrição/valor; quando a IA não reconhecia a fração (ou
  // reconhecia mal, ex: cruzou pelo IBAN errado) não havia forma nenhuma na
  // interface de a corrigir, só apagando e lançando tudo manualmente.
  const [editFracaoIdMov, setEditFracaoIdMov] = useState<string>("");
  const [editDataMov, setEditDataMov] = useState<string>("");
  const [aGuardarDetalheMov, setAGuardarDetalheMov] = useState(false);
  // Mês a que um adiantamento se refere quando a fração não tem nenhum
  // aviso Pendente para cruzar automaticamente (ex: fração já paga meses à
  // frente) — sem isto, confirmar este pagamento criava sempre um aviso
  // novo na data real da transferência bancária, nunca no mês real do
  // adiantamento (pedido explícito do administrador: mostrar E deixar
  // corrigir o mês antes de confirmar, não só informar).
  const [vencimentoAlvoDetalheMov, setVencimentoAlvoDetalheMov] = useState<string>("");

  // Anexar fatura/comprovativo a uma Despesa para a justificar — facultativo,
  // não mexe no saldo (ao contrário do Movimento Cego, esta despesa já está
  // confirmada); serve só para arquivar prova documental organizada por
  // fornecedor e ano em Arquivo → Fornecedores.
  const [faturaDespesaFile, setFaturaDespesaFile] = useState<File | null>(null);
  const [faturaDespesaFornecedor, setFaturaDespesaFornecedor] = useState("");
  const [aAnexarFaturaDespesa, setAAnexarFaturaDespesa] = useState(false);

  const abrirDetalheMov = (m: Movimento) => {
    setDetalheMovId(m.id_mov);
    setEditValorMov(Math.abs(m.valor));
    setEditDescricaoMov(m.descricao);
    setEditFracaoIdMov(m.id_fracao || "");
    setEditDataMov(m.data || "");
    setVencimentoAlvoDetalheMov("");
    setFaturaDespesaFile(null);
    // A descrição real de um débito direto reconhecido por IA/extrato vem
    // sempre no formato "DÉBITO DIRETO-<entidade real>-<referência>" (ex:
    // "DÉBITO DIRETO-IBERDROLA CLIENT-219702983000") — "DÉBITO DIRETO" é
    // só o método de pagamento, nunca o fornecedor. Cortar no primeiro
    // travessão dava sempre "Débito Direto" como nome do fornecedor, e foi
    // assim que 10 faturas da Iberdrola ficaram arquivadas numa pasta
    // "DÉBITO DIRETO" sem sentido nenhum em vez de na pasta da própria
    // Iberdrola. Ignora esse prefixo (e variantes "MB WAY-"/
    // "TRANSFERÊNCIA-"/"MULTIBANCO-", mesmo problema) e usa o segmento
    // seguinte, o que sobra depois de o retirar.
    const semPrefixoIA = (m.descricao || "").replace(/^\[Extraído por IA\]\s*/i, "");
    const semMetodoPagamento = semPrefixoIA.replace(/^(DÉBITO DIRETO|MB WAY|MULTIBANCO|TRANSFERÊNCIA)[-–]\s*/i, "");
    setFaturaDespesaFornecedor(semMetodoPagamento.split(/[-–]/)[0]?.trim() || "");
  };

  const handleAnexarFaturaDespesa = async () => {
    const mov = predioMovements.find(m => m.id_mov === detalheMovId);
    if (!mov || !faturaDespesaFile) return;
    const fornecedorNome = faturaDespesaFornecedor.trim() || "Fornecedor Não Identificado";
    setAAnexarFaturaDespesa(true);
    try {
      const ano = (mov.data || new Date().toISOString()).slice(0, 4);
      const caminhoStorage = `${ano}/Fornecedores/${predio.id_predio}/${Date.now()}-${faturaDespesaFile.name}`;
      const urlReal = await uploadDocumentoToStorage(faturaDespesaFile, caminhoStorage);
      if (!urlReal) {
        alert("❌ Não foi possível carregar o ficheiro para o Storage. Tente novamente.");
        return;
      }
      const novoDoc: Documento = {
        id_doc: "doc-fatura-mov-" + Date.now(),
        id_predio: predio.id_predio,
        nome: `Fatura - ${fornecedorNome} (${formatDatePT(mov.data)})`,
        tipo: faturaDespesaFile.type.includes("pdf") ? "PDF" : "Imagem",
        data_upload: new Date().toISOString().split("T")[0],
        tamanho: `${(faturaDespesaFile.size / 1024).toFixed(0)} KB`,
        categoria: "Fornecedores",
        descricao: `Fatura/comprovativo da despesa: ${mov.descricao}`,
        visibilidade: "Administração",
        autor: loggedUser.nome,
        tema: "Faturas de Fornecedores",
        ano,
        sub_pasta: fornecedorNome,
        fornecedor: fornecedorNome,
        caminho: urlReal,
        arquivado: true,
        data_arquivamento: new Date().toISOString().split("T")[0],
        tipo_arquivo: "documento",
        relevancia_perfis: ["ADMIN", "EMPRESA_GESTORA", "CONTABILISTA"]
      };
      const guardado = await saveDocumentoToSupabase(novoDoc);
      if (!guardado) {
        alert("❌ Não foi possível arquivar a fatura no Supabase. Tente novamente.");
        return;
      }
      onAddDocumento?.(novoDoc);
      const movimentoAtualizado: Movimento = { ...mov, fotos: [...(mov.fotos || []), urlReal] };
      await saveMovimentoToSupabase(movimentoAtualizado);
      setMovements(prev => prev.map(m => m.id_mov === mov.id_mov ? movimentoAtualizado : m));
      registarLogAuditoria("Financeira", "Anexou fatura/comprovativo a uma despesa", predio.id_predio, loggedUser, mov.descricao);
      setFaturaDespesaFile(null);
      alert(`✅ Fatura anexada e arquivada em Arquivo → Fornecedores → ${fornecedorNome} → ${ano}.`);
    } catch (err) {
      console.error("[GestaoMovimentos] Erro ao anexar fatura da despesa:", err);
      alert("❌ Ocorreu um erro ao anexar a fatura. Tente novamente.");
    } finally {
      setAAnexarFaturaDespesa(false);
    }
  };

  const handleGuardarDetalheMov = async () => {
    const mov = predioMovements.find(m => m.id_mov === detalheMovId);
    if (!mov) return;
    setAGuardarDetalheMov(true);
    const sinal = mov.valor < 0 ? -1 : 1;
    const fracaoMudou = (mov.id_fracao || "") !== editFracaoIdMov;
    // Se a fração for corrigida, atualiza também a letra mostrada na
    // descrição (ex: "(K - email)" -> "(E - email)"), para não ficar a
    // mostrar a fração errada mesmo depois de corrigida por trás.
    let descricaoFinal = editDescricaoMov;
    if (fracaoMudou) {
      const novaFracaoNome = editFracaoIdMov ? (fracoes.find(f => f.id_fracao === editFracaoIdMov)?.fracao_nome || "?") : "Fração Não Identificada";
      descricaoFinal = descricaoFinal.replace(/\(([^-]+) -/, `(${novaFracaoNome} -`);
    }
    const atualizado: Movimento = {
      ...mov,
      valor: sinal * Math.abs(editValorMov),
      descricao: descricaoFinal,
      id_fracao: editFracaoIdMov || undefined,
      data: editDataMov || mov.data
    };
    const ok = await saveMovimentoToSupabase(atualizado);
    if (!ok) {
      setAGuardarDetalheMov(false);
      return alert("❌ Não foi possível gravar a correção no Supabase.");
    }
    // "contas.saldo" não é recalculado a partir dos movimentos — é um valor
    // à parte, só ajustado nos momentos certos (ver ajustarSaldoConta no
    // backend e os pontos equivalentes aqui no frontend). Um movimento
    // ainda "Por Justificar" nunca chegou a entrar no saldo, por isso
    // corrigir o seu valor aqui não lhe toca. Mas um movimento já real
    // (confirmado/justificado/extrato) já está refletido no saldo — se o
    // valor for corrigido sem ajustar o saldo na mesma proporção, o saldo
    // da conta fica errado outra vez, tal como aconteceu nas reconciliações
    // manuais desta sessão.
    const aindaNaoContavaParaSaldo = mov.is_movimento_cego && mov.estado === "Movimento Cego / Por Justificar";
    if (!aindaNaoContavaParaSaldo) {
      const deltaValor = (Math.abs(atualizado.valor) - Math.abs(mov.valor)) * (mov.tipo === "Receita" ? 1 : -1);
      if (deltaValor !== 0) {
        const contaAlvo = contasRef.current.find(c => c.id_conta === mov.id_conta);
        if (contaAlvo) {
          ajustarSaldoContaReal(contaAlvo.id_conta, deltaValor).then(contaReal => {
            if (!contaReal) return;
            contasRef.current = contasRef.current.map(c => c.id_conta === contaReal.id_conta ? contaReal : c);
            if (setContas) setContas(prev => prev.map(c => c.id_conta === contaReal.id_conta ? contaReal : c));
          }).catch(console.error);
        }
      }
    }
    // O pagamento ligado (se existir) tem de acompanhar a correção de
    // fração — é ele que decide para quem sai o recibo ao confirmar.
    const idPagamentoLigado = mov.descricao?.match(/\[pagamento:([^\]]+)\]/)?.[1];
    if (fracaoMudou && idPagamentoLigado) {
      await dbUpdate("pagamentos", { id_fracao: editFracaoIdMov || null }, [["id", "eq", idPagamentoLigado]]);
      // A deteção de "vários meses" só corre quando o email chega (precisa
      // da fração já identificada para saber a quota) — corrigir a fração
      // agora não recalculava nada, por isso um pagamento de vários meses
      // nunca ganhava a opção de dividir depois de corrigido. Recalcula-se
      // aqui, já com a fração certa (só se de facto houver fração agora).
      if (editFracaoIdMov) {
        try {
          await fetch("/api/pagamento?acao=recalcular-meses", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id_pagamento: idPagamentoLigado })
          });
        } catch (err) {
          console.warn("[GestaoMovimentos] Aviso ao recalcular meses do pagamento:", err);
        }
      }
    }
    setAGuardarDetalheMov(false);
    setMovements(prev => prev.map(m => m.id_mov === atualizado.id_mov ? atualizado : m));
    setDetalheMovId(null);
  };

  const handleEliminarMov = async (idMov: string) => {
    const mov = predioMovements.find(m => m.id_mov === idMov);
    if (!window.confirm("Eliminar este movimento? Esta ação não pode ser desfeita.")) return;
    const ok = await deleteMovimentoFromSupabase(idMov);
    if (!ok) return alert("❌ Não foi possível eliminar o movimento no Supabase.");
    // Tal como na correção de valor acima: um movimento já real (não um
    // "Por Justificar" ainda pendente) já está refletido no saldo da conta
    // — eliminá-lo sem reverter essa entrada/saída deixava o saldo
    // desactualizado (dinheiro "fantasma" a mais ou a menos).
    if (mov) {
      const aindaNaoContavaParaSaldo = mov.is_movimento_cego && mov.estado === "Movimento Cego / Por Justificar";
      if (!aindaNaoContavaParaSaldo) {
        const reversao = Math.abs(mov.valor) * (mov.tipo === "Receita" ? -1 : 1);
        const contaAlvo = contasRef.current.find(c => c.id_conta === mov.id_conta);
        if (contaAlvo) {
          ajustarSaldoContaReal(contaAlvo.id_conta, reversao).then(contaReal => {
            if (!contaReal) return;
            contasRef.current = contasRef.current.map(c => c.id_conta === contaReal.id_conta ? contaReal : c);
            if (setContas) setContas(prev => prev.map(c => c.id_conta === contaReal.id_conta ? contaReal : c));
          }).catch(console.error);
        }
      }
    }
    setMovements(prev => prev.filter(m => m.id_mov !== idMov));
    setDetalheMovId(null);
  };

  // Dívida real por fração: soma dos avisos de "Quota Ordinária" vencidos e
  // por pagar (o campo divida_total da fração nunca chegou a ser lido/
  // escrito do Supabase, ficando sempre vazio).
  const hojeISO = new Date().toISOString().split("T")[0];
  const calcularDividaFracao = (idFracao: string): number =>
    avisos
      .filter(a => a.id_fracao === idFracao && a.tipo === "Quota Ordinária" && (a.estado === "Pendente" || a.estado === "Paga Parcialmente") && a.vencimento && a.vencimento < hojeISO)
      .reduce((soma, a) => soma + ((Number(a.valor) || 0) - (Number(a.valor_pago) || 0)), 0);

  // Frações com dívidas para seleção rápida
  const fracoesComDivida = fracoes.filter(f => f.id_predio === predio.id_predio);

  return (
    <div className="space-y-6">

      {/* Condomanager Top Action Bar */}
      <div className="bg-slate-900 text-white p-5 rounded-2xl border border-slate-800 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
            <i className="fa-solid fa-money-bill-transfer text-lg"></i>
          </div>
          <div>
            <h2 className="text-base font-bold text-white flex items-center gap-2">
              <span>Gestão de Movimentos & Tesouraria</span>
              <span className="text-[10px] bg-emerald-500/20 text-emerald-300 px-2 py-0.5 rounded-full border border-emerald-500/30 font-mono">
                {predio.nome}
              </span>
            </h2>
            <p className="text-xs text-slate-600">
              Registo de fluxos de caixa, conciliação bancária, despesas e regularização de exercícios anteriores.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setModalDividaAnteriorOpen(true)}
            className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs px-3.5 py-2 rounded-xl shadow-xs transition-all flex items-center gap-2 cursor-pointer border border-emerald-400/30"
          >
            <i className="fa-solid fa-receipt"></i>
            <span>Receber Quotas de Exercícios Anteriores</span>
          </button>
        </div>
      </div>
      
      {/* Alertas de Movimento Cego Pendente de Justificação */}
      {cegosPendentes.length > 0 && (
        <div className="bg-amber-50 border-l-4 border-amber-500 p-4 rounded-xl shadow-sm space-y-2">
          <div className="flex items-center space-x-3 text-amber-800">
            <i className="fa-solid fa-triangle-exclamation text-xl animate-bounce"></i>
            <div>
              <h4 className="font-bold text-sm">Atenção: Existem Movimentos Cegos sem Fatura Justificativa!</h4>
              <p className="text-xs">Foi detetada saída ou débito na conta bancária sem o comprovativo/fatura correspondente anexado. Anexe a fatura (imagem ou PDF) para regularizar o saldo.</p>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mt-2 pt-2 border-t border-amber-200">
            {cegosPendentes.map(m => {
              const cta = contas.find(c => c.id_conta === m.id_conta);
              return (
                <div key={m.id_mov} className="flex justify-between items-center text-xs bg-white p-2.5 rounded-lg border border-amber-300">
                  <div className="space-y-0.5">
                    <p className="font-semibold text-slate-800 line-clamp-1">{m.descricao}</p>
                    <p className="text-[10px] text-slate-600 font-mono-custom">Banco: {cta?.banco} | Valor: <span className="font-bold text-red-600">{m.tipo === "Receita" ? "+" : "-"}{m.valor.toFixed(2)}€</span></p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {justifyingMovId === m.id_mov ? (
                      <div className="flex items-center space-x-1.5">
                        <input
                          type="file"
                          accept="image/*,.pdf,application/pdf"
                          onChange={(e) => handleJustificationFileChange(e, m.id_mov)}
                          className="hidden"
                          id={`input-justificar-${m.id_mov}`}
                        />
                        <label
                          htmlFor={`input-justificar-${m.id_mov}`}
                          className="bg-emerald-600 hover:bg-emerald-700 text-white px-2 py-1 rounded text-[10px] font-bold cursor-pointer transition-colors"
                          title="Confirma que o dinheiro já saiu de facto da conta — ajusta o saldo real"
                        >
                          <i className="fa-solid fa-cloud-arrow-up mr-1"></i> Já Foi Pago — Carregar
                        </label>
                        <input
                          type="file"
                          accept="image/*,.pdf,application/pdf"
                          onChange={(e) => handleAnexarApenasComprovativo(e, m.id_mov)}
                          className="hidden"
                          id={`input-anexar-apenas-${m.id_mov}`}
                          disabled={aAnexarApenasId === m.id_mov}
                        />
                        <label
                          htmlFor={`input-anexar-apenas-${m.id_mov}`}
                          className="bg-indigo-600 hover:bg-indigo-700 text-white px-2 py-1 rounded text-[10px] font-bold cursor-pointer transition-colors"
                          title="Anexa só o documento (fatura/contrato) — mantém-se 'Aguarda Pagamento', como a NOWO/Iberdrola, até o pagamento real acontecer"
                        >
                          {aAnexarApenasId === m.id_mov ? <i className="fa-solid fa-spinner animate-spin mr-1"></i> : <i className="fa-solid fa-paperclip mr-1"></i>}
                          Só Anexar (Aguarda Pagamento)
                        </label>
                        <button
                          onClick={() => setJustifyingMovId(null)}
                          className="text-slate-600 hover:text-slate-600 text-[10px] underline"
                        >
                          Cancelar
                        </button>
                      </div>
                    ) : (
                      <>
                        <button
                          onClick={() => abrirDetalheMov(m)}
                          title="Ver detalhe / Corrigir valor"
                          aria-label="Ver detalhe / Corrigir valor"
                          className="bg-slate-100 hover:bg-slate-200 text-slate-600 p-1.5 rounded text-[10px] font-bold transition-colors cursor-pointer"
                        >
                          <i className="fa-solid fa-eye"></i>
                        </button>
                        <button
                          onClick={() => handleEliminarMov(m.id_mov)}
                          title="Eliminar"
                          aria-label="Eliminar"
                          className="bg-red-50 hover:bg-red-100 text-red-600 p-1.5 rounded text-[10px] font-bold transition-colors cursor-pointer"
                        >
                          <i className="fa-solid fa-trash-can"></i>
                        </button>
                        <button
                          onClick={() => setJustifyingMovId(m.id_mov)}
                          className="bg-amber-600 hover:bg-amber-700 text-white px-2.5 py-1 rounded text-[10px] font-bold flex items-center space-x-1 transition-colors cursor-pointer"
                        >
                          <i className="fa-solid fa-file-invoice mr-1"></i>
                          <span>Regularizar</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* MODAL: Ver detalhe / corrigir valor / eliminar um movimento cego */}
      {detalheMovId && (() => {
        const mov = predioMovements.find(m => m.id_mov === detalheMovId);
        if (!mov) return null;
        const idPagamentoDetalhe = mov.descricao?.match(/\[pagamento:([^\]]+)\]/)?.[1];
        const infoMesesDetalhe = idPagamentoDetalhe ? pagamentosInfo[idPagamentoDetalhe] : undefined;
        return (
          <div
            onClick={(e) => { if (e.target === e.currentTarget) setDetalheMovId(null); }}
            className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4"
          >
            <div className="bg-white rounded-2xl shadow-2xl w-full max-w-md max-h-[90vh] flex flex-col overflow-hidden">
              <div className="bg-slate-900 text-white px-4 py-3 flex items-center justify-between shrink-0">
                <h3 className="text-sm font-bold flex items-center gap-2">
                  <i className="fa-solid fa-magnifying-glass-dollar text-amber-400"></i>
                  Detalhe do Movimento Reconhecido
                </h3>
                <button onClick={() => setDetalheMovId(null)} className="text-slate-600 hover:text-white cursor-pointer">
                  <i className="fa-solid fa-xmark"></i>
                </button>
              </div>
              <div className="p-4 space-y-3 text-xs overflow-y-auto">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5 space-y-1">
                  <p><strong className="text-slate-600">Data:</strong> {formatDatePT(mov.data)}</p>
                  <p><strong className="text-slate-600">Tipo:</strong> {mov.tipo}</p>
                  <p><strong className="text-slate-600">Categoria:</strong> {mov.categoria}</p>
                  <p><strong className="text-slate-600">Estado:</strong> {mov.estado}</p>
                  {mov.id_fracao && <p><strong className="text-slate-600">Fração:</strong> {fracoes.find(f => f.id_fracao === mov.id_fracao)?.fracao_nome || mov.id_fracao}</p>}
                </div>

                {idPagamentoDetalhe && (
                  <div className="bg-amber-50 border border-amber-200 rounded-lg p-2.5 space-y-2">
                    {infoMesesDetalhe ? (
                      <p className="text-[11px] text-amber-800">
                        💡 Este valor equivale a <strong>{infoMesesDetalhe.mesesDetectados} meses</strong> da quota desta fração ({infoMesesDetalhe.quotaMensal.toFixed(2)}€/mês) — provavelmente: <strong>{nomesDosMesesCobertos(infoMesesDetalhe.mesInicioSugerido, infoMesesDetalhe.mesesDetectados)}</strong>.
                      </p>
                    ) : (
                      <p className="text-[11px] text-amber-800">
                        Este pagamento não foi detetado automaticamente como vários meses (ex: cobre meses com uma tarifa antiga, diferente da quota atual) — podes dividir manualmente abaixo.
                      </p>
                    )}
                    {dividindoMesesMovId === mov.id_mov ? (
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <label className="text-[10px] text-amber-700 font-semibold">Nº de meses:</label>
                          <input
                            type="number"
                            min={2}
                            value={numMesesManual}
                            onChange={(e) => setNumMesesManual(e.target.value)}
                            className="w-14 border border-amber-300 rounded px-1.5 py-0.5 text-[10px]"
                          />
                          <label className="text-[10px] text-amber-700 font-semibold">A partir de:</label>
                          <input
                            type="month"
                            value={mesInicioDivisao}
                            onChange={(e) => setMesInicioDivisao(e.target.value)}
                            className="border border-amber-300 rounded px-1.5 py-0.5 text-[10px]"
                          />
                        </div>
                        {Number(numMesesManual) >= 2 && (
                          <p className="text-[10px] text-amber-700">
                            Vai cobrir: <strong>{nomesDosMesesCobertos(mesInicioDivisao, Number(numMesesManual))}</strong>
                          </p>
                        )}
                        <label className="flex items-center gap-1.5 text-[10px] text-amber-800 font-semibold cursor-pointer">
                          <input type="checkbox" checked={jaReconciliadoDivisao} onChange={(e) => setJaReconciliadoDivisao(e.target.checked)} />
                          Este valor já está refletido no saldo bancário (não creditar de novo)
                        </label>
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => confirmarDivisaoEmMeses(idPagamentoDetalhe, Number(numMesesManual), jaReconciliadoDivisao)}
                            disabled={aDividirMeses || Number(numMesesManual) < 2}
                            className="bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white px-2 py-1 rounded text-[10px] font-bold cursor-pointer"
                          >
                            {aDividirMeses ? "A dividir…" : `Dividir e Emitir Recibo Corrigido`}
                          </button>
                          <button
                            onClick={() => setDividindoMesesMovId(null)}
                            className="text-amber-600 hover:text-amber-800 text-[10px] underline cursor-pointer"
                          >
                            Cancelar
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        onClick={() => {
                          setNumMesesManual(String(infoMesesDetalhe?.mesesDetectados || 2));
                          setMesInicioDivisao(infoMesesDetalhe?.mesInicioSugerido || new Date().toISOString().slice(0, 7));
                          setJaReconciliadoDivisao(false);
                          setDividindoMesesMovId(mov.id_mov);
                        }}
                        className="bg-amber-100 hover:bg-amber-200 text-amber-800 px-2 py-1 rounded text-[10px] font-bold cursor-pointer"
                      >
                        Dividir em vários meses & Emitir Recibo Corrigido
                      </button>
                    )}
                  </div>
                )}

                {idPagamentoDetalhe && mov.id_fracao && (() => {
                  const avisosFracaoDetalhe = (avisos || [])
                    .filter(a => a.id_fracao === mov.id_fracao)
                    .sort((a, b) => new Date(b.vencimento).getTime() - new Date(a.vencimento).getTime());
                  if (avisosFracaoDetalhe.length === 0) return null;
                  const somaSelecionada = avisosFracaoDetalhe
                    .filter(a => avisosSelecionadosParaLigar.includes(a.id_aviso))
                    .reduce((s, a) => s + a.valor, 0);
                  const somaBate = Math.abs(somaSelecionada - mov.valor) < 0.05;
                  return (
                    <div className="bg-sky-50 border border-sky-200 rounded-lg p-2.5 space-y-2">
                      {ligandoAvisosMovId === mov.id_mov ? (
                        <div className="space-y-1.5">
                          <p className="text-[10px] text-sky-800 font-semibold">
                            Escolha as notas de cobrança que este pagamento salda (ex: correções de "Diferença de Quota" dispersas, não meses seguidos):
                          </p>
                          <div className="max-h-40 overflow-y-auto space-y-1 bg-white rounded border border-sky-200 p-1.5">
                            {avisosFracaoDetalhe.map(a => (
                              <label key={a.id_aviso} className="flex items-start gap-1.5 text-[10px] text-slate-700 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={avisosSelecionadosParaLigar.includes(a.id_aviso)}
                                  onChange={(e) => setAvisosSelecionadosParaLigar(prev =>
                                    e.target.checked ? [...prev, a.id_aviso] : prev.filter(id => id !== a.id_aviso)
                                  )}
                                  className="mt-0.5"
                                />
                                <span>
                                  <strong>{a.valor.toFixed(2)}€</strong> — {a.descricao} ({formatDatePT(a.vencimento)}, {a.estado})
                                </span>
                              </label>
                            ))}
                          </div>
                          <p className={`text-[10px] font-bold ${somaBate ? "text-emerald-700" : "text-red-600"}`}>
                            Selecionado: {somaSelecionada.toFixed(2)}€ / Valor do movimento: {mov.valor.toFixed(2)}€ {somaBate ? "✓ bate certo" : "— ainda não bate certo"}
                          </p>
                          <div className="flex items-center gap-1.5">
                            <button
                              onClick={() => confirmarPagamentoComAvisos(idPagamentoDetalhe, avisosSelecionadosParaLigar)}
                              disabled={aLigarAvisos || avisosSelecionadosParaLigar.length === 0}
                              className="bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white px-2 py-1 rounded text-[10px] font-bold cursor-pointer"
                            >
                              {aLigarAvisos ? "A confirmar…" : "Confirmar e Emitir Recibo destas Notas"}
                            </button>
                            <button
                              onClick={() => { setLigandoAvisosMovId(null); setAvisosSelecionadosParaLigar([]); }}
                              className="text-sky-600 hover:text-sky-800 text-[10px] underline cursor-pointer"
                            >
                              Cancelar
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          onClick={() => {
                            const sugestao = selecionarAvisosCobertosPeloValor(
                              [...avisosFracaoDetalhe].sort((a, b) => new Date(a.vencimento).getTime() - new Date(b.vencimento).getTime()),
                              mov.valor
                            );
                            setAvisosSelecionadosParaLigar(sugestao.map(a => a.id_aviso));
                            setLigandoAvisosMovId(mov.id_mov);
                          }}
                          className="bg-sky-100 hover:bg-sky-200 text-sky-800 px-2 py-1 rounded text-[10px] font-bold cursor-pointer"
                        >
                          Ligar a Notas de Cobrança Específicas
                        </button>
                      )}
                    </div>
                  );
                })()}

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-700 block">Descrição</label>
                  <input
                    type="text"
                    value={editDescricaoMov}
                    onChange={e => setEditDescricaoMov(e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-700 block">
                    Valor (€) {editValorMov === 0 && <span className="text-amber-600 font-normal">— reconhecimento automático veio a 0€, corrija manualmente</span>}
                  </label>
                  <MoneyInput
                    value={editValorMov}
                    onChange={setEditValorMov}
                    className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-700 block">
                    Fração {!editFracaoIdMov && <span className="text-amber-600 font-normal">— a IA não conseguiu identificar, escolha manualmente</span>}
                  </label>
                  <select
                    value={editFracaoIdMov}
                    onChange={e => setEditFracaoIdMov(e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs bg-white"
                  >
                    <option value="">— Fração Não Identificada —</option>
                    {fracoesComDivida.map(f => (
                      <option key={f.id_fracao} value={f.id_fracao}>
                        Fração {f.fracao_nome} ({f.piso}) — {f.proprietario?.nome || "sem proprietário"}
                      </option>
                    ))}
                  </select>
                  {/* Indicação automática de a que mês(es) de quota pendente
                      este valor corresponde — já existia antes, pedido
                      explícito do administrador para voltar a tê-la, para
                      confirmar mais facilmente sem ter de clicar em "Ligar a
                      Notas de Cobrança Específicas" só para ver. */}
                  {editFracaoIdMov && editValorMov > 0 && (() => {
                    const pendentesFracao = (avisos || [])
                      .filter(a => a.id_fracao === editFracaoIdMov && a.estado === "Pendente")
                      .sort((a, b) => new Date(a.vencimento || a.data).getTime() - new Date(b.vencimento || b.data).getTime());
                    const unico = pendentesFracao.find(a => Math.abs(a.valor - editValorMov) < 0.05);
                    const combinacao = !unico ? selecionarAvisosCobertosPeloValor(pendentesFracao, editValorMov) : [];
                    const combinacaoBate = combinacao.length >= 1 && Math.abs(combinacao.reduce((s, a) => s + a.valor, 0) - editValorMov) < 0.05;
                    if (unico) {
                      return (
                        <p className="text-[10px] text-emerald-700 font-semibold bg-emerald-50 border border-emerald-200 rounded px-2 py-1">
                          ✓ Corresponde à quota de {formatDatePT(unico.vencimento || unico.data)} — {unico.descricao}
                        </p>
                      );
                    }
                    if (combinacaoBate) {
                      return (
                        <p className="text-[10px] text-emerald-700 font-semibold bg-emerald-50 border border-emerald-200 rounded px-2 py-1">
                          ✓ Corresponde a {combinacao.length} meses: {combinacao.map(a => formatDatePT(a.vencimento || a.data)).join(", ")}
                        </p>
                      );
                    }
                    if (pendentesFracao.length > 0) {
                      return (
                        <p className="text-[10px] text-amber-700 font-semibold bg-amber-50 border border-amber-200 rounded px-2 py-1 flex items-center justify-between gap-2">
                          <span>⚠ Não bate certo com nenhuma quota pendente desta fração (mais próxima: {pendentesFracao[0].valor.toFixed(2)}€ — {formatDatePT(pendentesFracao[0].vencimento || pendentesFracao[0].data)})</span>
                          {/* Só liga a "Ligar a Notas de Cobrança Específicas"
                              quando esse painel existe mesmo (precisa de um
                              pagamento ligado — mesma condição da linha 2026),
                              senão o clique não tinha nenhum efeito visível. */}
                          {idPagamentoDetalhe && (
                            <button
                              type="button"
                              onClick={() => {
                                setAvisosSelecionadosParaLigar([]);
                                setLigandoAvisosMovId(mov.id_mov);
                              }}
                              className="underline hover:text-amber-900 shrink-0 cursor-pointer"
                            >
                              Ajustar manualmente
                            </button>
                          )}
                        </p>
                      );
                    }
                    // Sem NENHUM aviso Pendente — pode ser uma fração que paga
                    // sempre adiantado (sem nunca ficar "em dívida"), como a
                    // Fração F: já paga até fevereiro de 2027. Sem nenhum
                    // aviso para cruzar automaticamente, confirmar este
                    // pagamento sem mais nada criava sempre um aviso novo na
                    // data real da transferência bancária, nunca no mês real
                    // do adiantamento — por isso, em vez de só informar,
                    // mostra o seletor de mês (mesmo padrão já usado no
                    // Assistente de Extração de Extratos) para escolher e
                    // confirmar já com o mês certo.
                    const ultimoAvisoFracao = (avisos || [])
                      .filter(a => a.id_fracao === editFracaoIdMov)
                      .sort((a, b) => new Date(b.vencimento || b.data).getTime() - new Date(a.vencimento || a.data).getTime())[0];
                    const sugestaoValorBate = ultimoAvisoFracao && Math.abs(ultimoAvisoFracao.valor - editValorMov) < 0.05;
                    const baseSugestao = sugestaoValorBate
                      ? new Date(`${ultimoAvisoFracao!.vencimento || ultimoAvisoFracao!.data}T00:00:00Z`)
                      : new Date();
                    if (sugestaoValorBate) baseSugestao.setUTCMonth(baseSugestao.getUTCMonth() + 1);
                    const opcoesMesDetalhe = Array.from({ length: 4 }, (_, i) => {
                      const d = new Date(Date.UTC(baseSugestao.getUTCFullYear(), baseSugestao.getUTCMonth() + i, 8));
                      const valorOpcao = d.toISOString().split("T")[0];
                      const label = d.toLocaleDateString("pt-PT", { month: "long", year: "numeric", timeZone: "UTC" });
                      return { valor: valorOpcao, label: label.charAt(0).toUpperCase() + label.slice(1) };
                    });
                    const mesEscolhidoDetalhe = vencimentoAlvoDetalheMov || opcoesMesDetalhe[0].valor;
                    return (
                      <div className="border border-sky-200 bg-sky-50 rounded-lg p-2 space-y-1.5">
                        <p className="text-[10px] text-sky-800">
                          {ultimoAvisoFracao
                            ? `Sem quotas pendentes (fração paga adiantadamente, já liquidada até ${formatDatePT(ultimoAvisoFracao.vencimento || ultimoAvisoFracao.data)}) — indica a que mês este pagamento se refere para confirmar com o mês certo:`
                            : "Sem nenhum aviso em aberto para comparar — indica a que mês este pagamento se refere para confirmar com o mês certo:"}
                        </p>
                        <select
                          value={mesEscolhidoDetalhe}
                          onChange={(e) => setVencimentoAlvoDetalheMov(e.target.value)}
                          className="w-full border border-sky-300 rounded-lg px-2 py-1.5 text-[10px] bg-white"
                        >
                          {opcoesMesDetalhe.map(o => <option key={o.valor} value={o.valor}>{o.label}</option>)}
                        </select>
                        <button
                          type="button"
                          onClick={() => confirmarPagamentoEEnviarRecibo(mov, mesEscolhidoDetalhe)}
                          disabled={confirmandoPagamentoMovId === mov.id_mov}
                          className="w-full bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white px-2.5 py-1.5 rounded-lg text-[10px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                        >
                          {confirmandoPagamentoMovId === mov.id_mov ? "A confirmar..." : `Confirmar como ${opcoesMesDetalhe.find(o => o.valor === mesEscolhidoDetalhe)?.label} & Emitir Recibo`}
                        </button>
                      </div>
                    );
                  })()}
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-bold text-slate-700 block">
                    Data / Mês de Referência
                  </label>
                  <input
                    type="date"
                    value={editDataMov}
                    onChange={e => setEditDataMov(e.target.value)}
                    className="w-full border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs font-mono"
                  />
                  <p className="text-[10px] text-slate-600">
                    Ao confirmar o pagamento, o mês a marcar como pago é sempre escolhido pelo valor (não por esta data) — mas esta data determina em que mês/ano este movimento aparece no Mapa de Pagamentos e no Extrato.
                  </p>
                </div>

                {mov.tipo === "Despesa" && (
                  <div className="bg-indigo-50 border border-indigo-200 rounded-lg p-2.5 space-y-2">
                    <p className="text-[11px] font-bold text-indigo-800 flex items-center gap-1.5">
                      <i className="fa-solid fa-paperclip"></i> Anexar Fatura/Comprovativo (facultativo)
                    </p>
                    <p className="text-[10px] text-indigo-700">
                      Fica arquivada em Arquivo → Fornecedores, organizada por fornecedor e ano.
                    </p>
                    {(mov.fotos || []).length > 0 && (
                      <p className="text-[10px] text-emerald-700 font-semibold">
                        ✓ Já tem {(mov.fotos || []).length} ficheiro(s) anexado(s).
                      </p>
                    )}
                    <input
                      type="text"
                      value={faturaDespesaFornecedor}
                      onChange={e => setFaturaDespesaFornecedor(e.target.value)}
                      placeholder="Nome do fornecedor (para o arquivo)"
                      className="w-full border border-indigo-300 rounded-lg px-2.5 py-1.5 text-xs"
                    />
                    <div className="flex items-center gap-2">
                      <input
                        type="file"
                        accept="application/pdf,image/*"
                        onChange={e => setFaturaDespesaFile(e.target.files?.[0] || null)}
                        className="text-[10px] flex-1"
                      />
                      <button
                        onClick={handleAnexarFaturaDespesa}
                        disabled={!faturaDespesaFile || aAnexarFaturaDespesa}
                        className="bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white px-2.5 py-1.5 rounded-lg text-[10px] font-bold cursor-pointer shrink-0"
                      >
                        {aAnexarFaturaDespesa ? "A anexar…" : "Anexar"}
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <div className="p-4 border-t border-slate-200 flex items-center justify-between gap-2 shrink-0">
                <button
                  onClick={() => handleEliminarMov(mov.id_mov)}
                  className="text-red-600 hover:text-red-700 text-xs font-bold cursor-pointer flex items-center gap-1.5"
                >
                  <i className="fa-solid fa-trash-can"></i> Eliminar Movimento
                </button>
                <div className="flex items-center gap-2">
                  <button onClick={() => setDetalheMovId(null)} className="px-3 py-1.5 text-xs font-bold text-slate-600 cursor-pointer">Cancelar</button>
                  <button
                    onClick={handleGuardarDetalheMov}
                    disabled={aGuardarDetalheMov}
                    className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white px-3.5 py-1.5 rounded-lg text-xs font-bold cursor-pointer"
                  >
                    {aGuardarDetalheMov ? "A gravar..." : "Guardar Correção"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Pagamentos pendentes de confirmação — criados automaticamente a partir
          de comprovativos recebidos por email; 1 clique confirma e envia o
          recibo oficial de quitação ao condómino */}
      {cegosPendentesPagamento.length > 0 && (
        <div className="bg-teal-50 border-l-4 border-teal-600 p-4 rounded-xl shadow-sm space-y-2">
          <div className="flex items-center space-x-3 text-teal-800">
            <i className="fa-solid fa-file-invoice-dollar text-xl"></i>
            <div>
              <h4 className="font-bold text-sm">Pagamentos por Confirmar</h4>
              <p className="text-xs">Comprovativos recebidos por email, ainda por validar. Ao confirmar, o recibo oficial de pagamento é gerado e enviado automaticamente ao condómino.</p>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 mt-2 pt-2 border-t border-teal-200">
            {cegosPendentesPagamento.map(m => {
              const idPagamento = m.descricao?.match(/\[pagamento:([^\]]+)\]/)?.[1];
              const infoMeses = idPagamento ? pagamentosInfo[idPagamento] : undefined;
              const aDividirEste = dividindoMesesMovId === m.id_mov;
              return (
              <div key={m.id_mov} className="flex flex-col gap-2 text-xs bg-white p-2.5 rounded-lg border border-teal-300">
                <div className="flex justify-between items-center">
                  <div className="space-y-0.5">
                    <p className="font-semibold text-slate-800 line-clamp-1">{m.descricao.replace(/\s*\[pagamento:[^\]]+\]/, "")}</p>
                    <p className="text-[10px] text-slate-600 font-mono-custom">Valor: <span className="font-bold text-teal-700">{m.valor.toFixed(2)}€</span></p>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={() => abrirDetalheMov(m)}
                      title="Ver detalhe / Corrigir valor"
                      aria-label="Ver detalhe / Corrigir valor"
                      className="bg-slate-100 hover:bg-slate-200 text-slate-600 p-1.5 rounded text-[10px] font-bold transition-colors cursor-pointer"
                    >
                      <i className="fa-solid fa-eye"></i>
                    </button>
                    <button
                      onClick={() => handleEliminarMov(m.id_mov)}
                      title="Eliminar"
                      aria-label="Eliminar"
                      className="bg-red-50 hover:bg-red-100 text-red-600 p-1.5 rounded text-[10px] font-bold transition-colors cursor-pointer"
                    >
                      <i className="fa-solid fa-trash-can"></i>
                    </button>
                    <button
                      onClick={() => confirmarPagamentoEEnviarRecibo(m)}
                      disabled={confirmandoPagamentoMovId === m.id_mov}
                      className="bg-teal-600 hover:bg-teal-700 disabled:opacity-60 disabled:cursor-not-allowed text-white px-2.5 py-1 rounded text-[10px] font-bold flex items-center space-x-1 transition-colors cursor-pointer"
                    >
                      <i className={`fa-solid ${confirmandoPagamentoMovId === m.id_mov ? "fa-spinner fa-spin" : "fa-check"} mr-1`}></i>
                      <span>{confirmandoPagamentoMovId === m.id_mov ? "A confirmar..." : "Confirmar e Enviar Recibo"}</span>
                    </button>
                  </div>
                </div>

                {infoMeses && idPagamento && (
                  <div className="bg-amber-50 border border-amber-200 rounded-lg p-2 space-y-1.5">
                    <p className="text-[10px] text-amber-800">
                      💡 Este valor equivale a <strong>{infoMeses.mesesDetectados} meses</strong> da quota desta fração ({infoMeses.quotaMensal.toFixed(2)}€/mês) — provavelmente: <strong>{nomesDosMesesCobertos(infoMeses.mesInicioSugerido, infoMeses.mesesDetectados)}</strong>.
                    </p>
                    {aDividirEste ? (
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <label className="text-[10px] text-amber-700 font-semibold">Mês inicial:</label>
                          <input
                            type="month"
                            value={mesInicioDivisao}
                            onChange={(e) => setMesInicioDivisao(e.target.value)}
                            className="border border-amber-300 rounded px-1.5 py-0.5 text-[10px]"
                          />
                          <button
                            onClick={() => confirmarDivisaoEmMeses(idPagamento, infoMeses.mesesDetectados)}
                            disabled={aDividirMeses}
                            className="bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white px-2 py-1 rounded text-[10px] font-bold cursor-pointer"
                          >
                            {aDividirMeses ? "A dividir…" : `Confirmar ${infoMeses.mesesDetectados} recibos`}
                          </button>
                          <button
                            onClick={() => setDividindoMesesMovId(null)}
                            className="text-amber-600 hover:text-amber-800 text-[10px] underline cursor-pointer"
                          >
                            Cancelar
                          </button>
                        </div>
                        <p className="text-[10px] text-amber-700">
                          Vai cobrir: <strong>{nomesDosMesesCobertos(mesInicioDivisao, infoMeses.mesesDetectados)}</strong>
                        </p>
                      </div>
                    ) : (
                      <button
                        onClick={() => { setMesInicioDivisao(infoMeses.mesInicioSugerido); setDividindoMesesMovId(m.id_mov); }}
                        className="bg-amber-100 hover:bg-amber-200 text-amber-800 px-2 py-1 rounded text-[10px] font-bold cursor-pointer"
                      >
                        Dividir em {infoMeses.mesesDetectados} recibos mensais
                      </button>
                    )}
                  </div>
                )}
              </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Grid Superior: Lançamento Manual / Cego e Caixa de Entrada Gmail */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* Lançamento de Movimentos */}
        <div className="lg:col-span-7 bg-white p-6 rounded-xl border border-slate-200 shadow-sm space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h3 className="text-base font-bold text-slate-800 flex items-center space-x-2">
              <i className="fa-solid fa-wallet text-emerald-600"></i>
              <span>Registo Manual de Fluxo Financeiro</span>
            </h3>
            <span className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded bg-emerald-50 text-emerald-800">Pronto</span>
          </div>

          {PAPEIS_PODEM_LANCAR_MOVIMENTOS.includes(loggedUser.role) ? (
            <form onSubmit={lancarMovimento} className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="flex flex-col">
                  <label className="text-xs font-semibold text-slate-600 mb-1">Tipo de Movimento *</label>
                  <select value={tipo} onChange={e => setTipo(e.target.value)} className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-emerald-500 bg-white text-slate-900">
                    <option value="Despesa">Despesa (Débito da Conta)</option>
                    <option value="Receita">Receita (Crédito na Conta)</option>
                  </select>
                </div>
                <div className="flex flex-col">
                  <label className="text-xs font-semibold text-slate-600 mb-1">Conta Bancária Afetada *</label>
                  <select required value={contaId} onChange={e => setContaId(e.target.value)} className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-emerald-500 bg-white text-slate-900">
                    <option value="">Selecione a conta bancária...</option>
                    {predioContas.map(c => (
                      <option key={c.id_conta} value={c.id_conta}>{c.banco} ({c.tipo})</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="flex flex-col md:col-span-2">
                  <label className="text-xs font-semibold text-slate-600 mb-1">Descrição / Histórico *</label>
                  <input type="text" value={descricao} onChange={e => setDescricao(e.target.value)} placeholder="Ex: Manutenção de Portão Garagem, Quota Julho..." className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-emerald-500" />
                </div>
                <div className="flex flex-col">
                  <label className="text-xs font-semibold text-slate-600 mb-1">Valor (€) *</label>
                  <input type="text" inputMode="decimal" value={valor} onChange={e => setValor(e.target.value)} placeholder="0,00" className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-emerald-500 font-mono-custom font-bold" />
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="flex flex-col">
                  <label className="text-xs font-semibold text-slate-600 mb-1">Categoria de Lançamento *</label>
                  <select value={categoria} onChange={e => setCategoria(e.target.value)} className="border border-slate-200 px-3 py-2 text-sm rounded-lg focus:outline-emerald-500 bg-white text-slate-900">
                    <optgroup label="Receitas / Quotas">
                      <option value="Quotas Ordinárias">Quotas Ordinárias (Exercício Corrente)</option>
                      <option value="Quotas de Exercícios Anteriores / Dívidas Transitadas">Quotas de Exercícios Anteriores / Dívidas Transitadas</option>
                      <option value="Quotas Extraordinárias">Quotas Extraordinárias / Obras</option>
                      <option value="Fundo Comum de Reserva (FCR)">Fundo Comum de Reserva (FCR)</option>
                      <option value="Juros de Mora / Indemnizações">Juros de Mora / Indemnizações</option>
                      <option value="Outras Receitas">Outras Receitas</option>
                    </optgroup>
                    <optgroup label="Despesas Correntes & Manutenção">
                      <option value="Manutenção">Manutenção Geral e Elevadores</option>
                      <option value="Eletricidade">Eletricidade (Escadas e Zonas Comuns)</option>
                      <option value="Água">Água de Consumo Comum</option>
                      <option value="Limpezas">Serviços de Limpezas e Higiene</option>
                      <option value="Seguros">Seguros Multirriscos Edifício</option>
                      <option value="Inspeções e Certificações">Inspeções e Certificações Obrigatórias</option>
                      <option value="Honorários de Gestão">Honorários de Administração e Gestão</option>
                      <option value="Impostos">Impostos (IMI, Taxas Camarárias, etc.)</option>
                      <option value="Outros">Outros (justificar abaixo)</option>
                    </optgroup>
                  </select>
                </div>

                {categoria === "Outros" && (
                  <div className="flex flex-col md:col-span-2">
                    <label className="text-xs font-semibold text-slate-600 mb-1">Justificação do Motivo "Outros" *</label>
                    <input
                      type="text"
                      value={justificacaoOutros}
                      onChange={e => setJustificacaoOutros(e.target.value)}
                      placeholder="Explica a que se refere esta despesa/receita, já que não se encaixa nas restantes categorias..."
                      className="border border-amber-300 bg-amber-50 px-3 py-2 text-sm rounded-lg focus:outline-amber-500"
                    />
                  </div>
                )}

                {/* Movimento Cego toggle (apenas para despesa) */}
                {tipo === "Despesa" && (
                  <div className="flex items-center space-x-2 bg-amber-50/50 p-2 rounded-lg border border-amber-200 mt-4 h-fit">
                    <input 
                      type="checkbox" 
                      id="checkbox-cego"
                      checked={isCegoChecked} 
                      onChange={e => setIsCegoChecked(e.target.checked)} 
                      className="h-4 w-4 text-amber-600 rounded border-slate-300 cursor-pointer"
                    />
                    <label htmlFor="checkbox-cego" className="text-xs text-amber-900 font-bold select-none cursor-pointer">
                      Movimento Cego (Saída de Dinheiro Sem Fatura Prévia)
                    </label>
                  </div>
                )}
              </div>

              {/* Dica de Lançamento para Quotas de Exercícios Anteriores */}
              {categoria === "Quotas de Exercícios Anteriores / Dívidas Transitadas" && (
                <div className="bg-emerald-50/80 border border-emerald-300 p-3 rounded-xl text-xs space-y-1 text-emerald-950">
                  <div className="flex items-center space-x-1.5 font-bold text-emerald-800">
                    <i className="fa-solid fa-circle-info"></i>
                    <span>Como registar valores pendentes de exercícios anteriores:</span>
                  </div>
                  <p className="text-[11px] text-emerald-900 leading-relaxed">
                    1. <strong>Tipo:</strong> Escolha <strong>Receita (Crédito na Conta)</strong> e selecione a conta onde o valor entrou.<br />
                    2. <strong>Histórico / Descrição:</strong> Indique o ano e fração (ex: <em>"Liquidação de Quotas em Atraso de 2024/2025 - Fração B (2º Dto)"</em>).<br />
                    3. <strong>Impacto Contabilístico:</strong> Este lançamento incrementa o saldo bancário real sem duplicar o orçamento do ano corrente, abatendo o saldo devedor transitado da fração.
                  </p>
                </div>
              )}

              {/* Upload de até 4 comprovativos */}
              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
                  <span>Anexos / Documentos Associados (Até 4 Ficheiros, WebP Silent Conversion)</span>
                  <span className={`${uploadedFotos.length === 4 ? "text-amber-600" : "text-slate-600"}`}>{uploadedFotos.length} de 4</span>
                </div>
                <div className="flex items-center space-x-3">
                  <label className="bg-slate-50 hover:bg-slate-100 text-slate-700 border border-dashed border-slate-300 px-4 py-2.5 rounded-lg text-xs font-bold flex items-center space-x-2 cursor-pointer transition-colors">
                    <i className="fa-solid fa-file-circle-plus text-slate-600"></i>
                    <span>Selecionar Ficheiros</span>
                    <input 
                      type="file" 
                      multiple 
                      accept="image/*" 
                      onChange={handleMultipleFilesChange} 
                      disabled={uploadedFotos.length >= 4}
                      className="hidden" 
                    />
                  </label>
                  <div className="flex space-x-1.5 overflow-x-auto py-1">
                    {uploadedFotos.map((imgUrl, i) => (
                      <div key={i} className="relative h-10 w-10 border border-slate-200 rounded overflow-hidden">
                        <img src={imgUrl} alt={`Comprovativo ${i + 1}`} className="h-full w-full object-cover" referrerPolicy="no-referrer" />
                        <button 
                          type="button" 
                          onClick={() => setUploadedFotos(prev => prev.filter((_, idx) => idx !== i))}
                          className="absolute -top-1 -right-1 bg-red-500 text-white h-4 w-4 rounded-full text-[8px] flex items-center justify-center font-bold"
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="pt-2">
                <button 
                  type="submit" 
                  id="btn-guardar-movimento-supabase"
                  className="w-full bg-emerald-600 text-white py-2.5 rounded-xl text-sm font-bold hover:bg-emerald-700 transition-all cursor-pointer flex items-center justify-center space-x-2 shadow-xs hover:shadow-md"
                >
                  <Save className="w-4 h-4" />
                  <span>Guardar e Lançar Movimento no Supabase</span>
                </button>
              </div>
            </form>
          ) : (
            <div className="text-center p-8 bg-slate-50 rounded-lg border text-slate-600 text-xs">
              Apenas Administradores, Gestores, Empresas Gestoras ou Contabilistas podem lançar despesas ou receitas financeiras.
            </div>
          )}
        </div>

        {/* Caixa de Entrada IA (Gmail do Prédio) */}
        <div className="lg:col-span-5 bg-white text-slate-800 p-6 rounded-xl border border-slate-200 shadow-sm space-y-4 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between border-b border-slate-100 pb-3 gap-2">
              <div className="flex items-center space-x-2">
                <i className="fa-solid fa-envelope text-emerald-600"></i>
                <div>
                  <h3 className="text-sm font-bold text-slate-800">Caixa de Entrada (E-mails do Prédio)</h3>
                  <span className="text-[10px] text-slate-600 font-mono">{predio.email_condominio || "administracao@condomanager.pt"}</span>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button 
                  type="button"
                  onClick={sincronizarEmailsReais}
                  disabled={sincronizandoEmails}
                  title="Sincronizar caixa de correio com fornecedores"
                  aria-label="Sincronizar caixa de correio com fornecedores"
                  className="bg-slate-100 hover:bg-slate-200 text-slate-700 text-[10px] font-bold px-2 py-1 rounded transition-colors flex items-center gap-1 cursor-pointer border border-slate-200"
                >
                  <i className={`fa-solid fa-rotate ${sincronizandoEmails ? "animate-spin text-emerald-600" : ""}`}></i>
                  <span>{sincronizandoEmails ? "A sincronizar..." : "Sincronizar"}</span>
                </button>
                <button 
                  type="button"
                  onClick={() => setManualEmailModalOpen(true)}
                  title="Registar e-mail de fatura recebido manualmente"
                  aria-label="Registar e-mail de fatura recebido manualmente"
                  className="bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-bold px-2 py-1 rounded transition-colors flex items-center gap-1 cursor-pointer shadow-xs"
                >
                  <i className="fa-solid fa-plus"></i>
                  <span>Fatura E-mail</span>
                </button>
              </div>
            </div>

            <div className="space-y-3 overflow-y-auto max-h-[290px] pr-1 scrollbar-thin">
              {emails.length === 0 ? (
                <div className="text-center py-10 text-slate-600 text-xs font-mono-custom">
                  Caixa de correio vazia. Nenhum e-mail de fornecedor recebido nas últimas horas.
                </div>
              ) : (
                emails.map(e => (
                  <div key={e.id} className={`p-3 rounded-lg border transition-all ${e.imported ? "bg-slate-50 border-slate-200 opacity-60" : "bg-white border-slate-200 hover:border-emerald-500 shadow-xs"}`}>
                    <div className="flex justify-between text-[10px] text-slate-600">
                      <span className="font-semibold truncate max-w-[150px]">{e.sender}</span>
                      <span className="font-mono-custom">{e.date}</span>
                    </div>
                    <h4 className="text-xs font-bold text-slate-800 mt-1 line-clamp-1">{e.subject}</h4>
                    <p className="text-[10px] text-slate-600 mt-1 line-clamp-2">{e.body}</p>
                    
                    <div className="flex items-center space-x-1.5 mt-2 bg-slate-50 p-1.5 rounded text-[10px] border border-slate-200">
                      <i className="fa-solid fa-paperclip text-slate-600"></i>
                      <span className="text-slate-700 font-mono-custom truncate">{e.attachment}</span>
                    </div>

                    {!e.imported ? (
                      <div className="mt-3 pt-2.5 border-t border-slate-100 space-y-2">
                        <div className="bg-emerald-50 border border-emerald-200 rounded p-2 text-[10px] space-y-1">
                          <p className="font-bold text-emerald-800 flex items-center">
                            <i className="fa-solid fa-microchip mr-1.5"></i>
                            <span>Detetámos fatura de {e.extractedData.fornecedor}</span>
                          </p>
                          <p className="text-slate-600">Sugerido para despesas: <span className="text-emerald-950 font-bold font-mono-custom">{e.extractedData.valor.toFixed(2)}€</span> ({e.extractedData.categoria})</p>
                        </div>
                        <div className="grid grid-cols-2 gap-2">
                          <select 
                            id={`email-cta-select-${e.id}`}
                            className="bg-white border border-slate-200 text-slate-800 text-[10px] rounded px-1.5 py-1 focus:outline-emerald-500"
                          >
                            <option value="">Escolher Conta...</option>
                            {predioContas.map(c => (
                              <option key={c.id_conta} value={c.id_conta}>{c.banco}</option>
                            ))}
                          </select>
                          <button 
                            onClick={() => {
                              const sel = document.getElementById(`email-cta-select-${e.id}`) as HTMLSelectElement;
                              importarFaturaGmail(e.id, sel?.value);
                            }}
                            className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[10px] rounded py-1 transition-colors flex items-center justify-center space-x-1 cursor-pointer"
                          >
                            <i className="fa-solid fa-file-import"></i>
                            <span>Validar e Lançar</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-2 text-right text-[10px] text-emerald-600 font-bold flex items-center justify-end space-x-1">
                        <i className="fa-solid fa-check-circle"></i>
                        <span>Importado como Despesa</span>
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
          <div className="text-[10px] text-slate-600 font-mono-custom text-center pt-3 border-t border-slate-800">
            * O lançamento das despesas só ocorre após validação humana explícita.
          </div>
        </div>

      </div>

      {/* Assistente de Extração de Extratos por IA — também faz o que antes
          era um ecrã à parte ("Conciliação Bancária"): reconhece pagamentos
          de condóminos, fecha os avisos correspondentes e emite o recibo
          oficial, além de continuar a cruzar despesas com fornecedores. */}
      <div className="bg-white p-6 rounded-xl border border-slate-200 shadow-sm space-y-4">
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <h3 className="text-base font-bold text-slate-800 flex items-center space-x-2">
            <i className="fa-solid fa-microchip text-violet-600"></i>
            <span>Assistente de Extração Inteligente de Extratos / Faturas</span>
          </h3>
          <div className="flex items-center space-x-1">
            <span className="text-[10px] font-bold bg-violet-100 text-violet-800 px-2 py-0.5 rounded uppercase font-mono-custom">Powered by Gemini</span>
          </div>
        </div>

        <div className="space-y-1">
          <label className="text-xs font-bold text-slate-600 block">
            Conta Bancária deste Extrato <span className="text-red-600 font-black">* cada conta tem o seu extrato próprio, nunca partilhado</span>
          </label>
          <select
            value={contaExtratoId}
            onChange={e => setContaExtratoId(e.target.value)}
            className={`w-full border rounded-lg px-2.5 py-1.5 text-xs font-bold focus:outline-violet-500 ${contaExtratoId ? "border-slate-200 text-slate-700" : "border-red-400 bg-red-50 text-slate-600"}`}
          >
            <option value="">— Escolha a conta —</option>
            {predioContas.map(c => {
              const slot = extratosPorConta[c.id_conta];
              const temPendente = (slot?.items?.length || 0) > 0;
              return (
                <option key={c.id_conta} value={c.id_conta}>
                  {c.banco} ({c.tipo.split(" ")[0]}){temPendente ? ` — ${slot?.items.length} pendente(s)` : ""}
                </option>
              );
            })}
          </select>
          {!contaExtratoId && (
            <p className="text-[11px] text-red-600 font-bold flex items-center gap-1 pt-1"><i className="fa-solid fa-triangle-exclamation"></i> Escolha a conta bancária antes de anexar qualquer ficheiro.</p>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <label className="text-xs font-bold text-slate-600 block">Ficheiro(s) do Extrato / Aviso a Analisar</label>
              <span className="text-[10px] text-slate-600 font-mono">PDF, foto, Excel, CSV, TXT ou Word</span>
            </div>

            <input
              ref={extratoFileInputRef}
              type="file"
              multiple
              disabled={!contaExtratoId}
              accept=".pdf,.jpg,.jpeg,.png,.webp,.csv,.txt,.xlsx,.xls,.doc,.docx"
              onChange={e => setExtratoFicheiros(Array.from(e.target.files || []))}
              title={!contaExtratoId ? "Escolha primeiro a conta bancária deste extrato" : undefined}
              className="w-full text-xs file:mr-2 file:px-3 file:py-1.5 file:rounded-lg file:border-0 file:bg-violet-600 file:text-white file:font-bold file:cursor-pointer file:text-xs cursor-pointer text-slate-700 border border-slate-200 rounded-lg p-2 disabled:opacity-50 disabled:cursor-not-allowed"
            />
            {extratoFicheiros.length > 0 && (
              <span className="text-[10px] text-violet-600 block">{extratoFicheiros.length} ficheiro(s) selecionado(s)</span>
            )}
            {erroExtrato && (
              <p className="text-[10px] text-red-600 font-bold flex items-center gap-1"><i className="fa-solid fa-triangle-exclamation"></i> {erroExtrato}</p>
            )}

            <button
              onClick={extrairExtratoIA}
              disabled={isExtracting || !contaExtratoId}
              title={!contaExtratoId ? "Escolha primeiro a conta bancária deste extrato" : undefined}
              className="w-full bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold py-2 rounded-lg transition-colors flex items-center justify-center space-x-2 cursor-pointer disabled:opacity-50"
            >
              {isExtracting ? (
                <>
                  <i className="fa-solid fa-spinner animate-spin"></i>
                  <span>A extrair movimentos e cruzar com condóminos/fornecedores...</span>
                </>
              ) : (
                <>
                  <i className="fa-solid fa-wand-magic-sparkles"></i>
                  <span>Extrair Movimentos e Cruzar Condóminos/Fornecedores</span>
                </>
              )}
            </button>

            {extractedItems.some(it => it.ehPagamentoCondomino && !it.jaLancado) && (
              <button
                onClick={aprovarTodosPagamentosCondominos}
                disabled={aprovandoTodosCondominos}
                className="w-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-bold py-2 rounded-lg transition-colors flex items-center justify-center space-x-2 cursor-pointer"
              >
                <i className={`fa-solid ${aprovandoTodosCondominos ? "fa-spinner animate-spin" : "fa-check-double"}`}></i>
                <span>{aprovandoTodosCondominos ? "A aprovar e a emitir recibos..." : "Aprovar Todos os Pagamentos de Condóminos & Emitir Recibos"}</span>
              </button>
            )}

            {extractedItems.some(it => !it.jaLancado && !it.ehPagamentoCondomino) && (
              <button
                onClick={lancarTodosOsMovimentos}
                disabled={aLancarTodosDespesas}
                className="w-full bg-slate-700 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-bold py-2 rounded-lg transition-colors flex items-center justify-center space-x-2 cursor-pointer"
              >
                <i className={`fa-solid ${aLancarTodosDespesas ? "fa-spinner animate-spin" : "fa-layer-group"}`}></i>
                <span>{aLancarTodosDespesas ? "A lançar todos..." : "Lançar Todos os Movimentos"}</span>
              </button>
            )}

            {extractedItems.length > 0 && (
              <button
                onClick={descartarLeituraExtrato}
                className="w-full bg-white hover:bg-red-50 text-red-600 border border-red-200 text-xs font-bold py-2 rounded-lg transition-colors flex items-center justify-center space-x-2 cursor-pointer"
              >
                <i className="fa-solid fa-trash-can"></i>
                <span>Descartar Esta Leitura</span>
              </button>
            )}
          </div>

          {/* "Movimentos Detetados pela IA" — antes era sempre uma caixa
              fixa e pequena (max-h-280px) dentro desta coluna, com letra
              minúscula difícil de ler numa lista longa. Passa a abrir como
              popup dinâmica (muito maior, com letra maior) sempre que há
              itens para validar — usa position:fixed + "contents" no
              invólucro exterior para nunca duplicar este bloco de JSX (que
              tem lógica complexa de aprovação por linha): o mesmo conteúdo
              só muda de moldura consoante showMovimentosDetetadosModal,
              nunca é copiado para dois sítios diferentes. */}
          <div className={showMovimentosDetetadosModal ? "fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4" : "contents"}>
          <div className={showMovimentosDetetadosModal ? "bg-white rounded-2xl shadow-2xl max-w-5xl w-full max-h-[90vh] flex flex-col" : "bg-slate-50 p-4 rounded-lg border border-slate-200 flex flex-col justify-between"}>
            <div className={showMovimentosDetetadosModal ? "p-6 flex flex-col min-h-0 flex-1" : ""}>
              <div className="flex items-center justify-between mb-2">
                <h4 className={`font-bold text-slate-700 uppercase tracking-wider flex items-center space-x-1.5 ${showMovimentosDetetadosModal ? "text-sm" : "text-xs"}`}>
                  <i className="fa-solid fa-list-check text-slate-600"></i>
                  <span>Movimentos Detetados pela IA{extractedItems.length > 0 ? ` (${extractedItems.length})` : ""}</span>
                </h4>
                {showMovimentosDetetadosModal ? (
                  <button type="button" onClick={() => setShowMovimentosDetetadosModal(false)} className="text-slate-600 hover:text-red-500 cursor-pointer p-1" title="Fechar">
                    <i className="fa-solid fa-xmark text-lg"></i>
                  </button>
                ) : extractedItems.length > 0 && (
                  <button type="button" onClick={() => setShowMovimentosDetetadosModal(true)} className="text-[10px] font-bold text-violet-700 hover:text-violet-900 underline cursor-pointer shrink-0">
                    <i className="fa-solid fa-expand mr-1"></i>Ampliar
                  </button>
                )}
              </div>
              <p className={showMovimentosDetetadosModal ? "text-xs text-slate-600 mb-3" : "text-[11px] text-slate-600 mb-3"}>Receitas tentam cruzar-se com um condómino/fração; despesas com um fornecedor já registado (IBAN, referência de contrato/ADC ou nome). Movimentos já lançados por outra via não pedem aprovação. Se um movimento não for reconhecido automaticamente mas já o tiver lançado noutro sítio, use <i className="fa-solid fa-check text-emerald-600"></i> em vez de o remover. Se um movimento aparecer como "Já Lançado" por engano, use <i className="fa-solid fa-rotate-left text-amber-600"></i> para desmarcar e seguir o fluxo normal. Valide antes de lançar:</p>

              <div className={showMovimentosDetetadosModal ? "space-y-2.5 overflow-y-auto flex-1 pr-1 text-sm" : "space-y-2 overflow-y-auto max-h-[280px] pr-1"}>
                {extractedItems.length === 0 ? (
                  <div className="text-center py-8 text-slate-600 text-xs font-medium">
                    Nenhuma parcela ou transação extraída pendente. Anexe um ficheiro à esquerda.
                  </div>
                ) : (
                  extractedItems.map((item, index) => {
                    if (item.jaLancado) {
                      return (
                        <div key={index} className="bg-slate-50 p-3 rounded-lg border border-slate-200 text-xs space-y-1 opacity-70">
                          <div className="flex justify-between items-center">
                            <span className="font-mono-custom text-[10px] text-slate-600">{item.data}</span>
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px] font-bold px-1.5 rounded bg-slate-200 text-slate-600 flex items-center gap-1">
                                <i className="fa-solid fa-check"></i> Já Lançado
                              </span>
                              <button
                                onClick={() => setExtractedItems(prev => prev.map((x, i) => i === index ? { ...x, jaLancado: false } : x))}
                                title="Isto NÃO está lançado — desmarcar e seguir o fluxo normal (escolher fração/fornecedor e lançar)"
                                aria-label="Desmarcar como já lançado"
                                className="text-slate-600 hover:text-amber-600 cursor-pointer"
                              >
                                <i className="fa-solid fa-rotate-left"></i>
                              </button>
                              <button onClick={() => descartarItemExtraido(index)} title="Remover da lista" className="text-slate-600 hover:text-red-500 cursor-pointer">
                                <i className="fa-solid fa-xmark"></i>
                              </button>
                            </div>
                          </div>
                          <p className="font-semibold text-slate-600 line-clamp-1">{item.descricao}</p>
                          <p className="text-slate-600 font-mono-custom">{item.tipo === "Receita" ? "+" : "-"}{item.valor.toFixed(2)}€ — não requer aprovação (já existe um lançamento/aviso equivalente).</p>
                        </div>
                      );
                    }

                    if (item.ehPagamentoCondomino) {
                      return (
                        <div key={index} className="bg-white p-3 rounded-lg border border-emerald-200 text-xs space-y-2">
                          <div className="flex justify-between items-center">
                            <span className="font-mono-custom text-[10px] text-slate-600">{item.data}</span>
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px] font-bold px-1.5 rounded bg-emerald-50 text-emerald-800">Receita — Condómino</span>
                              <button onClick={() => marcarItemComoJaLancado(index)} title="Já lancei este movimento manualmente — marcar como Já Lançado" className="text-slate-600 hover:text-emerald-600 cursor-pointer">
                                <i className="fa-solid fa-check"></i>
                              </button>
                              <button onClick={() => descartarItemExtraido(index)} title="Remover da lista, sem lançar" className="text-slate-600 hover:text-red-500 cursor-pointer">
                                <i className="fa-solid fa-trash-can"></i>
                              </button>
                            </div>
                          </div>
                          <div>
                            {/* Texto exato do extrato (titular/ordenante,
                                normalmente incluído) em destaque e rotulado
                                — para o administrador poder confrontar à
                                vista, sem adivinhar, com a fração sugerida
                                logo a seguir. Pedido explícito: "tenho de ter
                                os dados do movimento conta titular... para
                                confrontar com a fração". */}
                            <span className="text-[9px] font-bold text-slate-600 uppercase tracking-wider block">Titular / Descritivo do Extrato</span>
                            <p className="font-semibold text-slate-800">{item.descricao}</p>
                            {(item.entidade_credora || item.iban_credor) && (
                              <p className="text-[10px] text-slate-600 font-mono mt-0.5">
                                {item.entidade_credora ? `${item.entidade_credora} ` : ""}{item.iban_credor ? `— IBAN ${item.iban_credor}` : ""}
                              </p>
                            )}
                            <p className="text-[10px] text-emerald-700 font-bold flex items-center mt-1.5">
                              <i className="fa-solid fa-circle-check mr-1"></i>
                              <span>Fração {item.fracaoSugeridaNome} — confiança {item.confiancaFracao}% ({item.motivoCorrespondenciaFracao})</span>
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <label className="text-[10px] text-slate-600 font-semibold shrink-0">Fração errada? Corrige:</label>
                            <select
                              value={item.fracaoSugeridaId || ""}
                              onChange={(e) => {
                                const novaFracao = fracoes.find(f => f.id_fracao === e.target.value);
                                // Ao corrigir a fração à mão, os avisos pendentes ligados
                                // também têm de ser recalculados para a fração nova — só os
                                // meses que o valor desta transação realmente cobre (ver
                                // selecionarAvisosCobertosPeloValor), nunca todos os
                                // pendentes de uma vez (era isto que marcava meses futuros
                                // como pagos sem nunca terem sido — bug confirmado com o
                                // Mapa de Pagamentos a mostrar tudo pago sem cruzamento real).
                                const avisosDaFracaoNova = novaFracao
                                  ? avisos.filter(a => a.id_fracao === novaFracao.id_fracao && a.estado === "Pendente" && avisoPertenceAContaExtrato(a)).sort((a, b) => (a.vencimento || a.data).localeCompare(b.vencimento || b.data))
                                  : [];
                                const avisosPendentesNovos = selecionarAvisosCobertosPeloValor(avisosDaFracaoNova, item.valor).map(a => a.id_aviso);
                                // Depois de escolher a fração à mão (o cruzamento
                                // automático por nome falhou), verifica logo se este valor já
                                // está coberto por movimentos já lançados dessa fração — em
                                // vez de deixar sempre avançar para "Aprovar" como se fosse
                                // um pagamento novo. Bug real confirmado: pagamento já
                                // lançado em 2 movimentos (quota + recuperação de dívida)
                                // continuava a aparecer "por lançar" ao reimportar o extrato.
                                const jaCoberto = novaFracao && pagamentoJaCobertoPelaFracao(novaFracao.id_fracao, item.valor, item.data);
                                setExtractedItems(prev => prev.map((x, i) => i === index ? (jaCoberto ? {
                                  ...x,
                                  jaLancado: true,
                                  descricao: `${x.descricao} — já coberto por movimento(s) existente(s) da Fração ${novaFracao!.fracao_nome}`
                                } : {
                                  ...x,
                                  fracaoSugeridaId: novaFracao?.id_fracao || "",
                                  fracaoSugeridaNome: novaFracao?.fracao_nome || "?",
                                  confiancaFracao: 100,
                                  motivoCorrespondenciaFracao: "corrigido manualmente",
                                  avisosPendentesIds: avisosPendentesNovos
                                }) : x));
                              }}
                              className="flex-1 border border-slate-300 rounded-lg px-1.5 py-1 text-[10px] focus:outline-emerald-500"
                            >
                              <option value="">— Escolher fração —</option>
                              {fracoes.filter(f => f.id_predio === predio.id_predio).map(f => (
                                <option key={f.id_fracao} value={f.id_fracao}>{f.fracao_nome} — {f.proprietario?.nome || "sem proprietário"}</option>
                              ))}
                            </select>
                          </div>
                          {/* Lista real de meses em aberto desta fração, para o
                              administrador escolher/confirmar quais é que este
                              pagamento fecha — nunca assumido às cegas. Cobre
                              exatamente o pedido "quando pagam várias mensalidades
                              juntas, tem de perguntar a divisão": o próprio
                              cruzamento automático já vem pré-marcado quando o
                              valor bate certo com 1 ou mais meses consecutivos, mas
                              fica sempre editável aqui antes de aprovar.
                              O botão "Aprovar" só desbloqueia quando a soma
                              selecionada bate EXATAMENTE certo com o valor pago
                              (bateCerto) — antes só avisava a amarelo mas deixava
                              aprovar na mesma; confirmado em produção que isto
                              levava a marcar TODOS os meses como pagos por engano
                              (o administrador via a janela abrir já com o
                              cruzamento pré-selecionado e assumia, sem reparar,
                              que já estava certo). */}
                          {(() => {
                            const avisosFracaoPendentes = avisos
                              .filter(a => a.id_fracao === item.fracaoSugeridaId && a.estado === "Pendente" && avisoPertenceAContaExtrato(a))
                              .sort((a, b) => (a.vencimento || a.data).localeCompare(b.vencimento || b.data));
                            const somaSelecionada = avisosFracaoPendentes
                              .filter(a => (item.avisosPendentesIds || []).includes(a.id_aviso))
                              .reduce((s, a) => s + a.valor, 0);
                            const bateCerto = Math.abs(somaSelecionada - item.valor) < 0.05;

                            // Prévia do "pagamento parcial": quantos meses
                            // completos este valor cobre + quanto sobra para
                            // o mês seguinte (ex: paga 2 meses e vai
                            // completar o 3º mais tarde) — alternativa à
                            // seleção manual acima, que só aceita valores que
                            // batem EXATAMENTE certo com meses inteiros.
                            let restanteParcial = item.valor;
                            let mesesCompletosParcial = 0;
                            let avisoParcialPreview: Aviso | null = null;
                            for (const a of avisosFracaoPendentes) {
                              if (restanteParcial <= 0.004) break;
                              if (a.valor <= restanteParcial + 0.004) {
                                mesesCompletosParcial++;
                                restanteParcial = Math.round((restanteParcial - a.valor) * 100) / 100;
                              } else {
                                avisoParcialPreview = a;
                                break;
                              }
                            }
                            const mostraOpcaoParcial = !bateCerto && !!avisoParcialPreview && restanteParcial > 0;

                            return (
                              <>
                                <div className="border border-slate-200 rounded-lg p-2 space-y-1 bg-slate-50">
                                  <p className="text-[10px] font-bold text-slate-600">Este pagamento fecha os meses:</p>
                                  {avisosFracaoPendentes.length === 0 ? (
                                    <p className="text-[10px] text-slate-600">Esta fração não tem avisos pendentes — pode ser um adiantamento (ex: paga o mês seguinte antes de a nota de cobrança ser emitida, o que só acontece dia 25).</p>
                                  ) : avisosFracaoPendentes.map(a => (
                                    <label key={a.id_aviso} className="flex items-center gap-1.5 text-[10px] text-slate-700 cursor-pointer">
                                      <input
                                        type="checkbox"
                                        checked={(item.avisosPendentesIds || []).includes(a.id_aviso)}
                                        onChange={(e) => {
                                          setExtractedItems(prev => prev.map((x, i) => {
                                            if (i !== index) return x;
                                            const atuais: string[] = x.avisosPendentesIds || [];
                                            const novos = e.target.checked ? [...atuais, a.id_aviso] : atuais.filter((id: string) => id !== a.id_aviso);
                                            return { ...x, avisosPendentesIds: novos };
                                          }));
                                        }}
                                      />
                                      <span>{a.descricao} — vence {formatDatePT(a.vencimento || a.data)} — {a.valor.toFixed(2)}€</span>
                                    </label>
                                  ))}
                                  {avisosFracaoPendentes.length > 0 && (
                                    <p className={`text-[10px] font-bold ${bateCerto ? "text-emerald-600" : "text-red-600"}`}>
                                      Selecionado: {somaSelecionada.toFixed(2)}€ {bateCerto ? "✓ igual ao valor pago" : `— tem de ser exatamente igual ao valor pago (${item.valor.toFixed(2)}€) para poderes aprovar`}
                                    </p>
                                  )}
                                </div>

                                {mostraOpcaoParcial && (
                                  <div className="border border-amber-200 bg-amber-50 rounded-lg p-2 space-y-1.5">
                                    <p className="text-[10px] text-amber-800">
                                      💡 Este valor cobre <strong>{mesesCompletosParcial} mês(es) completo(s)</strong> + <strong>{restanteParcial.toFixed(2)}€</strong> por conta de "{avisoParcialPreview!.descricao}" (vence {formatDatePT(avisoParcialPreview!.vencimento || avisoParcialPreview!.data)}, {avisoParcialPreview!.valor.toFixed(2)}€) — ficam <strong>{(avisoParcialPreview!.valor - restanteParcial).toFixed(2)}€</strong> em dívida nesse mês.
                                    </p>
                                    <button
                                      onClick={() => aprovarPagamentoCondominoParcial(item, index)}
                                      disabled={aprovandoCondominoIndex === index || aprovandoTodosCondominos}
                                      className="w-full bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white px-2.5 py-1.5 rounded-lg text-[10px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                                    >
                                      <i className={`fa-solid ${aprovandoCondominoIndex === index ? "fa-spinner animate-spin" : "fa-coins"}`}></i>
                                      <span>{aprovandoCondominoIndex === index ? "A aprovar..." : "Aceitar como Pagamento Parcial & Emitir Recibo"}</span>
                                    </button>
                                  </div>
                                )}

                                {avisosFracaoPendentes.length === 0 && (() => {
                                  // Opções de mês a que este adiantamento se destina — dia 8,
                                  // mesmo dia de vencimento usado em todas as notas de cobrança
                                  // deste prédio. Por omissão sugere o mês seguinte ao atual (o
                                  // caso mais comum: paga o mês a seguir antes da nota sair no
                                  // dia 25), mas fica sempre editável para qualquer outro mês.
                                  const hoje = new Date();
                                  const opcoesMes = Array.from({ length: 4 }, (_, i) => {
                                    const d = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth() + 1 + i, 8));
                                    const valorOpcao = d.toISOString().split("T")[0];
                                    const label = d.toLocaleDateString("pt-PT", { month: "long", year: "numeric", timeZone: "UTC" });
                                    return { valor: valorOpcao, label: label.charAt(0).toUpperCase() + label.slice(1) };
                                  });
                                  const mesEscolhido = item.vencimentoAdiantamento || opcoesMes[0].valor;
                                  return (
                                    <div className="border border-sky-200 bg-sky-50 rounded-lg p-2 space-y-1.5">
                                      <p className="text-[10px] text-sky-800">
                                        💡 Sem nenhum aviso em aberto para comparar, não há "mês a fechar" para escolher automaticamente — indica a que mês este adiantamento se refere:
                                      </p>
                                      <select
                                        value={mesEscolhido}
                                        onChange={(e) => setExtractedItems(prev => prev.map((x, i) => i === index ? { ...x, vencimentoAdiantamento: e.target.value } : x))}
                                        className="w-full border border-sky-300 rounded-lg px-2 py-1.5 text-[10px] bg-white"
                                      >
                                        {opcoesMes.map(o => <option key={o.valor} value={o.valor}>{o.label}</option>)}
                                      </select>
                                      <button
                                        onClick={() => aprovarPagamentoCondomino(item, index, true, mesEscolhido)}
                                        disabled={aprovandoCondominoIndex === index || aprovandoTodosCondominos || !item.fracaoSugeridaId}
                                        title={!item.fracaoSugeridaId ? "Escolhe primeiro a fração correta" : undefined}
                                        className="w-full bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white px-2.5 py-1.5 rounded-lg text-[10px] font-bold flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                                      >
                                        <i className={`fa-solid ${aprovandoCondominoIndex === index ? "fa-spinner animate-spin" : "fa-forward"}`}></i>
                                        <span>{aprovandoCondominoIndex === index ? "A aprovar..." : "Aprovar como Adiantamento & Emitir Recibo"}</span>
                                      </button>
                                    </div>
                                  );
                                })()}

                                <div className="flex justify-between items-center pt-2 border-t border-slate-100">
                                  <span className="font-bold text-emerald-700 font-mono-custom text-sm">+{item.valor.toFixed(2)}€</span>
                                  <button
                                    onClick={() => aprovarPagamentoCondomino(item, index)}
                                    disabled={aprovandoCondominoIndex === index || aprovandoTodosCondominos || !item.fracaoSugeridaId || !(item.avisosPendentesIds || []).length || !bateCerto}
                                    title={!item.fracaoSugeridaId ? "Escolhe primeiro a fração correta" : !(item.avisosPendentesIds || []).length ? "Escolhe pelo menos um mês para este pagamento fechar" : !bateCerto ? "A soma dos meses selecionados tem de ser exatamente igual ao valor pago" : undefined}
                                    className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-2.5 py-1.5 rounded-lg text-[10px] font-bold flex items-center gap-1.5 transition-colors cursor-pointer"
                                  >
                                    <i className={`fa-solid ${aprovandoCondominoIndex === index ? "fa-spinner animate-spin" : "fa-check"}`}></i>
                                    <span>{aprovandoCondominoIndex === index ? "A aprovar..." : "Aprovar & Emitir Recibo"}</span>
                                  </button>
                                </div>
                              </>
                            );
                          })()}
                        </div>
                      );
                    }

                    return (
                    <div key={index} className="bg-white p-3 rounded-lg border border-slate-200 text-xs space-y-2">
                      <div className="flex justify-between items-center">
                        <span className="font-mono-custom text-[10px] text-slate-600">{item.data}</span>
                        <div className="flex items-center gap-1.5">
                          <span className={`text-[10px] font-bold px-1.5 rounded ${item.tipo === "Receita" ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}>
                            {item.tipo === "Receita" ? "Receita" : "Despesa"}
                          </span>
                          <button onClick={() => marcarItemComoJaLancado(index)} title="Já lancei este movimento manualmente — marcar como Já Lançado" className="text-slate-600 hover:text-emerald-600 cursor-pointer">
                            <i className="fa-solid fa-check"></i>
                          </button>
                          <button onClick={() => descartarItemExtraido(index)} title="Remover da lista, sem lançar" className="text-slate-600 hover:text-red-500 cursor-pointer">
                            <i className="fa-solid fa-trash-can"></i>
                          </button>
                        </div>
                      </div>
                      {/* A IA por vezes lê mal a direção de uma transferência
                          (ex: "TRF. P/O <nome>" = Por Ordem de, dinheiro
                          recebido, lido às vezes como Despesa) — este botão
                          corrige isso E já tenta o mesmo cruzamento
                          automático com fração/avisos pendentes usado na
                          extração (matchBankTransactions), em vez de
                          deixar sempre a fração em branco por escolher à
                          mão — só fica vazio se mesmo assim não houver
                          nenhuma correspondência clara. */}
                      <button
                        type="button"
                        onClick={() => {
                          const predioFracoesAtuais = fracoes.filter(f => f.id_predio === predio.id_predio);
                          const predioAvisosPendentesAtuais = avisos.filter(a => a.id_predio === predio.id_predio && a.estado === "Pendente" && avisoPertenceAContaExtrato(a));
                          const [matchUnico] = matchBankTransactions(
                            [{ data: item.data, tipo: "CREDITO", valor: item.valor, descricao: item.descricao }],
                            predioFracoesAtuais,
                            predioAvisosPendentesAtuais
                          );
                          const temFracao = !!matchUnico?.fracao_sugerida_id;
                          setExtractedItems(prev => prev.map((x, i) => i === index ? {
                            ...x,
                            tipo: "Receita",
                            ehPagamentoCondomino: true,
                            id_fornecedor: undefined,
                            fornecedor_nome_sugerido: undefined,
                            fracaoSugeridaId: matchUnico?.fracao_sugerida_id || "",
                            fracaoSugeridaNome: temFracao ? matchUnico!.fracao_sugerida_nome : "?",
                            confiancaFracao: temFracao ? matchUnico!.confianca_percent : 0,
                            motivoCorrespondenciaFracao: temFracao ? matchUnico!.motivo_correspondencia : "corrigido manualmente — sem correspondência automática, escolhe a fração",
                            avisosPendentesIds: matchUnico?.avisos_pendentes_ids || []
                          } : x));
                        }}
                        className="w-full text-[10px] font-bold text-violet-700 hover:text-violet-900 hover:bg-violet-50 border border-violet-200 rounded-lg px-2 py-1 transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                      >
                        <i className="fa-solid fa-rotate"></i> Isto é um pagamento de condómino (corrigir para Receita)
                      </button>
                      <div>
                        <span className="text-[9px] font-bold text-slate-600 uppercase tracking-wider block">Titular / Descritivo do Extrato</span>
                        <p className="font-semibold text-slate-800">{item.descricao}</p>
                        {(item.entidade_credora || item.iban_credor) && (
                          <p className="text-[10px] text-slate-600 font-mono mt-0.5">
                            {item.entidade_credora ? `${item.entidade_credora} ` : ""}{item.iban_credor ? `— IBAN ${item.iban_credor}` : ""}
                          </p>
                        )}
                        {item.tipo === "Receita" ? (
                          // Confiança abaixo do limiar de auto-confirmação
                          // (ex: só o apelido bate certo, cortado pelo banco,
                          // ou só o valor coincide por acaso com outra
                          // fração) — mostra o motivo para o administrador
                          // perceber porquê, e deixa escolher a fração certa
                          // à mão em vez de só oferecer "associar fornecedor"
                          // (que não faz sentido nenhum para uma receita).
                          <div className="mt-1.5 space-y-1">
                            {item.motivoCorrespondenciaFracao && (
                              <p className="text-[10px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-1.5 py-1">
                                💡 {item.motivoCorrespondenciaFracao}
                              </p>
                            )}
                            <label className="text-[9px] font-bold text-amber-600 uppercase block mb-0.5">Escolhe a fração deste pagamento</label>
                            <select
                              className="bg-amber-50 border border-amber-200 text-[10px] rounded px-1.5 py-1 focus:outline-none focus:border-violet-500 w-full"
                              value={item.fracaoSugeridaId || ""}
                              onChange={(e) => {
                                const novaFracao = fracoes.find(f => f.id_fracao === e.target.value);
                                const avisosDaFracaoNova = novaFracao
                                  ? avisos.filter(a => a.id_fracao === novaFracao.id_fracao && a.estado === "Pendente" && avisoPertenceAContaExtrato(a)).sort((a, b) => (a.vencimento || a.data).localeCompare(b.vencimento || b.data))
                                  : [];
                                const avisosPendentesNovos = selecionarAvisosCobertosPeloValor(avisosDaFracaoNova, item.valor).map(a => a.id_aviso);
                                // Mesma verificação da "Fração errada? Corrige" acima — ver
                                // comentário aí (pagamentoJaCobertoPelaFracao).
                                const jaCoberto = novaFracao && pagamentoJaCobertoPelaFracao(novaFracao.id_fracao, item.valor, item.data);
                                setExtractedItems(prev => prev.map((x, i) => i === index ? (jaCoberto ? {
                                  ...x,
                                  jaLancado: true,
                                  descricao: `${x.descricao} — já coberto por movimento(s) existente(s) da Fração ${novaFracao!.fracao_nome}`
                                } : {
                                  ...x,
                                  ehPagamentoCondomino: !!novaFracao,
                                  fracaoSugeridaId: novaFracao?.id_fracao || "",
                                  fracaoSugeridaNome: novaFracao?.fracao_nome || "?",
                                  confiancaFracao: 100,
                                  motivoCorrespondenciaFracao: "corrigido manualmente",
                                  avisosPendentesIds: avisosPendentesNovos
                                }) : x));
                              }}
                            >
                              <option value="">— Escolher fração —</option>
                              {fracoes.filter(f => f.id_predio === predio.id_predio).map(f => (
                                <option key={f.id_fracao} value={f.id_fracao}>{f.fracao_nome} — {f.proprietario?.nome || "sem proprietário"}</option>
                              ))}
                            </select>
                          </div>
                        ) : item.id_fornecedor ? (
                          <div className="flex items-center justify-between gap-2 mt-1">
                            <p className="text-[10px] text-emerald-700 font-bold flex items-center">
                              <i className="fa-solid fa-circle-check mr-1"></i>
                              <span>Fornecedor identificado: {item.fornecedor_nome_sugerido} ({item.metodo_cruzamento === "iban" ? "por IBAN" : item.metodo_cruzamento === "referencia_contrato" ? "por referência de contrato" : "por nome"})</span>
                            </p>
                            {/* O cruzamento automático por vezes erra (ex:
                                referência aprendida por engano de um
                                movimento anterior não relacionado) — sem
                                isto não havia forma nenhuma de corrigir,
                                avançava sempre direto para o fornecedor
                                sugerido. */}
                            <button
                              type="button"
                              onClick={() => setExtractedItems(prev => prev.map((x, i) => i === index ? { ...x, id_fornecedor: undefined, fornecedor_nome_sugerido: undefined, metodo_cruzamento: undefined } : x))}
                              className="text-[9px] text-slate-600 hover:text-red-600 underline cursor-pointer shrink-0"
                            >
                              Errado? Corrigir
                            </button>
                          </div>
                        ) : (
                          <div className="mt-1.5 space-y-1">
                            <label className="text-[9px] font-bold text-amber-600 uppercase block mb-0.5">Sem correspondência — associar fornecedor (opcional)</label>
                            <select
                              id={`extract-forn-select-${index}`}
                              className="bg-amber-50 border border-amber-200 text-[10px] rounded px-1.5 py-1 focus:outline-none focus:border-violet-500 w-full"
                              defaultValue=""
                            >
                              <option value="">— Sem fornecedor associado —</option>
                              {fornecedores.filter(f => f.id_predio === predio.id_predio).map(f => (
                                <option key={f.id_fornecedor} value={f.id_fornecedor}>{f.nome}</option>
                              ))}
                            </select>
                            {/* Nem todos os pagamentos da administração são a
                                um fornecedor com ficha própria (ex: CTT,
                                selos, pequenas despesas avulsas) — em vez de
                                obrigar a escolher da lista ou ficar sem
                                nenhum registo do motivo, permite escrever
                                livremente quem/porquê foi este pagamento. */}
                            <input
                              type="text"
                              id={`extract-forn-motivo-${index}`}
                              placeholder="Ou escreve o motivo/entidade (ex: CTT — cópias de ata)"
                              className="bg-white border border-amber-200 text-[10px] rounded px-1.5 py-1 focus:outline-none focus:border-violet-500 w-full"
                            />
                          </div>
                        )}
                        {/* Anexar logo a fatura/comprovativo real ao
                            lançar, em vez de obrigar a voltar depois a "Ver
                            Detalhe" para o fazer — pedido explícito do
                            administrador ("quero justificar manualmente e
                            adicionar a respetiva fatura"). */}
                        {item.tipo === "Despesa" && (
                          <div className="mt-1.5">
                            <label className="text-[9px] font-bold text-slate-600 uppercase block mb-0.5">Anexar fatura/comprovativo (opcional)</label>
                            <input
                              type="file"
                              id={`extract-fatura-${index}`}
                              accept="application/pdf,image/*"
                              className="text-[10px] w-full"
                            />
                          </div>
                        )}
                      </div>
                      <div className="flex justify-between items-center pt-2 border-t border-slate-100">
                        <span className="font-bold text-slate-800 font-mono-custom text-sm">{item.tipo === "Receita" ? "+" : "-"}{item.valor.toFixed(2)}€</span>
                        <div className="flex items-center space-x-1.5">
                          <span className="text-[10px] text-slate-600 font-semibold">Lança em: <strong className="text-slate-700">{contas.find(c => c.id_conta === contaExtratoId)?.banco}</strong></span>
                          <button
                            onClick={async () => {
                              if (lancandoItemIndex === index) return;
                              setLancandoItemIndex(index);
                              try {
                                // Pagamento de condómino (fração escolhida/sugerida): tem de
                                // passar pelo pipeline real de confirmação — liquidar os
                                // avisos (quotas) correspondentes, gerar o recibo oficial e
                                // enviá-lo por email — em vez de lancarItemExtraido, que só
                                // sabe lançar um movimento genérico (nunca cruzava com as
                                // quotas pendentes nem atualizava o Mapa de Pagamentos,
                                // apesar de a fração e os avisos já virem identificados
                                // aqui em cima). Bug real confirmado em produção.
                                if (item.tipo === "Receita" && item.fracaoSugeridaId) {
                                  await aprovarPagamentoCondomino(item, index);
                                  return;
                                }
                                const fornSel = document.getElementById(`extract-forn-select-${index}`) as HTMLSelectElement | null;
                                const motivoInput = document.getElementById(`extract-forn-motivo-${index}`) as HTMLInputElement | null;
                                const faturaInput = document.getElementById(`extract-fatura-${index}`) as HTMLInputElement | null;
                                await lancarItemExtraido(item, contaExtratoId, fornSel?.value || undefined, true, motivoInput?.value?.trim() || undefined, faturaInput?.files?.[0] || undefined);
                              } finally {
                                setLancandoItemIndex(null);
                              }
                            }}
                            disabled={lancandoItemIndex === index}
                            className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white p-1 rounded transition-colors cursor-pointer"
                            title="Lançar Movimento Validado"
                            aria-label="Lançar Movimento Validado"
                          >
                            <i className="fa-solid fa-plus-circle"></i>
                          </button>
                        </div>
                      </div>
                    </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
          </div>
        </div>
      </div>

      {/* Extratos por conta — cada conta bancária é independente (saldo
          próprio, movimentos próprios), nunca uma vista genérica "tudo
          misturado" por omissão. Pedido explícito, repetido várias vezes:
          "quero um extrato por cada conta, são independentes". Antes só
          havia 1 filtro "Conta" perdido no meio de 7 outros filtros — fácil
          de nunca mexer e ficar sempre a ver tudo junto sem dar por isso. */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
        <div className="px-6 pt-4 flex flex-wrap gap-1.5 border-b border-slate-100">
          {predioContas.map(c => {
            const ativo = filtroExtratoConta === c.id_conta;
            return (
              <button
                key={c.id_conta}
                type="button"
                onClick={() => setFiltroExtratoConta(c.id_conta)}
                className={`px-3 py-2 rounded-t-lg text-xs font-bold transition-colors cursor-pointer flex items-center gap-2 border-b-2 ${ativo ? "bg-emerald-50 text-emerald-800 border-emerald-600" : "text-slate-600 border-transparent hover:bg-slate-50"}`}
              >
                <i className="fa-solid fa-building-columns"></i>
                <span>{c.banco} — {c.tipo}</span>
                <span className={`font-mono-custom ${Number(c.saldo || 0) >= 0 ? "text-emerald-700" : "text-red-600"}`}>{Number(c.saldo || 0).toFixed(2)}€</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setFiltroExtratoConta("TODAS")}
            className={`px-3 py-2 rounded-t-lg text-xs font-bold transition-colors cursor-pointer border-b-2 ${filtroExtratoConta === "TODAS" ? "bg-slate-100 text-slate-800 border-slate-500" : "text-slate-600 border-transparent hover:bg-slate-50"}`}
            title="Ver todas as contas juntas (não recomendado para conciliação — contas têm saldos independentes)"
            aria-label="Ver todas as contas juntas (não recomendado para conciliação — contas têm saldos independentes)"
          >
            Todas as Contas
          </button>
        </div>

        <div className="px-6 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold text-slate-800">
            {filtroExtratoConta === "TODAS" ? "Extrato Consolidado do Condomínio" : `Extrato — ${predioContas.find(c => c.id_conta === filtroExtratoConta)?.banco || ""}`}
          </h3>
          <div className="flex items-center gap-2">
            <span className="text-xs bg-slate-100 text-slate-600 font-semibold px-2.5 py-1 rounded">
              {extratoConsolidadoFiltrado.length} de {predioMovements.length} transaç{predioMovements.length === 1 ? "ão" : "ões"}
            </span>
            <button
              type="button"
              onClick={exportarExtratoParaExcel}
              disabled={extratoConsolidadoFiltrado.length === 0}
              className="flex items-center gap-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 disabled:opacity-40 disabled:cursor-not-allowed px-2.5 py-1.5 rounded-lg text-[10px] font-bold transition-colors cursor-pointer"
              title="Exportar Excel (.xls) com os filtros aplicados"
              aria-label="Exportar Excel (.xls) com os filtros aplicados"
            >
              <i className="fa-solid fa-file-excel"></i> Excel
            </button>
            <button
              type="button"
              onClick={exportarExtratoParaPDFDoc}
              disabled={extratoConsolidadoFiltrado.length === 0}
              className="flex items-center gap-1.5 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 disabled:opacity-40 disabled:cursor-not-allowed px-2.5 py-1.5 rounded-lg text-[10px] font-bold transition-colors cursor-pointer"
              title="Exportar PDF com os filtros aplicados"
              aria-label="Exportar PDF com os filtros aplicados"
            >
              <i className="fa-solid fa-file-pdf"></i> PDF
            </button>
          </div>
        </div>

        {/* Barra de filtros dinâmicos, tipo Excel — só mostram valores que
            existem mesmo nos dados deste prédio. Era uma grid rígida de 9
            colunas iguais — a célula da data (2 campos + separador) nunca
            cabia numa coluna só tão estreita e ficava cortada/fora do ecrã.
            Passa a ser flex-wrap: cada filtro ocupa só a largura que
            precisa e quebra para a linha seguinte sozinho, nunca corta nada. */}
        <div className="px-6 py-3 bg-slate-50/70 border-b border-slate-100 flex flex-wrap gap-2">
          <input
            type="text"
            value={filtroExtratoBusca}
            onChange={e => setFiltroExtratoBusca(e.target.value)}
            placeholder="Pesquisar descrição..."
            className="flex-1 min-w-[160px] border border-slate-200 rounded-lg px-2 py-1.5 text-[11px] focus:outline-emerald-500"
          />
          <select value={filtroExtratoTipo} onChange={e => setFiltroExtratoTipo(e.target.value as any)} className="border border-slate-200 rounded-lg px-1.5 py-1.5 text-[11px] focus:outline-emerald-500">
            <option value="TODOS">Tipo: Todos</option>
            <option value="Receita">Receita</option>
            <option value="Despesa">Despesa</option>
          </select>
          <select value={filtroExtratoCategoria} onChange={e => setFiltroExtratoCategoria(e.target.value)} className="border border-slate-200 rounded-lg px-1.5 py-1.5 text-[11px] focus:outline-emerald-500">
            <option value="TODAS">Categoria: Todas</option>
            {categoriasExtratoDisponiveis.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
          <select value={filtroExtratoFracao} onChange={e => setFiltroExtratoFracao(e.target.value)} className="border border-slate-200 rounded-lg px-1.5 py-1.5 text-[11px] focus:outline-emerald-500">
            <option value="TODAS">Fração: Todas</option>
            {fracoesExtratoDisponiveis.map(f => <option key={f.id_fracao} value={f.id_fracao}>{f.fracao_nome}</option>)}
          </select>
          <select value={filtroExtratoFornecedor} onChange={e => setFiltroExtratoFornecedor(e.target.value)} className="border border-slate-200 rounded-lg px-1.5 py-1.5 text-[11px] focus:outline-emerald-500">
            <option value="TODOS">Fornecedor: Todos</option>
            {fornecedoresExtratoDisponiveis.map(f => <option key={f.id_fornecedor} value={f.id_fornecedor}>{f.nome}</option>)}
          </select>
          <select value={filtroExtratoEstado} onChange={e => setFiltroExtratoEstado(e.target.value as any)} className="border border-slate-200 rounded-lg px-1.5 py-1.5 text-[11px] focus:outline-emerald-500">
            <option value="TODOS">Estado: Todos</option>
            <option value="Justificado">Justificado</option>
            <option value="Por Justificar">Por Justificar</option>
          </select>
          <div className="flex items-center gap-1 shrink-0">
            <input type="date" value={filtroExtratoDataDe} onChange={e => setFiltroExtratoDataDe(e.target.value)} className="border border-slate-200 rounded-lg px-1 py-1.5 text-[10px] focus:outline-emerald-500 w-[118px]" title="Data de" />
            <span className="text-slate-600 text-[10px]">–</span>
            <input type="date" value={filtroExtratoDataAte} onChange={e => setFiltroExtratoDataAte(e.target.value)} className="border border-slate-200 rounded-lg px-1 py-1.5 text-[10px] focus:outline-emerald-500 w-[118px]" title="Data até" />
          </div>
          {(filtroExtratoBusca || filtroExtratoTipo !== "TODOS" || filtroExtratoCategoria !== "TODAS" || filtroExtratoFracao !== "TODAS" || filtroExtratoFornecedor !== "TODOS" || filtroExtratoEstado !== "TODOS" || filtroExtratoDataDe || filtroExtratoDataAte) && (
            <button type="button" onClick={limparFiltrosExtrato} className="text-[10px] text-slate-600 hover:text-red-600 underline cursor-pointer self-center shrink-0">
              Limpar filtros
            </button>
          )}
        </div>

        <div className="divide-y divide-slate-100">
          {extratoConsolidadoFiltrado.length === 0 ? (
            <div className="p-6 text-center text-slate-600 font-medium text-xs">
              {predioMovements.length === 0 ? "Nenhum movimento lançado para este condomínio." : "Nenhum movimento corresponde aos filtros aplicados."}
            </div>
          ) : (
            extratoConsolidadoFiltrado.map(m => {
              const cta = contas.find(c => c.id_conta === m.id_conta);
              const frac = fracoes.find(f => f.id_fracao === m.id_fracao);
              const forn = fornecedores.find(f => f.id_fornecedor === m.id_fornecedor);
              const isCego = m.is_movimento_cego || m.estado === "Movimento Cego / Por Justificar";
              const expandida = linhaExtratoExpandida === m.id_mov;
              return (
                <div key={m.id_mov} className={isCego ? "bg-amber-50/30" : ""}>
                  {/* Cartão compacto — ecrãs estreitos (PWA/telemóvel). A
                      linha original tem demasiados elementos lado a lado
                      (chevron, data, conta, tipo, descrição, estado, clip,
                      valor) para caberem numa só linha num telemóvel; sem
                      espaço nem overflow-x, ficava tudo cortado/invisível.
                      Mesmos dados, mesmo toggle de expandir, só empilhados. */}
                  <button
                    type="button"
                    onClick={() => setLinhaExtratoExpandida(expandida ? null : m.id_mov)}
                    className="sm:hidden w-full text-left px-4 py-3 hover:bg-slate-50/70 transition-colors cursor-pointer text-xs space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={`px-2 py-0.5 rounded font-bold text-[10px] shrink-0 ${m.tipo === 'Receita' ? 'bg-emerald-50 text-emerald-700 border border-emerald-100' : 'bg-red-50 text-red-700 border border-red-100'}`}>
                        {m.tipo}
                      </span>
                      <span className={`font-bold font-mono-custom text-sm shrink-0 ${m.tipo === 'Receita' ? 'text-emerald-600' : 'text-red-600'}`}>
                        {m.tipo === 'Receita' ? '+' : '-'}{m.valor.toFixed(2)}€
                      </span>
                    </div>
                    <p className="text-slate-700 font-medium truncate">{m.descricao}</p>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-custom text-slate-600 text-[10.5px]">{formatDatePT(m.data)}</span>
                      <span
                        className="px-1.5 py-0.5 rounded font-bold text-[9.5px] shrink-0 bg-slate-200 text-slate-800 border border-slate-300 flex items-center gap-1 max-w-[140px]"
                      >
                        <i className="fa-solid fa-building-columns"></i>
                        <span className="truncate">{cta?.banco || "Conta ?"}</span>
                      </span>
                    </div>
                    {isCego && (
                      <span className="text-[9px] bg-red-100 text-red-800 border border-red-200 px-1.5 py-0.5 rounded font-bold inline-block">
                        {m.tipo === "Receita" ? "Por Confirmar" : m.comprovativo_url ? "Aguarda Pagamento" : "Falta Fatura!"}
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => setLinhaExtratoExpandida(expandida ? null : m.id_mov)}
                    className="hidden sm:flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-slate-50/70 transition-colors cursor-pointer text-xs"
                  >
                    <i className={`fa-solid fa-chevron-right text-[9px] text-slate-700 transition-transform ${expandida ? "rotate-90" : ""}`}></i>
                    <span className="font-mono-custom text-slate-700 font-semibold whitespace-nowrap w-[72px] shrink-0">{formatDatePT(m.data)}</span>
                    {/* Conta/banco de origem sempre visível na linha, sem
                        precisar de expandir — pedido explícito: sem isto não
                        dava para perceber a que conta/entidade bancária
                        pertence cada movimento só de relance. */}
                    <span
                      title={cta ? `${cta.banco} — ${cta.tipo}${cta.iban ? ` — ${cta.iban}` : ""}` : "Conta não identificada"}
                      className="px-1.5 py-0.5 rounded font-bold text-[9.5px] shrink-0 bg-slate-200 text-slate-800 border border-slate-300 flex items-center gap-1 max-w-[110px]"
                    >
                      <i className="fa-solid fa-building-columns"></i>
                      <span className="truncate">{cta?.banco || "Conta ?"}</span>
                    </span>
                    <span className={`px-2 py-0.5 rounded font-bold text-[10px] shrink-0 ${m.tipo === 'Receita' ? 'bg-emerald-50 text-emerald-700 border border-emerald-100' : 'bg-red-50 text-red-700 border border-red-100'}`}>
                      {m.tipo}
                    </span>
                    <span className="flex-1 text-slate-700 font-medium truncate">{m.descricao}</span>
                    {isCego ? (
                      <span className="text-[9px] bg-red-100 text-red-800 border border-red-200 px-1.5 py-0.5 rounded font-bold shrink-0">
                        {m.tipo === "Receita" ? "Por Confirmar" : m.comprovativo_url ? "Aguarda Pagamento" : "Falta Fatura!"}
                      </span>
                    ) : m.tipo === "Despesa" && (
                      <span className="text-[9px] bg-emerald-100 text-emerald-800 border border-emerald-200 px-1.5 py-0.5 rounded font-bold shrink-0 flex items-center gap-1">
                        <i className="fa-solid fa-check"></i> Fatura
                      </span>
                    )}
                    {/* Clip visível na própria linha (sem precisar de
                        expandir) quando há mesmo um comprovativo/fatura real
                        anexado — pedido explícito do administrador, para
                        identificar de relance quais movimentos já têm prova
                        documental consultável. Verifica também
                        "comprovativo_url" (fatura anexada automaticamente
                        pelo reconhecimento de email), não só "fotos"
                        (anexos manuais) — sem isto, uma fatura já
                        reconhecida e anexada pelo email parecia sempre em
                        falta. */}
                    {((m.fotos && m.fotos.length > 0) || m.comprovativo_url) && (
                      <a
                        href={(m.fotos && m.fotos[0]) || m.comprovativo_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        title="Ver fatura/comprovativo anexado"
                        aria-label="Ver fatura/comprovativo anexado"
                        className="text-slate-600 hover:text-indigo-600 shrink-0"
                      >
                        <i className="fa-solid fa-paperclip"></i>
                      </a>
                    )}
                    <span className={`font-bold font-mono-custom text-sm shrink-0 ${m.tipo === 'Receita' ? 'text-emerald-600' : 'text-red-600'}`}>
                      {m.tipo === 'Receita' ? '+' : '-'}{m.valor.toFixed(2)}€
                    </span>
                  </button>

                  {expandida && (
                    <div className="px-4 pb-3 pl-9 grid grid-cols-2 sm:grid-cols-4 gap-3 text-[11px] bg-slate-50/60">
                      <div>
                        <span className="block text-slate-600 font-bold uppercase text-[9px]">Banco</span>
                        <span className="text-slate-700">{cta ? `${cta.banco} (${cta.tipo.split(" ")[0]})` : "—"}</span>
                      </div>
                      <div>
                        <span className="block text-slate-600 font-bold uppercase text-[9px]">Categoria</span>
                        <span className="text-slate-700">{formatarCategoriaMovimento(m.categoria)}</span>
                      </div>
                      <div>
                        <span className="block text-slate-600 font-bold uppercase text-[9px]">Fração</span>
                        <span className="text-slate-700">{frac?.fracao_nome || "—"}</span>
                      </div>
                      <div>
                        <span className="block text-slate-600 font-bold uppercase text-[9px]">Fornecedor</span>
                        <span className="text-slate-700">{forn?.nome || "—"}</span>
                      </div>
                      <div>
                        <span className="block text-slate-600 font-bold uppercase text-[9px]">Estado</span>
                        {isCego ? (
                          <span className="text-amber-600 font-bold flex items-center gap-1">
                            <i className="fa-solid fa-triangle-exclamation"></i>
                            {m.comprovativo_url ? "Fatura Recebida, Aguarda Pagamento" : "Por Justificar"}
                          </span>
                        ) : (
                          <span className="text-emerald-600 font-bold flex items-center gap-1"><i className="fa-solid fa-circle-check"></i> Justificado</span>
                        )}
                      </div>
                      {((m.fotos && m.fotos.length > 0) || m.comprovativo_url) && (
                        <div>
                          <span className="block text-slate-600 font-bold uppercase text-[9px] mb-1">Anexos</span>
                          <div className="flex space-x-1">
                            {(m.fotos || []).map((f, i) => {
                              // Um PDF real carregado para o Storage vem como
                              // URL assinado (https://..., não um data URI) —
                              // "data:application/pdf" só apanhava PDFs em
                              // base64. Sem checar a extensão .pdf na própria
                              // URL (ignorando a query string do token),
                              // qualquer fatura anexada via "Anexar Fatura"
                              // tentava renderizar-se como <img>, mostrando o
                              // ícone de imagem partida em vez do PDF.
                              const ehPdf = f.startsWith("data:application/pdf") || /\.pdf(\?|$)/i.test(f);
                              return (
                                <a key={i} href={f} target="_blank" rel="noopener noreferrer" className="h-7 w-7 rounded border border-slate-200 overflow-hidden shrink-0 flex items-center justify-center hover:scale-110 transition-transform bg-white">
                                  {ehPdf ? (
                                    <i className="fa-solid fa-file-pdf text-red-500"></i>
                                  ) : (
                                    <img src={f} alt={`Anexo ${i + 1}`} className="h-full w-full object-cover" referrerPolicy="no-referrer" />
                                  )}
                                </a>
                              );
                            })}
                            {m.comprovativo_url && (
                              <a href={m.comprovativo_url} target="_blank" rel="noopener noreferrer" title="Fatura reconhecida por email" className="h-7 w-7 rounded border border-slate-200 overflow-hidden shrink-0 flex items-center justify-center hover:scale-110 transition-transform bg-white">
                                <i className="fa-solid fa-file-pdf text-red-500"></i>
                              </a>
                            )}
                          </div>
                        </div>
                      )}
                      {(() => {
                        const idPagamentoLinha = m.descricao?.match(/\[pagamento:([^\]]+)\]/)?.[1];
                        const infoMesesLinha = idPagamentoLinha ? pagamentosInfo[idPagamentoLinha] : undefined;
                        if (!infoMesesLinha) return null;
                        return (
                          <div className="col-span-2 sm:col-span-4">
                            <span className="block text-slate-600 font-bold uppercase text-[9px] mb-1">Meses Cobertos</span>
                            <span className="text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1 inline-block">
                              💡 Este pagamento equivale a <strong>{infoMesesLinha.mesesDetectados} meses</strong> da quota ({infoMesesLinha.quotaMensal.toFixed(2)}€/mês) — provavelmente: <strong>{nomesDosMesesCobertos(infoMesesLinha.mesInicioSugerido, infoMesesLinha.mesesDetectados)}</strong>.
                            </span>
                          </div>
                        );
                      })()}
                      <div className="col-span-2 sm:col-span-4 flex justify-between items-center gap-3">
                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            onClick={() => abrirDetalheMov(m)}
                            title="Editar fração, data, descrição ou valor deste movimento"
                            aria-label="Editar fração, data, descrição ou valor deste movimento"
                            className="flex items-center gap-1.5 text-blue-700 hover:text-blue-900 font-bold text-[10px] cursor-pointer"
                          >
                            <i className="fa-solid fa-pen"></i> Editar
                          </button>
                          {!isCego && m.tipo === "Receita" && /\[pagamento:/.test(m.descricao || "") && (
                            <button
                              type="button"
                              disabled={aDesfazerConfirmacaoMovId === m.id_mov}
                              onClick={() => desfazerConfirmacaoPagamento(m)}
                              title="Volta a colocar este pagamento em 'por confirmar' — usa quando ficou mal processado (fração errada, devia ter sido dividido em vários meses, etc.)"
                              aria-label="Volta a colocar este pagamento em 'por confirmar' — usa quando ficou mal processado (fração errada, devia ter sido dividido em vários meses, etc.)"
                              className="flex items-center gap-1.5 text-amber-700 hover:text-amber-900 font-bold text-[10px] cursor-pointer disabled:opacity-50"
                            >
                              <i className={`fa-solid ${aDesfazerConfirmacaoMovId === m.id_mov ? "fa-spinner fa-spin" : "fa-rotate-left"}`}></i> Desfazer Confirmação
                            </button>
                          )}
                          {m.tipo === "Receita" && /\[pagamento:/.test(m.descricao || "") && (
                            <button
                              type="button"
                              disabled={aRecalcularMesesMovId === m.id_mov}
                              onClick={() => recalcularMesesPagamento(m)}
                              title="Verifica outra vez se este valor corresponde a vários meses da quota atual da fração — usa se a quota mudou entretanto e o pagamento não ficou com a opção de dividir"
                              aria-label="Recalcular quantos meses este pagamento cobre com a quota atual da fração"
                              className="flex items-center gap-1.5 text-blue-700 hover:text-blue-900 font-bold text-[10px] cursor-pointer disabled:opacity-50"
                            >
                              <i className={`fa-solid ${aRecalcularMesesMovId === m.id_mov ? "fa-spinner fa-spin" : "fa-calculator"}`}></i> Recalcular Meses
                            </button>
                          )}
                          {isCego && m.tipo === "Despesa" && (
                            <button
                              type="button"
                              onClick={() => { setFundindoCegoId(fundindoCegoId === m.id_mov ? null : m.id_mov); setAlvoFusaoId(""); }}
                              title="Esta fatura já foi paga por outro movimento lançado à parte? Associe aqui manualmente, em vez de ficar duplicada."
                              aria-label="Associar esta fatura pendente a um pagamento já lançado"
                              className="flex items-center gap-1.5 text-violet-700 hover:text-violet-900 font-bold text-[10px] cursor-pointer"
                            >
                              <i className="fa-solid fa-link"></i> Associar a Pagamento Já Lançado
                            </button>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            if (confirm(`Tem a certeza de que deseja eliminar o movimento "${m.descricao}"?`)) {
                              setMovements(prev => prev.filter(x => x.id_mov !== m.id_mov));
                            }
                          }}
                          className="flex items-center gap-1.5 text-red-600 hover:text-red-800 font-bold text-[10px] cursor-pointer ml-auto"
                        >
                          <i className="fa-solid fa-trash-can"></i> Eliminar Movimento
                        </button>
                      </div>
                      {isCego && m.tipo === "Despesa" && fundindoCegoId === m.id_mov && (() => {
                        const candidatos = predioMovements
                          .filter(mv => mv.id_mov !== m.id_mov && mv.tipo === "Despesa" && !mv.is_movimento_cego && mv.estado !== "Movimento Cego / Por Justificar")
                          .sort((a, b) => {
                            const diffA = Math.abs(a.valor - m.valor);
                            const diffB = Math.abs(b.valor - m.valor);
                            if (diffA !== diffB) return diffA - diffB;
                            return Math.abs(new Date(a.data).getTime() - new Date(m.data).getTime()) - Math.abs(new Date(b.data).getTime() - new Date(m.data).getTime());
                          });
                        return (
                          <div className="col-span-2 sm:col-span-4 bg-violet-50 border border-violet-200 rounded-xl p-3 space-y-2">
                            <p className="text-[10px] text-violet-800 font-bold">Escolha o movimento de despesa já lançado que corresponde ao pagamento real desta fatura:</p>
                            {candidatos.length === 0 ? (
                              <p className="text-[10px] text-slate-600 italic">Não há nenhum outro movimento de despesa já justificado para associar.</p>
                            ) : (
                              <select
                                value={alvoFusaoId}
                                onChange={e => setAlvoFusaoId(e.target.value)}
                                className="w-full border border-violet-300 rounded-lg px-2 py-1.5 text-[11px] bg-white text-slate-900"
                              >
                                <option value="">— Escolha o movimento —</option>
                                {candidatos.map(c => (
                                  <option key={c.id_mov} value={c.id_mov}>
                                    {formatDatePT(c.data)} — {c.valor.toFixed(2)}€ — {c.descricao.slice(0, 60)}
                                  </option>
                                ))}
                              </select>
                            )}
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => { setFundindoCegoId(null); setAlvoFusaoId(""); }}
                                className="flex-1 px-2 py-1.5 rounded-lg text-[10px] font-bold bg-white text-slate-700 border border-slate-200 hover:bg-slate-50 cursor-pointer"
                              >
                                Cancelar
                              </button>
                              <button
                                type="button"
                                disabled={!alvoFusaoId || aFundirCego === m.id_mov}
                                onClick={() => fundirMovimentoCegoComPagamento(m, alvoFusaoId)}
                                className="flex-1 px-2 py-1.5 rounded-lg text-[10px] font-bold bg-violet-600 text-white hover:bg-violet-700 disabled:opacity-50 cursor-pointer"
                              >
                                {aFundirCego === m.id_mov ? "A associar..." : "Associar"}
                              </button>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Modal: Receber Quotas / Dívidas de Exercícios Anteriores (Transição) */}
      {modalDividaAnteriorOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-lg w-full shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-150">
            <div className="bg-slate-900 text-white p-5 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-emerald-500/20 text-emerald-400 flex items-center justify-center font-bold">
                  <i className="fa-solid fa-receipt"></i>
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Recebimento de Exercícios Anteriores</h3>
                  <p className="text-[11px] text-slate-600">Regularização de quotas e dívidas transitadas ({predio.nome})</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setModalDividaAnteriorOpen(false)}
                className="text-slate-600 hover:text-white p-1 rounded-lg text-sm"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleRegistarRecebimentoExercicioAnterior} className="p-5 space-y-4 text-xs">
              <div className="bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800/60 p-3 rounded-xl text-[11px] text-emerald-900 dark:text-emerald-300 space-y-1">
                <p className="font-bold flex items-center gap-1.5">
                  <i className="fa-solid fa-circle-info"></i>
                  <span>Como funciona contabilisticamente:</span>
                </p>
                <p className="leading-relaxed">
                  O valor recebido é creditado diretamente na conta bancária selecionada e registado como <strong>"Quotas de Exercícios Anteriores / Dívidas Transitadas"</strong>, sem distorcer o orçamento ordinário do corrente ano. Se existir aviso de débito de transição para esta fração, será automaticamente abatido ou liquidado.
                </p>
              </div>

              <div className="space-y-1">
                <label className="font-bold text-slate-700 dark:text-slate-300 block">Fração Devedora *</label>
                <select
                  required
                  value={dividaFracaoId}
                  onChange={e => {
                    const id = e.target.value;
                    setDividaFracaoId(id);
                    const divida = calcularDividaFracao(id);
                    if (divida > 0) {
                      setDividaValor(divida.toFixed(2));
                    }
                  }}
                  className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl p-2.5 text-xs focus:outline-emerald-500"
                >
                  <option value="">Selecione a fração que efetuou o pagamento...</option>
                  {fracoesComDivida.map(f => {
                    const divida = calcularDividaFracao(f.id_fracao);
                    return (
                      <option key={f.id_fracao} value={f.id_fracao}>
                        Fração {f.fracao_nome || f.id_fracao} - {f.proprietario?.nome || "Sem proprietário"} {divida > 0 ? `(Dívida: ${divida.toFixed(2)}€)` : ''}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-bold text-slate-700 dark:text-slate-300 block">Conta Bancária de Entrada *</label>
                  <select
                    required
                    value={dividaContaDestinoId}
                    onChange={e => setDividaContaDestinoId(e.target.value)}
                    className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl p-2.5 text-xs focus:outline-emerald-500"
                  >
                    <option value="">Selecione a conta...</option>
                    {predioContas.map(c => (
                      <option key={c.id_conta} value={c.id_conta}>
                        {c.banco} ({c.tipo}) - Saldo: {c.saldo?.toFixed(2)}€
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-700 dark:text-slate-300 block">Valor Recebido (€) *</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    value={dividaValor}
                    onChange={e => setDividaValor(e.target.value)}
                    placeholder="0,00"
                    className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl p-2.5 text-xs font-mono font-bold focus:outline-emerald-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-bold text-slate-700 dark:text-slate-300 block">Data do Recebimento</label>
                  <input
                    type="date"
                    required
                    value={dividaData}
                    onChange={e => setDividaData(e.target.value)}
                    className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl p-2.5 text-xs focus:outline-emerald-500"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-700 dark:text-slate-300 block">Ref. Bancária / Comprovativo</label>
                  <input
                    type="text"
                    value={dividaRef}
                    onChange={e => setDividaRef(e.target.value)}
                    placeholder="Ex: TRF nº 891023 ou Cheque"
                    className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl p-2.5 text-xs focus:outline-emerald-500"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="font-bold text-slate-700 dark:text-slate-300 block">Observações Adicionais (Opcional)</label>
                <input
                  type="text"
                  value={dividaObs}
                  onChange={e => setDividaObs(e.target.value)}
                  placeholder="Ex: Acordo de regularização de saldo aprovado em assembleia"
                  className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl p-2.5 text-xs focus:outline-emerald-500"
                />
              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setModalDividaAnteriorOpen(false)}
                  className="px-4 py-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl text-xs font-bold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold shadow-xs transition-all flex items-center gap-1.5 cursor-pointer"
                >
                  <i className="fa-solid fa-check"></i>
                  <span>Registar Entrada & Liquidar Quota</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Registar Fatura por E-mail Manualmente */}
      {manualEmailModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl max-w-md w-full shadow-2xl overflow-hidden animate-in fade-in zoom-in duration-150">
            <div className="bg-slate-900 text-white p-5 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-emerald-500/20 text-emerald-400 flex items-center justify-center font-bold">
                  <i className="fa-solid fa-envelope-open-text"></i>
                </div>
                <div>
                  <h3 className="text-sm font-bold text-white">Registar Fatura de E-mail</h3>
                  <p className="text-[11px] text-slate-600">Entrada manual na caixa de correio do condomínio</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setManualEmailModalOpen(false)}
                className="text-slate-600 hover:text-white p-1 rounded-lg text-sm"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCriarEmailManual} className="p-5 space-y-3.5 text-xs">
              <div className="space-y-1">
                <label className="font-bold text-slate-700 dark:text-slate-300 block">Nome do Fornecedor *</label>
                <input
                  type="text"
                  required
                  value={manualFornecedor}
                  onChange={e => setManualFornecedor(e.target.value)}
                  placeholder="Ex: Elevadores Schindler ou EDP Comercial"
                  className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl p-2.5 text-xs focus:outline-emerald-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="font-bold text-slate-700 dark:text-slate-300 block">E-mail Remetente</label>
                  <input
                    type="email"
                    value={manualSender}
                    onChange={e => setManualSender(e.target.value)}
                    placeholder="faturas@fornecedor.pt"
                    className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl p-2.5 text-xs focus:outline-emerald-500"
                  />
                </div>

                <div className="space-y-1">
                  <label className="font-bold text-slate-700 dark:text-slate-300 block">Valor da Fatura (€) *</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    required
                    value={manualValor}
                    onChange={e => setManualValor(e.target.value)}
                    placeholder="0,00"
                    className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl p-2.5 text-xs font-mono font-bold focus:outline-emerald-500"
                  />
                </div>
              </div>

              <div className="space-y-1">
                <label className="font-bold text-slate-700 dark:text-slate-300 block">Assunto / Descrição do Serviço</label>
                <input
                  type="text"
                  value={manualSubject}
                  onChange={e => setManualSubject(e.target.value)}
                  placeholder="Ex: Fatura Manutenção Preventiva Trimestral"
                  className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl p-2.5 text-xs focus:outline-emerald-500"
                />
              </div>

              <div className="space-y-1">
                <label className="font-bold text-slate-700 dark:text-slate-300 block">Categoria da Despesa</label>
                <select
                  value={manualCategoria}
                  onChange={e => setManualCategoria(e.target.value)}
                  className="w-full border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 rounded-xl p-2.5 text-xs focus:outline-emerald-500"
                >
                  <option value="Manutenção">Manutenção Geral e Elevadores</option>
                  <option value="Eletricidade">Eletricidade</option>
                  <option value="Água">Água</option>
                  <option value="Limpezas">Limpezas</option>
                  <option value="Seguros">Seguros</option>
                  <option value="Inspeções e Certificações">Inspeções e Certificações</option>
                  <option value="Impostos">Impostos</option>
                  <option value="Diversos">Outros / Diversos</option>
                </select>
              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setManualEmailModalOpen(false)}
                  className="px-4 py-2 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl text-xs font-bold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl text-xs font-bold shadow-xs transition-all flex items-center gap-1.5 cursor-pointer"
                >
                  <i className="fa-solid fa-inbox"></i>
                  <span>Colocar na Caixa de Entrada</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
