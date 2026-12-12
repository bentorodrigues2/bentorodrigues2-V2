import React, { useState, useEffect, useRef } from "react";
import { Predio, Fracao, LoggedUser, SinistroSeguro, SeguroFracao, SeguroPartesComuns, DocumentoSeguroAnexo } from "../types";
import { 
  ShieldCheck, 
  ShieldAlert, 
  AlertTriangle, 
  CheckCircle2, 
  Flame, 
  Droplets, 
  Zap, 
  Wind, 
  FileText, 
  Plus, 
  Send, 
  Clock, 
  Search, 
  Filter, 
  Sparkles, 
  Euro, 
  Building2,
  UploadCloud,
  Trash2,
  Edit3,
  X,
  FileCheck2,
  RefreshCw,
  Info,
  Calendar,
  Phone,
  User,
  Shield
} from "lucide-react";
import { triggerSendReaction } from "./SendingReactionModal";
import { 
  fetchSegurosFracoesFromSupabase, 
  saveSeguroFracaoToSupabase, 
  deleteSeguroFracaoFromSupabase,
  fetchSegurosPartesComunsFromSupabase,
  saveSeguroPartesComunsToSupabase,
  deleteSeguroPartesComunsFromSupabase,
  fetchSinistrosFromSupabase,
  saveSinistroToSupabase,
  deleteSinistroFromSupabase,
  dbUpdate,
  dbInsert,
  dbInsertComDetalhe,
  dbSelect,
  uploadDocumentoToStorage
} from "../lib/supabaseService";
import { supabase, isSupabaseConfigured } from "../lib/supabaseClient";
import { parseValorMonetario, descreverMudancaSeguro } from "../utils";

interface GestaoSinistrosSegurosProps {
  predio: Predio;
  fracoes: Fracao[];
  onUpdateFracoes?: (novasFracoes: Fracao[]) => void;
  loggedUser: LoggedUser;
}

const SEGURADORAS_COMUNS = [
  "Fidelidade",
  "Tranquilidade - Generali",
  "Ageas Seguros",
  "Allianz Portugal",
  "Zurich Seguros",
  "Mapfre",
  "Lusitania Seguros",
  "Santander Totta Seguros",
  "Victoria Seguros",
  "Caravela Seguros",
  "Outra"
];

export function GestaoSinistrosSeguros({
  predio,
  fracoes,
  onUpdateFracoes,
  loggedUser
}: GestaoSinistrosSegurosProps) {
  const predioFracoes = fracoes.filter(f => f.id_predio === predio.id_predio);
  const [activeTab, setActiveTab] = useState<"apolices_fracoes" | "sinistros" | "apolice_predio">("apolices_fracoes");
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [searchTerm, setSearchTerm] = useState("");
  const [statusFilter, setStatusFilter] = useState<"TODOS" | "VALIDO" | "EXPIRADO" | "POR_RECEBER">("TODOS");

  // Dados carregados do Supabase
  const [segurosFracoesMap, setSegurosFracoesMap] = useState<Record<string, SeguroFracao>>({});
  const [apoliceEdificio, setApoliceEdificio] = useState<SeguroPartesComuns | null>(null);
  // Agendamentos de "Solicitação de Comprovativo de Seguro" ainda por
  // disparar (agendamentos_avisos, estado "Pendente") — por id_fracao, para
  // mostrar a sinalética de "Notificação Agendada" no cartão da fração.
  const [notificacoesAgendadasMap, setNotificacoesAgendadasMap] = useState<Record<string, string>>({});

  const recarregarNotificacoesAgendadas = async () => {
    const linhas = await dbSelect("agendamentos_avisos", {
      filtros: [
        ["id_predio", "eq", predio.id_predio],
        ["tipo", "eq", "Notificação Seguro de Incêndio"],
        ["estado", "eq", "Pendente"]
      ]
    });
    const map: Record<string, string> = {};
    (linhas || []).forEach((l: any) => {
      const idFracao = l.payload?.id_fracao;
      if (idFracao) map[idFracao] = l.data_hora_agendada;
    });
    setNotificacoesAgendadasMap(map);
  };
  const [sinistros, setSinistros] = useState<SinistroSeguro[]>([]);
  const [isLoadingData, setIsLoadingData] = useState(false);

  // Modais de Edição / Criação
  const [modalSeguroFracao, setModalSeguroFracao] = useState<{
    isOpen: boolean;
    fracao: Fracao | null;
    seguroExistente?: SeguroFracao | null;
  }>({ isOpen: false, fracao: null });

  const [modalSeguroPartesComunsOpen, setModalSeguroPartesComunsOpen] = useState(false);
  const [modalSinistro, setModalSinistro] = useState<{
    isOpen: boolean;
    sinistroEditando: SinistroSeguro | null;
  }>({ isOpen: false, sinistroEditando: null });

  const [notifModalFracao, setNotifModalFracao] = useState<Fracao | null>(null);

  // Form states para Seguro de Fração
  const [formSeguradora, setFormSeguradora] = useState("");
  const [formApoliceNum, setFormApoliceNum] = useState("");
  const [formValidade, setFormValidade] = useState("");
  const [formTipoCobertura, setFormTipoCobertura] = useState("Incêndio e Multirriscos");
  const [formCapitalSeguro, setFormCapitalSeguro] = useState<string>("");
  const [formEstadoValidacao, setFormEstadoValidacao] = useState<"Valido" | "Pendente" | "Expirado" | "Recusado">("Valido");
  const [formDocumentoNome, setFormDocumentoNome] = useState("");
  const [formDocumentoUrl, setFormDocumentoUrl] = useState("");
  // Lista de documentos anexados (apólice + faturas de renovação de anos
  // seguintes) — antes só havia "documento_url", um único ficheiro que o
  // próximo upload substituía sempre, sem forma de manter o histórico.
  const [formDocumentosAnexos, setFormDocumentosAnexos] = useState<DocumentoSeguroAnexo[]>([]);
  const [formPCDocumentosAnexos, setFormPCDocumentosAnexos] = useState<DocumentoSeguroAnexo[]>([]);

  // Form states para Apólice Partes Comuns
  const [formPCCompanhia, setFormPCCompanhia] = useState("");
  const [formPCApoliceNum, setFormPCApoliceNum] = useState("");
  const [formPCValidade, setFormPCValidade] = useState("");
  const [formPCTomador, setFormPCTomador] = useState(`Condomínio ${predio.nome}`);
  const [formPCCapitalEdificio, setFormPCCapitalEdificio] = useState<string>("");
  const [formPCFranquia, setFormPCFranquia] = useState<string>("");
  const [formPCMediador, setFormPCMediador] = useState("");
  const [formPCDocumentoNome, setFormPCDocumentoNome] = useState("");

  // Form states para Sinistros
  const [formSinFracaoId, setFormSinFracaoId] = useState("");
  const [formSinTipo, setFormSinTipo] = useState<SinistroSeguro["tipo_sinistro"]>("INUNDACAO_AGUA");
  const [formSinDataOcorrencia, setFormSinDataOcorrencia] = useState(new Date().toISOString().split("T")[0]);
  const [formSinDataParticipacao, setFormSinDataParticipacao] = useState(new Date().toISOString().split("T")[0]);
  const [formSinSeguradora, setFormSinSeguradora] = useState("");
  const [formSinSeguradoraEmail, setFormSinSeguradoraEmail] = useState("");
  const [enviandoParticipacaoSinistro, setEnviandoParticipacaoSinistro] = useState(false);
  const [formSinNumApolice, setFormSinNumApolice] = useState("");
  const [formSinNumProcesso, setFormSinNumProcesso] = useState("");
  const [formSinPeritoNome, setFormSinPeritoNome] = useState("");
  const [formSinPeritoContacto, setFormSinPeritoContacto] = useState("");
  const [formSinDataPeritagem, setFormSinDataPeritagem] = useState("");
  const [formSinDescricaoDanos, setFormSinDescricaoDanos] = useState("");
  const [formSinValorEstimado, setFormSinValorEstimado] = useState<string>("");
  const [formSinValorAprovado, setFormSinValorAprovado] = useState<string>("");
  const [formSinFranquia, setFormSinFranquia] = useState<string>("");
  const [formSinEstado, setFormSinEstado] = useState<SinistroSeguro["estado"]>("PARTICIPADO");
  const [formSinObservacoes, setFormSinObservacoes] = useState("");

  // Estados de OCR com IA
  const [isExtractingIA, setIsExtractingIA] = useState(false);
  const [iaExtractSuccess, setIaExtractSuccess] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputPCRef = useRef<HTMLInputElement | null>(null);
  const fileInputExtraRef = useRef<HTMLInputElement | null>(null);
  const fileInputExtraPCRef = useRef<HTMLInputElement | null>(null);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 4000);
  };

  // Carregar dados reais do Supabase ao montar ou mudar de prédio
  useEffect(() => {
    async function carregarDados() {
      setIsLoadingData(true);
      try {
        // 1. Seguros de frações
        const fracaoIds = predioFracoes.map(f => f.id_fracao);
        const segurosFrac = await fetchSegurosFracoesFromSupabase(fracaoIds);
        if (segurosFrac) {
          const map: Record<string, SeguroFracao> = {};
          segurosFrac.forEach(s => {
            map[s.fracao_id] = s;
          });
          setSegurosFracoesMap(map);
        }

        // 2. Apólice partes comuns do prédio
        const partesComuns = await fetchSegurosPartesComunsFromSupabase(predio.id_predio);
        if (partesComuns && partesComuns.length > 0) {
          setApoliceEdificio(partesComuns[0]);
        } else {
          setApoliceEdificio(null);
        }

        // 3. Sinistros do prédio
        const sinList = await fetchSinistrosFromSupabase(predio.id_predio);
        if (sinList) {
          setSinistros(sinList);
        } else {
          setSinistros([]);
        }

        // 4. Notificações de seguro já agendadas (ainda por disparar)
        await recarregarNotificacoesAgendadas();
      } catch (err) {
        console.warn("[Seguros] Erro ao carregar dados do Supabase:", err);
      } finally {
        setIsLoadingData(false);
      }
    }

    carregarDados();
  }, [predio.id_predio]);

  // Verificar status de seguro de uma fração (cruzando dados da fração e da tabela de seguros)
  const checkSeguroStatus = (f: Fracao): "EXPIRADO" | "POR_RECEBER" | "VALIDO" => {
    const seguroDb = segurosFracoesMap[f.id_fracao];
    const seguradora = seguroDb?.seguradora || f.seguradora;
    const apoliceNum = seguroDb?.apolice_numero || f.apolice_num;
    const validade = seguroDb?.apolice_validade || f.apolice_validade;

    if (!apoliceNum || apoliceNum.trim() === "" || !seguradora || seguradora.trim() === "") {
      return "POR_RECEBER";
    }
    if (!validade || validade.trim() === "") {
      return "POR_RECEBER";
    }
    // Um documento novo (fatura de renovação, etc.) chegado automaticamente
    // por email marca sempre o seguro como "Pendente" de verificação pela
    // administração, mesmo que os dados de apólice já estivessem válidos
    // antes — pedido explícito do administrador, nunca confirma sozinho.
    if (seguroDb?.estado_validacao === "Pendente") {
      return "POR_RECEBER";
    }

    const valDate = new Date(validade);
    const now = new Date();
    // Comparar apenas datas (sem horas)
    now.setHours(0, 0, 0, 0);
    valDate.setHours(0, 0, 0, 0);

    if (valDate < now) {
      return "EXPIRADO";
    }
    return "VALIDO";
  };

  const fracoesExpiradasOuPendentes = predioFracoes.filter(f => checkSeguroStatus(f) !== "VALIDO");
  const fracoesValidas = predioFracoes.filter(f => checkSeguroStatus(f) === "VALIDO");

  // Filtragem
  const fracoesFiltradas = predioFracoes.filter(f => {
    const status = checkSeguroStatus(f);
    if (statusFilter !== "TODOS" && status !== statusFilter) return false;

    if (!searchTerm.trim()) return true;
    const term = searchTerm.toLowerCase();
    const nomeFracao = (f.fracao_nome || "").toLowerCase();
    const propNome = (f.proprietario?.nome || "").toLowerCase();
    const seg = (f.seguradora || segurosFracoesMap[f.id_fracao]?.seguradora || "").toLowerCase();
    const apNum = (f.apolice_num || segurosFracoesMap[f.id_fracao]?.apolice_numero || "").toLowerCase();

    return nomeFracao.includes(term) || propNome.includes(term) || seg.includes(term) || apNum.includes(term);
  });

  // Abrir modal de edição/registo de seguro de fração
  const abrirModalSeguroFracao = (fracao: Fracao) => {
    const seguroDb = segurosFracoesMap[fracao.id_fracao];
    setModalSeguroFracao({
      isOpen: true,
      fracao,
      seguroExistente: seguroDb || null
    });

    setFormSeguradora(seguroDb?.seguradora || fracao.seguradora || "");
    setFormApoliceNum(seguroDb?.apolice_numero || fracao.apolice_num || "");
    setFormValidade(seguroDb?.apolice_validade || fracao.apolice_validade || "");
    setFormTipoCobertura(seguroDb?.tipo_cobertura || "Incêndio e Multirriscos");
    setFormCapitalSeguro(seguroDb?.capital_seguro ? String(seguroDb.capital_seguro) : "");
    setFormEstadoValidacao(seguroDb?.estado_validacao || (checkSeguroStatus(fracao) === "VALIDO" ? "Valido" : "Pendente"));
    setFormDocumentoNome(seguroDb?.documento_url ? "Documento em Arquivo" : "");
    setFormDocumentoUrl(seguroDb?.documento_url || "");
    // Migração suave: registos antigos só tinham "documento_url" — se a
    // lista ainda não existir mas houver esse ficheiro único, mostra-o já
    // como "Apólice" na lista, em vez de o utilizador achar que o perdeu.
    const listaExistente = seguroDb?.documentos_anexos;
    if (listaExistente && listaExistente.length > 0) {
      setFormDocumentosAnexos(listaExistente);
    } else if (seguroDb?.documento_url) {
      setFormDocumentosAnexos([{ nome: "Apólice (documento original)", url: seguroDb.documento_url, tipo: "Apólice", data_upload: seguroDb.atualizado_em?.slice(0, 10) || new Date().toISOString().slice(0, 10) }]);
    } else {
      setFormDocumentosAnexos([]);
    }
    setIaExtractSuccess(null);
  };

  // Processamento OCR e leitura IA do documento de seguro — lê mesmo o
  // ficheiro (imagem/PDF) com o motor real de IA multimodal (Gemini
  // Vision, /api/ai?acao=reconhecer-apolice). Antes chamava um SDK Gemini
  // direto do browser com uma VITE_GEMINI_API_KEY que não existe em lado
  // nenhum do projeto (falhava sempre) e só descrevia à IA o nome/tamanho
  // do ficheiro; ao falhar, inventava seguradora/apólice/capital a partir
  // do nome do ficheiro.
  const lerFicheiroComoBase64 = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve((reader.result as string).split(",")[1] || "");
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  // tipoAnexo permite reutilizar esta mesma leitura por IA tanto para a
  // Fatura (sempre leu, "Fatura de Renovação") como para a própria Apólice
  // — antes a Apólice entrava sempre sem OCR nenhum, pelo que uma renovação
  // só com apólice nova nunca atualizava seguradora/validade (confirmado
  // num caso real: apólice e recibo novos anexados em dezembro, mas
  // apolice_validade ficou presa em 31/10 do ano anterior, já expirada, sem
  // nenhum aviso). A discriminação detalhada das coberturas da apólice
  // continua a ser só manual — só se passa a ler seguradora/nº/validade,
  // que aparecem sempre na capa do documento.
  const handleUploadDocumentoIA = async (file: File, isPartesComuns: boolean = false, tipoAnexo: DocumentoSeguroAnexo["tipo"] = "Fatura de Renovação") => {
    setIsExtractingIA(true);
    setIaExtractSuccess(null);

    try {
      // A leitura por IA fica isolada no seu próprio try/catch: se falhar
      // (rede, documento ilegível, etc.), o documento fica anexado na
      // mesma — antes, uma falha aqui abortava tudo e o ficheiro nem
      // chegava a ser carregado para o Storage.
      let resultadoIA = {
        seguradora: "", apolice_numero: "", apolice_validade: "",
        periodo_cobertura_fim: "", tipo_cobertura: "", capital_seguro: 0,
        franquia: 0, resumo: ""
      };
      let falhaLeituraIA = false;
      try {
        const base64 = await lerFicheiroComoBase64(file);
        const resp = await fetch("/api/ai?acao=reconhecer-apolice", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ base64, mimeType: file.type || "application/octet-stream" })
        });
        const resultado = await resp.json();
        if (!resp.ok || !resultado.ok) {
          throw new Error(resultado?.error || "A IA não conseguiu ler este documento.");
        }
        const dados = resultado.dados || {};
        // A fatura raramente menciona o capital seguro (só a apólice tem
        // isso) — devolver 0/vazio da IA e gravar esse 0 por cima do valor
        // já existente apagava silenciosamente o capital sempre que se lia
        // uma fatura nova. Cada campo só atualiza o formulário quando a IA
        // encontrou mesmo alguma coisa; caso contrário mantém o que já lá
        // estava.
        resultadoIA = {
          seguradora: dados.seguradora || "",
          apolice_numero: dados.apolice_numero || "",
          apolice_validade: dados.apolice_validade || "",
          // Faturas/recibos de uma só prestação raramente têm uma "data de
          // validade" explícita, só um período de cobertura — guarda-se à
          // parte, para informar o administrador sem o fazer passar por data
          // de renovação real da apólice.
          periodo_cobertura_fim: dados.periodo_cobertura_fim || "",
          tipo_cobertura: dados.tipo_cobertura || "",
          capital_seguro: Number(dados.capital_seguro) || 0,
          franquia: Number(dados.franquia) || 0,
          resumo: dados.resumo || ""
        };
      } catch (errIA) {
        console.warn("Erro no processamento OCR com IA, documento fica anexado na mesma:", errIA);
        falhaLeituraIA = true;
      }
      const nadaReconhecido = !resultadoIA.seguradora && !resultadoIA.apolice_numero && !resultadoIA.apolice_validade;

      // O base64 só é preciso para a chamada à IA acima — guardar o anexo
      // em si com essa mesma string gigante é o que fazia a gravação
      // falhar com fotos reais de telemóvel. Carrega-se para o Storage e
      // guarda-se só a URL.
      const caminho = `seguros/${predio.id_predio}/${isPartesComuns ? "partes-comuns" : modalSeguroFracao.fracao?.id_fracao || "geral"}/${Date.now()}-${file.name}`;
      const documentoUrl = await uploadDocumentoToStorage(file, caminho);
      if (!documentoUrl) {
        throw new Error("Não foi possível carregar o documento para o Storage.");
      }
      const novoAnexo: DocumentoSeguroAnexo = { nome: file.name, url: documentoUrl, tipo: tipoAnexo, data_upload: new Date().toISOString().slice(0, 10) };

      if (!isPartesComuns) {
        const valorAntigoSeguradora = formSeguradora;
        const valorAntigoApoliceNum = formApoliceNum;
        const valorAntigoValidade = formValidade;

        if (resultadoIA.seguradora) setFormSeguradora(resultadoIA.seguradora);
        if (resultadoIA.apolice_numero) setFormApoliceNum(resultadoIA.apolice_numero);
        if (resultadoIA.apolice_validade) setFormValidade(resultadoIA.apolice_validade);
        if (resultadoIA.tipo_cobertura) setFormTipoCobertura(resultadoIA.tipo_cobertura);
        if (resultadoIA.capital_seguro > 0) setFormCapitalSeguro(String(resultadoIA.capital_seguro));
        // Só marca como "Válido" quando a IA encontrou mesmo alguma coisa —
        // antes marcava sempre "Valido", mesmo quando a leitura falhava por
        // completo (seguradora/apólice/validade todos N/D), escondendo uma
        // leitura falhada atrás de um estado de validação positivo.
        if (!nadaReconhecido) setFormEstadoValidacao("Valido");
        setFormDocumentoNome(file.name);
        setFormDocumentoUrl(documentoUrl);
        setFormDocumentosAnexos(prev => [...prev, novoAnexo]);
        if (falhaLeituraIA) {
          setIaExtractSuccess(`⚠️ Não foi possível ler este documento com IA — o documento foi anexado na mesma. Preencha/confirme os dados manualmente.`);
        } else if (nadaReconhecido) {
          setIaExtractSuccess(`⚠️ A IA não conseguiu identificar a seguradora, o número de apólice nem a validade neste documento — preencha os dados manualmente antes de gravar. O documento foi anexado na mesma.`);
        } else {
          const dicaValidade = !resultadoIA.apolice_validade && resultadoIA.periodo_cobertura_fim
            ? ` (sem validade explícita — este documento cobre até ${resultadoIA.periodo_cobertura_fim}, que pode não ser a data de renovação real da apólice; confirme-a na apólice ou peça novo comprovativo)`
            : "";
          const mudancas = [
            descreverMudancaSeguro("Seguradora", valorAntigoSeguradora, resultadoIA.seguradora),
            descreverMudancaSeguro("Nº Apólice", valorAntigoApoliceNum, resultadoIA.apolice_numero),
            descreverMudancaSeguro("Validade", valorAntigoValidade, resultadoIA.apolice_validade)
          ].filter((m): m is string => !!m);
          if (mudancas.length > 0) {
            setIaExtractSuccess(`⚠️ A IA detetou alterações face ao que já estava registado — confirme antes de gravar: ${mudancas.join(" · ")}.${dicaValidade}`);
          } else {
            setIaExtractSuccess(`✓ IA confirmou os dados já registados: ${resultadoIA.seguradora || "(seguradora não identificada)"} • Apólice ${resultadoIA.apolice_numero || "N/D"} (Validade: ${resultadoIA.apolice_validade || "N/D"}${dicaValidade}).`);
          }
        }
      } else {
        const valorAntigoSeguradora = formPCCompanhia;
        const valorAntigoApoliceNum = formPCApoliceNum;
        const valorAntigoValidade = formPCValidade;

        if (resultadoIA.seguradora) setFormPCCompanhia(resultadoIA.seguradora);
        if (resultadoIA.apolice_numero) setFormPCApoliceNum(resultadoIA.apolice_numero);
        if (resultadoIA.apolice_validade) setFormPCValidade(resultadoIA.apolice_validade);
        if (resultadoIA.capital_seguro > 0) setFormPCCapitalEdificio(String(resultadoIA.capital_seguro));
        if (resultadoIA.franquia > 0) setFormPCFranquia(String(resultadoIA.franquia));
        setFormPCDocumentoNome(file.name);
        setFormPCDocumentosAnexos(prev => [...prev, novoAnexo]);
        if (falhaLeituraIA) {
          setIaExtractSuccess(`⚠️ Não foi possível ler este documento com IA — o documento foi anexado na mesma. Preencha/confirme os dados manualmente.`);
        } else if (nadaReconhecido) {
          setIaExtractSuccess(`⚠️ A IA não conseguiu identificar dados neste documento — preencha manualmente. O documento foi anexado na mesma.`);
        } else {
          const mudancas = [
            descreverMudancaSeguro("Seguradora", valorAntigoSeguradora, resultadoIA.seguradora),
            descreverMudancaSeguro("Nº Apólice", valorAntigoApoliceNum, resultadoIA.apolice_numero),
            descreverMudancaSeguro("Validade", valorAntigoValidade, resultadoIA.apolice_validade)
          ].filter((m): m is string => !!m);
          if (mudancas.length > 0) {
            setIaExtractSuccess(`⚠️ A IA detetou alterações face ao que já estava registado — confirme antes de gravar: ${mudancas.join(" · ")}.`);
          } else {
            setIaExtractSuccess(`✓ IA confirmou os dados já registados da fatura do edifício: ${resultadoIA.seguradora || "(seguradora não identificada)"} • Apólice ${resultadoIA.apolice_numero || "N/D"}.`);
          }
        }
      }
    } catch (err: any) {
      console.error("Erro ao carregar documento de seguro:", err);
      showToast(err?.message || "Não foi possível carregar o documento. Por favor tente novamente.");
    } finally {
      setIsExtractingIA(false);
    }
  };

  const handleRemoverDocumentoAnexo = (index: number, isPartesComuns: boolean = false) => {
    if (isPartesComuns) {
      setFormPCDocumentosAnexos(prev => prev.filter((_, i) => i !== index));
    } else {
      setFormDocumentosAnexos(prev => prev.filter((_, i) => i !== index));
    }
  };

  // Gravar Seguro de Fração
  const handleGuardarSeguroFracao = async () => {
    if (!modalSeguroFracao.fracao) return;
    const fracao = modalSeguroFracao.fracao;

    // Antes, exigir Seguradora + Nº de Apólice + Validade para guardar
    // bloqueava TUDO, incluindo os documentos já anexados (fatura/apólice
    // em formDocumentosAnexos) — um PDF anexado sem esses 3 campos ainda
    // preenchidos ficava só em estado local e perdia-se ao fechar o modal,
    // nunca chegando a seguros_fracoes. Agora só bloqueia se não há
    // nenhuma informação útil para guardar (nem seguradora nem nenhum
    // documento anexado); com dados incompletos, guarda mesmo assim e
    // força "Pendente" para a administração confirmar depois.
    if (!formSeguradora.trim() && formDocumentosAnexos.length === 0) {
      alert("Preencha pelo menos a Seguradora ou anexe um documento (apólice/fatura) para guardar.");
      return;
    }
    const dadosIncompletos = !formSeguradora.trim() || !formApoliceNum.trim() || !formValidade.trim();

    // Antes, escolher "Válido" no Estado de Validação com a Seguradora/Nº
    // Apólice/Validade por preencher (ex.: a IA não conseguiu ler a data na
    // apólice anexada) era silenciosamente ignorado — o código revertia
    // sozinho para "Pendente" sem avisar, e o administrador só via "não me
    // deixa confirmar" sem perceber porquê. Avisa agora exatamente qual(is)
    // campo(s) falta(m), em vez de reverter a escolha em silêncio.
    if (formEstadoValidacao === "Valido" && dadosIncompletos) {
      const camposEmFalta = [
        !formSeguradora.trim() && "Companhia de Seguros",
        !formApoliceNum.trim() && "Nº da Apólice",
        !formValidade.trim() && "Data de Validade / Renovação"
      ].filter(Boolean).join(", ");
      alert(`Não é possível confirmar como "Válido" com campos obrigatórios por preencher: ${camposEmFalta}.\n\nPreencha-os (reveja o documento anexado, se necessário) e tente novamente.`);
      return;
    }

    const seguroObj: SeguroFracao = {
      id: modalSeguroFracao.seguroExistente?.id || `seg-frac-${fracao.id_fracao}`,
      fracao_id: fracao.id_fracao,
      seguradora: formSeguradora.trim() || "A confirmar",
      apolice_numero: formApoliceNum.trim() || "A confirmar",
      // Coluna "date" no Supabase — nunca enviar string vazia (rebenta o
      // insert em silêncio do lado do dbUpsert, que o chamador nem vê).
      apolice_validade: formValidade.trim() || null,
      tipo_cobertura: formTipoCobertura.trim() || "Incêndio e Multirriscos",
      capital_seguro: parseValorMonetario(formCapitalSeguro),
      documento_url: formDocumentoUrl || modalSeguroFracao.seguroExistente?.documento_url || undefined,
      documentos_anexos: formDocumentosAnexos,
      estado_validacao: dadosIncompletos ? "Pendente" : formEstadoValidacao,
      atualizado_em: new Date().toISOString()
    };

    // 1. Gravar em seguros_fracoes
    const res = await saveSeguroFracaoToSupabase(seguroObj);
    if (!res.success) {
      alert("Não foi possível guardar o seguro desta fração: " + (res.error || "erro desconhecido"));
      console.warn("[Seguros] Aviso ao gravar seguros_fracoes:", res.error);
      return;
    }

    // Notifica a fração por push quando o seguro passa a validar-se de
    // verdade agora (não em todo "guardar", só na transição real para
    // "Válido") — pedido explícito do administrador: já tinha ficado
    // definido, nunca chegou a ser implementado.
    const estadoAntes = modalSeguroFracao.seguroExistente?.estado_validacao;
    if (seguroObj.estado_validacao === "Valido" && estadoAntes !== "Valido") {
      fetch("/api/admin?acao=enviar-push", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id_predio: predio.id_predio,
          id_fracao: fracao.id_fracao,
          title: "✅ Seguro de Incêndio Validado",
          body: `A apólice da sua fração (${seguroObj.seguradora}, nº ${seguroObj.apolice_numero}) foi confirmada pela administração.`
        })
      }).catch(console.error);
    }

    // 2. Atualizar tabela de fracoes no Supabase
    if (isSupabaseConfigured) {
      await dbUpdate("fracoes", {
        seguradora: seguroObj.seguradora,
        apolice_num: seguroObj.apolice_numero,
        apolice_validade: seguroObj.apolice_validade
      }, [["id_fracao", "eq", fracao.id_fracao]]);
    }

    // 3. Atualizar estados em memória
    setSegurosFracoesMap(prev => ({
      ...prev,
      [fracao.id_fracao]: seguroObj
    }));

    if (onUpdateFracoes) {
      const novasFracoes = fracoes.map(f => {
        if (f.id_fracao === fracao.id_fracao) {
          return {
            ...f,
            seguradora: seguroObj.seguradora,
            apolice_num: seguroObj.apolice_numero,
            apolice_validade: seguroObj.apolice_validade
          };
        }
        return f;
      });
      onUpdateFracoes(novasFracoes);
    }

    showToast(dadosIncompletos
      ? `⚠️ Guardado como Pendente — faltam dados da apólice da Fração ${fracao.fracao_nome} (seguradora/nº/validade).`
      : `✓ Apólice da Fração ${fracao.fracao_nome} atualizada e validada com sucesso!`);
    setModalSeguroFracao({ isOpen: false, fracao: null });
  };

  // Eliminar Seguro de Fração
  const handleEliminarSeguroFracao = async () => {
    if (!modalSeguroFracao.fracao) return;
    const fracao = modalSeguroFracao.fracao;

    if (!confirm(`Tem a certeza de que pretende eliminar a apólice de seguro associada à Fração ${fracao.fracao_nome}? O estado passará a "Por Receber".`)) {
      return;
    }

    const seguroId = modalSeguroFracao.seguroExistente?.id || `seg-frac-${fracao.id_fracao}`;
    await deleteSeguroFracaoFromSupabase(seguroId);

    if (isSupabaseConfigured) {
      await dbUpdate("fracoes", {
        seguradora: null,
        apolice_num: null,
        apolice_validade: null
      }, [["id_fracao", "eq", fracao.id_fracao]]);
    }

    setSegurosFracoesMap(prev => {
      const copia = { ...prev };
      delete copia[fracao.id_fracao];
      return copia;
    });

    if (onUpdateFracoes) {
      const novasFracoes = fracoes.map(f => {
        if (f.id_fracao === fracao.id_fracao) {
          return {
            ...f,
            seguradora: "",
            apolice_num: "",
            apolice_validade: ""
          };
        }
        return f;
      });
      onUpdateFracoes(novasFracoes);
    }

    showToast(`Apólice da Fração ${fracao.fracao_nome} eliminada. A fração requer agora comprovativo.`);
    setModalSeguroFracao({ isOpen: false, fracao: null });
  };

  // Gravar Apólice de Partes Comuns
  const handleGuardarSeguroPartesComuns = async () => {
    // Mesma correção de handleGuardarSeguroFracao: não bloquear o
    // documento anexado por faltarem campos estruturados.
    if (!formPCCompanhia.trim() && formPCDocumentosAnexos.length === 0) {
      alert("Preencha pelo menos a Seguradora ou anexe um documento (apólice/fatura) para guardar.");
      return;
    }
    const dadosPCIncompletos = !formPCCompanhia.trim() || !formPCApoliceNum.trim() || !formPCValidade.trim();

    const seguroPC: SeguroPartesComuns = {
      id: apoliceEdificio?.id || `seg-pc-${predio.id_predio}`,
      condominio_id: predio.id_predio,
      seguradora: formPCCompanhia.trim() || "A confirmar",
      apolice_numero: formPCApoliceNum.trim() || "A confirmar",
      apolice_validade: formPCValidade.trim() || null,
      tomador_seguro: formPCTomador.trim() || `Condomínio ${predio.nome}`,
      capital_seguro_edificio: parseValorMonetario(formPCCapitalEdificio),
      franquia: parseValorMonetario(formPCFranquia),
      contacto_mediador: formPCMediador.trim() || undefined,
      documento_url: formPCDocumentosAnexos[formPCDocumentosAnexos.length - 1]?.url || apoliceEdificio?.documento_url || undefined,
      documentos_anexos: formPCDocumentosAnexos,
      estado: dadosPCIncompletos ? "Pendente" : "Ativo",
      atualizado_em: new Date().toISOString()
    };

    const res = await saveSeguroPartesComunsToSupabase(seguroPC);
    if (!res.success) {
      alert("Não foi possível guardar a apólice das partes comuns: " + (res.error || "erro desconhecido"));
      console.warn("[Seguros PC] Erro ao gravar:", res.error);
      return;
    }

    setApoliceEdificio(seguroPC);
    showToast(dadosPCIncompletos
      ? "⚠️ Guardado como Pendente — faltam dados da apólice das partes comuns (seguradora/nº/validade)."
      : "✓ Apólice de Partes Comuns registada e sincronizada com sucesso!");
    setModalSeguroPartesComunsOpen(false);
  };

  // Eliminar Apólice de Partes Comuns
  const handleEliminarSeguroPartesComuns = async () => {
    if (!apoliceEdificio) return;
    if (!confirm("Tem a certeza de que pretende eliminar o registo da apólice de seguro das partes comuns?")) {
      return;
    }

    await deleteSeguroPartesComunsFromSupabase(apoliceEdificio.id);
    setApoliceEdificio(null);
    showToast("Registo da apólice de partes comuns eliminado.");
    setModalSeguroPartesComunsOpen(false);
  };

  // Abrir modal de criação/edição de sinistro
  const abrirModalSinistro = (sinistro?: SinistroSeguro) => {
    if (sinistro) {
      setModalSinistro({ isOpen: true, sinistroEditando: sinistro });
      setFormSinFracaoId(sinistro.id_fracao || "");
      setFormSinTipo(sinistro.tipo_sinistro);
      setFormSinDataOcorrencia(sinistro.data_ocorrencia);
      setFormSinDataParticipacao(sinistro.data_participacao);
      setFormSinSeguradora(sinistro.seguradora);
      setFormSinNumApolice(sinistro.num_apolice);
      setFormSinNumProcesso(sinistro.num_processo_sinistro);
      setFormSinPeritoNome(sinistro.perito_nome || "");
      setFormSinPeritoContacto(sinistro.perito_contacto || "");
      setFormSinDataPeritagem(sinistro.data_peritagem || "");
      setFormSinDescricaoDanos(sinistro.descricao_danos);
      setFormSinValorEstimado(sinistro.valor_estimado_danos ? String(sinistro.valor_estimado_danos) : "");
      setFormSinValorAprovado(sinistro.valor_indemnizacao_aprovado ? String(sinistro.valor_indemnizacao_aprovado) : "");
      setFormSinFranquia(sinistro.franquia_aplicavel ? String(sinistro.franquia_aplicavel) : "");
      setFormSinEstado(sinistro.estado);
      setFormSinObservacoes(sinistro.observacoes || "");
    } else {
      setModalSinistro({ isOpen: true, sinistroEditando: null });
      setFormSinFracaoId("");
      setFormSinTipo("INUNDACAO_AGUA");
      setFormSinDataOcorrencia(new Date().toISOString().split("T")[0]);
      setFormSinDataParticipacao(new Date().toISOString().split("T")[0]);
      setFormSinSeguradora(apoliceEdificio?.seguradora || "Fidelidade");
      setFormSinNumApolice(apoliceEdificio?.apolice_numero || "");
      setFormSinNumProcesso(`SIN/${new Date().getFullYear()}/${Math.floor(1000 + Math.random() * 9000)}`);
      setFormSinPeritoNome("");
      setFormSinPeritoContacto("");
      setFormSinDataPeritagem("");
      setFormSinDescricaoDanos("");
      setFormSinValorEstimado("");
      setFormSinValorAprovado("");
      setFormSinFranquia(apoliceEdificio?.franquia ? String(apoliceEdificio.franquia) : "");
      setFormSinEstado("PARTICIPADO");
      setFormSinObservacoes("");
    }
  };

  // Gravar Sinistro
  const handleGuardarSinistro = async () => {
    if (!formSinDescricaoDanos.trim() || !formSinNumProcesso.trim()) {
      alert("Por favor indique o Nº de Processo e a Descrição dos Danos do sinistro.");
      return;
    }

    const fracaoSel = predioFracoes.find(f => f.id_fracao === formSinFracaoId);
    const novoSinistro: SinistroSeguro = {
      id_sinistro: modalSinistro.sinistroEditando?.id_sinistro || `SIN-${new Date().getFullYear()}-${Math.floor(10 + Math.random() * 90)}`,
      id_predio: predio.id_predio,
      id_fracao: formSinFracaoId || undefined,
      fracao_nome: fracaoSel?.fracao_nome || (formSinFracaoId ? undefined : "Partes Comuns"),
      tipo_sinistro: formSinTipo,
      data_ocorrencia: formSinDataOcorrencia,
      data_participacao: formSinDataParticipacao,
      seguradora: formSinSeguradora.trim(),
      num_apolice: formSinNumApolice.trim(),
      num_processo_sinistro: formSinNumProcesso.trim(),
      perito_nome: formSinPeritoNome.trim() || undefined,
      perito_contacto: formSinPeritoContacto.trim() || undefined,
      data_peritagem: formSinDataPeritagem.trim() || undefined,
      descricao_danos: formSinDescricaoDanos.trim(),
      valor_estimado_danos: parseValorMonetario(formSinValorEstimado),
      valor_indemnizacao_aprovado: formSinValorAprovado.trim() ? parseValorMonetario(formSinValorAprovado) : undefined,
      franquia_aplicavel: formSinFranquia.trim() ? parseValorMonetario(formSinFranquia) : undefined,
      estado: formSinEstado,
      observacoes: formSinObservacoes.trim() || undefined
    };

    await saveSinistroToSupabase(novoSinistro);

    setSinistros(prev => {
      const existe = prev.some(s => s.id_sinistro === novoSinistro.id_sinistro);
      if (existe) {
        return prev.map(s => s.id_sinistro === novoSinistro.id_sinistro ? novoSinistro : s);
      }
      return [novoSinistro, ...prev];
    });

    showToast(`✓ Processo de sinistro ${novoSinistro.num_processo_sinistro} guardado com sucesso!`);
    setModalSinistro({ isOpen: false, sinistroEditando: null });
  };

  // Envio real da Participação Formal de Sinistro à seguradora — antes só
  // existia a versão de exemplo no ecrã "Minutas & Simulador".
  const handleEnviarParticipacaoSeguradora = async () => {
    if (!formSinSeguradoraEmail.trim()) {
      alert("Indique o email da seguradora para onde enviar a participação.");
      return;
    }
    if (!formSinNumProcesso.trim() || !formSinDescricaoDanos.trim()) {
      alert("Preencha o Nº de Processo e a Descrição dos Danos antes de enviar a participação.");
      return;
    }

    setEnviandoParticipacaoSinistro(true);
    try {
      const resp = await fetch("/api/pdf?tipo=participacao-sinistro", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          numeroSinistro: formSinNumProcesso,
          apoliceNumero: formSinNumApolice,
          seguradoraNome: formSinSeguradora,
          predioNome: predio.nome,
          predioNif: predio.nif,
          email: formSinSeguradoraEmail.trim(),
          predio: predio.id_predio,
          ano: new Date().getFullYear(),
          administradorNome: loggedUser.nome,
          assinaturaAdminBase64: predio.patrimonio?.assinatura_admin_base64
        })
      });
      const resultado = await resp.json();
      if (!resp.ok || !resultado.ok) throw new Error(resultado?.error || "Falha ao enviar a participação");

      showToast(`✓ Participação formal enviada para ${formSinSeguradoraEmail.trim()}!`);
    } catch (err: any) {
      alert(`❌ Erro ao enviar a participação à seguradora: ${err?.message || "erro desconhecido"}`);
    } finally {
      setEnviandoParticipacaoSinistro(false);
    }
  };

  // Eliminar Sinistro
  const handleEliminarSinistro = async (idSinistro: string) => {
    if (!confirm(`Tem a certeza de que pretende eliminar o registo do sinistro ${idSinistro}?`)) {
      return;
    }
    await deleteSinistroFromSupabase(idSinistro);
    setSinistros(prev => prev.filter(s => s.id_sinistro !== idSinistro));
    showToast(`Registo de sinistro ${idSinistro} eliminado com sucesso.`);
  };

  const enviarNotificacaoApolice = async (email: string, nome: string, fracaoNome: string) => {
    const resp = await fetch("/api/email?acao=notificar", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        to: email,
        nomeDestinatario: nome,
        assunto: `Notificação Legal — Seguro de Incêndio da Fração ${fracaoNome}`,
        mensagem: `Nos termos do <strong>Artigo 1429.º do Código Civil</strong>, é obrigatório o seguro contra o risco de incêndio da sua fração e das partes comuns do edifício.<br><br>Solicitamos o envio do comprovativo de apólice em vigor (ou da sua renovação) referente à fração <strong>${fracaoNome}</strong>, no mais curto espaço de tempo possível.<br><br>Caso já tenha efetuado a contratação/renovação, agradecemos o envio do comprovativo por email.`
      })
    });
    const resultado = await resp.json();
    if (!resp.ok || !resultado.ok) throw new Error(resultado?.error || "Falha ao enviar notificação");
  };

  // Enviar agora ou agendar para depois (mesmo mecanismo de
  // agendamentos_avisos usado nas notas de cobrança em atraso) — pedido
  // explícito do administrador para incluir também o pedido de apólice de
  // Seguro de Incêndio.
  const [modoEnvioApolice, setModoEnvioApolice] = useState<"imediato" | "agendado">("imediato");
  const [dataHoraApolice, setDataHoraApolice] = useState<string>("");

  const handleAgendarPedidoApolice = async (fracao: Fracao) => {
    if (!dataHoraApolice) {
      alert("Escolhe a data/hora de envio.");
      return;
    }
    try {
      const { ok, error } = await dbInsertComDetalhe("agendamentos_avisos", {
        id_agendamento: "ag-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
        id_predio: predio.id_predio,
        tipo: "Notificação Seguro de Incêndio",
        ids_avisos: [],
        payload: { id_fracao: fracao.id_fracao },
        data_hora_agendada: new Date(dataHoraApolice).toISOString(),
        estado: "Pendente"
      });
      if (!ok) throw new Error(error || "Não foi possível agendar o envio");
      showToast(`🕐 Notificação agendada para ${new Date(dataHoraApolice).toLocaleString("pt-PT")} (Fração ${fracao.fracao_nome}).`);
      await recarregarNotificacoesAgendadas();
      setNotifModalFracao(null);
      setModoEnvioApolice("imediato");
      setDataHoraApolice("");
    } catch (err: any) {
      alert(`❌ Erro ao agendar: ${err?.message || "erro desconhecido"}`);
    }
  };

  const handleEnviarPedidoApolice = (fracao: Fracao) => {
    const email = fracao.proprietario?.email;
    if (!email) {
      alert(`A fração ${fracao.fracao_nome} não tem email de proprietário registado.`);
      return;
    }
    if (modoEnvioApolice === "agendado") {
      handleAgendarPedidoApolice(fracao);
      return;
    }
    triggerSendReaction("email", `A enviar notificação de apólice de seguro: Fração ${fracao.fracao_nome}`, async () => {
      try {
        await enviarNotificacaoApolice(email, fracao.proprietario?.nome || fracao.fracao_nome, fracao.fracao_nome);
        showToast(`📧 Notificação legal enviada com sucesso para o condómino da Fração ${fracao.fracao_nome}!`);
        setNotifModalFracao(null);
      } catch (err: any) {
        alert(`❌ Erro ao enviar a notificação: ${err?.message || "erro desconhecido"}`);
        throw err;
      }
    });
  };

  return (
    <div className="space-y-6 animate-fadeIn" id="gestao-sinistros-seguros-view">
      {/* Toast */}
      {toastMsg && (
        <div className="fixed bottom-6 right-6 z-50 bg-slate-900 text-white px-5 py-3 rounded-2xl shadow-2xl border border-emerald-500 flex items-center gap-3 animate-fade-in text-xs font-bold">
          <CheckCircle2 className="h-5 w-5 text-emerald-400" />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* Top Banner */}
      <div className="bg-gradient-to-br from-slate-900 via-slate-950 to-emerald-950 p-6 sm:p-7 rounded-3xl text-white shadow-xl border border-emerald-500/30 relative overflow-hidden flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="absolute top-0 right-0 w-96 h-96 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none -mr-20 -mt-20"></div>

        <div className="space-y-1.5 relative z-10">
          <div className="flex items-center space-x-2">
            <span className="p-1.5 bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 rounded-lg text-xs font-black uppercase tracking-wider flex items-center gap-1.5">
              <ShieldCheck className="h-3.5 w-3.5" /> Gestão de Seguros & Sinistros
            </span>
            <span className="text-xs text-slate-600 font-mono">Artigo 1429.º do Código Civil</span>
          </div>
          <h2 className="text-xl sm:text-2xl font-black tracking-tight text-white">
            Seguro Obrigatório de Incêndio & Gestão de Sinistros
          </h2>
          <p className="text-xs text-slate-600 max-w-2xl leading-relaxed">
            Controlo rigoroso das apólices de seguro contra o risco de incêndio de cada fração e das partes comuns do edifício, com leitura OCR por IA, gestão de alertas de caducidade e acompanhamento de sinistros.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0 relative z-10">
          <div className="inline-flex rounded-2xl border border-emerald-500/30 bg-slate-900/90 p-1 text-xs shadow-inner">
            <button
              type="button"
              onClick={() => setActiveTab("apolices_fracoes")}
              className={`px-4 py-2 rounded-xl font-bold transition-all cursor-pointer ${
                activeTab === "apolices_fracoes" ? "bg-emerald-600 text-white shadow-xs" : "text-slate-600 hover:text-white"
              }`}
            >
              Apólices das Frações ({predioFracoes.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("sinistros")}
              className={`px-4 py-2 rounded-xl font-bold transition-all cursor-pointer ${
                activeTab === "sinistros" ? "bg-emerald-600 text-white shadow-xs" : "text-slate-600 hover:text-white"
              }`}
            >
              Sinistros Ativos ({sinistros.length})
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("apolice_predio")}
              className={`px-4 py-2 rounded-xl font-bold transition-all cursor-pointer ${
                activeTab === "apolice_predio" ? "bg-emerald-600 text-white shadow-xs" : "text-slate-600 hover:text-white"
              }`}
            >
              Seguro Partes Comuns {apoliceEdificio ? "✓" : "•"}
            </button>
          </div>
        </div>
      </div>

      {/* Global Alert for Expired/Missing Insurance Policies */}
      {fracoesExpiradasOuPendentes.length > 0 && (
        <div className="border-l-4 border-red-600 bg-red-50 dark:bg-red-950/40 p-4 sm:p-5 rounded-r-3xl border border-r-red-200 dark:border-r-red-900 border-y-red-200 dark:border-y-red-900 shadow-sm flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="bg-red-600 text-white font-black text-xs px-2.5 py-1 rounded-lg uppercase tracking-wider shrink-0 flex items-center gap-1.5 mt-0.5">
              <AlertTriangle className="h-4 w-4" />
              <span>Atenção!</span>
            </div>
            <div>
              <h4 className="font-black text-sm text-red-950 dark:text-red-200">
                {fracoesExpiradasOuPendentes.length} Fração(ões) com Seguro de Incêndio Fora de Validade ou Por Receber!
              </h4>
              <p className="text-xs text-red-800 dark:text-red-300 mt-0.5 max-w-3xl leading-relaxed">
                Nos termos do <strong>Artigo 1429.º do Código Civil</strong>, é obrigatório o seguro contra o risco de incêndio do edifício. A administração deve exigir anualmente o envio do comprovativo de renovação ou contratar o seguro pelo valor fixado pela assembleia a expensas do proprietário.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              const comEmail = fracoesExpiradasOuPendentes.filter(f => f.proprietario?.email);
              if (comEmail.length === 0) {
                alert("Nenhuma das frações em incumprimento tem email de proprietário registado.");
                return;
              }
              triggerSendReaction("email", `A notificar ${comEmail.length} fração(ões) com seguro em falta/expirado...`, async () => {
                try {
                  let enviados = 0;
                  for (const f of comEmail) {
                    try {
                      await enviarNotificacaoApolice(f.proprietario!.email, f.proprietario?.nome || f.fracao_nome, f.fracao_nome);
                      enviados += 1;
                    } catch (errFracao) {
                      console.warn(`Falha ao notificar fração ${f.fracao_nome}:`, errFracao);
                    }
                  }
                  showToast(`📧 Enviados avisos para ${enviados} de ${comEmail.length} frações em incumprimento!`);
                } catch (err: any) {
                  alert(`❌ Erro ao notificar as frações: ${err?.message || "erro desconhecido"}`);
                  throw err;
                }
              });
            }}
            className="bg-red-600 hover:bg-red-700 active:scale-95 text-white font-black text-xs px-4 py-2.5 rounded-xl shadow-md transition-all shrink-0 cursor-pointer flex items-center gap-2"
          >
            <Send className="h-4 w-4" />
            <span>Notificar Frações em Falta</span>
          </button>
        </div>
      )}

      {/* TAB 1: APÓLICES DAS FRAÇÕES */}
      {activeTab === "apolices_fracoes" && (
        <div className="space-y-4">
          {/* Summary Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                <Building2 className="h-5 w-5" />
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-slate-600 block">Total de Frações</span>
                <span className="text-lg font-black text-slate-800 dark:text-white font-mono">{predioFracoes.length}</span>
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-emerald-200/60 dark:border-emerald-900/60 shadow-xs flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300">
                <ShieldCheck className="h-5 w-5" />
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-emerald-800 dark:text-emerald-300 block">Apólices Válidas</span>
                <span className="text-lg font-black text-emerald-700 dark:text-emerald-400 font-mono">{fracoesValidas.length}</span>
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-red-200/60 dark:border-red-900/60 shadow-xs flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300">
                <ShieldAlert className="h-5 w-5" />
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-red-800 dark:text-red-300 block">Expiradas / Por Receber</span>
                <span className="text-lg font-black text-red-600 dark:text-red-400 font-mono">{fracoesExpiradasOuPendentes.length}</span>
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs flex items-center gap-3">
              <div className="p-2.5 rounded-xl bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300">
                <Sparkles className="h-5 w-5" />
              </div>
              <div>
                <span className="text-[10px] uppercase font-bold text-slate-600 block">Conformidade Legal</span>
                <span className="text-lg font-black text-blue-600 dark:text-blue-400 font-mono">
                  {predioFracoes.length > 0 ? Math.round((fracoesValidas.length / predioFracoes.length) * 100) : 0}%
                </span>
              </div>
            </div>
          </div>

          {/* Search & Filters */}
          <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="relative w-full sm:w-80">
              <Search className="h-4 w-4 text-slate-600 absolute left-3 top-3" />
              <input
                type="text"
                value={searchTerm}
                onChange={e => setSearchTerm(e.target.value)}
                placeholder="Pesquisar fração, condómino, apólice..."
                className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 dark:border-slate-800 dark:bg-slate-950 dark:text-white focus:outline-emerald-500"
              />
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto overflow-x-auto">
              {(["TODOS", "VALIDO", "EXPIRADO", "POR_RECEBER"] as const).map(st => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap cursor-pointer ${
                    statusFilter === st
                      ? "bg-slate-900 text-white dark:bg-emerald-600"
                      : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200"
                  }`}
                >
                  {st === "TODOS" ? "Todas as Frações" :
                   st === "VALIDO" ? "Válidas" :
                   st === "EXPIRADO" ? "Expiradas" : "Por Receber"}
                </button>
              ))}
            </div>
          </div>

          {/* Fraction List */}
          <div className="bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden divide-y divide-slate-100 dark:divide-slate-800">
            {fracoesFiltradas.length === 0 ? (
              <div className="p-8 text-center text-slate-600 text-xs">
                Nenhuma fração encontrada com os filtros selecionados.
              </div>
            ) : (
              fracoesFiltradas.map(fracao => {
                const status = checkSeguroStatus(fracao);
                const isExpiredOrMissing = status !== "VALIDO";
                const seguroDb = segurosFracoesMap[fracao.id_fracao];
                const seguradora = seguroDb?.seguradora || fracao.seguradora;
                const apoliceNum = seguroDb?.apolice_numero || fracao.apolice_num;
                const validade = seguroDb?.apolice_validade || fracao.apolice_validade;
                const capital = seguroDb?.capital_seguro;

                return (
                  <div
                    key={fracao.id_fracao}
                    className={`p-4 sm:p-5 transition-colors ${
                      isExpiredOrMissing ? "bg-red-50/20 dark:bg-red-950/15" : "hover:bg-slate-50/50 dark:hover:bg-slate-800/50"
                    }`}
                  >
                    <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                      {/* Fraction & Owner Info */}
                      <div className="flex items-start gap-3.5">
                        <div className={`p-3 rounded-2xl border shrink-0 ${
                          status === "VALIDO"
                            ? "bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-950 dark:text-emerald-300 dark:border-emerald-800"
                            : status === "EXPIRADO"
                            ? "bg-red-100 text-red-700 border-red-200 dark:bg-red-950 dark:text-red-300 dark:border-red-800"
                            : "bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-800"
                        }`}>
                          {status === "VALIDO" ? <ShieldCheck className="h-5 w-5" /> : <ShieldAlert className="h-5 w-5" />}
                        </div>

                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h4 className="font-black text-sm text-slate-900 dark:text-white">
                              Fração {fracao.fracao_nome} ({fracao.piso})
                            </h4>
                            <span className="text-xs text-slate-600 dark:text-slate-400 font-medium">
                              • {fracao.proprietario?.nome || "Sem proprietário atribuído"}
                            </span>
                            {fracao.proprietario?.email && (
                              <span className="text-[11px] text-slate-600 font-mono">
                                ({fracao.proprietario.email})
                              </span>
                            )}
                            {segurosFracoesMap[fracao.id_fracao]?.submetido_por === "condomino" && segurosFracoesMap[fracao.id_fracao]?.estado_validacao === "Pendente" && (
                              <span className="bg-violet-100 text-violet-700 border border-violet-200 font-black text-[9px] px-1.5 py-0.5 rounded-full uppercase flex items-center gap-1">
                                <i className="fa-solid fa-user"></i> Submetido pelo Condómino — por rever
                              </span>
                            )}
                            {notificacoesAgendadasMap[fracao.id_fracao] && (
                              <span
                                className="bg-indigo-100 text-indigo-700 border border-indigo-200 dark:bg-indigo-950 dark:text-indigo-300 dark:border-indigo-800 font-black text-[9px] px-1.5 py-0.5 rounded-full uppercase flex items-center gap-1"
                                title={`Notificação de pedido de comprovativo agendada para ${new Date(notificacoesAgendadasMap[fracao.id_fracao]).toLocaleString("pt-PT")}`}
                              >
                                <Clock className="h-2.5 w-2.5" /> Notificação Agendada — {new Date(notificacoesAgendadasMap[fracao.id_fracao]).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}
                              </span>
                            )}
                          </div>

                          {/* Red Bracket Callout for Expired or Unreceived */}
                          {isExpiredOrMissing && (
                            <div className="border-l-4 border-red-600 bg-red-50 dark:bg-red-950/60 pl-3 py-1 pr-2 rounded-r-lg my-1 flex items-center gap-2">
                              <span className="bg-red-600 text-white font-black text-[9px] px-1.5 py-0.2 rounded uppercase">
                                Atenção!
                              </span>
                              <span className="text-xs font-bold text-red-900 dark:text-red-200">
                                {status === "POR_RECEBER" 
                                  ? "Apólice de Seguro por Receber / Não Apresentada!" 
                                  : `Seguro Obrigatório Fora de Validade (Expirou a ${validade})!`}
                              </span>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 dark:text-slate-400 font-mono">
                            <span>Seguradora: <strong className="text-slate-800 dark:text-slate-200">{seguradora || "Não Fornecida"}</strong></span>
                            <span>•</span>
                            <span>Nº Apólice: <strong className="text-slate-800 dark:text-slate-200">{apoliceNum || "Pendente"}</strong></span>
                            <span>•</span>
                            <span>Validade: <strong className={status === "VALIDO" ? "text-emerald-600 font-bold" : "text-red-600 font-bold"}>{validade || "Sem data"}</strong></span>
                            {capital ? (
                              <>
                                <span>•</span>
                                <span>Capital: <strong className="text-slate-700 dark:text-slate-200">{capital.toLocaleString("pt-PT")} €</strong></span>
                              </>
                            ) : null}
                          </div>
                        </div>
                      </div>

                      {/* Action Buttons */}
                      <div className="flex items-center gap-2 self-end lg:self-center">
                        <button
                          type="button"
                          onClick={() => abrirModalSeguroFracao(fracao)}
                          className="px-3 py-2 rounded-xl text-xs font-bold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-all cursor-pointer flex items-center gap-1.5"
                          title="Carregar apólice, ler com IA ou editar manualmente"
                          aria-label="Carregar apólice, ler com IA ou editar manualmente"
                        >
                          <Edit3 className="h-3.5 w-3.5 text-emerald-600" />
                          <span>{apoliceNum ? "Editar Apólice" : "Registar / Ler com IA"}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => setNotifModalFracao(fracao)}
                          className={`px-3 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                            isExpiredOrMissing 
                              ? "bg-red-600 hover:bg-red-700 text-white shadow-xs" 
                              : "bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300"
                          }`}
                        >
                          <Send className="h-3.5 w-3.5" />
                          <span>{isExpiredOrMissing ? "Notificar Imediatamente" : "Solicitar Renovação"}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {/* TAB 2: SINISTROS */}
      {activeTab === "sinistros" && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800">
            <div>
              <h3 className="font-bold text-sm text-slate-800 dark:text-white flex items-center gap-2">
                <Flame className="h-4 w-4 text-amber-500" />
                <span>Processos de Sinistro do Edifício</span>
              </h3>
              <p className="text-xs text-slate-600">
                Registo e acompanhamento de sinistros (partes comuns ou frações), peritagens, estimativas de danos e indemnizações.
              </p>
            </div>

            <button
              type="button"
              onClick={() => abrirModalSinistro()}
              className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs px-4 py-2 rounded-xl flex items-center gap-1.5 shadow-sm cursor-pointer"
            >
              <Plus className="h-4 w-4" />
              <span>Participar Novo Sinistro</span>
            </button>
          </div>

          {sinistros.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 p-12 rounded-3xl border border-slate-200 dark:border-slate-800 text-center space-y-3">
              <div className="inline-flex p-4 rounded-2xl bg-emerald-50 dark:bg-emerald-950 text-emerald-600">
                <ShieldCheck className="h-8 w-8" />
              </div>
              <h4 className="font-bold text-base text-slate-800 dark:text-white">Nenhum sinistro em aberto</h4>
              <p className="text-xs text-slate-600 max-w-md mx-auto">
                Não existem processos de sinistro ativos ou pendentes de peritagem no edifício. Pode registar uma nova ocorrência caso ocorra um dano por água, incêndio ou sinistro elétrico.
              </p>
              <button
                type="button"
                onClick={() => abrirModalSinistro()}
                className="mt-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs px-4 py-2 rounded-xl cursor-pointer"
              >
                + Registar Ocorrência
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              {sinistros.map(sinistro => (
                <div 
                  key={sinistro.id_sinistro}
                  className="bg-white dark:bg-slate-900 p-5 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-3"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
                    <div className="flex items-center gap-2.5">
                      <span className="font-mono font-bold text-xs bg-slate-900 text-white dark:bg-emerald-950 dark:text-emerald-300 px-2.5 py-1 rounded-xl">
                        {sinistro.id_sinistro}
                      </span>
                      <h4 className="font-black text-sm text-slate-900 dark:text-white">
                        {sinistro.tipo_sinistro === "INUNDACAO_AGUA" ? "💧 Inundação / Danos por Água" :
                         sinistro.tipo_sinistro === "DANOS_ELETRICOS" ? "⚡ Danos Elétricos / Sobretensão" :
                         sinistro.tipo_sinistro === "INCENDIO" ? "🔥 Sinistro de Incêndio" :
                         sinistro.tipo_sinistro === "TEMPESTADE_INFILTRACAO" ? "🌪️ Tempestade / Infiltração" : "🛡️ Sinistro Geral"}
                      </h4>
                      {sinistro.fracao_nome && (
                        <span className="text-xs text-slate-600 font-bold">• Fração {sinistro.fracao_nome}</span>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <span className={`px-2.5 py-1 rounded-xl text-[10px] font-black uppercase tracking-wider ${
                        sinistro.estado === "REPARACAO_EM_CURSO" ? "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300" :
                        sinistro.estado === "PARTICIPADO" ? "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" :
                        sinistro.estado === "CONCLUIDO_PAGO" ? "bg-emerald-100 text-emerald-800" :
                        sinistro.estado === "RECUSADO" ? "bg-red-100 text-red-800" :
                        "bg-slate-100 text-slate-800 dark:bg-slate-800 dark:text-slate-200"
                      }`}>
                        {sinistro.estado.replace(/_/g, " ")}
                      </span>

                      <button
                        type="button"
                        onClick={() => abrirModalSinistro(sinistro)}
                        className="p-1.5 text-slate-600 hover:text-slate-700 dark:hover:text-white rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800"
                        title="Editar Sinistro"
                        aria-label="Editar Sinistro"
                      >
                        <Edit3 className="h-4 w-4" />
                      </button>

                      <button
                        type="button"
                        onClick={() => handleEliminarSinistro(sinistro.id_sinistro)}
                        className="p-1.5 text-red-400 hover:text-red-700 rounded-lg hover:bg-red-50 dark:hover:bg-red-950/40"
                        title="Eliminar Sinistro"
                        aria-label="Eliminar Sinistro"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    "{sinistro.descricao_danos}"
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 bg-slate-50 dark:bg-slate-950 p-3.5 rounded-2xl text-xs font-mono">
                    <div>
                      <span className="text-slate-600 text-[10px] block font-sans">Nº Processo Seguradora</span>
                      <strong className="text-slate-800 dark:text-slate-200">{sinistro.num_processo_sinistro}</strong>
                    </div>
                    <div>
                      <span className="text-slate-600 text-[10px] block font-sans">Seguradora / Apólice</span>
                      <span className="text-slate-700 dark:text-slate-300">{sinistro.seguradora} ({sinistro.num_apolice})</span>
                    </div>
                    <div>
                      <span className="text-slate-600 text-[10px] block font-sans">Peritagem</span>
                      <span className="text-slate-700 dark:text-slate-300">{sinistro.perito_nome || "Aguardando perito"}</span>
                    </div>
                    <div>
                      <span className="text-slate-600 text-[10px] block font-sans">Estimativa / Aprovado</span>
                      <strong className="text-emerald-600 font-black">
                        {sinistro.valor_estimado_danos.toFixed(2)} €
                        {sinistro.valor_indemnizacao_aprovado ? ` • Ap.: ${sinistro.valor_indemnizacao_aprovado.toFixed(2)} €` : ""}
                      </strong>
                    </div>
                  </div>

                  {sinistro.observacoes && (
                    <p className="text-[11px] text-slate-600 italic">
                      ℹ️ {sinistro.observacoes}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: SEGURO DAS PARTES COMUNS (EDIFÍCIO) */}
      {activeTab === "apolice_predio" && (
        <div className="bg-white dark:bg-slate-900 p-6 rounded-3xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
            <div className="flex items-center gap-2">
              <Building2 className="h-5 w-5 text-emerald-500" />
              <div>
                <h3 className="font-black text-sm text-slate-900 dark:text-white">
                  Apólice de Seguro das Partes Comuns (Multirriscos Condomínio)
                </h3>
                <span className="text-xs text-slate-600">Edifício: {predio.nome}</span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {apoliceEdificio ? (
                <>
                  <span className="text-xs font-bold text-emerald-600 bg-emerald-50 dark:bg-emerald-950 px-2.5 py-1 rounded-xl border border-emerald-200 dark:border-emerald-800">
                    ✓ Apólice Registada ({apoliceEdificio.apolice_numero})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setFormPCCompanhia(apoliceEdificio.seguradora);
                      setFormPCApoliceNum(apoliceEdificio.apolice_numero);
                      setFormPCValidade(apoliceEdificio.apolice_validade);
                      setFormPCTomador(apoliceEdificio.tomador_seguro || `Condomínio ${predio.nome}`);
                      setFormPCCapitalEdificio(apoliceEdificio.capital_seguro_edificio ? String(apoliceEdificio.capital_seguro_edificio) : "");
                      setFormPCFranquia(apoliceEdificio.franquia ? String(apoliceEdificio.franquia) : "");
                      setFormPCMediador(apoliceEdificio.contacto_mediador || "");
                      setFormPCDocumentosAnexos(apoliceEdificio.documentos_anexos && apoliceEdificio.documentos_anexos.length > 0 ? apoliceEdificio.documentos_anexos : (apoliceEdificio.documento_url ? [{ nome: "Apólice (documento original)", url: apoliceEdificio.documento_url, tipo: "Apólice", data_upload: apoliceEdificio.atualizado_em?.slice(0, 10) || new Date().toISOString().slice(0, 10) }] : []));
                      setModalSeguroPartesComunsOpen(true);
                    }}
                    className="bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-800 dark:text-slate-200 text-xs font-bold px-3 py-1.5 rounded-xl cursor-pointer flex items-center gap-1.5"
                  >
                    <Edit3 className="h-3.5 w-3.5" />
                    <span>Editar</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleEliminarSeguroPartesComuns}
                    className="text-red-500 hover:text-red-700 text-xs font-bold px-2 py-1.5 rounded-xl cursor-pointer hover:bg-red-50 dark:hover:bg-red-950/40"
                    title="Eliminar Apólice"
                    aria-label="Eliminar Apólice"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setFormPCCompanhia("");
                    setFormPCApoliceNum("");
                    setFormPCValidade("");
                    setFormPCTomador(`Condomínio ${predio.nome}`);
                    setFormPCCapitalEdificio("");
                    setFormPCFranquia("");
                    setFormPCMediador("");
                    setFormPCDocumentosAnexos([]);
                    setModalSeguroPartesComunsOpen(true);
                  }}
                  className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold px-4 py-2 rounded-xl cursor-pointer flex items-center gap-1.5 shadow-sm"
                >
                  <Plus className="h-4 w-4" />
                  <span>Registar Apólice das Partes Comuns</span>
                </button>
              )}
            </div>
          </div>

          {!apoliceEdificio ? (
            <div className="p-8 text-center space-y-3 bg-slate-50 dark:bg-slate-950 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
              <ShieldAlert className="h-10 w-10 text-amber-500 mx-auto" />
              <h4 className="font-bold text-sm text-slate-800 dark:text-white">Nenhuma apólice de partes comuns associada</h4>
              <p className="text-xs text-slate-600 max-w-md mx-auto">
                Ainda não foi carregada ou registada a apólice de seguro multirriscos para as áreas comuns deste edifício. Pode carregar o documento em PDF ou imagem para extração automática por IA ou preencher manualmente.
              </p>
              <button
                type="button"
                onClick={() => {
                  setFormPCCompanhia("");
                  setFormPCApoliceNum("");
                  setFormPCValidade("");
                  setFormPCTomador(`Condomínio ${predio.nome}`);
                  setFormPCCapitalEdificio("");
                  setFormPCFranquia("");
                  setFormPCMediador("");
                  setFormPCDocumentosAnexos([]);
                  setModalSeguroPartesComunsOpen(true);
                }}
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs px-4 py-2 rounded-xl cursor-pointer"
              >
                + Carregar / Registar Apólice das Partes Comuns
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="p-4 bg-slate-50 dark:bg-slate-950 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-1">
                  <span className="text-[10px] text-slate-600 uppercase font-bold">Companhia de Seguros</span>
                  <h4 className="font-bold text-sm text-slate-800 dark:text-white">{apoliceEdificio.seguradora}</h4>
                  <span className="text-xs font-mono text-emerald-600 font-bold block">Apólice: {apoliceEdificio.apolice_numero}</span>
                </div>

                <div className="p-4 bg-slate-50 dark:bg-slate-950 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-1">
                  <span className="text-[10px] text-slate-600 uppercase font-bold">Capital Seguro Edifício</span>
                  <h4 className="font-black text-base text-slate-900 dark:text-white font-mono">
                    {apoliceEdificio.capital_seguro_edificio ? `${apoliceEdificio.capital_seguro_edificio.toLocaleString("pt-PT")} €` : "Não especificado"}
                  </h4>
                  <span className="text-xs text-slate-600">
                    Franquia: {apoliceEdificio.franquia ? `${apoliceEdificio.franquia} €` : "Sem franquia"}
                  </span>
                </div>

                <div className="p-4 bg-slate-50 dark:bg-slate-950 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-1">
                  <span className="text-[10px] text-slate-600 uppercase font-bold">Validade da Apólice</span>
                  <h4 className="font-black text-base text-emerald-600 font-mono">
                    {apoliceEdificio.apolice_validade}
                  </h4>
                  <span className="text-xs text-slate-600">
                    Tomador: {apoliceEdificio.tomador_seguro || `Condomínio ${predio.nome}`}
                  </span>
                </div>
              </div>

              {apoliceEdificio.contacto_mediador && (
                <div className="p-3 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-200 dark:border-slate-800 text-xs flex items-center gap-2">
                  <Phone className="h-4 w-4 text-slate-600" />
                  <span className="text-slate-600">Mediador / Contacto:</span>
                  <strong className="text-slate-800 dark:text-slate-200">{apoliceEdificio.contacto_mediador}</strong>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 1: REGISTO / EDIÇÃO DE SEGURO DE FRAÇÃO COM OCR IA                 */}
      {/* ========================================================================= */}
      {modalSeguroFracao.isOpen && modalSeguroFracao.fracao && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-xl w-full overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-800 my-8">
            <div className="bg-slate-900 p-5 text-white flex justify-between items-center border-b border-emerald-500/30">
              <div className="flex items-center gap-2.5">
                <ShieldCheck className="h-5 w-5 text-emerald-400" />
                <div>
                  <h3 className="font-bold text-sm leading-tight">
                    Seguro de Incêndio • Fração {modalSeguroFracao.fracao.fracao_nome}
                  </h3>
                  <span className="text-xs text-slate-600">
                    Proprietário: {modalSeguroFracao.fracao.proprietario?.nome || "Vago"}
                  </span>
                </div>
              </div>
              <button 
                type="button" 
                onClick={() => setModalSeguroFracao({ isOpen: false, fracao: null })} 
                className="text-slate-600 hover:text-white text-lg font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-6 space-y-5 text-xs">
              {/* ÁREA DE UPLOAD E OCR COM IA */}
              <div className="bg-emerald-50/60 dark:bg-emerald-950/30 p-4 rounded-2xl border border-emerald-200/80 dark:border-emerald-800/80 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-emerald-950 dark:text-emerald-300 flex items-center gap-1.5">
                    <Sparkles className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                    <span>Upload de Documento com Leitura OCR por IA</span>
                  </span>
                  <span className="text-[10px] bg-emerald-200/60 dark:bg-emerald-900 text-emerald-900 dark:text-emerald-200 px-2 py-0.5 rounded-full font-bold">
                    Automático
                  </span>
                </div>

                <p className="text-[11px] text-emerald-900/80 dark:text-emerald-300/80 leading-relaxed">
                  Carregue a fatura/recibo de renovação da fração (PDF, PNG ou JPG). A IA analisa o cabeçalho, deteta a seguradora, número de apólice e datas de validade para preenchimento imediato — a apólice em si (com as coberturas) anexa-se em baixo, sem OCR.
                </p>

                <input
                  type="file"
                  ref={fileInputRef}
                  onChange={(e) => {
                    if (e.target.files && e.target.files[0]) {
                      handleUploadDocumentoIA(e.target.files[0], false);
                    }
                  }}
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx"
                  className="hidden"
                />

                <div className="flex flex-col sm:flex-row items-center gap-2">
                  <button
                    type="button"
                    disabled={isExtractingIA}
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full sm:w-auto bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white font-bold text-xs px-4 py-2.5 rounded-xl cursor-pointer flex items-center justify-center gap-2 transition-all shadow-xs"
                  >
                    {isExtractingIA ? (
                      <>
                        <RefreshCw className="h-4 w-4 animate-spin" />
                        <span>A ler documento com IA...</span>
                      </>
                    ) : (
                      <>
                        <UploadCloud className="h-4 w-4" />
                        <span>Selecionar PDF / Foto da Fatura</span>
                      </>
                    )}
                  </button>

                  {formDocumentoNome && (
                    <span className="text-[11px] font-mono text-slate-600 truncate max-w-xs">
                      📎 {formDocumentoNome}
                    </span>
                  )}
                </div>

                {iaExtractSuccess && (
                  <div className="bg-white/80 dark:bg-slate-900/80 p-2.5 rounded-xl border border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-300 font-medium text-[11px]">
                    {iaExtractSuccess}
                  </div>
                )}
              </div>

              {/* DOCUMENTOS ANEXADOS — apólice + faturas de renovação de
                  anos seguintes, cada uma guardada à parte (antes só havia
                  um único documento, que cada novo upload substituía). */}
              <div className="space-y-2 bg-slate-50 dark:bg-slate-950/60 p-3 rounded-2xl border border-slate-200 dark:border-slate-800">
                <h4 className="font-bold text-slate-800 dark:text-white uppercase tracking-wider text-[10px]">
                  Documentos Anexados ({formDocumentosAnexos.length})
                </h4>
                {formDocumentosAnexos.length === 0 ? (
                  <p className="text-[11px] text-slate-600">Nenhum documento anexado ainda.</p>
                ) : (
                  <div className="space-y-1.5">
                    {formDocumentosAnexos.map((doc, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800">
                        <a href={doc.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-200 hover:text-emerald-600 truncate min-w-0">
                          <FileText className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                          <span className="truncate">{doc.nome}</span>
                          <span className="shrink-0 text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600">{doc.tipo}</span>
                          <span className="shrink-0 text-[9px] text-slate-600">{doc.data_upload}</span>
                        </a>
                        <button
                          type="button"
                          onClick={() => handleRemoverDocumentoAnexo(idx)}
                          className="shrink-0 text-slate-600 hover:text-red-600 cursor-pointer"
                          title="Remover este documento"
                          aria-label="Remover este documento"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <input
                  type="file"
                  ref={fileInputExtraRef}
                  onChange={(e) => {
                    if (e.target.files && e.target.files[0]) {
                      handleUploadDocumentoIA(e.target.files[0], false, "Apólice");
                      e.target.value = "";
                    }
                  }}
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx"
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputExtraRef.current?.click()}
                  className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer flex items-center gap-1"
                >
                  <Plus className="h-3 w-3" /> Anexar apólice (a IA lê seguradora/nº/validade; discriminação das coberturas continua manual)
                </button>
              </div>

              {/* FORMULÁRIO MANUAL / CAMPOS EXTRAÍDOS */}
              <div className="space-y-3">
                <div>
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                    Fração Associada
                  </label>
                  <div className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 bg-slate-50 px-3 py-2 text-xs rounded-xl font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                    <Building2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                    <span>Fração {modalSeguroFracao.fracao.fracao_nome} — {modalSeguroFracao.fracao.proprietario?.nome || "Sem proprietário"}</span>
                  </div>
                </div>

                <h4 className="font-bold text-slate-800 dark:text-white uppercase tracking-wider text-[10px]">
                  Dados da Apólice (Preenchimento Manual ou Revisto)
                </h4>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                      Companhia de Seguros *
                    </label>
                    <input
                      type="text"
                      list="seguradoras-list"
                      value={formSeguradora}
                      onChange={e => setFormSeguradora(e.target.value)}
                      placeholder="Ex: Fidelidade, Tranquilidade..."
                      className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-medium"
                    />
                    <datalist id="seguradoras-list">
                      {SEGURADORAS_COMUNS.map(s => <option key={s} value={s} />)}
                    </datalist>
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                      Nº da Apólice *
                    </label>
                    <input
                      type="text"
                      value={formApoliceNum}
                      onChange={e => setFormApoliceNum(e.target.value)}
                      placeholder="Ex: MR-12345678"
                      className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-mono font-bold"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                      Data de Validade / Renovação *
                    </label>
                    <input
                      type="date"
                      value={formValidade}
                      onChange={e => setFormValidade(e.target.value)}
                      className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-mono"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                      Tipo de Cobertura
                    </label>
                    <select
                      value={formTipoCobertura}
                      onChange={e => setFormTipoCobertura(e.target.value)}
                      className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500"
                    >
                      <option value="Incêndio e Multirriscos">Incêndio e Multirriscos (Recomendado)</option>
                      <option value="Incêndio Obrigatório">Incêndio Obrigatório (Mínimo Legal)</option>
                      <option value="Multirriscos Habitação Completo">Multirriscos Habitação Completo</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                      Capital Seguro (€)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={formCapitalSeguro}
                      onChange={e => setFormCapitalSeguro(e.target.value)}
                      placeholder="Ex: 120000"
                      className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-mono"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                      Estado de Validação
                    </label>
                    <select
                      value={formEstadoValidacao}
                      onChange={e => setFormEstadoValidacao(e.target.value as any)}
                      className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500"
                    >
                      <option value="Valido">Válido / Aprovado</option>
                      <option value="Pendente">Pendente de Confirmação</option>
                      <option value="Expirado">Expirado</option>
                      <option value="Recusado">Recusado</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* BOTÕES DE AÇÃO */}
              <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-slate-800">
                {modalSeguroFracao.seguroExistente || modalSeguroFracao.fracao.apolice_num ? (
                  <button
                    type="button"
                    onClick={handleEliminarSeguroFracao}
                    className="text-red-600 hover:text-red-700 text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Eliminar Apólice</span>
                  </button>
                ) : <div />}

                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setModalSeguroFracao({ isOpen: false, fracao: null })}
                    className="px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold rounded-xl cursor-pointer text-xs"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    onClick={handleGuardarSeguroFracao}
                    className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl cursor-pointer text-xs shadow-md transition-all flex items-center gap-1.5"
                  >
                    <CheckCircle2 className="h-4 w-4" />
                    <span>Guardar Apólice</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 2: REGISTO / EDIÇÃO DE APÓLICE DAS PARTES COMUNS                    */}
      {/* ========================================================================= */}
      {modalSeguroPartesComunsOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-xl w-full overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-800 my-8">
            <div className="bg-slate-900 p-5 text-white flex justify-between items-center border-b border-emerald-500/30">
              <div className="flex items-center gap-2.5">
                <Building2 className="h-5 w-5 text-emerald-400" />
                <div>
                  <h3 className="font-bold text-sm leading-tight">
                    Apólice das Partes Comuns (Multirriscos Edifício)
                  </h3>
                  <span className="text-xs text-slate-600">{predio.nome}</span>
                </div>
              </div>
              <button 
                type="button" 
                onClick={() => setModalSeguroPartesComunsOpen(false)} 
                className="text-slate-600 hover:text-white text-lg font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-6 space-y-5 text-xs">
              {/* UPLOAD OCR IA */}
              <div className="bg-emerald-50/60 dark:bg-emerald-950/30 p-4 rounded-2xl border border-emerald-200/80 dark:border-emerald-800/80 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-emerald-950 dark:text-emerald-300 flex items-center gap-1.5">
                    <Sparkles className="h-4 w-4 text-emerald-600" />
                    <span>Upload e Leitura OCR por IA</span>
                  </span>
                  <span className="text-[10px] bg-emerald-200/60 text-emerald-900 dark:bg-emerald-900 dark:text-emerald-200 px-2 py-0.5 rounded-full font-bold">
                    Edifício
                  </span>
                </div>

                <input
                  type="file"
                  ref={fileInputPCRef}
                  onChange={(e) => {
                    if (e.target.files && e.target.files[0]) {
                      handleUploadDocumentoIA(e.target.files[0], true);
                    }
                  }}
                  accept=".pdf,.png,.jpg,.jpeg,.doc,.docx"
                  className="hidden"
                />

                <div className="flex flex-col sm:flex-row items-center gap-2">
                  <button
                    type="button"
                    disabled={isExtractingIA}
                    onClick={() => fileInputPCRef.current?.click()}
                    className="w-full sm:w-auto bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs px-4 py-2 rounded-xl cursor-pointer flex items-center justify-center gap-2"
                  >
                    {isExtractingIA ? "A extrair dados com IA..." : "Carregar Fatura do Edifício (PDF/Imagem)"}
                  </button>
                  {formPCDocumentoNome && (
                    <span className="text-[11px] font-mono text-slate-600">📎 {formPCDocumentoNome}</span>
                  )}
                </div>

                {iaExtractSuccess && (
                  <div className="bg-white/80 dark:bg-slate-900/80 p-2.5 rounded-xl border border-emerald-300 text-emerald-800 dark:text-emerald-300 text-[11px]">
                    {iaExtractSuccess}
                  </div>
                )}
              </div>

              {/* DOCUMENTOS ANEXADOS — apólice + faturas de renovação */}
              <div className="space-y-2 bg-slate-50 dark:bg-slate-950/60 p-3 rounded-2xl border border-slate-200 dark:border-slate-800">
                <h4 className="font-bold text-slate-800 dark:text-white uppercase tracking-wider text-[10px]">
                  Documentos Anexados ({formPCDocumentosAnexos.length})
                </h4>
                {formPCDocumentosAnexos.length === 0 ? (
                  <p className="text-[11px] text-slate-600">Nenhum documento anexado ainda.</p>
                ) : (
                  <div className="space-y-1.5">
                    {formPCDocumentosAnexos.map((doc, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800">
                        <a href={doc.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-200 hover:text-emerald-600 truncate min-w-0">
                          <FileText className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                          <span className="truncate">{doc.nome}</span>
                          <span className="shrink-0 text-[9px] font-bold uppercase px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600">{doc.tipo}</span>
                          <span className="shrink-0 text-[9px] text-slate-600">{doc.data_upload}</span>
                        </a>
                        <button
                          type="button"
                          onClick={() => handleRemoverDocumentoAnexo(idx, true)}
                          className="shrink-0 text-slate-600 hover:text-red-600 cursor-pointer"
                          title="Remover este documento"
                          aria-label="Remover este documento"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
                <input
                  type="file"
                  ref={fileInputExtraPCRef}
                  onChange={(e) => {
                    if (e.target.files && e.target.files[0]) {
                      handleUploadDocumentoIA(e.target.files[0], true, "Apólice");
                      e.target.value = "";
                    }
                  }}
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx"
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputExtraPCRef.current?.click()}
                  className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer flex items-center gap-1"
                >
                  <Plus className="h-3 w-3" /> Anexar apólice (a IA lê seguradora/nº/validade; discriminação das coberturas continua manual)
                </button>
              </div>

              {/* CAMPOS */}
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                      Companhia de Seguros *
                    </label>
                    <input
                      type="text"
                      list="seguradoras-list"
                      value={formPCCompanhia}
                      onChange={e => setFormPCCompanhia(e.target.value)}
                      placeholder="Ex: Fidelidade, Zurich..."
                      className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                      Nº da Apólice *
                    </label>
                    <input
                      type="text"
                      value={formPCApoliceNum}
                      onChange={e => setFormPCApoliceNum(e.target.value)}
                      placeholder="Ex: MR-PRED-99881234"
                      className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-mono font-bold"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                      Data de Validade / Renovação *
                    </label>
                    <input
                      type="date"
                      value={formPCValidade}
                      onChange={e => setFormPCValidade(e.target.value)}
                      className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-mono"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                      Tomador do Seguro
                    </label>
                    <input
                      type="text"
                      value={formPCTomador}
                      onChange={e => setFormPCTomador(e.target.value)}
                      className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                      Capital Seguro Edifício (€)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={formPCCapitalEdificio}
                      onChange={e => setFormPCCapitalEdificio(e.target.value)}
                      placeholder="Ex: 850000"
                      className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-mono"
                    />
                  </div>

                  <div>
                    <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                      Franquia Aplicável (€)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={formPCFranquia}
                      onChange={e => setFormPCFranquia(e.target.value)}
                      placeholder="Ex: 100"
                      className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-mono"
                    />
                  </div>
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                    Mediador de Seguros / Contacto de Emergência
                  </label>
                  <input
                    type="text"
                    value={formPCMediador}
                    onChange={e => setFormPCMediador(e.target.value)}
                    placeholder="Ex: MediSeguros • 213 400 500 • sinistros@mediseguros.pt"
                    className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500"
                  />
                </div>
              </div>

              {/* AÇÕES */}
              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setModalSeguroPartesComunsOpen(false)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold rounded-xl cursor-pointer text-xs"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleGuardarSeguroPartesComuns}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl cursor-pointer text-xs shadow-md transition-all flex items-center gap-1.5"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  <span>Guardar Apólice do Edifício</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 3: REGISTO / EDIÇÃO DE SINISTRO                                     */}
      {/* ========================================================================= */}
      {modalSinistro.isOpen && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-xl w-full overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-800 my-8">
            <div className="bg-slate-900 p-5 text-white flex justify-between items-center border-b border-emerald-500/30">
              <div className="flex items-center gap-2.5">
                <Flame className="h-5 w-5 text-amber-400" />
                <div>
                  <h3 className="font-bold text-sm leading-tight">
                    {modalSinistro.sinistroEditando ? "Editar Processo de Sinistro" : "Participar Novo Sinistro"}
                  </h3>
                  <span className="text-xs text-slate-600">Condomínio {predio.nome}</span>
                </div>
              </div>
              <button 
                type="button" 
                onClick={() => setModalSinistro({ isOpen: false, sinistroEditando: null })} 
                className="text-slate-600 hover:text-white text-lg font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                    Localização do Sinistro
                  </label>
                  <select
                    value={formSinFracaoId}
                    onChange={e => setFormSinFracaoId(e.target.value)}
                    className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500"
                  >
                    <option value="">Partes Comuns do Edifício</option>
                    {predioFracoes.map(f => (
                      <option key={f.id_fracao} value={f.id_fracao}>
                        Fração {f.fracao_nome} ({f.proprietario?.nome || "Vago"})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                    Tipo de Sinistro
                  </label>
                  <select
                    value={formSinTipo}
                    onChange={e => setFormSinTipo(e.target.value as any)}
                    className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500"
                  >
                    <option value="INUNDACAO_AGUA">💧 Inundação / Danos por Água</option>
                    <option value="DANOS_ELETRICOS">⚡ Danos Elétricos / Sobretensão</option>
                    <option value="INCENDIO">🔥 Sinistro de Incêndio</option>
                    <option value="TEMPESTADE_INFILTRACAO">🌪️ Tempestades / Infiltração</option>
                    <option value="RESPONSABILIDADE_CIVIL">⚖️ Responsabilidade Civil</option>
                    <option value="OUTRO">🛡️ Outro Tipo de Dano</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                    Data de Ocorrência
                  </label>
                  <input
                    type="date"
                    value={formSinDataOcorrencia}
                    onChange={e => setFormSinDataOcorrencia(e.target.value)}
                    className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-mono"
                  />
                </div>

                <div>
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                    Data de Participação à Seguradora
                  </label>
                  <input
                    type="date"
                    value={formSinDataParticipacao}
                    onChange={e => setFormSinDataParticipacao(e.target.value)}
                    className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                    Seguradora
                  </label>
                  <input
                    type="text"
                    value={formSinSeguradora}
                    onChange={e => setFormSinSeguradora(e.target.value)}
                    className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                    Nº Apólice
                  </label>
                  <input
                    type="text"
                    value={formSinNumApolice}
                    onChange={e => setFormSinNumApolice(e.target.value)}
                    className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-mono"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                    Nº Processo Seguradora *
                  </label>
                  <input
                    type="text"
                    value={formSinNumProcesso}
                    onChange={e => setFormSinNumProcesso(e.target.value)}
                    className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-mono font-bold"
                  />
                </div>
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                  Descrição dos Danos *
                </label>
                <textarea
                  rows={3}
                  value={formSinDescricaoDanos}
                  onChange={e => setFormSinDescricaoDanos(e.target.value)}
                  placeholder="Descreva detalhadamente a ocorrência, origem da infiltração ou curto-circuito..."
                  className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                    Perito Nomeado
                  </label>
                  <input
                    type="text"
                    value={formSinPeritoNome}
                    onChange={e => setFormSinPeritoNome(e.target.value)}
                    placeholder="Ex: Eng. Pedro Simões"
                    className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                    Contacto Perito
                  </label>
                  <input
                    type="text"
                    value={formSinPeritoContacto}
                    onChange={e => setFormSinPeritoContacto(e.target.value)}
                    placeholder="Ex: 919 000 000"
                    className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-mono"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                    Data Peritagem
                  </label>
                  <input
                    type="date"
                    value={formSinDataPeritagem}
                    onChange={e => setFormSinDataPeritagem(e.target.value)}
                    className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                    Danos Estimados (€)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={formSinValorEstimado}
                    onChange={e => setFormSinValorEstimado(e.target.value)}
                    className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-mono"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                    Valor Aprovado (€)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={formSinValorAprovado}
                    onChange={e => setFormSinValorAprovado(e.target.value)}
                    className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-mono"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                    Franquia (€)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={formSinFranquia}
                    onChange={e => setFormSinFranquia(e.target.value)}
                    className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500 font-mono"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                    Estado do Processo
                  </label>
                  <select
                    value={formSinEstado}
                    onChange={e => setFormSinEstado(e.target.value as any)}
                    className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500"
                  >
                    <option value="PARTICIPADO">Participado</option>
                    <option value="PERITAGEM_AGENDADA">Peritagem Agendada</option>
                    <option value="AGUARDA_RELATORIO">Aguarda Relatório</option>
                    <option value="REPARACAO_EM_CURSO">Reparação em Curso</option>
                    <option value="INDEMNIZACAO_APROVADA">Indemnização Aprovada</option>
                    <option value="CONCLUIDO_PAGO">Concluído / Pago</option>
                    <option value="RECUSADO">Recusado</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block mb-1">
                  Observações / Notas da Administração
                </label>
                <input
                  type="text"
                  value={formSinObservacoes}
                  onChange={e => setFormSinObservacoes(e.target.value)}
                  placeholder="Ex: Obras adjudicadas com prazo de 15 dias."
                  className="w-full border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500"
                />
              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                <label className="text-[11px] font-bold text-slate-600 dark:text-slate-400 block">
                  Email da Seguradora (para envio da Participação Formal)
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="email"
                    value={formSinSeguradoraEmail}
                    onChange={e => setFormSinSeguradoraEmail(e.target.value)}
                    placeholder="sinistros@seguradora.pt"
                    className="flex-1 border border-slate-200 dark:border-slate-800 dark:bg-slate-950 px-3 py-2 text-xs rounded-xl focus:outline-emerald-500"
                  />
                  <button
                    type="button"
                    disabled={enviandoParticipacaoSinistro}
                    onClick={handleEnviarParticipacaoSeguradora}
                    className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold rounded-xl cursor-pointer text-xs shadow-md transition-all flex items-center gap-1.5 shrink-0"
                  >
                    <i className={`fa-solid ${enviandoParticipacaoSinistro ? "fa-spinner fa-spin" : "fa-paper-plane"}`}></i>
                    <span>{enviandoParticipacaoSinistro ? "A enviar..." : "Enviar Participação"}</span>
                  </button>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setModalSinistro({ isOpen: false, sinistroEditando: null })}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold rounded-xl cursor-pointer text-xs"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleGuardarSinistro}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl cursor-pointer text-xs shadow-md transition-all flex items-center gap-1.5"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  <span>Guardar Sinistro</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 4: NOTIFICAR CONDÓMINO (MINUTA ART. 1429º CC)                       */}
      {/* ========================================================================= */}
      {notifModalFracao && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-slate-900 rounded-3xl max-w-lg w-full overflow-hidden shadow-2xl border border-slate-200 dark:border-slate-800 animate-zoom-in">
            <div className="bg-slate-900 p-5 text-white flex justify-between items-center border-b border-emerald-500/30">
              <div className="flex items-center gap-2">
                <ShieldAlert className="h-5 w-5 text-red-400" />
                <div>
                  <h3 className="font-bold text-sm leading-tight">Solicitação de Comprovativo de Seguro</h3>
                  <span className="text-xs text-slate-600">Fração {notifModalFracao.fracao_nome} • {notifModalFracao.proprietario?.nome}</span>
                </div>
              </div>
              <button 
                type="button" 
                onClick={() => setNotifModalFracao(null)} 
                className="text-slate-600 hover:text-white text-lg font-bold cursor-pointer"
              >
                ✕
              </button>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="border-l-4 border-red-600 bg-red-50 dark:bg-red-950/60 p-3 rounded-r-xl">
                <p className="font-bold text-red-900 dark:text-red-200">
                  Aviso de Cumprimento do Artigo 1429.º do Código Civil
                </p>
                <p className="text-[11px] text-red-800 dark:text-red-300 mt-0.5">
                  Será enviado um e-mail formal solicitando a cópia da apólice em vigor ou do recibo de pagamento anual da Fração {notifModalFracao.fracao_nome}.
                </p>
              </div>

              <div className="bg-slate-50 dark:bg-slate-950 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-2 text-slate-700 dark:text-slate-300">
                <div className="font-bold text-slate-900 dark:text-white">Destinatário:</div>
                <div className="font-mono">{notifModalFracao.proprietario?.email || "email.condomino@exemplo.pt"}</div>
                <div className="text-[11px] text-slate-600 leading-relaxed">
                  "Exmo.(a) Sr.(a) {notifModalFracao.proprietario?.nome || "Condómino"}, solicitamos a apresentação do comprovativo de renovação da apólice de seguro contra o risco de incêndio da Fração {notifModalFracao.fracao_nome}, para efeitos de atualização do arquivo legal do condomínio."
                </div>
              </div>

              <div className="bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-xl p-2.5 space-y-2">
                <div className="flex gap-1.5 text-[10px] font-bold">
                  <button
                    type="button"
                    onClick={() => setModoEnvioApolice("imediato")}
                    className={`flex-1 px-2 py-1.5 rounded-lg transition-colors cursor-pointer ${modoEnvioApolice === "imediato" ? "bg-emerald-600 text-white" : "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-300 border border-slate-200 dark:border-slate-700"}`}
                  >
                    <i className="fa-solid fa-bolt mr-1"></i>Enviar Imediatamente
                  </button>
                  <button
                    type="button"
                    onClick={() => setModoEnvioApolice("agendado")}
                    className={`flex-1 px-2 py-1.5 rounded-lg transition-colors cursor-pointer ${modoEnvioApolice === "agendado" ? "bg-indigo-600 text-white" : "bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-300 border border-slate-200 dark:border-slate-700"}`}
                  >
                    <i className="fa-solid fa-clock mr-1"></i>Agendar para Depois
                  </button>
                </div>
                {modoEnvioApolice === "agendado" && (
                  <input
                    type="datetime-local"
                    value={dataHoraApolice}
                    onChange={(e) => setDataHoraApolice(e.target.value)}
                    min={new Date().toISOString().slice(0, 16)}
                    className="w-full border border-slate-300 rounded-lg px-2 py-1.5 text-[11px] focus:outline-indigo-500 bg-white text-slate-900"
                  />
                )}
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => { setNotifModalFracao(null); setModoEnvioApolice("imediato"); setDataHoraApolice(""); }}
                  className="flex-1 py-2.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold rounded-xl cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={() => handleEnviarPedidoApolice(notifModalFracao)}
                  className="flex-1 py-2.5 bg-red-600 hover:bg-red-700 text-white font-black rounded-xl cursor-pointer shadow-md transition-all flex items-center justify-center gap-1.5"
                >
                  <Send className="h-4 w-4" />
                  <span>{modoEnvioApolice === "agendado" ? "Agendar Notificação" : "Enviar Notificação"}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
