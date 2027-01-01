import React, { useState, useMemo, useRef } from "react";
import { Predio, Fracao, Aviso, Movimento, LoggedUser, Documento, Conta } from "../types";
import { formatDatePT, formatQuotaReceiptNumber, downloadReceiptPDF, exportarBalanceteMapaAnualXLS, parseValorMonetario, exportToXLS, exportarTabelaParaPDF } from "../utils";
import { FiltroRelatoriosPDFModal } from "./FiltroRelatoriosPDFModal";
import { fetchCaucoesFromSupabase, saveCaucaoToSupabase, registarLogAuditoria, saveAvisosToSupabase, saveContaToSupabase, ajustarSaldoContaReal, saveMovimentoToSupabase } from "../lib/supabaseService";
import { LOGO_HORIZONTAL_BASE64 } from "../assets/logoBase64";

export interface Caucao {
  id_caucao: string;
  id_predio: string;
  id_fracao: string;
  fracao_nome: string;
  titular: string;
  finalidade: "Reserva de Salão de Festas" | "Acesso de Obras e Mudanças" | "Comando de Garagem" | "Chave de Acesso Técnico";
  valor: number;
  data_deposito: string;
  metodo_pagamento: "MBWay" | "Transferência Bancária" | "Numerário" | "Cheque";
  comprovativo_ref?: string;
  estado: "Ativa (Retida)" | "Devolvida" | "Retida (Danos/Penalização)";
  data_resolucao?: string;
  comprovativo_devolucao?: string;
  justificacao_retencao?: string;
  valor_retido?: number;
  valor_devolvido?: number;
}

interface FinanceiroAvancadoProps {
  predio: Predio;
  fracoes: Fracao[];
  avisos?: Aviso[];
  setAvisos?: React.Dispatch<React.SetStateAction<Aviso[]>>;
  movements?: Movimento[];
  movimentos?: Movimento[];
  setMovements?: React.Dispatch<React.SetStateAction<Movimento[]>>;
  setDocumentos?: React.Dispatch<React.SetStateAction<Documento[]>>;
  contas?: Conta[];
  setContas?: React.Dispatch<React.SetStateAction<Conta[]>>;
  loggedUser: LoggedUser;
  activeSubSection?: string;
  initialTab?: string;
  onVoltarRelatorios?: () => void;
}

export function FinanceiroAvancado({
  predio,
  fracoes,
  avisos = [],
  setAvisos,
  movements,
  movimentos,
  setMovements,
  setDocumentos,
  contas = [],
  setContas,
  loggedUser,
  activeSubSection,
  initialTab,
  onVoltarRelatorios
}: FinanceiroAvancadoProps) {
  // Um condómino (proprietário) só pode ver os dados da SUA própria fração —
  // antes, qualquer condómino conseguia escolher no seletor "Fração" e ver a
  // dívida, NIF e histórico de pagamentos de QUALQUER outra fração do
  // prédio, incluindo emitir recibos manuais em nome de outra pessoa.
  const ehCondomino = loggedUser.role === "USER" || loggedUser.role === "INQUILINO";
  const emailLogado = (loggedUser.email || "").trim().toLowerCase();
  const normalizeTab = (t: string | undefined): string => {
    if (!t) return "recibos_manuais";
    if (t === "financeiro_recibos" || t === "recibos_manuais") return "recibos_manuais";
    if (t === "financeiro_relatorios" || t === "relatorio_dividas") return "relatorio_dividas";
    if (t === "financeiro_extratos" || t === "extrato_saldos" || t === "extrato_saldo") return "extrato_saldo";
    if (t === "financeiro_caucoes" || t === "gestao_caucoes") return "gestao_caucoes";
    if (t === "financeiro_mapa_pagamentos" || t === "mapa_pagamentos") return "mapa_pagamentos";
    return t;
  };

  const movList = movements || movimentos || [];
  const rawTab = activeSubSection || initialTab || "recibos_manuais";
  const [localTab, setLocalTab] = useState<string>(normalizeTab(rawTab));

  React.useEffect(() => {
    if (activeSubSection) {
      setLocalTab(normalizeTab(activeSubSection));
    }
  }, [activeSubSection]);

  const currentTab = localTab;
  const [isFiltroRelatoriosOpen, setIsFiltroRelatoriosOpen] = useState(false);
  const predioFracoes = useMemo(() => fracoes.filter(f => f.id_predio === predio.id_predio), [fracoes, predio.id_predio]);
  const predioAvisos = useMemo(() => avisos.filter(a => a.id_predio === predio.id_predio), [avisos, predio.id_predio]);
  const predioContas = useMemo(() => contas.filter(c => c.id_predio === predio.id_predio), [contas, predio.id_predio]);

  // A fração do próprio condómino (por email) — só é usada para o bloquear
  // à sua fração; um ADMIN/EMPRESA_GESTORA continua a escolher livremente.
  const fracaoPropria = useMemo(
    () => predioFracoes.find(f => (f.proprietario?.email || "").trim().toLowerCase() === emailLogado),
    [predioFracoes, emailLogado]
  );

  // Mapa de Pagamentos: grelha fração × mês, tipo Excel — usa sempre os
  // avisos reais já emitidos (nunca inventa valores). Um condómino só vê a
  // sua própria linha, tal como já acontece no Extrato de Dívidas e Saldo.
  const MESES_ABREV = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
  const [mapaTipo, setMapaTipo] = useState<"ordinaria" | "extraordinaria">("ordinaria");
  const [mapaBusca, setMapaBusca] = useState("");
  // Barra de deslocamento horizontal duplicada no topo (além da do fundo,
  // que fica longe de vista numa tabela alta) — sincronizada com a tabela
  // via scrollLeft, para não ter de descer até ao fundo para deslocar.
  const mapaScrollTopoRef = useRef<HTMLDivElement>(null);
  const mapaScrollTabelaRef = useRef<HTMLDivElement>(null);
  const [mapaLarguraTabela, setMapaLarguraTabela] = useState(1400);
  const mapaSincronizarScroll = (origem: "topo" | "tabela") => (e: React.UIEvent<HTMLDivElement>) => {
    const alvo = origem === "topo" ? mapaScrollTabelaRef.current : mapaScrollTopoRef.current;
    if (alvo) alvo.scrollLeft = e.currentTarget.scrollLeft;
  };
  React.useEffect(() => {
    const largura = mapaScrollTabelaRef.current?.scrollWidth;
    if (largura) setMapaLarguraTabela(largura);
  });
  const anosComAvisos = useMemo(() => {
    const anos = new Set<number>();
    predioAvisos.forEach(a => {
      // "data" é a data de EMISSÃO do aviso, não o mês da quota (ver
      // mesReferenciaAviso abaixo) — um aviso emitido em 2026 mas referente
      // a uma quota de 2027 (ex: pagamento adiantado) nunca aparecia aqui,
      // porque só o ano de emissão era contado.
      const d = new Date(a.vencimento || a.data);
      if (!isNaN(d.getTime())) anos.add(d.getFullYear());
    });
    anos.add(new Date().getFullYear());
    return Array.from(anos).sort((a, b) => b - a);
  }, [predioAvisos]);
  const [mapaAno, setMapaAno] = useState<number>(new Date().getFullYear());

  const mapaFracoesVisiveis = useMemo(() => {
    const base = ehCondomino ? (fracaoPropria ? [fracaoPropria] : []) : predioFracoes;
    const buscaLimpa = mapaBusca.trim().toLowerCase();
    const filtradas = buscaLimpa
      ? base.filter(f => f.fracao_nome.toLowerCase().includes(buscaLimpa) || (f.proprietario?.nome || "").toLowerCase().includes(buscaLimpa))
      : base;
    return [...filtradas].sort((a, b) => a.fracao_nome.localeCompare(b.fracao_nome));
  }, [ehCondomino, fracaoPropria, predioFracoes, mapaBusca]);

  // "data" no aviso é a data de EMISSÃO da nota, não o mês da quota — avisos
  // retroativos (emissão em atraso de vários meses) são todos emitidos no
  // mesmo dia, por isso "data" nunca serve para os separar por mês. O mês
  // real está sempre em "vencimento" (dia 8 do mês de referência).
  const mesReferenciaAviso = (a: Aviso): Date => new Date(a.vencimento || a.data);

  // Mostra o mês a vermelho enquanto não houver pagamento e a verde assim
  // que for confirmado — mostra sempre que exista um aviso real (Pago ou
  // Pendente) emitido para esse mês; dívidas avulsas de anos anteriores
  // ("administração anterior", sem 1 mês certo) não entram aqui para não
  // distorcerem a coluna de um mês qualquer.
  // "administração anterior" aparece em dois contextos: dívidas avulsas por
  // pagar (excluir da grelha mensal) e os lançamentos históricos de
  // jan-maio já "liquidados junto da administração anterior" (mostrar como
  // qualquer outro mês pago) — exclui só quando o próprio aviso ainda está
  // Pendente. Usar o campo "estado" em vez de procurar a palavra "liquidad"
  // na descrição: uma dívida de arranque Pendente cuja nota refere que
  // OUTROS meses já foram liquidados (ex: "4 meses já liquidados... restam
  // agosto e setembro") continha a palavra "liquidad" e escapava à
  // exclusão, ficando a colidir com o mês do seu vencimento mesmo sem
  // estar paga — foi exatamente o que aconteceu com a Fração J em Junho.
  const ehDividaAvulsaAnterior = (a: Aviso): boolean =>
    /administra[cç][aã]o anterior/i.test(a.descricao || "") && a.estado !== "Pago";
  const mapaAvisosDoTipoAno = useMemo(() => {
    return predioAvisos.filter(a => {
      if (ehDividaAvulsaAnterior(a)) return false;
      const d = mesReferenciaAviso(a);
      if (isNaN(d.getTime()) || d.getFullYear() !== mapaAno) return false;
      const ehExtra = String(a.tipo || "").includes("Extraordinária");
      return mapaTipo === "extraordinaria" ? ehExtra : !ehExtra;
    });
  }, [predioAvisos, mapaAno, mapaTipo]);

  interface CelulaMapa { valor: number; pendente: number; pago: boolean; idAviso: string }
  interface LinhaMapa { fracao: Fracao; meses: (CelulaMapa | null)[]; total: number; totalAvulsoPendente?: number; nomeExibido: string; periodoExibido?: string; quotaMensal: number | null; quotaMensalIdAviso?: string | null }

  // Quota mensal atual de cada fração — não é recalculada por fórmula (isso
  // já está duplicado em vários sítios do código e facilmente desalinha);
  // usa-se antes o valor do aviso real mais recente já emitido para essa
  // fração/tipo, seja qual for o ano, a fonte mais fiável de "quanto paga".
  const quotaMensalAtualPorFracao = useMemo(() => {
    // Antes ignorava por completo os avisos "pagos adiantadamente" e as
    // "Diferença de Quota" ao procurar o mais recente — bem-intencionado
    // (nenhum dos dois é sozinho "a quota mensal"), mas quando TODOS os
    // avisos de uma fração depois de uma revisão de orçamento são destes
    // dois tipos (ex: fração que pagou vários meses adiantados e depois
    // recebeu as respetivas correções "Diferença de Quota"), a procura
    // caía sempre num aviso regular muito mais antigo, de ANTES da
    // revisão — mostrando a taxa antiga mesmo para frações já a pagar a
    // nova. Em vez de excluir, agrupa por fração+mês (um mês "paga
    // adiantadamente" + a sua "Diferença de Quota" juntos somam o valor
    // total real desse mês) e usa sempre o mês mais recente.
    const porFracaoMes: Record<string, { soma: number; idAviso: string; ts: number }> = {};
    predioAvisos.forEach(a => {
      if (ehDividaAvulsaAnterior(a)) return;
      const ehExtra = String(a.tipo || "").includes("Extraordinária");
      if ((mapaTipo === "extraordinaria") !== ehExtra) return;
      const dAtual = mesReferenciaAviso(a);
      if (isNaN(dAtual.getTime())) return;
      // Quota Extraordinária é um nº finito de prestações de uma obra/projeto
      // aprovado — ao contrário da Ordinária, não "continua" de ano para
      // ano. Sem este filtro, uma obra já terminada (ex: Requalificação do
      // Telhado, última prestação em set/2026) continuava a aparecer como
      // "quota atual" em 2027 e seguintes, só por ser o aviso mais recente
      // de qualquer ano — dando a sensação de haver uma extraordinária em
      // curso quando não há nada aprovado/previsto para esse ano.
      if (mapaTipo === "extraordinaria" && dAtual.getFullYear() !== mapaAno) return;
      const chave = `${a.id_fracao}|${dAtual.getFullYear()}-${dAtual.getMonth()}`;
      const existente = porFracaoMes[chave];
      const desc = String(a.descricao || "");
      // Dentro do mesmo mês, o aviso regular/"paga adiantadamente" manda no
      // id_aviso mostrado (é o que se edita); a "Diferença de Quota" só
      // soma ao valor.
      const ehDiferenca = desc.startsWith("Diferença de Quota");
      if (!existente) {
        porFracaoMes[chave] = { soma: Number(a.valor || 0), idAviso: ehDiferenca ? "" : a.id_aviso, ts: dAtual.getTime() };
      } else {
        existente.soma += Number(a.valor || 0);
        if (!ehDiferenca) existente.idAviso = a.id_aviso;
      }
    });

    const mapa: Record<string, { valor: number; idAviso: string }> = {};
    const maisRecenteTs: Record<string, number> = {};
    Object.entries(porFracaoMes).forEach(([chave, info]) => {
      const idFracao = chave.split("|")[0];
      if (maisRecenteTs[idFracao] === undefined || info.ts > maisRecenteTs[idFracao]) {
        maisRecenteTs[idFracao] = info.ts;
        mapa[idFracao] = { valor: Math.round(info.soma * 100) / 100, idAviso: info.idAviso };
      }
    });
    return mapa;
  }, [predioAvisos, mapaTipo, mapaAno]);

  // Célula em edição identificada por uma chave própria — "quota|<idFracao>"
  // para a coluna de referência, "mes|<idFracao>|<mIdx>" para uma célula de
  // um mês — para não ficar limitado a só um tipo de valor editável na
  // tabela: o administrador tem de poder corrigir qualquer célula sem
  // depender de outra pessoa fazer isso pela base de dados.
  const [editandoCelulaChave, setEditandoCelulaChave] = useState<string | null>(null);
  const [valorQuotaEditado, setValorQuotaEditado] = useState("");
  const ehAdminOuGestor = ["ADMIN", "EMPRESA_GESTORA", "GESTOR"].includes(loggedUser.role);
  const editandoQuotaFracaoId = editandoCelulaChave?.startsWith("quota|") ? editandoCelulaChave.slice(6) : null;

  const handleGuardarValorAviso = async (idAviso: string, novoValor: number, descricaoLog: string) => {
    const avisoOriginal = predioAvisos.find(a => a.id_aviso === idAviso);
    if (!avisoOriginal) return;
    const novoFCR = Math.round(novoValor * 0.1 * 100) / 100;
    const avisoAtualizado = { ...avisoOriginal, valor: novoValor, valor_fundo_reserva: novoFCR };
    const ok = await saveAvisosToSupabase([avisoAtualizado]);
    if (!ok) return alert("❌ Não foi possível gravar a correção no Supabase.");
    setAvisos?.(prev => prev.map(a => a.id_aviso === avisoOriginal.id_aviso ? avisoAtualizado : a));
    registarLogAuditoria("Financeira", "Corrigiu manualmente um valor no Mapa de Pagamentos", predio.id_predio, loggedUser, `${descricaoLog}: novo valor ${novoValor.toFixed(2)} €`);
    setEditandoCelulaChave(null);
    setValorQuotaEditado("");
  };

  // Cria um lançamento novo (Pago) numa célula do Mapa que ainda não tem
  // nenhum aviso — antes só se podia corrigir um valor já existente; uma
  // célula em branco (sem nenhum registo) não tinha forma de ser
  // preenchida diretamente a partir do Mapa, obrigando a ir a outro ecrã.
  const handleCriarValorAviso = async (idFracao: string, mIdx: number, novoValor: number) => {
    const vencimento = `${mapaAno}-${String(mIdx + 1).padStart(2, "0")}-08`;
    const fracao = predioFracoes.find(f => f.id_fracao === idFracao);
    const novoAviso: Aviso = {
      id_aviso: "av-" + Date.now() + "-" + Math.floor(1000 + Math.random() * 9000),
      id_predio: predio.id_predio,
      id_fracao: idFracao,
      tipo: mapaTipo === "extraordinaria" ? "Quota Extraordinária" : "Quota Ordinária",
      data: new Date().toISOString().split("T")[0],
      vencimento,
      descricao: `Quota de Condomínio (Ordinária + Fundo de Reserva) - ${MESES_ABREV[mIdx]}/${mapaAno} (lançamento manual)`,
      valor: novoValor,
      valor_fundo_reserva: Math.round(novoValor * 0.1 * 100) / 100,
      estado: "Pago",
      proprietario_nome: fracao?.proprietario?.nome,
      proprietario_nif: fracao?.proprietario?.nif
    } as Aviso;
    const ok = await saveAvisosToSupabase([novoAviso]);
    if (!ok) return alert("❌ Não foi possível gravar o lançamento no Supabase.");
    setAvisos?.(prev => [...prev, novoAviso]);
    registarLogAuditoria("Financeira", "Criou manualmente um lançamento no Mapa de Pagamentos", predio.id_predio, loggedUser, `${fracao?.fracao_nome} — ${MESES_ABREV[mIdx]}/${mapaAno}: ${novoValor.toFixed(2)} €`);
    setEditandoCelulaChave(null);
    setValorQuotaEditado("");
  };

  const handleGuardarQuotaEditada = async (idFracao: string) => {
    const info = quotaMensalAtualPorFracao[idFracao];
    if (!info) return;
    const novoValor = parseValorMonetario(valorQuotaEditado);
    if (!novoValor || novoValor <= 0) return alert("Indique um valor válido.");
    await handleGuardarValorAviso(info.idAviso, novoValor, `Quota mensal da fração ${idFracao}`);
    setValorQuotaEditado("");
  };

  const mapaLinhasBase = useMemo(() => {
    return mapaFracoesVisiveis.map(f => {
      const avisosFracao = mapaAvisosDoTipoAno.filter(a => a.id_fracao === f.id_fracao);
      const meses: (CelulaMapa | null)[] = MESES_ABREV.map((_, mIdx) => {
        // Pode haver mais do que um aviso para a mesma fração/mês (ex: um
        // pagamento parcial que divide o aviso original em "Pendente" +
        // "Pago"). Escolher só UM aviso (como acontecia antes, com find())
        // perdia por completo o valor do outro. A célula mostra sempre o
        // valor JÁ PAGO desse mês (mesmo que seja só uma parte — ex.: 11,36€
        // de 102,84€), para nunca esconder um pagamento parcial atrás de um
        // simples traço; um mês sem nenhum pagamento continua a mostrar "—".
        // A cor (verde/vermelho) reflete se o mês está totalmente liquidado.
        // A coluna "Total" no fim da linha soma antes o que AINDA FALTA
        // pagar em cada mês (confirmado pelo administrador), nunca o bruto
        // emitido nem o já pago.
        const avisosDoMes = avisosFracao.filter(a => mesReferenciaAviso(a).getMonth() === mIdx);
        if (avisosDoMes.length === 0) return null;
        const valorPagoMes = avisosDoMes.filter(a => a.estado === "Pago").reduce((s, a) => s + (Number(a.valor) || 0), 0);
        const valorPendenteMes = avisosDoMes.filter(a => a.estado !== "Pago").reduce((s, a) => s + (Number(a.valor) || 0), 0);
        const pago = valorPendenteMes <= 0.005;
        const avisoReferencia = avisosDoMes.find(a => a.estado !== "Pago") || avisosDoMes[0];
        return { valor: valorPagoMes, pendente: valorPendenteMes, pago, idAviso: avisoReferencia.id_aviso };
      });
      // Dívidas de arranque "administração anterior" ainda Pendentes — ficam
      // de fora da grelha mensal (ehDividaAvulsaAnterior, não são de 1 só
      // mês certo) mas continuam a ser dívida real da fração; sem as somar
      // aqui também, o "Total" da linha ficava a mostrar bem menos do que a
      // fração deve mesmo (ex.: Fração C apareceu com 66,30€ quando devia
      // 142,86€, por faltar somar os 76,56€ de dívida transitada).
      const totalAvulsoPendente = predioAvisos
        .filter(a => {
          if (a.id_fracao !== f.id_fracao || !ehDividaAvulsaAnterior(a)) return false;
          if (a.estado !== "Pendente" && a.estado !== "Paga Parcialmente") return false;
          const ehExtra = String(a.tipo || "").includes("Extraordinária");
          return mapaTipo === "extraordinaria" ? ehExtra : !ehExtra;
        })
        .reduce((s, a) => s + ((Number(a.valor) || 0) - (Number(a.valor_pago) || 0)), 0);
      // Total da linha = soma do que ainda falta pagar em cada mês (nunca o
      // bruto emitido) + eventuais dívidas de arranque avulsas — uma fração
      // totalmente paga (sem nenhuma dívida transitada) soma sempre 0€ aqui.
      const total = meses.reduce((s, c) => s + (c?.pendente ?? 0), 0) + totalAvulsoPendente;
      const infoQuota = quotaMensalAtualPorFracao[f.id_fracao];
      const quotaMensal = infoQuota?.valor ?? null;
      const quotaMensalIdAviso = infoQuota?.idAviso ?? null;
      return { fracao: f, meses, total, totalAvulsoPendente, quotaMensal, quotaMensalIdAviso };
    });
  }, [mapaFracoesVisiveis, mapaAvisosDoTipoAno, predioAvisos, mapaTipo, quotaMensalAtualPorFracao]);

  // Se o proprietário de uma fração mudou a meio do ano selecionado, os
  // meses pagos antes da transferência não podem continuar atribuídos ao
  // novo proprietário (que ainda nem era dono) — divide-se a linha em duas:
  // o antigo proprietário fica com os meses até à transferência, arrumado
  // ao fundo da tabela como histórico; o novo continua na linha principal,
  // com os meses a partir da transferência.
  const { mapaLinhas, mapaLinhasHistoricas } = useMemo(() => {
    const atuais: LinhaMapa[] = [];
    const historicas: LinhaMapa[] = [];

    mapaLinhasBase.forEach(l => {
      const transferencias = (l.fracao.historico_proprietarios || [])
        .filter(h => h.data_fim && new Date(h.data_fim).getFullYear() === mapaAno)
        .sort((a, b) => new Date(a.data_fim).getTime() - new Date(b.data_fim).getTime());

      if (transferencias.length === 0) {
        atuais.push({ ...l, nomeExibido: l.fracao.proprietario?.nome || "—" });
        return;
      }

      let cursor = 0;
      transferencias.forEach(h => {
        const mesCorte = new Date(h.data_fim!).getMonth();
        const mesesAntigo = l.meses.map((c, i) => (i >= cursor && i <= mesCorte ? c : null));
        // Total desta fatia = o que AINDA FALTA pagar no período deste
        // proprietário (pendente), nunca o que já pagou (valor) — confirmado
        // bug real: a Fração J, dividida por mudança de proprietário, mostrava
        // 151,38€/247,45€ no "Total" (exatamente a soma do que cada um JÁ
        // PAGOU) em vez de 0€/0€ (ambos sem dívida), levando o administrador a
        // crer, por engano, que a fração devia vários meses. A condição de
        // mostrar a linha continua a ser "houve algum pagamento neste
        // período" (mesesAntigo.some), para não esconder o histórico de quem
        // pagou em dia — só o número do Total é que muda de significado.
        const totalAntigo = mesesAntigo.reduce((s, c) => s + (c?.pendente ?? 0), 0);
        if (mesesAntigo.some(c => c && c.valor > 0)) {
          historicas.push({
            fracao: l.fracao,
            meses: mesesAntigo,
            total: totalAntigo,
            nomeExibido: h.proprietario?.nome || "Proprietário Anterior",
            periodoExibido: `até ${new Date(h.data_fim!).toLocaleDateString("pt-PT")}`,
            quotaMensal: l.quotaMensal,
            quotaMensalIdAviso: l.quotaMensalIdAviso
          });
        }
        cursor = mesCorte + 1;
      });

      const mesesAtual = l.meses.map((c, i) => (i >= cursor ? c : null));
      // Idem — pendente do período atual, mais a eventual dívida de arranque
      // avulsa (totalAvulsoPendente), que antes se perdia sempre que havia
      // divisão por mudança de proprietário (só entrava no total quando não
      // havia nenhuma transferência nesse ano).
      const totalAtual = mesesAtual.reduce((s, c) => s + (c?.pendente ?? 0), 0) + (l.totalAvulsoPendente || 0);
      atuais.push({ fracao: l.fracao, meses: mesesAtual, total: totalAtual, totalAvulsoPendente: l.totalAvulsoPendente, nomeExibido: l.fracao.proprietario?.nome || "—", quotaMensal: l.quotaMensal, quotaMensalIdAviso: l.quotaMensalIdAviso });
    });

    return { mapaLinhas: atuais, mapaLinhasHistoricas: historicas };
  }, [mapaLinhasBase, mapaAno]);

  const exportarMapaXLS = () => {
    // "Dívida Transitada" (dívida de arranque/administração anterior, sem
    // mês certo) entra sempre no Total mas nunca aparece na grelha mensal —
    // uma fração sem nenhum aviso de nenhum mês podia mostrar "—" em todos
    // os 12 meses e ainda assim um Total grande, sem nenhuma explicação
    // visível no ficheiro exportado. Mostra-a agora na sua própria coluna.
    const headers = ["Fração", "Piso", "Proprietário", "Período", "Quota Mensal (€)", ...MESES_ABREV.map(m => `${m}/${mapaAno}`), "Dívida Transitada (€)", "Total (€)"];
    const todasAsLinhas = [...mapaLinhas, ...mapaLinhasHistoricas];
    const rows = todasAsLinhas.map(l => [
      l.fracao.fracao_nome,
      l.fracao.piso || "—",
      l.nomeExibido,
      l.periodoExibido || "—",
      l.quotaMensal !== null ? l.quotaMensal.toFixed(2) : "—",
      ...l.meses.map(c => c && c.valor > 0 ? `${c.valor.toFixed(2)} ${c.pago ? "(Pago)" : "(Pago parcial)"}` : "—"),
      (l.totalAvulsoPendente || 0).toFixed(2),
      l.total.toFixed(2)
    ]);
    const nomeTipo = mapaTipo === "extraordinaria" ? "Extraordinarias" : "Ordinarias";
    exportToXLS(`Mapa_Pagamentos_${nomeTipo}_${predio.nome.replace(/\s+/g, "_")}_${mapaAno}`, headers, rows);
  };

  const exportarMapaPDF = () => {
    const colunas = [
      { label: "Fração", largura: 14, alinhamento: "left" as const },
      { label: "Proprietário", largura: 26, alinhamento: "left" as const },
      { label: "Quota", largura: 10, alinhamento: "right" as const },
      ...MESES_ABREV.map(m => ({ label: m, largura: 10, alinhamento: "right" as const })),
      { label: "Total (€)", largura: 14, alinhamento: "right" as const }
    ];
    const todasAsLinhas = [...mapaLinhas, ...mapaLinhasHistoricas];
    const linhas = todasAsLinhas.map(l => [
      l.fracao.fracao_nome,
      l.periodoExibido ? `${l.nomeExibido} (${l.periodoExibido})` : l.nomeExibido,
      l.quotaMensal !== null ? l.quotaMensal.toFixed(2) : "—",
      ...l.meses.map(c => c && c.valor > 0 ? c.valor.toFixed(2) : "—"),
      l.total.toFixed(2)
    ]);
    const nomeTipo = mapaTipo === "extraordinaria" ? "Extraordinárias" : "Ordinárias";
    exportarTabelaParaPDF(
      `Mapa de Pagamentos — Quotas ${nomeTipo}`,
      `Exercício ${mapaAno}`,
      colunas,
      linhas,
      `Mapa_Pagamentos_${nomeTipo}_${mapaAno}`,
      predio.nome
    );
  };

  // Cauções State — carregadas do Supabase (tabela real "caucoes")
  const [caucoes, setCaucoes] = useState<Caucao[]>([]);

  React.useEffect(() => {
    if (!predio.id_predio) return;
    fetchCaucoesFromSupabase(predio.id_predio).then(dados => {
      if (dados) setCaucoes(dados);
    });
  }, [predio.id_predio]);

  // Cauções Form State
  const [cFracaoId, setCFracaoId] = useState("");
  const [cTitular, CTitularSet] = useState("");
  const [cFinalidade, setCFinalidade] = useState<Caucao["finalidade"]>("Reserva de Salão de Festas");
  const [cValor, setCValor] = useState("150.00");
  const [cData, setCData] = useState("2026-08-01");
  const [cMetodo, setCMetodo] = useState<Caucao["metodo_pagamento"]>("MBWay");
  const [cRef, setCRef] = useState("");

  // Retenção/Devolução Modal State
  const [selectedCaucaoId, setSelectedCaucaoId] = useState<string | null>(null);
  const [actionType, setActionType] = useState<"DEVOLVER" | "RETER" | null>(null);
  const [actionValor, setActionValor] = useState("");
  const [actionData, setActionData] = useState("2026-08-06");
  const [actionRef, setActionRef] = useState("");
  const [actionMotivo, setActionMotivo] = useState("");

  const registarNovaCaucao = (e: React.FormEvent) => {
    e.preventDefault();
    const fr = predioFracoes.find(f => f.id_fracao === cFracaoId) || predioFracoes[0];
    if (!fr) return alert("Selecione uma fração válida.");

    const nova: Caucao = {
      id_caucao: "cau-" + Date.now(),
      id_predio: predio.id_predio,
      id_fracao: fr.id_fracao,
      fracao_nome: fr.fracao_nome,
      titular: cTitular || fr.proprietario.nome,
      finalidade: cFinalidade,
      valor: parseValorMonetario(cValor),
      data_deposito: cData,
      metodo_pagamento: cMetodo,
      comprovativo_ref: cRef || "REF-" + Math.floor(Math.random() * 1000000),
      estado: "Ativa (Retida)"
    };

    setCaucoes([nova, ...caucoes]);
    saveCaucaoToSupabase(nova).catch(console.error);
    registarLogAuditoria("Financeira", `Registou uma caução de ${nova.valor.toFixed(2)}€ para "${nova.finalidade}"`, predio.id_predio, loggedUser, `Fração ${nova.fracao_nome} — ${nova.titular}`);
    showToast(`✅ Caução de ${nova.valor}€ registada com sucesso para Fração ${nova.fracao_nome}!`);
    CTitularSet(""); setCRef("");
  };

  const confirmarAcaoCaucao = () => {
    if (!selectedCaucaoId || !actionType) return;

    const alvo = caucoes.find(c => c.id_caucao === selectedCaucaoId);
    if (!alvo) return;

    const atualizada: Caucao = actionType === "DEVOLVER"
      ? {
          ...alvo,
          estado: "Devolvida",
          data_resolucao: actionData,
          comprovativo_devolucao: actionRef || "DEV-" + Math.floor(Math.random() * 100000),
          valor_devolvido: actionValor ? parseValorMonetario(actionValor) : alvo.valor
        }
      : {
          ...alvo,
          estado: "Retida (Danos/Penalização)",
          data_resolucao: actionData,
          valor_retido: actionValor ? parseValorMonetario(actionValor) : alvo.valor,
          justificacao_retencao: actionMotivo || "Danos causados nas instalações comuns durante o período de caução."
        };

    setCaucoes(prev => prev.map(c => c.id_caucao === selectedCaucaoId ? atualizada : c));
    saveCaucaoToSupabase(atualizada).catch(console.error);
    registarLogAuditoria(
      "Financeira",
      actionType === "DEVOLVER" ? `Devolveu a caução de "${alvo.finalidade}"` : `Reteve a caução de "${alvo.finalidade}"`,
      predio.id_predio,
      loggedUser,
      `Fração ${alvo.fracao_nome} — ${alvo.titular}`
    );

    showToast(actionType === "DEVOLVER" ? "✅ Caução devolvida com sucesso!" : "⚠️ Caução retida por danos com registo justificativo.");
    setSelectedCaucaoId(null);
    setActionType(null);
  };

  // Default selected fraction — um condómino arranca sempre bloqueado à
  // própria fração, nunca à primeira da lista.
  const [selectedFracaoId, setSelectedFracaoId] = useState<string>(
    ehCondomino ? (fracaoPropria?.id_fracao || "") : (predioFracoes.length > 0 ? predioFracoes[0].id_fracao : "")
  );

  // --- MANUAL RECEIPT STATE (Recibos Manuais) - Base limpa sem valores fixos de simulação ---
  const [reciboNum, setReciboNum] = useState<string>(() => formatQuotaReceiptNumber(Math.floor(1000 + Math.random() * 9000)));
  const [reciboData, setReciboData] = useState<string>(() => new Date().toISOString().split("T")[0]);
  const [reciboQuotaMensal, setReciboQuotaMensal] = useState<string>(() => {
    // Pré-preenche com o valor da "Quota Ordinária" mais recente emitida para
    // a fração (Gestão de Emissão) — o campo quota_mensal da fração nunca
    // chegou a ser lido/escrito do Supabase em lado nenhum, ficando sempre
    // vazio. Continua totalmente editável antes de emitir o recibo.
    if (predioFracoes.length > 0) {
      const avisosFracao = predioAvisos
        .filter(a => a.id_fracao === predioFracoes[0].id_fracao && a.tipo === "Quota Ordinária")
        .sort((a, b) => (b.data || "").localeCompare(a.data || ""));
      if (avisosFracao[0]?.valor) return Number(avisosFracao[0].valor).toFixed(2);
    }
    return "0.00";
  });
  const [reciboFundoReserva, setReciboFundoReserva] = useState<string>("0.00");
  const [reciboQuotaExtra, setReciboQuotaExtra] = useState<string>("0.00");
  const [reciboMetodo, setReciboMetodo] = useState<string>("Transferência Bancária");
  const [reciboContaId, setReciboContaId] = useState<string>("");
  const [reciboReferencia, setReciboReferencia] = useState<string>("");
  const [reciboObs, setReciboObs] = useState<string>("");
  const [reciboAssinatura, setReciboAssinatura] = useState<string>(`${loggedUser.nome} - Administrador do Condomínio`);

  const reciboValorTotal = useMemo(() => {
    const qm = parseFloat(reciboQuotaMensal.replace(",", ".")) || 0;
    const fr = parseFloat(reciboFundoReserva.replace(",", ".")) || 0;
    const qe = parseFloat(reciboQuotaExtra.replace(",", ".")) || 0;
    return (qm + fr + qe).toFixed(2);
  }, [reciboQuotaMensal, reciboFundoReserva, reciboQuotaExtra]);
  
  // Toast notifications & email modal state
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [emailModal, setEmailModal] = useState<{
    isOpen: boolean;
    recipient: string;
    subject: string;
    bodyText: string;
    docTitle: string;
  }>({
    isOpen: false,
    recipient: "",
    subject: "",
    bodyText: "",
    docTitle: ""
  });

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 4000);
  };

  const openEmailShare = (recipient: string, subject: string, bodyText: string, docTitle: string) => {
    setEmailModal({
      isOpen: true,
      recipient,
      subject,
      bodyText,
      docTitle
    });
  };

  const handleSendEmail = async () => {
    try {
      const resp = await fetch("/api/email?acao=notificar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: emailModal.recipient,
          nomeDestinatario: emailModal.recipient,
          assunto: emailModal.subject || emailModal.docTitle,
          mensagem: (emailModal.bodyText || "").replace(/\n/g, "<br>")
        })
      });
      const resultado = await resp.json();
      if (!resp.ok || !resultado.ok) throw new Error(resultado?.error || "Falha ao enviar email");
      showToast(`✅ Documento "${emailModal.docTitle}" enviado com sucesso por email para ${emailModal.recipient}`);
      setEmailModal(prev => ({ ...prev, isOpen: false }));
    } catch (err: any) {
      showToast(`❌ Erro ao enviar email: ${err?.message || "erro desconhecido"}`);
    }
  };

  // Helper: calculate balance for a fraction (Negative if they have unpaid notices, Positive/Zero if in good standing)
  //
  // Quando um condómino paga um mês adiantado (um comprovativo único
  // dividido por vários meses, tipo "aviso-dividido-...") esse mês fica
  // "Pago" nesse aviso — mas a emissão mensal regular ("Quota de
  // Condomínio... - <mês>/<ano>") cria SEMPRE um segundo aviso para o
  // mesmo mês, que ficava "Pendente" e nunca era removido/conciliado. O
  // relatório de dívidas somava os dois, contando o mesmo mês como dívida
  // mesmo já estando pago — foi assim que a fração P apareceu com 8 avisos
  // pendentes e quase 280€ de "dívida" tendo pago o ano inteiro. Por mês,
  // se já existir um "Pago" a cobrir esse mês, só a eventual "Diferença de
  // Quota" (o acerto real de um aumento entretanto aprovado) conta como
  // dívida — nunca a emissão regular completa do mesmo mês outra vez.
  // Um único aviso pode representar VÁRIOS meses em dívida (dívida inicial
  // da administração anterior, lançada como 1 registo com o valor já
  // multiplicado — ex: "15 meses × 46,13€" — em vez de 1 registo por mês,
  // como a emissão mensal normal faz). Contar sempre "1 aviso = 1 quota"
  // subestimava o nº real de mensalidades em atraso nesses casos (ex:
  // Fração N aparecia com "8 quota(s)" quando o real são 22 meses: 15 da
  // dívida inicial + 6 extraordinárias + o mês corrente). Extrai o número
  // real de meses do próprio texto do aviso quando presente.
  const contarMesesReais = (avisosList: Aviso[]): number =>
    avisosList.reduce((total, a) => {
      const match = String(a.descricao || "").match(/(\d+)\s*mes(?:es)?\s*[x×]/i);
      return total + (match ? parseInt(match[1], 10) : 1);
    }, 0);

  const getPendentesReaisDaFracao = (id_fracao: string): Aviso[] => {
    const avisosFracao = predioAvisos.filter(a => a.id_fracao === id_fracao);
    const porMes: Record<string, Aviso[]> = {};
    const avulsos: Aviso[] = [];
    avisosFracao.forEach(a => {
      if (a.estado !== "Pendente" && a.estado !== "Paga Parcialmente" && a.estado !== "Pago") return;
      const d = mesReferenciaAviso(a);
      if (ehDividaAvulsaAnterior(a) || isNaN(d.getTime())) { avulsos.push(a); return; }
      const key = `${d.getFullYear()}-${d.getMonth()}-${String(a.tipo || "").includes("Extraordinária") ? "extra" : "ord"}`;
      (porMes[key] = porMes[key] || []).push(a);
    });

    const reais: Aviso[] = avulsos.filter(a => a.estado === "Pendente" || a.estado === "Paga Parcialmente");
    Object.values(porMes).forEach(lista => {
      const temPago = lista.some(a => a.estado === "Pago");
      const pendentesDoMes = lista.filter(a => a.estado === "Pendente" || a.estado === "Paga Parcialmente");
      if (temPago) {
        // Só a "Diferença de Quota" ou o saldo remanescente de um pagamento
        // parcial real representam dívida real — a emissão regular completa
        // do mesmo mês é que está duplicada. Um pagamento parcial
        // (GestaoMovimentos.tsx) divide o aviso original num "Pago" (valor
        // recebido) + um "Pendente" terminado em "saldo em dívida após
        // pagamento parcial de X€ em DD-MM-AAAA" — sem esta exceção esse
        // saldo remanescente era descartado como se fosse o duplicado do
        // mês já pago, fazendo desaparecer dívida real (caso real: Fração G
        // perdia 91.48€ de uma quota extraordinária genuinamente em dívida).
        reais.push(...pendentesDoMes.filter(a =>
          String(a.descricao || "").startsWith("Diferença de Quota") ||
          /saldo em d[ií]vida ap[óo]s pagamento parcial/i.test(a.descricao || "")
        ));
      } else {
        reais.push(...pendentesDoMes);
      }
    });
    return reais;
  };

  // Quando um condómino paga um mês adiantado (um comprovativo único
  // dividido por vários meses, tipo "aviso-dividido-...") esse mês fica
  // "Pago" nesse aviso — mas a emissão mensal regular ("Quota de
  // Condomínio... - <mês>/<ano>") cria SEMPRE um segundo aviso para o
  // mesmo mês, que ficava "Pendente" e nunca era removido/conciliado. O
  // relatório de dívidas somava os dois, contando o mesmo mês como dívida
  // mesmo já estando pago — foi assim que a fração P apareceu com 8 avisos
  // pendentes e quase 280€ de "dívida" tendo pago o ano inteiro.
  const getFracaoBalance = (id_fracao: string) => {
    const totalPend = getPendentesReaisDaFracao(id_fracao).reduce((acc, a) => acc + (a.valor - (a.valor_pago || 0)), 0);
    // In condominium terminology, unpaid quotas represent debt (negative balance from condómino perspective)
    return totalPend === 0 ? 0 : -totalPend;
  };

  // Discrimina a dívida pendente por tipo (Quota Ordinária vs Extraordinária)
  // — pedido explícito: os relatórios de dívida enviados por email aos
  // condóminos não podiam continuar a mostrar só um valor único, já que as
  // duas têm origens e contas diferentes (ordinária é a quota mensal
  // normal; extraordinária é obra/fundo pontual aprovado em assembleia).
  const getFracaoDividaPorTipo = (id_fracao: string) => {
    const pendentes = getPendentesReaisDaFracao(id_fracao);
    let ordinaria = 0;
    let extraordinaria = 0;
    pendentes.forEach(a => {
      const valorPend = a.valor - (a.valor_pago || 0);
      if (String(a.tipo || "").includes("Extraordinária")) extraordinaria += valorPend;
      else ordinaria += valorPend;
    });
    return { ordinaria, extraordinaria, total: ordinaria + extraordinaria };
  };

  // Helper: get selected fraction object — para um condómino, ignora sempre
  // selectedFracaoId e usa a própria fração (defesa em profundidade, mesmo
  // que o seletor de fração venha a ficar visível nalgum ponto por engano).
  const selectedFracao = ehCondomino
    ? fracaoPropria
    : (predioFracoes.find(f => f.id_fracao === selectedFracaoId) || predioFracoes[0]);

  // Helper: record manual receipt into movements — persiste mesmo na base
  // de dados (antes só atualizava o estado local: os movimentos
  // desapareciam ao recarregar a página, nunca tinham chegado ao
  // Supabase), fica ligado a uma conta bancária real escolhida pelo
  // administrador (antes usava sempre "conta-1", um id que não existe em
  // nenhum prédio — por isso nunca aparecia no balancete/registo por
  // conta nem creditava saldo nenhum) e credita mesmo o saldo dessa conta.
  const [aRegistarReciboManual, setARegistarReciboManual] = useState(false);
  const handleRegistarReciboManual = async () => {
    if (!selectedFracao) return;
    if (!reciboContaId) {
      alert("Escolha a conta bancária que vai receber este recibo.");
      return;
    }
    const valNum = parseFloat(reciboValorTotal) || 0;
    if (valNum <= 0) {
      alert("Por favor indique valores válidos superiores a 0 €.");
      return;
    }
    const qm = parseFloat(reciboQuotaMensal.replace(",", ".")) || 0;
    const fr = parseFloat(reciboFundoReserva.replace(",", ".")) || 0;
    const qe = parseFloat(reciboQuotaExtra.replace(",", ".")) || 0;

    const novosMovimentos: Movimento[] = [];
    if (qm > 0) {
      novosMovimentos.push({
        id_mov: `mov-manual-qm-${Date.now()}`,
        id_predio: predio.id_predio,
        id_conta: reciboContaId,
        tipo: "Receita",
        categoria: "Quotas Condomínio",
        descricao: `Recibo Manual ${reciboNum} - Quota Mensal - Fração ${selectedFracao.fracao_nome}`,
        valor: qm,
        data: reciboData,
        id_fracao: selectedFracao.id_fracao,
        metodo_pagamento: reciboMetodo
      });
    }
    if (fr > 0) {
      novosMovimentos.push({
        id_mov: `mov-manual-fr-${Date.now()}`,
        id_predio: predio.id_predio,
        id_conta: reciboContaId,
        tipo: "Receita",
        categoria: "Fundo de Reserva",
        descricao: `Recibo Manual ${reciboNum} - Fundo Comum Reserva - Fração ${selectedFracao.fracao_nome}`,
        valor: fr,
        data: reciboData,
        id_fracao: selectedFracao.id_fracao,
        metodo_pagamento: reciboMetodo
      });
    }
    if (qe > 0) {
      novosMovimentos.push({
        id_mov: `mov-manual-qe-${Date.now()}`,
        id_predio: predio.id_predio,
        id_conta: reciboContaId,
        tipo: "Receita",
        categoria: "Quotas Extraordinárias",
        descricao: `Recibo Manual ${reciboNum} - Quota Extra - Fração ${selectedFracao.fracao_nome}`,
        valor: qe,
        data: reciboData,
        id_fracao: selectedFracao.id_fracao,
        metodo_pagamento: reciboMetodo
      });
    }

    if (novosMovimentos.length === 0) return;

    setARegistarReciboManual(true);
    try {
      for (const mov of novosMovimentos) {
        const ok = await saveMovimentoToSupabase({ ...mov, estado: "Justificado" });
        if (!ok) {
          alert("❌ Não foi possível registar o movimento no Supabase. Tente novamente.");
          return;
        }
      }
      if (setMovements) {
        setMovements(prev => [...novosMovimentos, ...prev]);
      }

      // Credita o saldo real da conta escolhida — sem isto, o recibo ficava
      // registado no livro de movimentos mas o saldo da conta nunca subia,
      // desalinhando o Painel de Controlo e o balancete por conta.
      const contaAlvo = predioContas.find(c => c.id_conta === reciboContaId);
      if (contaAlvo) {
        const contaReal = await ajustarSaldoContaReal(contaAlvo.id_conta, valNum);
        if (contaReal) setContas?.(prev => prev.map(c => c.id_conta === contaReal.id_conta ? contaReal : c));
      }

      registarLogAuditoria("Financeira", "Registou um recibo manual", predio.id_predio, loggedUser, `Recibo ${reciboNum} — Fração ${selectedFracao.fracao_nome} (${valNum.toFixed(2)} €, conta ${contaAlvo?.banco || reciboContaId})`);
      showToast(`🎉 Recibo Manual ${reciboNum} registado com ${novosMovimentos.length} movimentos discriminados (€${valNum.toFixed(2)})!`);
    } finally {
      setARegistarReciboManual(false);
    }
  };

  // Print helper for clean document output
  const handlePrintDocument = (docTitle: string, htmlContentId: string) => {
    const el = document.getElementById(htmlContentId);
    if (!el) return;
    const printWin = window.open("", "_blank");
    if (!printWin) {
      alert("Por favor permita janelas pop-up para imprimir ou guardar o PDF.");
      return;
    }
    printWin.document.write(`
      <html>
        <head>
          <title>${docTitle}</title>
          <style>
            @page { size: A4; margin: 20mm; }
            body { font-family: 'Times New Roman', Times, serif; color: #1e293b; font-size: 14px; line-height: 1.6; padding: 10px; }
            .no-print { display: none !important; }
            input, textarea { border: none !important; background: transparent !important; font-family: inherit; font-size: inherit; color: inherit; width: auto; font-weight: inherit; }
            table { width: 100%; border-collapse: collapse; margin-top: 15px; }
            th, td { border: 1px solid #cbd5e1; padding: 8px; text-align: left; }
            th { background-color: #f8fafc; font-weight: bold; }
            .header-box { border-bottom: 2px solid #0f172a; padding-bottom: 12px; margin-bottom: 20px; }
            .text-emerald { color: #059669 !important; }
            .text-red { color: #dc2626 !important; }
          </style>
        </head>
        <body>
          ${el.innerHTML}
        </body>
      </html>
    `);
    printWin.document.close();
    printWin.focus();
    setTimeout(() => {
      printWin.print();
    }, 250);
  };

  return (
    <div className="space-y-6">
      {/* Só nas 3 abas que são "relatórios" vindos da Central de Relatórios
          (nunca em Recibos Manuais ou Gestão de Cauções, que têm o seu
          próprio acesso direto na Área Financeira). */}
      {onVoltarRelatorios && ["relatorio_dividas", "extrato_saldo", "mapa_pagamentos"].includes(currentTab) && (
        <button
          type="button"
          onClick={onVoltarRelatorios}
          className="flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-emerald-700 transition-colors cursor-pointer"
        >
          <i className="fa-solid fa-arrow-left text-[10px]"></i>
          <span>Voltar aos Relatórios</span>
        </button>
      )}
      {/* Toast notification banner */}
      {toastMessage && (
        <div className="fixed bottom-6 right-6 z-50 bg-slate-900 text-white px-5 py-3 rounded-xl shadow-xl border border-slate-700 flex items-center gap-3 animate-fadeIn">
          <i className="fa-solid fa-circle-check text-emerald-400 text-base"></i>
          <span className="text-xs font-semibold">{toastMessage}</span>
        </div>
      )}

      {/* Email Share Modal */}
      {emailModal.isOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl max-w-lg w-full p-6 space-y-4 animate-fadeIn">
            <div className="flex justify-between items-center pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-emerald-100 dark:bg-emerald-900/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center">
                  <i className="fa-solid fa-envelope"></i>
                </div>
                <div>
                  <h3 className="text-sm font-bold text-slate-800 dark:text-white">Partilha Direta por Email</h3>
                  <p className="text-[10px] text-slate-600">Documento: {emailModal.docTitle}</p>
                </div>
              </div>
              <button 
                onClick={() => setEmailModal(prev => ({ ...prev, isOpen: false }))}
                className="text-slate-600 hover:text-slate-600 dark:hover:text-white transition-colors"
              >
                <i className="fa-solid fa-xmark text-lg"></i>
              </button>
            </div>

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-600 mb-1">Destinatário (Email do Condómino)</label>
                <input 
                  type="email" 
                  value={emailModal.recipient} 
                  onChange={e => setEmailModal(prev => ({ ...prev, recipient: e.target.value }))}
                  className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 font-medium text-slate-800 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-600 mb-1">Assunto do Email</label>
                <input 
                  type="text" 
                  value={emailModal.subject} 
                  onChange={e => setEmailModal(prev => ({ ...prev, subject: e.target.value }))}
                  className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 font-medium text-slate-800 dark:text-white"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold uppercase text-slate-600 mb-1">Mensagem Anexa e Pré-visualização do Documento</label>
                <textarea 
                  rows={5}
                  value={emailModal.bodyText}
                  onChange={e => setEmailModal(prev => ({ ...prev, bodyText: e.target.value }))}
                  className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-3 font-mono text-[11px] text-slate-700 dark:text-slate-300"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button 
                onClick={() => setEmailModal(prev => ({ ...prev, isOpen: false }))}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-700 dark:text-slate-400 dark:hover:text-white transition-colors"
              >
                Cancelar
              </button>
              <button 
                onClick={handleSendEmail}
                className="bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-2 rounded-xl text-xs font-bold shadow-sm transition-all flex items-center gap-2 cursor-pointer"
              >
                <i className="fa-solid fa-paper-plane"></i>
                <span>Enviar Email Agora</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Header action bar */}
      <div className="flex justify-end items-center gap-2 no-print">
        <button
          type="button"
          onClick={() => {
            exportarBalanceteMapaAnualXLS(predio, predioFracoes, new Date().getFullYear(), predioAvisos, movList);
            showToast("📊 Balancete / Mapa Anual de 12 Quotas Mensais exportado em Excel (.CSV) com sucesso!");
          }}
          className="px-3.5 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold transition-all cursor-pointer flex items-center gap-2 shadow-xs"
          title="Exportar Balancete e Grelha das 12 Quotas Mensais de todas as Frações em Excel / CSV para Assembleia"
          aria-label="Exportar Balancete e Grelha das 12 Quotas Mensais de todas as Frações em Excel / CSV para Assembleia"
        >
          <img src="/modulos/66-exportacao-financeira.png" alt="Excel" className="h-4 w-4 object-contain" onError={(e) => { e.currentTarget.src = "/marca/18-pdf.png"; }} />
          <span>Exportar Balancete / Mapa Anual (Excel)</span>
        </button>

        <button
          type="button"
          onClick={() => setIsFiltroRelatoriosOpen(true)}
          className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-all cursor-pointer flex items-center gap-2 shadow-xs"
          title="Filtro para exportar relatórios por prédio, por fração ou todas"
          aria-label="Filtro para exportar relatórios por prédio, por fração ou todas"
        >
          <img src="/marca/16-documentos-relatorios.png" alt="Relatórios" className="h-4 w-4 object-contain" onError={(e) => { e.currentTarget.src = "/marca/18-pdf.png"; }} />
          <span>Filtro & Relatórios</span>
        </button>
      </div>

      {/* --- SUBSECTION 1: EMISSÃO DE RECIBOS MANUAIS --- */}
      {(currentTab === "recibos_manuais") && (
        <div className="space-y-6 animate-fadeIn">
          <div className="bg-white dark:bg-[#0f172a] p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
              <div>
                <h2 className="text-base font-black text-slate-800 dark:text-white flex items-center gap-2.5">
                  <span className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center text-sm">
                    <i className="fa-solid fa-receipt"></i>
                  </span>
                  <span>Emissão de Recibos Manuais de Condomínio</span>
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                  Emita e passe recibos manuais com PDF 100% editável, gravação direta na contabilidade e partilha por email com o condómino.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-bold text-slate-600">Selecionar Condómino / Fração:</span>
                <select
                  value={selectedFracaoId}
                  onChange={e => setSelectedFracaoId(e.target.value)}
                  className="bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  {predioFracoes.map(f => (
                    <option key={f.id_fracao} value={f.id_fracao}>
                      Fração "{f.fracao_nome}" ({f.piso}) — {f.proprietario.nome}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
              {/* Left Column: Editable Receipt Config */}
              <div className="lg:col-span-5 space-y-4 bg-slate-50 dark:bg-slate-900/60 p-5 rounded-2xl border border-slate-200 dark:border-slate-800">
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-600 flex items-center gap-2">
                  <i className="fa-solid fa-pen-to-square text-emerald-500"></i>
                  <span>Dados do Recibo (100% Editável)</span>
                </h3>

                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <label className="block text-[10px] font-bold uppercase text-slate-600 mb-1">N.º do Recibo</label>
                    <input
                      type="text"
                      value={reciboNum}
                      onChange={e => setReciboNum(e.target.value)}
                      className="w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 font-mono font-bold text-slate-800 dark:text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase text-slate-600 mb-1">Data de Emissão</label>
                    <input
                      type="text"
                      value={reciboData}
                      onChange={e => setReciboData(e.target.value)}
                      className="w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 font-medium text-slate-800 dark:text-white"
                    />
                  </div>
                </div>

                <div className="bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl border border-slate-200 dark:border-slate-700 space-y-2">
                  <span className="block text-[10px] font-extrabold uppercase text-slate-600 tracking-wider">Discriminação das Quotas (€)</span>
                  <div className="grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <label className="block text-[9px] font-bold text-slate-600 mb-0.5">Quota Mensal (€)</label>
                      <input
                        type="text"
                        value={reciboQuotaMensal}
                        onChange={e => setReciboQuotaMensal(e.target.value)}
                        className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 font-mono font-bold text-slate-800 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[9px] font-bold text-slate-600 mb-0.5">Fundo Reserva (€)</label>
                      <input
                        type="text"
                        value={reciboFundoReserva}
                        onChange={e => setReciboFundoReserva(e.target.value)}
                        className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 font-mono font-bold text-slate-800 dark:text-white"
                      />
                    </div>
                    <div>
                      <label className="block text-[9px] font-bold text-slate-600 mb-0.5">Quota Extra (€)</label>
                      <input
                        type="text"
                        value={reciboQuotaExtra}
                        onChange={e => setReciboQuotaExtra(e.target.value)}
                        className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 font-mono font-bold text-slate-800 dark:text-white"
                      />
                    </div>
                  </div>
                  <div className="flex justify-between items-center pt-1 border-t border-slate-200 dark:border-slate-700 text-xs">
                    <span className="font-bold text-slate-600 text-[10px] uppercase">Total Liquidado:</span>
                    <span className="font-mono font-black text-emerald-600 dark:text-emerald-400 text-sm">€ {reciboValorTotal}</span>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 text-xs">
                  <div>
                    <label className="block text-[10px] font-bold uppercase text-slate-600 mb-1">Método de Pagamento</label>
                    <select
                      value={reciboMetodo}
                      onChange={e => setReciboMetodo(e.target.value)}
                      className="w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 font-medium text-slate-800 dark:text-white"
                    >
                      <option value="Transferência Bancária">Transferência Bancária</option>
                      <option value="Multibanco (Entidade / Referência)">Multibanco (Entidade / Referência)</option>
                      <option value="Débito Direto (SEPA)">Débito Direto (SEPA)</option>
                      <option value="Cheque Bancário">Cheque Bancário</option>
                      <option value="Numerário / Dinheiro">Numerário / Dinheiro</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold uppercase text-slate-600 mb-1">Conta Bancária a Creditar *</label>
                    <select
                      value={reciboContaId}
                      onChange={e => setReciboContaId(e.target.value)}
                      className="w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 font-medium text-slate-800 dark:text-white"
                    >
                      <option value="">— Escolha a conta —</option>
                      {predioContas.map(c => (
                        <option key={c.id_conta} value={c.id_conta}>{c.banco}{c.is_principal ? " (Principal)" : ""} — {c.iban}</option>
                      ))}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-600 mb-1">Período / Referência de Quotas</label>
                  <input
                    type="text"
                    value={reciboReferencia}
                    onChange={e => setReciboReferencia(e.target.value)}
                    className="w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 font-medium text-slate-800 dark:text-white text-xs"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-600 mb-1">Observações e Notas</label>
                  <textarea
                    rows={2}
                    value={reciboObs}
                    onChange={e => setReciboObs(e.target.value)}
                    className="w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg p-2 font-medium text-slate-800 dark:text-white text-xs"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-600 mb-1">Assinatura no Recibo</label>
                  <input
                    type="text"
                    value={reciboAssinatura}
                    onChange={e => setReciboAssinatura(e.target.value)}
                    className="w-full bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2.5 py-1.5 font-medium text-slate-800 dark:text-white text-xs"
                  />
                </div>

                <div className="pt-2">
                  <button
                    onClick={handleRegistarReciboManual}
                    disabled={aRegistarReciboManual}
                    className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-xs py-3 rounded-xl transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60 disabled:cursor-wait"
                  >
                    <i className={`fa-solid ${aRegistarReciboManual ? "fa-spinner fa-spin" : "fa-check-circle"}`}></i>
                    <span>{aRegistarReciboManual ? "A registar..." : "Registar e Guardar no Histórico Financeiro"}</span>
                  </button>
                </div>
              </div>

              {/* Right Column: 100% Editable Printable Receipt Document */}
              <div className="lg:col-span-7 flex flex-col justify-between">
                <div className="flex items-center justify-between mb-3">
                  <span className="text-xs font-bold text-slate-600 dark:text-slate-300 flex items-center gap-2">
                    <i className="fa-solid fa-file-pdf text-red-500"></i>
                    <span>Pré-visualização do Recibo Manual (1 Folha • Campos Interativos)</span>
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => {
                        const qm = parseFloat(reciboQuotaMensal.replace(",", ".")) || 0;
                        const fr = parseFloat(reciboFundoReserva.replace(",", ".")) || 0;
                        const qe = parseFloat(reciboQuotaExtra.replace(",", ".")) || 0;
                        const isExtra = qe > 0 && qm === 0;
                        downloadReceiptPDF({
                          reciboNum: reciboNum,
                          dataPagamento: reciboData,
                          movimentoQuotaMensal: qm > 0 ? `MOV-2026-QM-${reciboNum}` : undefined,
                          movimentoFundoReserva: fr > 0 ? `MOV-2026-FR-${reciboNum}` : undefined,
                          movimentoQuotaExtra: qe > 0 ? `MOV-2026-QE-${reciboNum}` : undefined,
                          buildingName: predio?.nome || "Condomínio",
                          buildingAddress: `${predio?.morada_linha1 || ""} ${predio?.num_porta || ""}, ${predio?.localidade || ""}`,
                          buildingNif: predio?.nif || "500000000",
                          proprietarioNome: selectedFracao?.proprietario?.nome || "Condómino Registado",
                          proprietarioNif: selectedFracao?.proprietario?.nif || "200000000",
                          fracaoIdent: `Fração ${selectedFracao?.fracao_nome || "A"} (${selectedFracao?.piso || "Piso 1"})`,
                          metodoPagamento: reciboMetodo || "Transferência Bancária",
                          quotaMensalVal: qm,
                          fundoReservaVal: fr,
                          quotaExtraVal: qe,
                          isQuotaExtra: isExtra,
                          descricaoQuota: reciboReferencia || "Quota do Condomínio",
                          adminNome: reciboAssinatura || "José Carlos Guerra",
                          adminSignatureBase64: localStorage.getItem("admin_signature_digital") || undefined
                        });

                        if (setDocumentos) {
                          const docAno = reciboData ? reciboData.substring(0, 4) : "2026";
                          const subFolder = isExtra ? "Recibos Quotas extra" : "Recibos";
                          setDocumentos(prev => [
                            ...prev,
                            {
                              id_doc: "doc-rec-manual-" + Math.floor(10000 + Math.random() * 90000),
                              id_predio: predio.id_predio,
                              nome: `Recibo_${reciboNum.replace(/[^a-zA-Z0-9_-]/g, "_")}_Fracao_${selectedFracao?.fracao_nome || "A"}.pdf`,
                              tipo: isExtra ? "Recibo Quotas extra" : "Recibo",
                              data_upload: reciboData || "2026-08-14",
                              tamanho: "320 KB",
                              categoria: "Pasta Paga. Quotas",
                              sub_pasta: subFolder,
                              descricao: `Recibo nº ${reciboNum} - Fração ${selectedFracao?.fracao_nome || "A"} - ${reciboReferencia || "Quota do Condomínio"}`,
                              visibilidade: "Público",
                              autor: loggedUser.nome || "Administração",
                              tema: "Pasta Paga. Quotas",
                              ano: docAno,
                              tipo_arquivo: "documento",
                              relevancia_perfis: ["ADMIN", "EMPRESA_GESTORA", "USER", "CONTABILISTA"]
                            }
                          ]);
                        }
                      }}
                      className="bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded-lg text-xs font-bold shadow-sm transition-all flex items-center gap-1.5 cursor-pointer"
                    >
                      <i className="fa-solid fa-file-pdf"></i>
                      <span>Download Recibo PDF (A5)</span>
                    </button>
                    <button
                      onClick={() => openEmailShare(
                        selectedFracao?.proprietario.email || "condomino@email.pt",
                        `Recibo de Pagamento de Condomínio - ${reciboNum}`,
                        `Exmo(a). Sr(a). ${selectedFracao?.proprietario.nome},\n\nJunto enviamos o respetivo recibo manual nº ${reciboNum} no valor total de ${reciboValorTotal} € referente à fração "${selectedFracao?.fracao_nome}".\n\nA Administração do Condomínio ${predio.nome}`,
                        `Recibo Manual ${reciboNum}`
                      )}
                      className="bg-cyan-600 hover:bg-cyan-700 text-white px-3 py-1.5 rounded-lg text-xs font-bold shadow-sm transition-all flex items-center gap-1.5 cursor-pointer"
                    >
                      <i className="fa-solid fa-envelope"></i>
                      <span>Enviar por Email</span>
                    </button>
                  </div>
                </div>

                {/* Printable Document Box - 100% Identical to Official Quittance Receipt Design */}
                <div 
                  id="receipt-manual-container"
                  className="bg-white text-slate-800 border border-slate-300 rounded-sm p-6 shadow-md text-xs relative overflow-hidden space-y-4"
                >
                  {/* Subtle Background Watermark */}
                  <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-64 opacity-5 pointer-events-none z-0">
                    <img src="/marca/19-marca-dagua-logo-cinza-claro.png" alt="Watermark" className="w-full" />
                  </div>

                  {/* Top Header Row */}
                  <div className="header-box flex justify-between items-stretch gap-4 relative z-10">
                    <div className="bg-[#0c1322] rounded px-3.5 py-2 flex items-center gap-2.5 h-13">
                      <img src="/marca/20-Logotipo Horizontal com fundo.png" alt="CondoManager AI" className="h-9 object-contain" />
                    </div>
                    <div className="bg-[#0b1426] text-white rounded-xs px-4 py-2 text-left min-w-[280px] flex flex-col justify-center">
                      <div className="flex items-center gap-1">
                        <span className="text-[11px] font-black uppercase tracking-wider text-white">RECIBO DE PAGAMENTO Nº:</span>
                        <input
                          type="text"
                          value={reciboNum}
                          onChange={e => setReciboNum(e.target.value)}
                          className="font-mono text-[11px] font-black text-white bg-transparent focus:outline-none w-28"
                        />
                      </div>
                      <div className="text-[9.5px] text-slate-600 mt-0.5">
                        Data de Pagamento: <input 
                          type="text" 
                          value={reciboData} 
                          onChange={e => setReciboData(e.target.value)} 
                          className="w-24 bg-transparent text-slate-200 font-semibold focus:outline-none"
                        />
                      </div>
                      <div className="text-[8.5px] text-slate-600 mt-0.5 truncate max-w-[260px]">
                        Nºs Movimentos: MOV-2026-QM-{reciboNum}, MOV-2026-FR-{reciboNum}...
                      </div>
                    </div>
                  </div>

                  {/* 2 Side-by-Side Boxes */}
                  <div className="grid grid-cols-2 gap-3 relative z-10">
                    <div className="border border-slate-300 rounded-xs p-2.5 bg-white/90">
                      <span className="text-[9px] font-bold uppercase text-sky-600 block">CONDOMÍNIO DO EDIFÍCIO:</span>
                      <p className="text-[12.5px] font-black text-slate-900 uppercase mt-0.5">{predio?.nome || "Condomínio"}</p>
                      <p className="text-[10px] text-slate-700 mt-0.5">Morada: {predio?.morada_linha1 || ""} {predio?.num_porta || ""}, {predio?.localidade || ""}</p>
                      <p className="text-[10px] text-slate-700">NIF do Condomínio: {predio?.nif || "900123456"}</p>
                    </div>
                    <div className="border border-slate-300 rounded-xs p-2.5 bg-white/90">
                      <span className="text-[9px] font-bold uppercase text-sky-600 block">LIQUIDADO POR (PROPRIETÁRIO / FRAÇÃO):</span>
                      <p className="text-[12.5px] font-black text-slate-900 mt-0.5">{selectedFracao?.proprietario.nome || "Ana Silva"}</p>
                      <p className="text-[10px] text-slate-700 mt-0.5">NIF do Proprietário: {selectedFracao?.proprietario.nif || "221230475"}</p>
                      <p className="text-[10px] text-slate-700">Fração: {selectedFracao?.fracao_nome ? `Fração ${selectedFracao.fracao_nome} (${selectedFracao.piso})` : "Fração A (R/C Esq)"}</p>
                      <p className="text-[10px] text-slate-700">Método de Pagamento: {reciboMetodo || "Transferência Bancária"}</p>
                    </div>
                  </div>

                  {/* Discrimination Table in Preview */}
                  <div className="relative z-10 border border-slate-300 rounded-xs overflow-hidden">
                    <table className="w-full text-xs text-left border-collapse">
                      <thead className="bg-[#0b1426] text-[9.5px] uppercase font-bold text-white">
                        <tr>
                          <th className="p-2 w-[26%]">Nº MOVIMENTO</th>
                          <th className="p-2 w-[44%]">DESCRITIVO DO CONCEITO / QUOTA</th>
                          <th className="p-2 w-[18%]">CATEGORIA</th>
                          <th className="p-2 text-right w-[12%]">VALOR (€)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 bg-white">
                        {parseFloat(reciboQuotaMensal) > 0 && (
                          <tr>
                            <td className="p-2 font-mono text-[10px] font-bold text-slate-800">MOV-2026-QM-{reciboNum}</td>
                            <td className="p-2 font-normal text-slate-800">{reciboReferencia || "Quota Ordinária de Julho 2026"}</td>
                            <td className="p-2 text-[9.5px] font-bold text-teal-600 uppercase">QUOTA MENSAL</td>
                            <td className="p-2 text-right font-mono font-bold text-slate-900">{parseFloat(reciboQuotaMensal).toFixed(2)} €</td>
                          </tr>
                        )}
                        {parseFloat(reciboFundoReserva) > 0 && (
                          <tr>
                            <td className="p-2 font-mono text-[10px] font-bold text-slate-800">MOV-2026-FR-{reciboNum}</td>
                            <td className="p-2 font-normal text-slate-800">Fundo Comum de Reserva (10% Legal)</td>
                            <td className="p-2 text-[9.5px] font-bold text-amber-700 uppercase">FUNDO RESERVA</td>
                            <td className="p-2 text-right font-mono font-bold text-slate-900">{parseFloat(reciboFundoReserva).toFixed(2)} €</td>
                          </tr>
                        )}
                        {parseFloat(reciboQuotaExtra) > 0 && (
                          <tr>
                            <td className="p-2 font-mono text-[10px] font-bold text-slate-800">MOV-2026-QE-{reciboNum}</td>
                            <td className="p-2 font-normal text-slate-800">Quota Extraordinária</td>
                            <td className="p-2 text-[9.5px] font-bold text-rose-700 uppercase">QUOTA EXTRA</td>
                            <td className="p-2 text-right font-mono font-bold text-slate-900">{parseFloat(reciboQuotaExtra).toFixed(2)} €</td>
                          </tr>
                        )}
                      </tbody>
                    </table>

                    {/* Total Sub-bar */}
                    <div className="bg-[#f8fafc] border-t border-slate-300 p-2 px-3 flex justify-between items-center text-xs">
                      <div className="text-[10px] text-slate-600">Isento de I.V.A. nos termos do artº 9º do nº21 do CIVA</div>
                      <div className="text-[12px] font-black text-teal-700">
                        <span className="text-slate-900 mr-1">TOTAL DO RECIBO:</span> {reciboValorTotal} €
                      </div>
                    </div>
                  </div>

                  {/* Quittance Legal Note */}
                  <div className="text-[8.5px] text-slate-600 relative z-10">
                    O presente documento serve de comprovativo oficial de pagamento para todos os efeitos legais, comprovando a liquidação dos valores discriminados por movimento na conta do condomínio.
                  </div>

                  {/* Signatures & Authenticity Footer */}
                  <div className="pt-4 flex justify-between items-end text-xs relative z-10">
                    <div className="text-slate-600 text-[8.5px]">
                      Emitido via CondoManager AI • Documento nº {reciboNum} • Autenticidade Digital Garantida
                    </div>
                    <div className="text-center min-w-[240px]">
                      <p className="text-[9.5px] uppercase font-black text-slate-900 mb-2">A ADMINISTRAÇÃO DO CONDOMÍNIO</p>
                      
                      {/* Assinatura digital do gestor ou nome do administrador em caso de ausência */}
                      {localStorage.getItem("admin_signature_digital") || localStorage.getItem("assinatura_admin_base64") ? (
                        <div className="flex flex-col items-center justify-center my-1">
                          <img 
                            src={localStorage.getItem("admin_signature_digital") || localStorage.getItem("assinatura_admin_base64") || ""} 
                            alt="Assinatura Digital" 
                            className="h-9 max-w-[160px] object-contain"
                          />
                          <p className="text-[8px] text-emerald-700 font-bold tracking-tight">✓ Assinado Digitalmente: {reciboAssinatura || "José Carlos Guerra (Administrador)"}</p>
                        </div>
                      ) : (
                        <div className="pt-1">
                          <div className="w-[200px] border-b border-slate-300 mx-auto mb-1"></div>
                          <input
                            type="text"
                            value={reciboAssinatura}
                            onChange={e => setReciboAssinatura(e.target.value)}
                            placeholder="Nome do Administrador"
                            className="text-[9.5px] font-bold text-slate-700 text-center bg-transparent focus:outline-none w-full"
                          />
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* --- SUBSECTION 1.5: GESTÃO DE CAUÇÕES --- */}
      {currentTab === "gestao_caucoes" && (
        <div className="space-y-6 animate-fadeIn">
          {/* Action Modal for Devolução / Retenção */}
          {selectedCaucaoId && actionType && (
            <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4">
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl max-w-md w-full p-6 space-y-4 animate-fadeIn">
                <div className="flex justify-between items-center pb-3 border-b border-slate-100 dark:border-slate-800">
                  <h3 className="text-sm font-bold text-slate-800 dark:text-white flex items-center gap-2">
                    <i className={`fa-solid ${actionType === "DEVOLVER" ? "fa-hand-holding-dollar text-emerald-500" : "fa-gavel text-red-500"}`}></i>
                    <span>{actionType === "DEVOLVER" ? "Devolução de Caução" : "Retenção de Caução por Danos"}</span>
                  </h3>
                  <button onClick={() => { setSelectedCaucaoId(null); setActionType(null); }} className="text-slate-600 hover:text-slate-600">
                    <i className="fa-solid fa-xmark"></i>
                  </button>
                </div>

                <div className="space-y-3 text-xs">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">Valor do Montante (€)</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={actionValor}
                      onChange={e => setActionValor(e.target.value)}
                      className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 font-mono font-bold"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">Data da Operação</label>
                    <input
                      type="date"
                      value={actionData}
                      onChange={e => setActionData(e.target.value)}
                      className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 font-medium"
                    />
                  </div>
                  {actionType === "DEVOLVER" ? (
                    <div>
                      <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">Comprovativo / Ref. Devolução</label>
                      <input
                        type="text"
                        placeholder="Ex: TRF-DEV-992120"
                        value={actionRef}
                        onChange={e => setActionRef(e.target.value)}
                        className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 font-medium"
                      />
                    </div>
                  ) : (
                    <div>
                      <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">Justificação dos Danos / Penalização *</label>
                      <textarea
                        rows={3}
                        placeholder="Descreva detalhadamente os danos causados nas áreas comuns ou violação do regulamento..."
                        value={actionMotivo}
                        onChange={e => setActionMotivo(e.target.value)}
                        className="w-full bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg p-3 font-medium"
                      />
                    </div>
                  )}
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button onClick={() => { setSelectedCaucaoId(null); setActionType(null); }} className="px-3 py-1.5 text-xs text-slate-600 font-bold">
                    Cancelar
                  </button>
                  <button
                    onClick={confirmarAcaoCaucao}
                    className={`px-4 py-2 text-xs font-bold text-white rounded-xl shadow-sm ${actionType === "DEVOLVER" ? "bg-emerald-600 hover:bg-emerald-700" : "bg-red-600 hover:bg-red-700"}`}
                  >
                    Confirmar {actionType === "DEVOLVER" ? "Devolução" : "Retenção"}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Stats Header */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="bg-white dark:bg-[#0f172a] p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
              <div>
                <span className="text-[10px] font-bold uppercase text-slate-600 block">Cauções Ativas (Em Custódia)</span>
                <span className="text-xl font-black text-amber-600 dark:text-amber-400 font-mono">
                  €{caucoes.filter(c => c.estado === "Ativa (Retida)").reduce((a, b) => a + b.valor, 0).toFixed(2)}
                </span>
              </div>
              <div className="w-10 h-10 rounded-xl bg-amber-500/10 text-amber-600 dark:text-amber-400 flex items-center justify-center text-lg">
                <i className="fa-solid fa-vault"></i>
              </div>
            </div>

            <div className="bg-white dark:bg-[#0f172a] p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
              <div>
                <span className="text-[10px] font-bold uppercase text-slate-600 block">Total Devolvido a Condóminos</span>
                <span className="text-xl font-black text-emerald-600 dark:text-emerald-400 font-mono">
                  €{caucoes.filter(c => c.estado === "Devolvida").reduce((a, b) => a + (b.valor_devolvido || b.valor), 0).toFixed(2)}
                </span>
              </div>
              <div className="w-10 h-10 rounded-xl bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center text-lg">
                <i className="fa-solid fa-hand-holding-dollar"></i>
              </div>
            </div>

            <div className="bg-white dark:bg-[#0f172a] p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex items-center justify-between">
              <div>
                <span className="text-[10px] font-bold uppercase text-slate-600 block">Total Retido (Reparação de Danos)</span>
                <span className="text-xl font-black text-red-600 dark:text-red-400 font-mono">
                  €{caucoes.filter(c => c.estado === "Retida (Danos/Penalização)").reduce((a, b) => a + (b.valor_retido || b.valor), 0).toFixed(2)}
                </span>
              </div>
              <div className="w-10 h-10 rounded-xl bg-red-500/10 text-red-600 dark:text-red-400 flex items-center justify-center text-lg">
                <i className="fa-solid fa-gavel"></i>
              </div>
            </div>
          </div>

          {/* Form and List Grid */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Form column */}
            <div className="lg:col-span-4 bg-white dark:bg-[#0f172a] p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
              <h3 className="text-xs font-black uppercase text-slate-800 dark:text-white flex items-center gap-2">
                <i className="fa-solid fa-plus-circle text-amber-500"></i>
                <span>Registar Nova Caução</span>
              </h3>

              <form onSubmit={registarNovaCaucao} className="space-y-3 text-xs">
                <div>
                  <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">Fração *</label>
                  <select
                    required
                    value={cFracaoId}
                    onChange={e => setCFracaoId(e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 font-bold"
                  >
                    <option value="">-- Selecionar Fração --</option>
                    {predioFracoes.map(f => (
                      <option key={f.id_fracao} value={f.id_fracao}>
                        Fração {f.fracao_nome} ({f.proprietario.nome})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">Titular / Requerente</label>
                  <input
                    type="text"
                    placeholder="Nome do condómino ou empresa..."
                    value={cTitular}
                    onChange={e => CTitularSet(e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 font-medium"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">Finalidade da Caução *</label>
                  <select
                    value={cFinalidade}
                    onChange={e => setCFinalidade(e.target.value as any)}
                    className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 font-medium"
                  >
                    <option value="Reserva de Salão de Festas">Reserva de Salão de Festas</option>
                    <option value="Acesso de Obras e Mudanças">Acesso de Obras e Mudanças</option>
                    <option value="Comando de Garagem">Comando de Garagem</option>
                    <option value="Chave de Acesso Técnico">Chave de Acesso Técnico</option>
                  </select>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">Valor (€) *</label>
                    <input
                      type="text"
                      inputMode="decimal"
                      required
                      value={cValor}
                      onChange={e => setCValor(e.target.value)}
                      className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 font-mono font-bold"
                    />
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">Data Depósito *</label>
                    <input
                      type="date"
                      required
                      value={cData}
                      onChange={e => setCData(e.target.value)}
                      className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 font-medium"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">Método *</label>
                    <select
                      value={cMetodo}
                      onChange={e => setCMetodo(e.target.value as any)}
                      className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 font-medium"
                    >
                      <option value="MBWay">MBWay</option>
                      <option value="Transferência Bancária">Transferência Bancária</option>
                      <option value="Numerário">Numerário</option>
                      <option value="Cheque">Cheque</option>
                    </select>
                  </div>

                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 uppercase mb-1">Ref. Comprovativo</label>
                    <input
                      type="text"
                      placeholder="Ex: MBW-12345"
                      value={cRef}
                      onChange={e => setCRef(e.target.value)}
                      className="w-full bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg px-3 py-2 font-mono"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  className="w-full bg-amber-600 hover:bg-amber-700 text-white font-extrabold text-xs py-2.5 rounded-xl transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer mt-2"
                >
                  <i className="fa-solid fa-vault"></i>
                  <span>Registar Caução</span>
                </button>
              </form>
            </div>

            {/* List column */}
            <div className="lg:col-span-8 bg-white dark:bg-[#0f172a] p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
              <div className="flex justify-between items-center">
                <h3 className="text-xs font-black uppercase text-slate-800 dark:text-white flex items-center gap-2">
                  <i className="fa-solid fa-list-check text-amber-500"></i>
                  <span>Histórico de Cauções do Condomínio ({caucoes.length})</span>
                </h3>
              </div>

              <div className="space-y-3">
                {caucoes.map(c => (
                  <div
                    key={c.id_caucao}
                    className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50 flex flex-col md:flex-row justify-between items-start md:items-center gap-3"
                  >
                    <div className="space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-extrabold text-slate-800 dark:text-white text-xs">Fração {c.fracao_nome}</span>
                        <span className="text-[10px] font-bold bg-slate-200 dark:bg-slate-800 text-slate-600 dark:text-slate-300 px-2 py-0.5 rounded">
                          {c.finalidade}
                        </span>
                        <span className={`text-[9px] font-extrabold px-2 py-0.5 rounded-full ${
                          c.estado === "Ativa (Retida)"
                            ? "bg-amber-100 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300 border border-amber-300"
                            : c.estado === "Devolvida"
                            ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-300"
                            : "bg-red-100 text-red-800 dark:bg-red-950/40 dark:text-red-300 border border-red-300"
                        }`}>
                          {c.estado}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-600 font-medium">
                        Titular: <strong>{c.titular}</strong> • Depósito em: <strong>{c.data_deposito}</strong> ({c.metodo_pagamento})
                      </p>
                      {c.justificacao_retencao && (
                        <p className="text-[10px] text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-950/30 p-2 rounded border border-red-200 dark:border-red-900/40">
                          <strong>Motivo Retenção:</strong> {c.justificacao_retencao}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-4 shrink-0 self-end md:self-auto">
                      <div className="text-right">
                        <span className="text-sm font-black text-slate-800 dark:text-white font-mono block">
                          €{c.valor.toFixed(2)}
                        </span>
                        <span className="text-[10px] text-slate-600 font-mono block">Ref: {c.comprovativo_ref || "N/A"}</span>
                      </div>

                      {c.estado === "Ativa (Retida)" && (
                        <div className="flex gap-1.5">
                          <button
                            onClick={() => {
                              setSelectedCaucaoId(c.id_caucao);
                              setActionType("DEVOLVER");
                              setActionValor(c.valor.toString());
                            }}
                            className="bg-emerald-50 hover:bg-emerald-100 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1"
                          >
                            <i className="fa-solid fa-hand-holding-dollar"></i>
                            <span>Devolver</span>
                          </button>
                          <button
                            onClick={() => {
                              setSelectedCaucaoId(c.id_caucao);
                              setActionType("RETER");
                              setActionValor(c.valor.toString());
                            }}
                            className="bg-red-50 hover:bg-red-100 text-red-700 dark:bg-red-950/40 dark:text-red-300 border border-red-200 dark:border-red-800 px-2.5 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1"
                          >
                            <i className="fa-solid fa-gavel"></i>
                            <span>Reter</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
      {currentTab === "relatorio_dividas" && (
        <div className="space-y-6 animate-fadeIn">
          <div className="bg-white dark:bg-[#0f172a] p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-6">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-black text-slate-800 dark:text-white flex items-center gap-2.5">
                  <span className="w-8 h-8 rounded-lg bg-red-500/10 text-red-600 dark:text-red-400 flex items-center justify-center text-sm">
                    <i className="fa-solid fa-chart-pie"></i>
                  </span>
                  <span>Relatórios de Dívidas (Visão Pro Condomínio & Por Condómino)</span>
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                  Visão global consolidada para o edifício e segmentação individual por cada fração, com exportação PDF editável e notificação por email.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => handlePrintDocument("Relatorio_Dividas_Condominio", "report-dividas-container")}
                  className="bg-red-600 hover:bg-red-700 text-white px-3.5 py-2 rounded-xl text-xs font-bold shadow-sm transition-all flex items-center gap-2 cursor-pointer"
                >
                  <i className="fa-solid fa-file-pdf"></i>
                  <span>Download Relatório PDF</span>
                </button>
                <button
                  onClick={() => {
                    const totalOrdinaria = predioFracoes.reduce((s, f) => s + getFracaoDividaPorTipo(f.id_fracao).ordinaria, 0);
                    const totalExtraordinaria = predioFracoes.reduce((s, f) => s + getFracaoDividaPorTipo(f.id_fracao).extraordinaria, 0);
                    openEmailShare(
                      "administracao@condomanager.pt",
                      `Relatório de Dívidas - Edifício ${predio.nome}`,
                      `Junto enviamos o relatório global de dívidas de quotas do edifício ${predio.nome} atualizado à data corrente, discriminado por tipo de quota:\n\n- Total Quota Ordinária em dívida: € ${totalOrdinaria.toFixed(2)}\n- Total Quota Extraordinária em dívida: € ${totalExtraordinaria.toFixed(2)}\n- Total em Incumprimento no Edifício: € ${(totalOrdinaria + totalExtraordinaria).toFixed(2)}`,
                      `Relatório Dívidas ${predio.nome}`
                    );
                  }}
                  className="bg-cyan-600 hover:bg-cyan-700 text-white px-3.5 py-2 rounded-xl text-xs font-bold shadow-sm transition-all flex items-center gap-2 cursor-pointer"
                >
                  <i className="fa-solid fa-envelope"></i>
                  <span>Partilhar Relatório por Email</span>
                </button>
              </div>
            </div>

            {/* KPI Summary Banner (Visão Pro Condomínio) */}
            <div id="report-dividas-container" className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
                <div className="p-4 rounded-2xl bg-red-50 dark:bg-red-950/20 border border-red-200 dark:border-red-900/40">
                  <span className="text-[10px] font-bold uppercase text-red-700 dark:text-red-400 block">
                    Total em Dívida no Edifício
                  </span>
                  <div className="text-xl font-black text-red-600 dark:text-red-400 mt-1 font-mono">
                    € {predioFracoes.reduce((s, f) => s + Math.abs(Math.min(0, getFracaoBalance(f.id_fracao))), 0).toFixed(2)}
                  </div>
                  <span className="text-[10px] text-red-500 mt-1 block">Visão Pro Condomínio</span>
                </div>

                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <span className="text-[10px] font-bold uppercase text-slate-600 block">
                    Frações em Incumprimento
                  </span>
                  <div className="text-xl font-black text-slate-800 dark:text-white mt-1 font-mono">
                    {predioFracoes.filter(f => getFracaoBalance(f.id_fracao) < 0).length} / {predioFracoes.length}
                  </div>
                  <span className="text-[10px] text-slate-600 mt-1 block">Com avisos pendentes</span>
                </div>

                <div className="p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900/40">
                  <span className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400 block">
                    Frações Com Contas em Dia
                  </span>
                  <div className="text-xl font-black text-emerald-600 dark:text-emerald-400 mt-1 font-mono">
                    {predioFracoes.filter(f => getFracaoBalance(f.id_fracao) >= 0).length}
                  </div>
                  <span className="text-[10px] text-emerald-500 mt-1 block">Regularizados</span>
                </div>

                <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <span className="text-[10px] font-bold uppercase text-slate-600 block">
                    Taxa de Adimplência
                  </span>
                  <div className="text-xl font-black text-cyan-600 dark:text-cyan-400 mt-1 font-mono">
                    {predioFracoes.length > 0 
                      ? Math.round((predioFracoes.filter(f => getFracaoBalance(f.id_fracao) >= 0).length / predioFracoes.length) * 100) 
                      : 100}%
                  </div>
                  <span className="text-[10px] text-slate-600 mt-1 block">Índice global de cobrança</span>
                </div>
              </div>

              {/* Segmented Table by Condómino */}
              <div className="space-y-3">
                <h3 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-slate-400">
                  Segmentação por Condómino / Fração Autónoma
                </h3>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 dark:border-slate-800 text-[10px] font-bold uppercase text-slate-600 bg-slate-50 dark:bg-slate-900">
                        <th className="py-3 px-4">Fração & Piso</th>
                        <th className="py-3 px-4">Condómino / Proprietário</th>
                        <th className="py-3 px-4">NIF</th>
                        <th className="py-3 px-4">Avisos Pendentes</th>
                        <th className="py-3 px-4">Saldo do Condómino (UI Regra)</th>
                        <th className="py-3 px-4">Estado Legal</th>
                        <th className="py-3 px-4 text-right">Ação Direta</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {predioFracoes.map(frac => {
                        const bal = getFracaoBalance(frac.id_fracao);
                        const isGoodStanding = bal >= 0;
                        const pendCount = contarMesesReais(getPendentesReaisDaFracao(frac.id_fracao));
                        const dividaPorTipo = getFracaoDividaPorTipo(frac.id_fracao);
                        const abrirRelatorioFracao = () => {
                          setSelectedFracaoId(frac.id_fracao);
                          setLocalTab("extrato_saldo");
                        };
                        return (
                          <tr
                            key={frac.id_fracao}
                            onClick={abrirRelatorioFracao}
                            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); abrirRelatorioFracao(); } }}
                            role="button"
                            tabIndex={0}
                            title="Ver relatório de dívida desta fração (exportável em PDF)"
                            aria-label="Ver relatório de dívida desta fração (exportável em PDF)"
                            className="hover:bg-slate-50/80 dark:hover:bg-slate-900/40 transition-colors cursor-pointer"
                          >
                            <td className="py-3 px-4 font-bold text-slate-800 dark:text-white">
                              Fração "{frac.fracao_nome}" ({frac.piso})
                            </td>
                            <td className="py-3 px-4 font-medium text-slate-700 dark:text-slate-300">
                              {frac.proprietario.nome}
                            </td>
                            <td className="py-3 px-4 font-mono text-slate-600">
                              {frac.proprietario.nif}
                            </td>
                            <td className="py-3 px-4">
                              {pendCount > 0 ? (
                                <span className="bg-red-100 dark:bg-red-950/40 text-red-700 dark:text-red-300 font-bold px-2 py-0.5 rounded-full text-[10px]">
                                  {pendCount} quota(s)
                                </span>
                              ) : (
                                <span className="text-slate-600 text-[11px]">Nenhum</span>
                              )}
                            </td>
                            <td className="py-3 px-4 font-mono font-bold">
                              {/* REGRA VISUAL OBRIGATÓRIA: EM DIA = VERDE, EM DÍVIDA/INCUMPRIMENTO = VERMELHO */}
                              {isGoodStanding ? (
                                <span className="text-emerald-600 dark:text-emerald-400 font-extrabold flex items-center gap-1.5">
                                  <i className="fa-solid fa-check-circle"></i>
                                  <span>+ 0,00 € (Em Dia)</span>
                                </span>
                              ) : (
                                <div>
                                  <span className="text-red-600 dark:text-red-400 font-extrabold flex items-center gap-1.5">
                                    <i className="fa-solid fa-triangle-exclamation"></i>
                                    <span>{bal.toFixed(2)} € (Dívida)</span>
                                  </span>
                                  <span className="text-[9px] text-slate-600 font-normal block mt-0.5">
                                    Ordinária: {dividaPorTipo.ordinaria.toFixed(2)} € • Extraordinária: {dividaPorTipo.extraordinaria.toFixed(2)} €
                                  </span>
                                </div>
                              )}
                            </td>
                            <td className="py-3 px-4">
                              {isGoodStanding ? (
                                <span className="bg-emerald-100 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 px-2 py-0.5 rounded-full text-[10px] font-bold">
                                  Regular
                                </span>
                              ) : (
                                <span className="bg-red-100 dark:bg-red-950/40 text-red-800 dark:text-red-300 px-2 py-0.5 rounded-full text-[10px] font-bold">
                                  Incumprimento / Mora
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4 text-right" onClick={e => e.stopPropagation()}>
                              <button
                                onClick={abrirRelatorioFracao}
                                className="bg-red-50 dark:bg-red-950/30 hover:bg-red-100 dark:hover:bg-red-900/50 text-red-700 dark:text-red-300 px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all inline-flex items-center gap-1 cursor-pointer mr-1.5"
                              >
                                <i className="fa-solid fa-file-pdf"></i>
                                <span>Ver Relatório / Exportar</span>
                              </button>
                              <button
                                onClick={() => openEmailShare(
                                  frac.proprietario.email,
                                  `Extrato de Dívida e Ponto de Situação - Fração ${frac.fracao_nome}`,
                                  `Exmo(a). Sr(a). ${frac.proprietario.nome},\n\nInformamos que à presente data a fração "${frac.fracao_nome}" apresenta o saldo de ${bal.toFixed(2)} € referente a quotas do condomínio, discriminado da seguinte forma:\n\n- Quota Ordinária em dívida: ${dividaPorTipo.ordinaria.toFixed(2)} €\n- Quota Extraordinária em dívida: ${dividaPorTipo.extraordinaria.toFixed(2)} €\n\nA Administração do Condomínio ${predio.nome}`,
                                  `Relatório Dívida Fração ${frac.fracao_nome}`
                                )}
                                className="bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 px-2.5 py-1 rounded-lg text-[10px] font-bold transition-all inline-flex items-center gap-1 cursor-pointer"
                              >
                                <i className="fa-solid fa-envelope"></i>
                                <span>Enviar Aviso</span>
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* --- SUBSECTION 3: EXTRATO DE MOVIMENTOS E SALDO (COM REGRA VERDE / VERMELHO) --- */}
      {currentTab === "extrato_saldo" && (
        <div className="space-y-6 animate-fadeIn">
          <div className="bg-white dark:bg-[#0f172a] p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-6">
            {/* Botão "Voltar" — chegar aqui a partir de um clique numa linha
                de "Relatórios de Dívidas" só muda o separador local
                (setLocalTab), nunca o activeSubSection vindo da barra
                lateral — clicar outra vez em "Relatórios" no menu não
                refaz a sincronização (o valor do prop não mudou, o
                useEffect não volta a correr), deixando este ecrã sem
                nenhuma forma de voltar atrás. Pedido explícito do
                administrador, confirmado a acontecer em vários menus. */}
            {!ehCondomino && (
              <button
                type="button"
                onClick={() => setLocalTab("relatorio_dividas")}
                className="flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-emerald-600 dark:text-slate-400 dark:hover:text-emerald-400 transition-colors cursor-pointer -mb-2"
              >
                <i className="fa-solid fa-arrow-left"></i>
                <span>Voltar aos Relatórios de Dívidas</span>
              </button>
            )}
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-black text-slate-800 dark:text-white flex items-center gap-2.5">
                  <span className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center text-sm">
                    <i className="fa-solid fa-list-check"></i>
                  </span>
                  <span>Extrato de Movimentos e Saldo do Condómino</span>
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                  {ehCondomino
                    ? "Histórico cronológico dos pagamentos e encargos da sua fração, com indicação visual de saldo a Verde (em dia) ou Vermelho (dívida)."
                    : "Listagem cronológica dos pagamentos e encargos de cada fração, com indicação visual de saldo a Verde (em dia) ou Vermelho (dívida)."}
                </p>
              </div>

              {!ehCondomino && (
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-bold text-slate-600">Selecionar Fração:</span>
                  <select
                    value={selectedFracaoId}
                    onChange={e => setSelectedFracaoId(e.target.value)}
                    className="bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  >
                    {predioFracoes.map(f => (
                      <option key={f.id_fracao} value={f.id_fracao}>
                        Fração "{f.fracao_nome}" ({f.piso}) — {f.proprietario.nome}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {/* Saldos gerais do condomínio (transparência) — visível a todos,
                mostra só os totais das contas, nunca o extrato bancário
                completo (esse continua reservado à administração). */}
            {predioContas.length > 0 && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {predioContas.map(c => (
                  <div key={c.id_conta} className="bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 p-3.5 rounded-xl flex items-center justify-between">
                    <div>
                      <span className="text-[9px] font-extrabold uppercase tracking-wider text-slate-600 block">{c.descricao || c.tipo} — {c.banco}</span>
                      <span className="text-[10px] text-slate-600 font-mono">Saldo do Condomínio</span>
                    </div>
                    <span className="text-base font-black font-mono text-slate-800 dark:text-white">{(c.saldo_atual ?? c.saldo ?? 0).toFixed(2)} €</span>
                  </div>
                ))}
              </div>
            )}

            {ehCondomino && !fracaoPropria && (
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-bold">
                Não encontrámos nenhuma fração associada ao seu email neste condomínio. Contacte a administração se isto não for esperado.
              </div>
            )}

            {/* Condómino Saldo Banner (VERDE vs VERMELHO REGRA) */}
            {selectedFracao && (
              <div className="space-y-6">
                <div className={`p-5 rounded-2xl border-2 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 transition-all ${
                  getFracaoBalance(selectedFracao.id_fracao) >= 0
                    ? "bg-emerald-50/60 dark:bg-emerald-950/30 border-emerald-400 dark:border-emerald-700"
                    : "bg-red-50/60 dark:bg-red-950/30 border-red-400 dark:border-red-700"
                }`}>
                  <div className="flex items-center gap-4">
                    <div className={`w-12 h-12 rounded-xl flex items-center justify-center text-xl font-bold ${
                      getFracaoBalance(selectedFracao.id_fracao) >= 0
                        ? "bg-emerald-100 dark:bg-emerald-900/50 text-emerald-600 dark:text-emerald-400"
                        : "bg-red-100 dark:bg-red-900/50 text-red-600 dark:text-red-400"
                    }`}>
                      <i className={`fa-solid ${
                        getFracaoBalance(selectedFracao.id_fracao) >= 0 ? "fa-circle-check" : "fa-triangle-exclamation"
                      }`}></i>
                    </div>
                    <div>
                      <h3 className="text-sm font-black text-slate-800 dark:text-white">
                        Fração "{selectedFracao.fracao_nome}" ({selectedFracao.piso}) — {selectedFracao.proprietario.nome}
                      </h3>
                      <p className="text-xs text-slate-600 dark:text-slate-400">
                        NIF: <span className="font-mono font-bold">{selectedFracao.proprietario.nif}</span> • Permilagem: {selectedFracao.permilagem}‰
                      </p>
                    </div>
                  </div>

                  <div className="text-right">
                    <span className="text-[10px] font-extrabold uppercase tracking-wider block text-slate-600">
                      Saldo Atual
                    </span>
                    {getFracaoBalance(selectedFracao.id_fracao) >= 0 ? (
                      <div className="text-2xl font-black text-emerald-600 dark:text-emerald-400 font-mono flex items-center justify-end gap-2">
                        <span>+ 0,00 €</span>
                        <span className="text-xs bg-emerald-100 dark:bg-emerald-900/60 text-emerald-800 dark:text-emerald-300 px-2.5 py-1 rounded-full uppercase font-black">
                          Contas em Dia
                        </span>
                      </div>
                    ) : (
                      <div className="text-2xl font-black text-red-600 dark:text-red-400 font-mono flex items-center justify-end gap-2">
                        <span>{getFracaoBalance(selectedFracao.id_fracao).toFixed(2)} €</span>
                        <span className="text-xs bg-red-100 dark:bg-red-900/60 text-red-800 dark:text-red-300 px-2.5 py-1 rounded-full uppercase font-black">
                          Em Dívida
                        </span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Individual Extract Table */}
                <div className="space-y-3">
                  <div className="flex justify-between items-center">
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-600 dark:text-slate-400">
                      Histórico Cronológico de Quotas & Pagamentos
                    </h4>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handlePrintDocument(`Extrato_Fracao_${selectedFracao.fracao_nome}`, "extrato-individual-container")}
                        className="bg-slate-800 hover:bg-slate-900 text-white px-3 py-1.5 rounded-lg text-xs font-bold shadow-sm transition-all flex items-center gap-1.5 cursor-pointer"
                      >
                        <i className="fa-solid fa-file-pdf"></i>
                        <span>Download Extrato PDF</span>
                      </button>
                      {!ehCondomino && (
                        <button
                          onClick={() => openEmailShare(
                            selectedFracao.proprietario.email,
                            `Extrato Oficial de Condomínio - Fração ${selectedFracao.fracao_nome}`,
                            `Exmo(a). Sr(a). ${selectedFracao.proprietario.nome},\n\nJunto remetemos o extrato detalhado de quotas e pagamentos da sua fração "${selectedFracao.fracao_nome}".\n\nSaldo atual: ${getFracaoBalance(selectedFracao.id_fracao).toFixed(2)} €, discriminado da seguinte forma:\n- Quota Ordinária em dívida: ${getFracaoDividaPorTipo(selectedFracao.id_fracao).ordinaria.toFixed(2)} €\n- Quota Extraordinária em dívida: ${getFracaoDividaPorTipo(selectedFracao.id_fracao).extraordinaria.toFixed(2)} €\n\nA Administração ${predio.nome}`,
                            `Extrato ${selectedFracao.fracao_nome}`
                          )}
                          className="bg-cyan-600 hover:bg-cyan-700 text-white px-3 py-1.5 rounded-lg text-xs font-bold shadow-sm transition-all flex items-center gap-1.5 cursor-pointer"
                        >
                          <i className="fa-solid fa-envelope"></i>
                          <span>Partilhar por Email</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div id="extrato-individual-container" className="overflow-x-auto bg-slate-50/50 dark:bg-slate-900/40 p-4 rounded-xl border border-slate-200 dark:border-slate-800">
                    {/* Cabeçalho de identificação — escondido no ecrã (já
                        mostramos o logótipo/dados no resto da app), mas
                        visível no download/impressão do PDF: a janela de
                        impressão (handlePrintDocument) usa só o innerHTML
                        deste contentor com uma folha de estilo própria, sem
                        Tailwind — por isso a classe "hidden" (display:none
                        do Tailwind) não existe lá e este bloco aparece
                        normalmente, sem precisar de nenhuma lógica extra.
                        Pedido explícito do administrador: o extrato saía
                        sem logótipo, sem identificação do prédio/fração e
                        sem assinatura. */}
                    <div className="hidden header-box">
                      <div className="flex items-center justify-between gap-4">
                        {LOGO_HORIZONTAL_BASE64 && (
                          <img src={LOGO_HORIZONTAL_BASE64} alt="CondoManager AI" style={{ height: 40 }} />
                        )}
                        <div style={{ textAlign: "right" }}>
                          <div style={{ fontWeight: "bold", fontSize: 13 }}>{predio.nome}</div>
                          <div style={{ fontSize: 10, color: "#475569" }}>
                            {predio.morada_linha1}{predio.num_porta ? `, ${predio.num_porta}` : ""} — {predio.codigo_postal} {predio.localidade}
                          </div>
                          {predio.nif && <div style={{ fontSize: 10, color: "#475569" }}>NIF: {predio.nif}</div>}
                        </div>
                      </div>
                      <h3 style={{ marginTop: 14, marginBottom: 2, fontSize: 15 }}>
                        Extrato de Dívida — Fração "{selectedFracao.fracao_nome}" ({selectedFracao.piso})
                      </h3>
                      <div style={{ fontSize: 11, color: "#475569" }}>
                        Proprietário: {selectedFracao.proprietario.nome} — NIF: {selectedFracao.proprietario.nif} — Permilagem: {selectedFracao.permilagem}‰
                      </div>
                      <div style={{ fontSize: 10, color: "#94a3b8", marginTop: 2 }}>
                        Emitido em {formatDatePT(new Date().toISOString())}
                      </div>
                    </div>
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 dark:border-slate-800 text-[10px] font-bold uppercase text-slate-600 bg-white dark:bg-slate-900">
                          <th className="py-2.5 px-3">Data</th>
                          <th className="py-2.5 px-3">Tipo / Descrição do Movimento</th>
                          <th className="py-2.5 px-3 text-right">Valor Quota / Débito</th>
                          <th className="py-2.5 px-3 text-right">Valor Pago / Crédito</th>
                          <th className="py-2.5 px-3 text-center">Estado</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {/* Render notices for this fraction */}
                        {predioAvisos
                          .filter(a => a.id_fracao === selectedFracao.id_fracao)
                          .map(aviso => (
                            <tr key={aviso.id_aviso} className="hover:bg-white dark:hover:bg-slate-800 transition-colors">
                              <td className="py-2.5 px-3 font-mono text-slate-600">
                                {formatDatePT(aviso.data)}
                              </td>
                              <td className="py-2.5 px-3 font-semibold text-slate-800 dark:text-white">
                                {aviso.descricao}
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-700 dark:text-slate-300">
                                {aviso.valor.toFixed(2)} €
                              </td>
                              <td className="py-2.5 px-3 text-right font-mono text-emerald-600 font-bold">
                                {aviso.estado === "Pago" ? `${aviso.valor.toFixed(2)} €` : "—"}
                              </td>
                              <td className="py-2.5 px-3 text-center">
                                {aviso.estado === "Pago" ? (
                                  <span className="bg-emerald-100 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-300 px-2 py-0.5 rounded-full text-[10px] font-bold">
                                    Liquidado
                                  </span>
                                ) : (
                                  <span className="bg-red-100 dark:bg-red-950/40 text-red-800 dark:text-red-300 px-2 py-0.5 rounded-full text-[10px] font-bold">
                                    Pendente (Mora)
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        {predioAvisos.filter(a => a.id_fracao === selectedFracao.id_fracao).length === 0 && (
                          <tr>
                            <td colSpan={5} className="py-6 text-center text-slate-600 text-xs italic">
                              Sem registos históricos de quotas ou avisos para esta fração.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                    {/* Assinatura digital da administração — mesmo padrão dos
                        recibos (ver src/utils/receiptGenerator.ts), também
                        escondida no ecrã e só visível no PDF/impressão. */}
                    <div className="hidden" style={{ marginTop: 28, textAlign: "right" }}>
                      <div style={{ fontWeight: "bold", fontSize: 9, color: "#0f172a" }}>A ADMINISTRAÇÃO DO CONDOMÍNIO</div>
                      {predio.patrimonio?.assinatura_admin_base64 ? (
                        <>
                          <img src={predio.patrimonio.assinatura_admin_base64} alt="Assinatura" style={{ height: 36, marginTop: 4, marginLeft: "auto" }} />
                          <div style={{ fontSize: 9, color: "#64748b" }}>Assinado Digitalmente: {loggedUser.nome}</div>
                        </>
                      ) : (
                        <>
                          <div style={{ borderTop: "1px solid #cbd5e1", width: 180, marginTop: 24, marginLeft: "auto" }}></div>
                          <div style={{ fontSize: 9, fontWeight: "bold", color: "#1e293b" }}>{loggedUser.nome}</div>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
      {currentTab === "mapa_pagamentos" && (
        <div className="space-y-6 animate-fadeIn">
          <div className="bg-white dark:bg-[#0f172a] p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <h2 className="text-base font-black text-slate-800 dark:text-white flex items-center gap-2.5">
                  <span className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 flex items-center justify-center text-sm">
                    <i className="fa-solid fa-table-cells"></i>
                  </span>
                  <span>Mapa de Pagamentos — Quotas {mapaTipo === "extraordinaria" ? "Extraordinárias" : "Ordinárias"}</span>
                </h2>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1">
                  {ehCondomino
                    ? "Consulta os pagamentos da sua fração, mês a mês."
                    : "Grelha de todas as frações por mês. Atualiza sozinha assim que um pagamento for confirmado."}
                </p>
                <div className="flex items-center gap-3 mt-1.5">
                  <span className="flex items-center gap-1.5 text-[10px] font-bold text-slate-600 dark:text-slate-400">
                    <span className="w-3 h-3 rounded bg-red-200 dark:bg-red-800/70 border border-red-300 dark:border-red-700"></span>
                    Por pagar
                  </span>
                  <span className="flex items-center gap-1.5 text-[10px] font-bold text-slate-600 dark:text-slate-400">
                    <span className="w-3 h-3 rounded bg-emerald-200 dark:bg-emerald-800/70 border border-emerald-300 dark:border-emerald-700"></span>
                    Liquidado
                  </span>
                  <span className="flex items-center gap-1.5 text-[10px] font-bold text-slate-600 dark:text-slate-400">
                    <span className="w-3 h-3 rounded bg-slate-200 dark:bg-slate-700 border border-slate-300 dark:border-slate-600"></span>
                    Sem cobrança emitida
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={mapaAno}
                  onChange={e => setMapaAno(Number(e.target.value))}
                  className="bg-slate-50 dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-800 dark:text-white focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  {anosComAvisos.map(a => <option key={a} value={a}>{a}</option>)}
                </select>
                <button
                  onClick={exportarMapaXLS}
                  className="bg-emerald-700 hover:bg-emerald-800 text-white font-bold px-3 py-1.5 rounded-xl text-xs transition-all cursor-pointer flex items-center gap-1.5 shadow-sm"
                >
                  <i className="fa-solid fa-file-excel"></i> Excel
                </button>
                <button
                  onClick={exportarMapaPDF}
                  className="bg-slate-800 hover:bg-slate-900 text-white font-bold px-3 py-1.5 rounded-xl text-xs transition-all cursor-pointer flex items-center gap-1.5 shadow-sm"
                >
                  <i className="fa-solid fa-file-pdf"></i> PDF
                </button>
              </div>
            </div>

            {/* Separadores Ordinárias / Extraordinárias — duas grelhas independentes */}
            <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800">
              {(["ordinaria", "extraordinaria"] as const).map(t => (
                <button
                  key={t}
                  onClick={() => setMapaTipo(t)}
                  className={`px-3.5 py-2 text-xs font-bold rounded-t-lg transition-colors cursor-pointer border-b-2 ${
                    mapaTipo === t
                      ? "border-emerald-500 text-emerald-600 dark:text-emerald-400"
                      : "border-transparent text-slate-600 hover:text-slate-600 dark:hover:text-slate-600"
                  }`}
                >
                  {t === "ordinaria" ? "Quotas Ordinárias" : "Quotas Extraordinárias"}
                </button>
              ))}
            </div>

            {!ehCondomino && (
              <div className="relative max-w-xs">
                <i className="fa-solid fa-magnifying-glass absolute left-3 top-1/2 -translate-y-1/2 text-slate-600 text-xs"></i>
                <input
                  type="text"
                  value={mapaBusca}
                  onChange={e => setMapaBusca(e.target.value)}
                  placeholder="Filtrar por fração ou proprietário..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 dark:border-slate-700 dark:bg-slate-900 rounded-xl focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>
            )}

            {ehCondomino && !fracaoPropria && (
              <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-bold">
                Não encontrámos nenhuma fração associada ao seu email neste condomínio.
              </div>
            )}

            {/* Régua de deslocamento duplicada no topo — sincronizada com a
                tabela, para não obrigar a descer até ao fundo para a usar */}
            <div
              ref={mapaScrollTopoRef}
              onScroll={mapaSincronizarScroll("topo")}
              className="overflow-x-auto overflow-y-hidden"
              style={{ height: 14 }}
            >
              <div style={{ width: mapaLarguraTabela, height: 1 }}></div>
            </div>

            <div
              ref={mapaScrollTabelaRef}
              onScroll={mapaSincronizarScroll("tabela")}
              className="overflow-x-auto border border-slate-200 dark:border-slate-800 rounded-xl"
            >
              <table className="w-full text-[11px] font-mono-custom">
                <thead>
                  <tr className="bg-slate-900 text-white">
                    <th className="sticky left-0 z-20 bg-slate-900 py-2 px-3 text-left font-bold whitespace-nowrap min-w-[90px]">Fração</th>
                    {!ehCondomino && <th className="sticky left-[90px] z-20 bg-slate-900 py-2 px-3 text-left font-bold whitespace-nowrap min-w-[160px] shadow-[2px_0_4px_rgba(0,0,0,0.15)]">Proprietário</th>}
                    <th className="py-2 px-2 text-right font-bold whitespace-nowrap">Quota Mensal</th>
                    {MESES_ABREV.map(m => (
                      <th key={m} className="py-2 px-2 text-right font-bold whitespace-nowrap">{m}/{String(mapaAno).slice(2)}</th>
                    ))}
                    <th className="py-2 px-3 text-right font-bold whitespace-nowrap">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {mapaLinhas.map((l, idx) => {
                    const corLinha = idx % 2 === 0 ? "bg-white dark:bg-slate-950" : "bg-slate-50 dark:bg-slate-900";
                    return (
                    <tr key={l.fracao.id_fracao} className={corLinha}>
                      <td className={`sticky left-0 z-10 ${corLinha} py-2 px-3 font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap min-w-[90px]`}>
                        {l.fracao.fracao_nome} <span className="text-slate-600 font-normal">({l.fracao.piso})</span>
                      </td>
                      {!ehCondomino && (
                        <td className={`sticky left-[90px] z-10 ${corLinha} py-2 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap min-w-[160px] shadow-[2px_0_4px_rgba(0,0,0,0.08)]`}>{l.nomeExibido}</td>
                      )}
                      <td className="py-2 px-2 text-right whitespace-nowrap text-slate-600 dark:text-slate-400 font-bold border-r-2 border-slate-300 dark:border-slate-700">
                        {editandoQuotaFracaoId === l.fracao.id_fracao ? (
                          <div className="flex items-center justify-end gap-1">
                            <input
                              type="text"
                              inputMode="decimal"
                              autoFocus
                              value={valorQuotaEditado}
                              onChange={e => setValorQuotaEditado(e.target.value)}
                              onKeyDown={e => { if (e.key === "Enter") handleGuardarQuotaEditada(l.fracao.id_fracao); if (e.key === "Escape") setEditandoCelulaChave(null); }}
                              className="w-16 border border-indigo-300 rounded px-1 py-0.5 text-right text-[11px] font-mono focus:outline-indigo-500"
                            />
                            <button type="button" onClick={() => handleGuardarQuotaEditada(l.fracao.id_fracao)} className="text-emerald-600 hover:text-emerald-800 cursor-pointer" title="Guardar">
                              <i className="fa-solid fa-check"></i>
                            </button>
                            <button type="button" onClick={() => setEditandoCelulaChave(null)} className="text-slate-600 hover:text-red-500 cursor-pointer" title="Cancelar">
                              <i className="fa-solid fa-xmark"></i>
                            </button>
                          </div>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 justify-end">
                            {l.quotaMensal !== null ? `${l.quotaMensal.toFixed(2)}€` : "—"}
                            {ehAdminOuGestor && l.quotaMensalIdAviso && (
                              <button
                                type="button"
                                onClick={() => { setEditandoCelulaChave(`quota|${l.fracao.id_fracao}`); setValorQuotaEditado(String(l.quotaMensal ?? "")); }}
                                className="text-slate-600 hover:text-indigo-600 cursor-pointer"
                                title="Corrigir quota mensal"
                                aria-label="Corrigir quota mensal"
                              >
                                <i className="fa-solid fa-pen text-[9px]"></i>
                              </button>
                            )}
                          </span>
                        )}
                      </td>
                      {l.meses.map((c, mIdx) => {
                        const chaveCelula = `mes|${l.fracao.id_fracao}|${mIdx}`;
                        const emEdicao = editandoCelulaChave === chaveCelula;
                        return (
                        <td key={mIdx} className={`py-2 px-2 text-right whitespace-nowrap border-r border-white dark:border-slate-950 group ${
                          emEdicao ? "bg-white dark:bg-slate-900" :
                          !c
                            // Sem aviso nenhum emitido para esta fração/mês — não é dívida
                            // nenhuma (nunca houve cobrança), por isso não fica a vermelho
                            // como um mês realmente por pagar.
                            ? "text-slate-500 dark:text-slate-500 font-semibold bg-slate-100/70 dark:bg-slate-800/40"
                            : c.pago
                            ? "text-emerald-900 dark:text-emerald-200 font-black bg-emerald-200 dark:bg-emerald-800/70"
                            : "text-red-900 dark:text-red-200 font-black bg-red-200 dark:bg-red-800/70"
                        }`}>
                          {emEdicao ? (
                            <div className="flex items-center justify-end gap-1">
                              <input
                                type="text"
                                inputMode="decimal"
                                autoFocus
                                value={valorQuotaEditado}
                                onChange={e => setValorQuotaEditado(e.target.value)}
                                onKeyDown={e => {
                                  if (e.key === "Enter") {
                                    if (c) handleGuardarValorAviso(c.idAviso, parseValorMonetario(valorQuotaEditado), `${l.fracao.fracao_nome} — ${MESES_ABREV[mIdx]}/${mapaAno}`);
                                    else handleCriarValorAviso(l.fracao.id_fracao, mIdx, parseValorMonetario(valorQuotaEditado));
                                  }
                                  if (e.key === "Escape") setEditandoCelulaChave(null);
                                }}
                                className="w-14 border border-indigo-300 rounded px-1 py-0.5 text-right text-[10px] font-mono text-slate-800 focus:outline-indigo-500"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  if (c) handleGuardarValorAviso(c.idAviso, parseValorMonetario(valorQuotaEditado), `${l.fracao.fracao_nome} — ${MESES_ABREV[mIdx]}/${mapaAno}`);
                                  else handleCriarValorAviso(l.fracao.id_fracao, mIdx, parseValorMonetario(valorQuotaEditado));
                                }}
                                className="text-emerald-700 hover:text-emerald-900 cursor-pointer"
                                title="Guardar"
                                aria-label="Guardar"
                              >
                                <i className="fa-solid fa-check"></i>
                              </button>
                              <button type="button" onClick={() => setEditandoCelulaChave(null)} className="text-slate-600 hover:text-red-600 cursor-pointer" title="Cancelar">
                                <i className="fa-solid fa-xmark"></i>
                              </button>
                            </div>
                          ) : (
                            <span className="inline-flex items-center gap-1 justify-end">
                              {c && c.valor > 0 ? `${c.valor.toFixed(2)}€` : "—"}
                              {ehAdminOuGestor && (
                                <button
                                  type="button"
                                  onClick={() => { setEditandoCelulaChave(chaveCelula); setValorQuotaEditado(c ? String(c.valor) : ""); }}
                                  className={`text-current hover:scale-110 cursor-pointer transition-opacity ${c ? "opacity-0 group-hover:opacity-100" : "opacity-40 group-hover:opacity-100"}`}
                                  title={c ? "Corrigir este valor" : "Lançar um valor nesta célula"}
                                >
                                  <i className={`fa-solid ${c ? "fa-pen" : "fa-plus"} text-[8px]`}></i>
                                </button>
                              )}
                            </span>
                          )}
                        </td>
                        );
                      })}
                      <td className="py-2 px-3 text-right font-black text-slate-800 dark:text-white whitespace-nowrap">
                        <span
                          className="inline-flex items-center gap-1 justify-end"
                          title={
                            (l.totalAvulsoPendente || 0) > 0.005
                              ? `Inclui ${l.totalAvulsoPendente!.toFixed(2)}€ de dívida de arranque (administração anterior), sem mês específico — por isso não aparece em nenhuma célula acima.`
                              : undefined
                          }
                        >
                          {(l.totalAvulsoPendente || 0) > 0.005 && (
                            <i className="fa-solid fa-circle-info text-amber-500 text-[10px]"></i>
                          )}
                          <span>{l.total.toFixed(2)}€</span>
                        </span>
                      </td>
                    </tr>
                    );
                  })}
                  {mapaLinhas.length === 0 && (
                    <tr>
                      <td colSpan={16} className="py-6 text-center text-slate-600 text-xs italic">
                        Sem frações para mostrar.
                      </td>
                    </tr>
                  )}
                  {!ehCondomino && mapaLinhasHistoricas.length > 0 && (
                    <>
                      <tr>
                        <td colSpan={16} className="py-1.5 px-3 bg-slate-100 dark:bg-slate-800 text-[10px] font-black uppercase tracking-wider text-slate-600 dark:text-slate-400">
                          <i className="fa-solid fa-clock-rotate-left mr-1.5"></i>Proprietários Anteriores em {mapaAno} (fração transferida a meio do ano)
                        </td>
                      </tr>
                      {mapaLinhasHistoricas.map((l, idx) => (
                        <tr key={`${l.fracao.id_fracao}-hist-${idx}`} className="bg-slate-50/70 dark:bg-slate-900/20 italic">
                          <td className="sticky left-0 z-10 bg-slate-50 dark:bg-slate-900 py-2 px-3 font-bold text-slate-600 dark:text-slate-400 whitespace-nowrap min-w-[90px]">
                            {l.fracao.fracao_nome} <span className="text-slate-600 font-normal">({l.fracao.piso})</span>
                          </td>
                          <td className="sticky left-[90px] z-10 bg-slate-50 dark:bg-slate-900 py-2 px-3 text-slate-600 dark:text-slate-400 whitespace-nowrap min-w-[160px] shadow-[2px_0_4px_rgba(0,0,0,0.08)]">
                            {l.nomeExibido} <span className="text-slate-600 font-normal">({l.periodoExibido})</span>
                          </td>
                          <td className="py-2 px-2 text-right whitespace-nowrap text-slate-600 font-bold border-r-2 border-slate-200 dark:border-slate-800">
                            {l.quotaMensal !== null ? `${l.quotaMensal.toFixed(2)}€` : "—"}
                          </td>
                          {l.meses.map((c, mIdx) => (
                            <td key={mIdx} className={`py-2 px-2 text-right whitespace-nowrap ${
                              !c
                                ? "text-slate-500 dark:text-slate-500 font-semibold bg-slate-50/60 dark:bg-slate-800/30"
                                : c.pago
                                ? "text-emerald-800 dark:text-emerald-300 font-bold bg-emerald-100/80 dark:bg-emerald-900/40"
                                : "text-red-800 dark:text-red-300 font-bold bg-red-100/80 dark:bg-red-900/40"
                            }`}>
                              {c && c.valor > 0 ? `${c.valor.toFixed(2)}€` : "—"}
                            </td>
                          ))}
                          <td className="py-2 px-3 text-right font-black text-slate-600 dark:text-slate-300 whitespace-nowrap">{l.total.toFixed(2)}€</td>
                        </tr>
                      ))}
                    </>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
      {/* Modal para Filtro Dinâmico de Relatórios PDF */}
      <FiltroRelatoriosPDFModal
        isOpen={isFiltroRelatoriosOpen}
        onClose={() => setIsFiltroRelatoriosOpen(false)}
        predio={predio}
        fracoes={predioFracoes}
        movimentos={movList}
        avisos={predioAvisos}
      />
    </div>
  );
}
