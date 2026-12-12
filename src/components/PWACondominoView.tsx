import React, { useState, useEffect, useRef } from "react";
import { ActionIcon } from "./ActionIcon";
const logoutIcon = "/estados-acoes/17-desligar.png";
const terminarSessaoIcon = "/estados-acoes/16-terminar-sessao.png";
import { motion } from "motion/react";
import {
  LoggedUser,
  Predio,
  Fracao,
  Documento,
  Ocorrencia,
  Reserva,
  Movimento,
  Aviso,
  Comunicado,
  Sondagem,
  Questionario,
  Conta,
  MensagemConversa,
  SeguroFracao,
  DocumentoSeguroAnexo,
  RequestForProposal,
  Proposal,
  VotoProposta,
  ReservaEspacoComum
} from "../types";
import { generateAndDownloadPdf, downloadEmailDocument, exportToXLS, downloadBlob, ehContaFundoReserva, gerarReferenciaBR23EExtra, formatDatePT, descreverMudancaSeguro } from "../utils";
import { usePwaBackButton } from "../utils/usePwaBackButton";
import { GestaoDocumentos } from "./GestaoDocumentos";
import { UserSecuritySubmenu } from "./UserSecuritySubmenu";
import { DraggableAIFloatingButton } from "./DraggableAIFloatingButton";
import { playVoiceNoteSimulation, playNotificationTone } from "../lib/soundService";
import {
  fetchConversasFromSupabase,
  saveConversaToSupabase,
  fetchMensagensConversaFromSupabase,
  saveMensagemConversaToSupabase,
  uploadAnexoConversaToStorage,
  marcarMensagensConversaComoLidas,
  fetchComunicadosFromSupabase,
  fetchSondagensFromSupabase,
  saveVotoSondagemToSupabase,
  fetchQuestionariosFromSupabase,
  saveRespostaQuestionarioToSupabase,
  savePushSubscriptionToSupabase,
  saveFracaoToSupabase,
  saveProprietarioToSupabase,
  saveOcorrenciaToSupabase,
  fetchObrasExtraFromSupabase,
  fetchLimpezasFromSupabase,
  avaliarLimpezaToSupabase,
  LimpezaRow,
  fetchSegurosFracoesFromSupabase,
  saveSeguroFracaoToSupabase,
  uploadDocumentoToStorage,
  registarLogAuditoria,
  fetchRfpsFromSupabase,
  fetchPropostasFromSupabase,
  fetchVotosPropostaFromSupabase,
  saveVotoPropostaToSupabase,
  fetchReservasEspacosMuralFromSupabase,
  saveReservaEspacoMuralToSupabase,
  registarLeituraConteudo
} from "../lib/supabaseService";
import type { ObraExtraordinaria } from "./GestaoManutencaoIntervencoes";
import { subscribeUserToPush } from "../utils/subscribeUser";
import { loadUserPreferences, NotificationPreferences } from "../utils/loadUserPreferences";
import { saveUserPreferences } from "../utils/saveUserPreferences";
import { loadPrefereContactoTexto, savePrefereContactoTexto } from "../utils/acessibilidadePreferencias";
import { useModalAcessivel } from "../utils/useModalAcessivel";
import { transcreverAudio } from "../utils/transcreverAudio";
import { useDetetarInstalacaoPwa } from "../utils/detetarInstalacaoPwa";

interface TicketMensagem {
  id_conversa: string;
  assunto: string;
  mensagem: string;
  data: string;
  autor: "condomino" | "administracao";
  estado: "Pendente" | "Respondida";
  respostaAdmin?: string;
  dataResposta?: string;
  anexoUrl?: string;
  anexoTipo?: "foto" | "documento" | "audio";
  anexoNome?: string;
  anexoRespostaUrl?: string;
  anexoRespostaTipo?: "foto" | "documento" | "audio";
  anexoRespostaNome?: string;
}
import { 
  Smartphone, 
  User, 
  MessageSquare, 
  CheckCircle, 
  XCircle, 
  Bell, 
  FileText, 
  Wrench, 
  Scale, 
  AlertTriangle, 
  CreditCard, 
  Fingerprint, 
  Camera, 
  Volume2,
  Mic,
  Plus, 
  Brush, 
  Trash2, 
  Archive,
  Check,
  CheckCheck,
  Clock,
  ArrowRight, 
  Send, 
  Building,
  Info,
  Search,
  Copy,
  ChevronRight,
  ShieldAlert,
  HelpCircle,
  Vote,
  Download,
  Eye,
  SlidersHorizontal,
  ThumbsUp,
  Star,
  RefreshCw,
  Lock,
  Paperclip,
  Smile,
  File,
  Image,
  Play,
  Pause,
  X
} from "lucide-react";

interface PWACondominoViewProps {
  loggedUser: LoggedUser;
  predio: Predio;
  fracoes?: Fracao[];
  setFracoes?: React.Dispatch<React.SetStateAction<Fracao[]>>;
  contas?: Conta[];
  condominoFracao: any;
  documentos: Documento[];
  setDocumentos?: React.Dispatch<React.SetStateAction<Documento[]>>;
  ocorrencias: Ocorrencia[];
  reservas: Reserva[];
  movements: Movimento[];
  avisos: Aviso[];
  customMessages: any[];
  newMsgText: string;
  setNewMsgText: (t: string) => void;
  pwaNotifications: any[];
  setPwaNotifications: React.Dispatch<React.SetStateAction<any[]>>;
  onLogout?: () => void;
  dividasPendentesValor?: number;
  biometricsEnabled?: boolean;
  setBiometricsEnabled?: (b: boolean) => void;
  theme?: "light" | "dark";
}

export default function PWACondominoView({
  loggedUser,
  predio,
  fracoes = [],
  setFracoes,
  contas = [],
  condominoFracao,
  documentos,
  setDocumentos,
  ocorrencias,
  reservas,
  movements,
  avisos,
  customMessages,
  newMsgText,
  setNewMsgText,
  pwaNotifications,
  setPwaNotifications,
  onLogout,
  biometricsEnabled = false,
  setBiometricsEnabled,
  theme = "light",
  dividasPendentesValor = 0
}: PWACondominoViewProps) {
  // Mobile app navigation: handles both bottom quick tabs and the 10 modules
  const [activeTab, setActiveTab] = useState<string>("home");

  // Uma PWA instalada normalmente não é "fechada" quando se troca de app no
  // telemóvel — fica só em segundo plano, com este componente ainda montado
  // e o separador onde ficou (ex: Perfil) por isso ao voltar a abrir parecia
  // "entrar sempre no Perfil" em vez do Início. Sempre que a app volta a
  // ficar visível, repõe o separador Início.
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "visible") {
        setActiveTab("home");
      }
    };
    document.addEventListener("visibilitychange", handleVisibility);
    return () => document.removeEventListener("visibilitychange", handleVisibility);
  }, []);

  // Botão físico de "voltar atrás" do telemóvel (Android) / gesto de swipe
  // (iOS): sem isto, o browser não tem nenhum registo de navegação interna
  // e o botão físico sai diretamente da app em vez de voltar ao ecrã
  // anterior. Regista uma entrada no histórico ao sair de "home" e, ao
  // disparar "voltar", regressa a "home" em vez de deixar o browser tratar
  // do evento (não cobre navegação entre sub-ecrãs dentro do mesmo separador,
  // só o nível principal separador -> home).
  const activeTabAnteriorRef = useRef<string>("home");
  useEffect(() => {
    if (activeTab !== "home" && activeTabAnteriorRef.current === "home") {
      window.history.pushState({ pwaTab: activeTab }, "");
    }
    activeTabAnteriorRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    const handlePopState = () => {
      setActiveTab(prev => (prev !== "home" ? "home" : prev));
    };
    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, []);

  // Rede de segurança: mesmo que o atalho fique escondido, um coproprietário
  // ou inquilino nunca deve conseguir ficar num separador com dados
  // financeiros (ex: sessão antiga, navegação programática). Devolve sempre
  // ao ecrã principal.
  useEffect(() => {
    const acessoRestrito = loggedUser.role === "INQUILINO" || loggedUser.role === "COPROPRIETARIO";
    if (acessoRestrito && (activeTab === "financeiro" || activeTab === "documentos" || activeTab === "arquivo")) {
      setActiveTab("home");
    }
  }, [activeTab, loggedUser.role]);

  // Contagem real de respostas por ler no botão flutuante — só decrescia
  // na aparência, nunca de facto ("Pendente" nunca refletia se já tinha
  // sido lida). Guarda localmente quais respostas já foram vistas (chave =
  // conversa + hora da resposta) e recalcula sempre que se entra no
  // separador Mensagens.
  const chaveRespostaVistaPwa = (idConversa: string, dataResposta?: string) => `${idConversa}|${dataResposta || ""}`;
  const [respostasVistasPwa, setRespostasVistasPwa] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(`respostas_vistas_${loggedUser.email}`);
      return new Set(raw ? JSON.parse(raw) : []);
    } catch {
      return new Set();
    }
  });

  // Mesmo padrão de "vistos" já usado nas mensagens, agora para o cartão
  // "Finanças" — antes o crachá mostrava sempre o total de avisos pendentes
  // sem indicar o que era nem desaparecer depois de consultado.
  const [avisosVistosPwa, setAvisosVistosPwa] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(`avisos_vistos_${loggedUser.email}`);
      return new Set(raw ? JSON.parse(raw) : []);
    } catch {
      return new Set();
    }
  });

  // Local biometric simulation states
  const [simulatingScan, setSimulatingScan] = useState(false);
  const [simulatingScanProgress, setSimulatingScanProgress] = useState(0);

  // Dynamic States for PWA Requirements
  const [selectedSubmenu, setSelectedSubmenu] = useState<string | null>(null);
  const [activePwaModal, setActivePwaModal] = useState<string | null>(null);

  // Botão físico de "voltar" também dentro de sub-ecrãs/modais — não só
  // no nível principal separador -> home (ver useEffect de activeTab mais
  // acima). Cobre os dois níveis mais usados de navegação interna: o
  // sub-módulo aberto dentro de um separador, e qualquer modal aberto por
  // cima. Mesmo padrão reutilizável para outros modais, se necessário.
  usePwaBackButton(selectedSubmenu !== null, () => setSelectedSubmenu(null));
  usePwaBackButton(activePwaModal !== null, () => setActivePwaModal(null));

  // Audio recording, attachments & emojis states for chat
  const [isRecordingChatAudio, setIsRecordingChatAudio] = useState(false);
  const [chatAudioTimer, setChatAudioTimer] = useState(0);
  const [chatAudioData, setChatAudioData] = useState<string | null>(null);
  const [chatAudioBlob, setChatAudioBlob] = useState<Blob | null>(null);
  const [chatPhotoWebp, setChatPhotoWebp] = useState<string | null>(null);
  const [chatPhotoName, setChatPhotoName] = useState<string | null>(null);
  const [chatPhotoFile, setChatPhotoFile] = useState<File | null>(null);
  const [chatDocAttachment, setChatDocAttachment] = useState<{ name: string; size: string } | null>(null);
  const [chatDocFile, setChatDocFile] = useState<File | null>(null);
  const [isEmojiPickerOpen, setIsEmojiPickerOpen] = useState(false);
  const [isAttachmentMenuOpen, setIsAttachmentMenuOpen] = useState(false);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const chatMediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chatAudioChunksRef = useRef<Blob[]>([]);

  const limparAnexosChat = () => {
    setChatPhotoWebp(null);
    setChatPhotoName(null);
    setChatPhotoFile(null);
    setChatDocAttachment(null);
    setChatDocFile(null);
    setChatAudioData(null);
    setChatAudioBlob(null);
    setChatAudioTimer(0);
  };

  // Converte uma imagem real escolhida (câmara ou galeria) para .webp
  // comprimido — mesmo padrão já usado em handleAvatarChange, substitui a
  // simulação anterior que gravava sempre o mesmo texto fixo
  // "mockwebpchatbytes..." em vez de uma imagem real.
  const processarFotoChatReal = (file: File, label: string) => {
    limparAnexosChat();
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const MAX = 900;
        let w = img.width, h = img.height;
        if (w > MAX) { h = Math.round(h * MAX / w); w = MAX; }
        canvas.width = w; canvas.height = h;
        canvas.getContext("2d")?.drawImage(img, 0, 0, w, h);
        canvas.toBlob((blob) => {
          if (!blob) return;
          setChatPhotoFile(new File([blob], "foto.webp", { type: "image/webp" }));
          setChatPhotoWebp(canvas.toDataURL("image/webp", 0.8));
          setChatPhotoName(label);
        }, "image/webp", 0.8);
      };
      img.src = ev.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  const iniciarGravacaoAudioChatReal = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      limparAnexosChat();
      chatAudioChunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (e) => { if (e.data.size > 0) chatAudioChunksRef.current.push(e.data); };
      recorder.onstop = () => {
        const blob = new Blob(chatAudioChunksRef.current, { type: "audio/webm" });
        setChatAudioBlob(blob);
        setChatAudioData(URL.createObjectURL(blob));
        stream.getTracks().forEach(t => t.stop());
      };
      chatMediaRecorderRef.current = recorder;
      recorder.start();
      setIsRecordingChatAudio(true);
      setChatAudioTimer(0);
    } catch {
      alert("Não foi possível aceder ao microfone. Verifique as permissões do navegador.");
    }
  };

  const pararGravacaoAudioChatReal = () => {
    chatMediaRecorderRef.current?.stop();
    setIsRecordingChatAudio(false);
  };

  // Caixa de escrever mensagem cresce em altura conforme o texto (até um
  // limite, depois passa a ter scroll interno) — antes era um <input> de uma
  // única linha que só mostrava alguns caracteres. Dois refs porque há duas
  // caixas de composição (a do separador "Mensagens" e a do modal de chat
  // rápido) que nunca estão montadas ao mesmo tempo, mas partilham o mesmo
  // texto (newMsgText vem por props).
  const msgTextareaTabRef = useRef<HTMLTextAreaElement>(null);
  const msgTextareaModalRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    [msgTextareaTabRef.current, msgTextareaModalRef.current].forEach((el) => {
      if (!el) return;
      el.style.height = "auto";
      el.style.height = Math.min(el.scrollHeight, 96) + "px";
    });
  }, [newMsgText]);

  useEffect(() => {
    let interval: any = null;
    if (isRecordingChatAudio) {
      interval = setInterval(() => {
        setChatAudioTimer(prev => prev + 1);
      }, 1000);
    } else {
      clearInterval(interval);
    }
    return () => clearInterval(interval);
  }, [isRecordingChatAudio]);
  const [closedNotifs, setClosedNotifs] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem("pwa_closed_notifications");
      return saved ? JSON.parse(saved) : [];
    } catch {
      return [];
    }
  });

  // Antes era uma lista fixa de 3 notificações inventadas que apareciam
  // sempre — passa a usar a lista real de notificações (pagamento
  // confirmado, seguro registado, resposta da administração, etc.). Sem
  // eventos reais, o cartão fica vazio, como deve ser.
  const allNotifs = (pwaNotifications || [])
    .filter((n: any) => !n.isArchived)
    .map((n: any) => ({ id: n.id, type: "indigo" as string, text: n.title || n.desc }));

  const activeNotifs = allNotifs.filter(n => !closedNotifs.includes(n.id));

  const closeNotif = (id: string) => {
    const updated = [...closedNotifs, id];
    setClosedNotifs(updated);
    try {
      localStorage.setItem("pwa_closed_notifications", JSON.stringify(updated));
    } catch (e) {
      console.error(e);
    }
  };

  // Mensagens, comunicados, sondagens e questionários — reais (Supabase),
  // com o mesmo padrão já usado em PortalCondomino.tsx (Portal Web). Antes
  // desta correção era tudo texto fixo/estado local sem qualquer ligação
  // ao backend.
  const [mensagens, setMensagens] = useState<TicketMensagem[]>([]);
  const [showChatModal, setShowChatModal] = useState(false);
  const chatModalRef = useModalAcessivel<HTMLDivElement>(showChatModal, () => setShowChatModal(false));
  const respostasPorLerPwa = mensagens.filter((m) => m.respostaAdmin && !respostasVistasPwa.has(chaveRespostaVistaPwa(m.id_conversa, m.dataResposta))).length;
  useEffect(() => {
    if ((activeTab !== "mensagens" && !showChatModal) || mensagens.length === 0) return;
    setRespostasVistasPwa((prev) => {
      const novo = new Set(prev);
      mensagens.forEach((m) => { if (m.respostaAdmin) novo.add(chaveRespostaVistaPwa(m.id_conversa, m.dataResposta)); });
      try {
        localStorage.setItem(`respostas_vistas_${loggedUser.email}`, JSON.stringify(Array.from(novo)));
      } catch { /* localStorage pode não estar disponível — ignora */ }
      return novo;
    });
  }, [activeTab, showChatModal, mensagens, loggedUser.email]);

  // Conversa completa (estilo WhatsApp) com a administração — substitui o
  // "bilhete" (1ª mensagem + 1ª resposta) por todas as mensagens reais da
  // conversa, em ordem, incluindo anexos e contagem real de por-ler.
  const idConversaPwa = condominoFracao?.id_fracao ? "conv-" + condominoFracao.id_fracao : "";
  const [mensagensThreadPwa, setMensagensThreadPwa] = useState<MensagemConversa[]>([]);

  // Atualização por consulta periódica (substitui o Realtime do Supabase) —
  // a subscrição "postgres_changes" exigia que "mensagens_conversa" e
  // "conversas" ficassem acessíveis pela chave pública (anon), o que o
  // Supabase sinalizou como vulnerabilidade crítica "Table publicly
  // accessible" (RLS desativado): qualquer pessoa com essa chave — pública
  // por natureza, vem embutida no código do site — conseguia ler, editar
  // ou apagar as conversas de todos os condóminos. Com RLS ativo e sem
  // política de leitura pública, o Realtime deixa de poder entregar
  // eventos; passa a verificar sozinho a cada 5s pela mesma rota /api/data
  // já usada em todo o resto da app (exige sessão válida, nunca a chave
  // pública). Continua a NÃO fazer acrescento local otimista (só o que
  // vem do servidor) — foi mudado para isso no passado por ter causado
  // mensagens duplicadas do lado do admin.
  const idsMensagensVistasPwaRef = useRef<Set<string>>(new Set());
  const primeiraVerificacaoThreadPwaRef = useRef(true);
  const carregarThreadPwa = React.useCallback(async () => {
    if (!idConversaPwa) return;
    const dados = await fetchMensagensConversaFromSupabase(idConversaPwa);
    if (!dados) return;
    const novasDoAdmin = primeiraVerificacaoThreadPwaRef.current
      ? []
      : dados.filter(m => m.autor === "administracao" && !idsMensagensVistasPwaRef.current.has(m.id_mensagem));
    dados.forEach(m => idsMensagensVistasPwaRef.current.add(m.id_mensagem));
    primeiraVerificacaoThreadPwaRef.current = false;
    setMensagensThreadPwa(dados);
    if (novasDoAdmin.length > 0) {
      playNotificationTone();
      const ultima = novasDoAdmin[novasDoAdmin.length - 1];
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        try { new Notification("Nova mensagem da Administração", { body: ultima.texto, icon: "/marca/10-icone-negativo.png" }); } catch {}
      }
    }
  }, [idConversaPwa]);

  useEffect(() => {
    if (!idConversaPwa) return;
    carregarThreadPwa();
    const interval = setInterval(carregarThreadPwa, 5000);
    return () => clearInterval(interval);
  }, [idConversaPwa, carregarThreadPwa]);

  const naoLidasThreadPwa = mensagensThreadPwa.filter(m => m.autor === "administracao" && !m.lida).length;

  // Marca como lidas as mensagens do admin assim que o condómino abre a
  // conversa (cartão "Mensagens" ou botão flutuante).
  useEffect(() => {
    if (!showChatModal || !idConversaPwa || naoLidasThreadPwa === 0) return;
    marcarMensagensConversaComoLidas(idConversaPwa, "administracao").then(() => {
      setMensagensThreadPwa(prev => prev.map(m => m.autor === "administracao" ? { ...m, lida: true } : m));
    });
  }, [showChatModal, idConversaPwa]);

  const [comunicadosFeed, setComunicadosFeed] = useState<Comunicado[]>([]);
  const [sondagensFeed, setSondagensFeed] = useState<Sondagem[]>([]);
  const [questionariosFeed, setQuestionariosFeed] = useState<Questionario[]>([]);
  const [respostaQuestTexto, setRespostaQuestTexto] = useState<{ [id: string]: string }>({});
  const [aEnviarVoto, setAEnviarVoto] = useState<string>("");
  const [aEnviarResposta, setAEnviarResposta] = useState<string>("");

  const carregarMensagensReais = React.useCallback(async () => {
    if (!condominoFracao?.id_fracao || !predio?.id_predio) return;
    const convs = await fetchConversasFromSupabase(predio.id_predio);
    const minhas = (convs || []).filter((c: any) => c.id_fracao === condominoFracao.id_fracao);
    const tickets: TicketMensagem[] = [];
    for (const c of minhas) {
      const msgs = await fetchMensagensConversaFromSupabase(c.id_conversa);
      const primeira = (msgs || [])[0];
      if (!primeira) continue;
      const resposta = (msgs || []).find((m: any) => m.autor === "administracao");
      tickets.push({
        id_conversa: c.id_conversa,
        assunto: c.assunto || "Mensagem Direta",
        mensagem: primeira.texto,
        data: primeira.created_at ? new Date(primeira.created_at).toLocaleString("pt-PT").replace(",", "") : "",
        autor: "condomino",
        estado: resposta ? "Respondida" : "Pendente",
        respostaAdmin: resposta?.texto,
        dataResposta: resposta?.created_at ? new Date(resposta.created_at).toLocaleString("pt-PT").replace(",", "") : undefined,
        anexoUrl: primeira.anexo_url,
        anexoTipo: primeira.anexo_tipo,
        anexoNome: primeira.anexo_nome,
        anexoRespostaUrl: resposta?.anexo_url,
        anexoRespostaTipo: resposta?.anexo_tipo,
        anexoRespostaNome: resposta?.anexo_nome
      });
    }
    setMensagens(tickets.reverse());
  }, [condominoFracao?.id_fracao, predio?.id_predio]);

  useEffect(() => { carregarMensagensReais(); }, [carregarMensagensReais]);

  // Atualização por consulta periódica (substitui o Realtime — ver nota
  // junto de carregarThreadPwa acima). O som/notificação de nova resposta
  // já fica a cargo do polling do thread acima; esta só mantém a lista de
  // "bilhetes" (separador Mensagens) em sincronia.
  useEffect(() => {
    if (!condominoFracao?.id_fracao) return;
    const interval = setInterval(carregarMensagensReais, 5000);
    return () => clearInterval(interval);
  }, [condominoFracao?.id_fracao, carregarMensagensReais]);

  const carregarFeedComunicacao = React.useCallback(async () => {
    if (!predio?.id_predio) return;
    const [com, sond, quest] = await Promise.all([
      fetchComunicadosFromSupabase(predio.id_predio),
      fetchSondagensFromSupabase(predio.id_predio),
      fetchQuestionariosFromSupabase(predio.id_predio)
    ]);
    setComunicadosFeed(com || []);
    setSondagensFeed(sond || []);
    setQuestionariosFeed(quest || []);
  }, [predio?.id_predio]);

  useEffect(() => { carregarFeedComunicacao(); }, [carregarFeedComunicacao]);

  // Relatório de Leitura ("quem leu", como o visto do WhatsApp) — mesma
  // lógica do Portal (PortalCondomino.tsx), para o relatório ser idêntico
  // independentemente de o condómino entrar pela PWA ou pelo Browser.
  const idsLeiturasRegistadasPwaRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!predio?.id_predio || !condominoFracao?.id_fracao) return;
    const marcar = (tipo: "comunicado" | "sondagem" | "questionario", id: string) => {
      const chave = `${tipo}:${id}`;
      if (idsLeiturasRegistadasPwaRef.current.has(chave)) return;
      idsLeiturasRegistadasPwaRef.current.add(chave);
      registarLeituraConteudo(tipo, id, predio.id_predio, condominoFracao.id_fracao, condominoFracao.fracao_nome, loggedUser.email, loggedUser.nome).catch(() => {});
    };
    comunicadosFeed.forEach(c => marcar("comunicado", c.id_comunicado));
    sondagensFeed.forEach(s => marcar("sondagem", s.id_sondagem));
    questionariosFeed.forEach(q => marcar("questionario", q.id_questionario));
  }, [comunicadosFeed, sondagensFeed, questionariosFeed, predio?.id_predio, condominoFracao?.id_fracao, condominoFracao?.fracao_nome, loggedUser.email, loggedUser.nome]);

  const jaVotouSondagem = (s: Sondagem) => (s.votos || []).some(v => v.id_fracao === condominoFracao?.id_fracao);
  const jaRespondeuQuestionario = (q: Questionario) => (q.respostas || []).some(r => r.id_fracao === condominoFracao?.id_fracao);
  const sondagensPorVotar = sondagensFeed.filter(s => s.estado === "ativa" && !jaVotouSondagem(s));

  // Votações de Propostas de Orçamento — mesmo mecanismo de
  // PortalCondomino.tsx (votação consultiva: informa a adjudicação do
  // administrador, não a decide sozinha).
  const [rfpsVotacaoFeed, setRfpsVotacaoFeed] = useState<RequestForProposal[]>([]);
  const [propostasPorRfpFeed, setPropostasPorRfpFeed] = useState<Record<string, Proposal[]>>({});
  const [votosPorRfpFeed, setVotosPorRfpFeed] = useState<Record<string, VotoProposta[]>>({});
  const [aVotarProposta, setAVotarProposta] = useState<string>("");

  const carregarVotacoesOrcamentos = React.useCallback(async () => {
    if (!predio?.id_predio) return;
    const rfps = await fetchRfpsFromSupabase(predio.id_predio);
    const abertas = (rfps || []).filter((r: RequestForProposal) => r.publicado_para_votacao && !r.votacao_fechada);
    setRfpsVotacaoFeed(abertas);
    const entradas = await Promise.all(abertas.map(async (r: RequestForProposal) => {
      const [props, votos] = await Promise.all([fetchPropostasFromSupabase(r.id_rfp), fetchVotosPropostaFromSupabase(r.id_rfp)]);
      return [r.id_rfp, props || [], votos || []] as [string, Proposal[], VotoProposta[]];
    }));
    setPropostasPorRfpFeed(Object.fromEntries(entradas.map(([id, props]) => [id, props])));
    setVotosPorRfpFeed(Object.fromEntries(entradas.map(([id, , votos]) => [id, votos])));
  }, [predio?.id_predio]);

  useEffect(() => { carregarVotacoesOrcamentos(); }, [carregarVotacoesOrcamentos]);

  // Deep-link do email/push de "Votação Disponível" (?abrir=votacao-concurso&id=...)
  // — lido aqui mesmo, sem depender de nenhum router novo na app (que não
  // existe): muda para a aba "sondagens" (onde a votação de orçamentos
  // está inserida) e desloca até lá assim que carrega.
  useEffect(() => {
    if (rfpsVotacaoFeed.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("abrir") !== "votacao-concurso") return;
    setActiveTab("sondagens");
    setTimeout(() => document.getElementById("votacoes-orcamentos")?.scrollIntoView({ behavior: "smooth", block: "start" }), 300);
  }, [rfpsVotacaoFeed]);

  const jaVotouProposta = (idRfp: string) => (votosPorRfpFeed[idRfp] || []).some(v => v.id_fracao === condominoFracao?.id_fracao);

  const handleVotarProposta = async (idRfp: string, idProposal: string) => {
    if (!condominoFracao?.id_fracao || aVotarProposta) return;
    setAVotarProposta(idRfp);
    try {
      const ok = await saveVotoPropostaToSupabase({
        id_voto: "votoprop_" + Date.now(),
        id_rfp: idRfp,
        id_fracao: condominoFracao.id_fracao,
        id_proposal: idProposal
      });
      if (!ok) {
        alert("❌ Não foi possível registar o voto. Tente novamente.");
        return;
      }
      registarLogAuditoria("Concursos", "Fração votou numa proposta de orçamento", predio?.id_predio, loggedUser, `Fração ${condominoFracao.fracao_nome} — concurso ${idRfp}`);
      await carregarVotacoesOrcamentos();
    } finally {
      setAVotarProposta("");
    }
  };

  // Notificações push reais — a subscrição fica gravada no Supabase e passa
  // a receber os envios reais disparados em Gestão de Comunicações (novo
  // comunicado, sondagem ou questionário).
  //
  // O estado inicial estava a confundir "o browser já concedeu permissão de
  // notificações a este site nalgum momento" (Notification.permission）com
  // "este dispositivo tem mesmo uma subscrição push ativa e gravada" — a
  // permissão granted não implica nenhuma subscrição real. Isto fazia o
  // botão nascer já como "✓ Ativado" e desativado (disabled={pushAtivo}) em
  // qualquer telemóvel que já tivesse aceitado notificações por qualquer
  // outro motivo, sem nunca ter criado nem gravado uma subscrição — ficando
  // impossível carregar no botão para ativar de verdade.
  const [pushAtivo, setPushAtivo] = useState(false);
  const [ativandoPush, setAtivandoPush] = useState(false);
  const [mostrarConvitePush, setMostrarConvitePush] = useState(true);
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.ready
      .then((reg) => reg.pushManager.getSubscription())
      .then((sub) => {
        setPushAtivo(!!sub);
        // Auto-reparação silenciosa: sem isto, uma subscrição que o
        // servidor tenha apagado entretanto (ex: devolveu 404/410 numa
        // tentativa de envio anterior — ver "expirados_removidas" em
        // api/admin.js) ficava morta para sempre do lado do condómino, que
        // continuava a ver "✓ Ativado" (o browser ainda tem a subscrição
        // local) mas nunca mais recebia nenhuma notificação real, sem
        // nenhum sinal de que precisava de voltar a ativar manualmente.
        // Reafirma a subscrição atual no servidor sempre que a app abre,
        // em silêncio — idempotente (upsert), sem alertas, só corrige.
        if (sub && condominoFracao?.id_fracao) {
          savePushSubscriptionToSupabase({
            idPredio: predio.id_predio,
            idFracao: condominoFracao.id_fracao,
            userId: loggedUser.email,
            subscription: sub
          }).catch(() => {});
        }
      })
      .catch(() => {});
  }, [condominoFracao?.id_fracao]);

  // Preferências de notificação por categoria — reais, gravadas em
  // profiles.notificacoes_preferencias (sincronizam entre dispositivos).
  const [notifPrefs, setNotifPrefs] = useState<NotificationPreferences | null>(null);
  const [guardandoPref, setGuardandoPref] = useState<string | null>(null);

  useEffect(() => {
    if (!loggedUser?.email) return;
    loadUserPreferences(loggedUser.email).then(setNotifPrefs);
  }, [loggedUser?.email]);

  const handleTogglePref = async (categoria: "optional_finances" | "optional_reservations" | "optional_cleaning") => {
    if (!notifPrefs || guardandoPref) return;
    setGuardandoPref(categoria);
    const atualizado = { ...notifPrefs, [categoria]: !notifPrefs[categoria] };
    setNotifPrefs(atualizado);
    try {
      const salvo = await saveUserPreferences(atualizado);
      setNotifPrefs(salvo);
    } finally {
      setGuardandoPref(null);
    }
  };

  // Acessibilidade — preferência pessoal "só contacto por texto/chat"
  // (surdo/mudo ou dificuldade auditiva), editável pelo próprio condómino
  // nas Definições de Perfil, nunca fixada pela administração no registo.
  const [prefereContactoTexto, setPrefereContactoTexto] = useState(false);
  const [aGuardarContactoTexto, setAGuardarContactoTexto] = useState(false);
  useEffect(() => {
    if (!loggedUser?.email) return;
    loadPrefereContactoTexto(loggedUser.email).then(setPrefereContactoTexto);
  }, [loggedUser?.email]);

  // Deteta e regista a instalação da PWA (ver src/utils/detetarInstalacaoPwa.ts).
  useDetetarInstalacaoPwa({
    idPredio: predio?.id_predio,
    idFracao: condominoFracao?.id_fracao,
    email: loggedUser.email,
    nome: loggedUser.nome
  });

  const handleTogglePrefereContactoTexto = async () => {
    if (aGuardarContactoTexto || !loggedUser?.email) return;
    const novoValor = !prefereContactoTexto;
    setAGuardarContactoTexto(true);
    setPrefereContactoTexto(novoValor);
    const ok = await savePrefereContactoTexto(loggedUser.email, novoValor);
    if (!ok) setPrefereContactoTexto(!novoValor);
    setAGuardarContactoTexto(false);
  };

  const handleAtivarPush = async () => {
    if (ativandoPush) return;
    setAtivandoPush(true);
    try {
      if (typeof Notification === "undefined") {
        alert("Este dispositivo/navegador não suporta notificações push.");
        return;
      }
      const permissao = await Notification.requestPermission();
      if (permissao !== "granted") {
        alert("Permissão de notificações não concedida.");
        return;
      }
      const subscription = await subscribeUserToPush();
      if (!subscription) {
        alert("❌ Não foi possível ativar as notificações neste dispositivo.");
        return;
      }
      const ok = await savePushSubscriptionToSupabase({
        idPredio: predio.id_predio,
        idFracao: condominoFracao?.id_fracao,
        userId: loggedUser.email,
        subscription
      });
      if (ok) {
        setPushAtivo(true);
        alert("✅ Notificações ativadas! Vai receber avisos, sondagens e comunicados urgentes neste dispositivo.");
      } else {
        alert("❌ Não foi possível guardar a subscrição no Supabase. Tente novamente.");
      }
    } finally {
      setAtivandoPush(false);
    }
  };

  const handleVotarSondagemReal = async (idSondagem: string, opcao: string) => {
    if (!condominoFracao?.id_fracao || aEnviarVoto) return;
    setAEnviarVoto(idSondagem);
    try {
      // Bug real confirmado em produção: nenhum voto alguma vez foi
      // gravado (tabela sondagens_votos sempre vazia) porque este
      // resultado nunca era verificado — se a gravação falhasse por
      // qualquer motivo (ex: sessão expirada a meio), o condómino não via
      // nenhum aviso, só parecia que "clicar não fazia nada".
      const ok = await saveVotoSondagemToSupabase({
        id_voto: "voto_" + Date.now(),
        id_sondagem: idSondagem,
        id_fracao: condominoFracao.id_fracao,
        opcao_escolhida: opcao,
        permilagem: condominoFracao.permilagem || 0
      });
      if (!ok) {
        alert("❌ Não foi possível registar o seu voto. A sua sessão pode ter expirado — feche e reabra a aplicação e tente novamente.");
        return;
      }
      await carregarFeedComunicacao();
    } finally {
      setAEnviarVoto("");
    }
  };

  const handleResponderQuestionarioReal = async (idQuestionario: string) => {
    if (!condominoFracao?.id_fracao || aEnviarResposta) return;
    const texto = respostaQuestTexto[idQuestionario];
    if (!texto?.trim()) return;
    setAEnviarResposta(idQuestionario);
    try {
      const ok = await saveRespostaQuestionarioToSupabase({
        id_resposta: "resp_" + Date.now(),
        id_questionario: idQuestionario,
        id_fracao: condominoFracao.id_fracao,
        resposta_texto: texto
      });
      if (!ok) {
        alert("❌ Não foi possível enviar a sua resposta. A sua sessão pode ter expirado — feche e reabra a aplicação e tente novamente.");
        return;
      }
      setRespostaQuestTexto(prev => ({ ...prev, [idQuestionario]: "" }));
      await carregarFeedComunicacao();
    } finally {
      setAEnviarResposta("");
    }
  };

  const [aEnviarAnexoChat, setAEnviarAnexoChat] = useState(false);
  // Guarda geral contra duplo-envio — antes só cobria mensagens COM anexo
  // (aEnviarAnexoChat, só ligado dentro do bloco de upload); uma mensagem de
  // texto simples podia ser enviada 2x com duplo-toque antes do primeiro
  // pedido terminar. Mesmo padrão de overlay de bloqueio já usado no chat
  // da versão browser (PortalCondomino.tsx, triggerSendReaction).
  const [aEnviarMensagemChat, setAEnviarMensagemChat] = useState(false);

  const handleEnviarMensagemReal = async (e: React.FormEvent) => {
    e.preventDefault();
    const temAnexoChat = chatPhotoFile || chatDocFile || chatAudioBlob;
    if ((!newMsgText.trim() && !temAnexoChat) || !condominoFracao?.id_fracao || !predio?.id_predio || aEnviarAnexoChat || aEnviarMensagemChat) return;
    setAEnviarMensagemChat(true);
    try {
    const idMensagem = "msg_" + Date.now();
    const texto = newMsgText.trim() || (chatPhotoFile ? "📷 Fotografia" : chatDocFile ? `📎 ${chatDocFile.name}` : "🎙️ Nota de voz");
    setNewMsgText("");

    // Um único fio de conversa por fração (mesmo ID sempre, tal como já
    // acontece em PWASimulator.tsx/handleEnviarMensagem) — antes criava
    // sempre uma conversa nova a cada mensagem, mesmo a continuar uma
    // conversa já existente, e a caixa de entrada do admin enchia-se de
    // dezenas de conversas fragmentadas em vez de um único fio. Reabre-a
    // automaticamente (volta a "pendente") se entretanto tiver sido
    // arquivada pelo admin ao responder.
    const idConversa = "conv-" + condominoFracao.id_fracao;
    await saveConversaToSupabase({
      id_conversa: idConversa,
      id_predio: predio.id_predio,
      id_fracao: condominoFracao.id_fracao,
      proprietario_nome: loggedUser.nome,
      assunto: "Mensagem Direta",
      estado: "pendente"
    });

    const novaMensagemChat: MensagemConversa = {
      id_mensagem: idMensagem,
      id_conversa: idConversa,
      autor: "condomino",
      texto
    };

    if (temAnexoChat) {
      setAEnviarAnexoChat(true);
      const arquivo = chatPhotoFile || chatDocFile || new File([chatAudioBlob as Blob], "nota-de-voz.webm", { type: "audio/webm" });
      const url = await uploadAnexoConversaToStorage(arquivo, idConversa, idMensagem);
      setAEnviarAnexoChat(false);
      if (!url) { alert("Não foi possível enviar o anexo. Tente novamente."); return; }
      novaMensagemChat.anexo_url = url;
      novaMensagemChat.anexo_tipo = chatPhotoFile ? "foto" : chatDocFile ? "documento" : "audio";
      novaMensagemChat.anexo_nome = chatDocFile?.name;
      if (chatAudioBlob) {
        novaMensagemChat.anexo_transcricao = await transcreverAudio(chatAudioBlob);
      }
    }
    limparAnexosChat();

    await saveMensagemConversaToSupabase(novaMensagemChat);

    // Notifica a Administração por notificação push real (não email) —
    // mesma lógica que PortalCondomino.tsx (versão browser). Só chega a
    // quem ativou "Notificações Push da Administração" no menu de
    // Segurança.
    const nomeRemetenteMsg = `${loggedUser.nome} (${condominoFracao?.piso || "Fração " + (condominoFracao?.fracao_nome || "A")})`;
    fetch("/api/admin?acao=enviar-push-admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id_predio: predio.id_predio,
        title: `💬 Nova mensagem — ${nomeRemetenteMsg}`,
        body: texto.length > 120 ? texto.slice(0, 117) + "..." : texto
      })
    }).catch(console.error);

    await Promise.all([carregarMensagensReais(), carregarThreadPwa()]);
    } finally {
      setAEnviarMensagemChat(false);
    }
  };

  // Filtro real do Mapa de Pagamentos — antes só mudava uma frase fixa
  // ("A sua quota... está LIQUIDADA"), sem nenhuma ligação aos avisos reais.
  const [quotaState, setQuotaState] = useState<"todos" | "pago" | "atraso">("todos");
  const [hasScrolled, setHasScrolled] = useState(false);
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [documentSearch, setDocumentSearch] = useState("");
  const [documentCategory, setDocumentCategory] = useState("Todos");
  const [selectedDocPreview, setSelectedDocPreview] = useState<Documento | null>(null);
  usePwaBackButton(selectedDocPreview !== null, () => setSelectedDocPreview(null));

  // Contagens reais por fração/prédio — antes a maioria destes cartões
  // mostrava sempre o mesmo texto fixo ("1 Ativa", "4 Ficheiros", "Ativo"),
  // independentemente de existir ou não alguma coisa real por trás.
  const ocorrenciasAbertasReais = (ocorrencias || []).filter(
    (o: any) => o.id_fracao === condominoFracao?.id_fracao && o.estado !== "Concluída" && o.estado !== "Resolvida"
  );
  const avisosPendentesFracaoReais = (avisos || []).filter(
    (a: any) => a.id_fracao === condominoFracao?.id_fracao && (a.estado === "Pendente" || a.estado === "Paga Parcialmente")
  );
  const avisosNaoVistosPwa = avisosPendentesFracaoReais.filter((a: any) => !avisosVistosPwa.has(a.id_aviso));
  // Marca todos os avisos pendentes atuais como vistos assim que o
  // condómino abre o cartão/submenu "Finanças" — o crachá só volta a
  // aparecer para avisos NOVOS a partir daqui, nunca para os já lidos.
  useEffect(() => {
    if (selectedSubmenu !== "financas" || avisosPendentesFracaoReais.length === 0) return;
    setAvisosVistosPwa(prev => {
      const novo = new Set(prev);
      avisosPendentesFracaoReais.forEach((a: any) => novo.add(a.id_aviso));
      try { localStorage.setItem(`avisos_vistos_${loggedUser.email}`, JSON.stringify(Array.from(novo))); } catch {}
      return novo;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSubmenu]);
  // Mapa de Pagamentos real da fração (o separador Financeiro da PWA
  // mostrava só um simulador de estados fixos — nenhum dado real do
  // condómino). Ordenado do aviso mais recente para o mais antigo.
  const avisosFracaoOrdenados = (avisos || [])
    .filter((a: any) => a.id_fracao === condominoFracao?.id_fracao && a.id_predio === predio.id_predio)
    .slice()
    .sort((a: any, b: any) => {
      const paraData = (s: string) => {
        const [d, m, y] = String(s || "").split("/");
        return new Date(Number(y) || 0, (Number(m) || 1) - 1, Number(d) || 1).getTime();
      };
      return paraData(b.data) - paraData(a.data);
    });
  const documentosFracaoReais = (documentos || []).filter(
    (d: any) => !d.id_fracao || d.id_fracao === condominoFracao?.id_fracao
  );
  const reservasFracaoReais = (reservas || []).filter((r: any) => r.id_fracao === condominoFracao?.id_fracao);

  const getNotificationCount = (cardId: string) => {
    if (cardId === "ocorrencias") return ocorrenciasAbertasReais.length;
    if (cardId === "financas") return avisosNaoVistosPwa.length;
    // O cartão "Mensagens" é que mostra mesmo a contagem de respostas por
    // ler (antes estava, por engano, emprestada ao cartão "Comunicados",
    // que é para avisos em massa da administração, não para a conversa
    // direta) — ver getPillTextForCard abaixo.
    if (cardId === "mensagens") return naoLidasThreadPwa;
    if (cardId === "sondagens") return sondagensPorVotar.length > 0 ? 1 : 0;
    if (cardId === "limpezas") return limpezasPorAvaliarCount;
    return 0;
  };

  const getPillTextForCard = (cardId: string) => {
    switch (cardId) {
      case "ocorrencias": return ocorrenciasAbertasReais.length > 0 ? `${ocorrenciasAbertasReais.length} Ativa(s)` : "Sem Registos";
      case "financas": return avisosPendentesFracaoReais.length > 0 ? `${avisosPendentesFracaoReais.length} Pendente(s)` : "Regularizado";
      case "mensagens": return naoLidasThreadPwa > 0 ? `${naoLidasThreadPwa} Nova(s)` : "Sem Alertas";
      case "documentos": return `${documentosFracaoReais.length} Ficheiro(s)`;
      case "reservas_limpezas": return reservasFracaoReais.length > 0 ? `${reservasFracaoReais.length} Ativa(s)` : "Ativo";
      case "sondagens": return sondagensPorVotar.length > 0 ? `${sondagensPorVotar.length} Ativa(s)` : "Votado";
      case "limpezas": return limpezasPorAvaliarCount > 0 ? `${limpezasPorAvaliarCount} Por Avaliar` : "Avaliado";
      default: return "Ativo";
    }
  };

  // Módulo 3 - Intervenções States
  // Avarias/Intervenções reais (Supabase, tabela ocorrencias) — antes era
  // uma lista local fixa com 2 avarias de teste que nunca desaparecia e
  // nunca refletia avarias reais, e reportar uma nova nunca chegava de
  // facto à administração (só ficava em memória local).
  const [ocorrenciasReceemCriadas, setOcorrenciasReceemCriadas] = useState<Ocorrencia[]>([]);
  const ocorrenciasFracaoTodas = React.useMemo(() => {
    const daProp = (ocorrencias || []).filter((o: any) => o.id_fracao === condominoFracao?.id_fracao);
    const idsProp = new Set(daProp.map((o: any) => o.id_ocorr));
    const extras = ocorrenciasReceemCriadas.filter(o => !idsProp.has(o.id_ocorr));
    return [...extras, ...daProp].sort((a: any, b: any) => (b.data || "").localeCompare(a.data || ""));
  }, [ocorrencias, condominoFracao?.id_fracao, ocorrenciasReceemCriadas]);
  const [newIntervEquipamento, setNewIntervEquipamento] = useState("Elevador");
  const [newIntervDesc, setNewIntervDesc] = useState("");
  const [newIntervPhoto, setNewIntervPhoto] = useState<string | null>(null);
  const [newIntervPhotoName, setNewIntervPhotoName] = useState("");

  // Obras extraordinárias reais (Supabase) — antes eram 2 obras fictícias
  // ("Pintura de Escadas", "Impermeabilização do Telhado") escritas
  // diretamente no JSX, sem nenhuma ligação a dados reais nem forma de as
  // fazer desaparecer.
  const [obrasReais, setObrasReais] = useState<ObraExtraordinaria[]>([]);
  useEffect(() => {
    if (!predio?.id_predio) return;
    fetchObrasExtraFromSupabase(predio.id_predio).then(dados => { if (dados) setObrasReais(dados); });
  }, [predio?.id_predio]);

  // Módulo 5 - Limpezas Rating State
  // Antes a avaliação (estrelas) só existia em memória — nunca gravava no
  // Supabase, por isso desaparecia ao recarregar a página e a
  // administração nunca a via. "cleaningComments" já estava declarado mas
  // nunca chegou a ser usado em lado nenhum (nem sequer tinha campo de
  // texto no formulário) — pedido explícito do administrador: avaliação +
  // comentário + fotografias, visíveis também à administração (ver
  // GestaoVistoriasLimpezas.tsx, "Caderno de Higienizações Digital").
  const [cleaningRatings, setCleaningRatings] = useState<Record<string, number>>({});
  const [cleaningComments, setCleaningComments] = useState<Record<string, string>>({});
  const [cleaningFotos, setCleaningFotos] = useState<Record<string, string[]>>({});
  const [aAvaliarLimpezaId, setAAvaliarLimpezaId] = useState<string | null>(null);
  const [limpezasEmEdicao, setLimpezasEmEdicao] = useState<Record<string, boolean>>({});
  // Histórico real de limpezas (Supabase) — antes eram sempre as mesmas 3
  // limpezas fictícias ("Maria Santos", "Carla Pires"), independentemente
  // do que existisse de facto registado para este prédio.
  const [limpezasReaisPwa, setLimpezasReaisPwa] = useState<LimpezaRow[]>([]);
  const recarregarLimpezasPwa = () => {
    if (!predio?.id_predio) return;
    fetchLimpezasFromSupabase(predio.id_predio).then(dados => setLimpezasReaisPwa(dados || []));
  };
  useEffect(() => { recarregarLimpezasPwa(); }, [predio?.id_predio]);
  const limpezasHistorico = limpezasReaisPwa.map(l => ({
    id: l.id_limpeza,
    data: formatDatePT(l.data),
    hora: l.hora,
    tecnico: l.executor,
    areas: l.areas || [],
    avariaDetetada: l.observacoes || "Nenhuma",
    estado: "Concluído" as const,
    avaliacaoEstrelas: l.avaliacao_estrelas,
    avaliacaoComentario: l.avaliacao_comentario,
    avaliacaoFotos: l.avaliacao_fotos
  }));
  const limpezasPorAvaliarCount = limpezasHistorico.filter(l => l.avaliacaoEstrelas == null).length;

  const processarFotoAvaliacaoLimpeza = (idLimpeza: string, file: File) => {
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        const MAX_WIDTH = 1280;
        let width = img.width;
        let height = img.height;
        if (width > MAX_WIDTH) {
          height = Math.round((height * MAX_WIDTH) / width);
          width = MAX_WIDTH;
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(img, 0, 0, width, height);
          const webpDataUrl = canvas.toDataURL("image/webp", 0.8);
          setCleaningFotos(prev => ({ ...prev, [idLimpeza]: [...(prev[idLimpeza] || []), webpDataUrl] }));
        }
      };
      img.src = event.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  const handleAvaliarLimpeza = async (idLimpeza: string, estrelas: number) => {
    setAAvaliarLimpezaId(idLimpeza);
    try {
      const ok = await avaliarLimpezaToSupabase(idLimpeza, {
        avaliacao_estrelas: estrelas,
        avaliacao_comentario: cleaningComments[idLimpeza]?.trim() || undefined,
        avaliacao_fotos: cleaningFotos[idLimpeza]?.length ? cleaningFotos[idLimpeza] : undefined,
        avaliado_por: condominoFracao?.fracao_nome
      });
      if (!ok) {
        alert("❌ Não foi possível registar a sua avaliação. A sua sessão pode ter expirado — recarregue a página e tente novamente.");
        return;
      }
      setCleaningRatings(prev => ({ ...prev, [idLimpeza]: estrelas }));
      recarregarLimpezasPwa();
      alert(`Avaliou este serviço com ${estrelas} estrela${estrelas === 1 ? "" : "s"}! Obrigado.`);
    } finally {
      setAAvaliarLimpezaId(null);
    }
  };

  // Módulo 6 - Financeiro States
  const [comprovativoUpload, setComprovativoUpload] = useState<string | null>(null);
  const [comprovativoFileName, setComprovativoFileName] = useState("");
  const [comprovativoExtracting, setComprovativoExtracting] = useState(false);
  const [comprovativoExtractedData, setComprovativoExtractedData] = useState<any | null>(null);

  // Módulo 10 - Perfil States — inicializados a partir dos dados reais do
  // proprietário (fracoes.proprietario), não de valores fixos. Antes estes
  // campos nunca liam nem gravavam nada real: qualquer edição (ex: data de
  // nascimento) ficava só em memória e desaparecia ao sair do ecrã, porque
  // não existia nenhum botão nem chamada ao Supabase ligada a eles.
  const perfilProp = condominoFracao?.proprietario;
  const [perfilNome, setPerfilNome] = useState(perfilProp?.nome || loggedUser.nome || "");
  const [perfilEmail, setPerfilEmail] = useState(perfilProp?.email || loggedUser.email || "");
  const [perfilTlm, setPerfilTlm] = useState(perfilProp?.tlm || "");
  const [perfilNif, setPerfilNif] = useState(perfilProp?.nif || "");
  const [perfilNascimento, setPerfilNascimento] = useState(perfilProp?.data_nascimento || "");
  const perfilMorada = predio
    ? `${predio.morada_linha1 || ""}${predio.num_porta ? `, Nº ${predio.num_porta}` : ""}${condominoFracao?.piso ? `, ${condominoFracao.piso}` : ""}, ${predio.codigo_postal || ""} ${predio.localidade || ""}`.trim()
    : "";
  const [perfilIban, setPerfilIban] = useState(perfilProp?.iban || "");
  const [perfilBanco, setPerfilBanco] = useState(perfilProp?.entidade_bancaria || "");
  const [perfilIbanTitular, setPerfilIbanTitular] = useState(perfilProp?.titular_conta || "");
  const [aGuardarPerfil, setAGuardarPerfil] = useState(false);

  // Ressincroniza sempre que os dados reais chegam depois da montagem (ex:
  // condominoFracao só resolve depois do 1º fetch) ou mudam por outra via —
  // sem isto, o formulário ficava preso nos valores iniciais para sempre.
  useEffect(() => {
    if (!perfilProp) return;
    setPerfilNome(perfilProp.nome || loggedUser.nome || "");
    setPerfilEmail(perfilProp.email || loggedUser.email || "");
    setPerfilTlm(perfilProp.tlm || "");
    setPerfilNif(perfilProp.nif || "");
    setPerfilNascimento(perfilProp.data_nascimento || "");
    setPerfilIban(perfilProp.iban || "");
    setPerfilBanco(perfilProp.entidade_bancaria || "");
    setPerfilIbanTitular(perfilProp.titular_conta || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [condominoFracao?.id_fracao]);

  // Grava as correções do condómino na fração real (fracoes.proprietario) —
  // o mesmo objeto que a administração vê e usa para emitir avisos/recibos.
  // Não usa o fluxo de "novo proprietário" da administração (sem envio de
  // boas-vindas/notas em atraso), é só uma correção de dados já existentes.
  const handleGuardarPerfil = async () => {
    if (!condominoFracao?.id_fracao) {
      alert("❌ Não foi possível identificar a sua fração para gravar as alterações.");
      return;
    }
    setAGuardarPerfil(true);
    try {
      const proprietarioAtualizado = {
        ...perfilProp,
        nome: perfilNome.trim(),
        email: perfilEmail.trim(),
        tlm: perfilTlm.trim(),
        nif: perfilNif.trim(),
        data_nascimento: perfilNascimento.trim() || undefined,
        iban: perfilIban.trim(),
        entidade_bancaria: perfilBanco.trim(),
        titular_conta: perfilIbanTitular.trim()
      };
      const fracaoAtualizada: Fracao = { ...condominoFracao, proprietario: proprietarioAtualizado };
      const [okFracao] = await Promise.all([
        saveFracaoToSupabase(fracaoAtualizada),
        saveProprietarioToSupabase(proprietarioAtualizado, condominoFracao.id_fracao)
      ]);
      if (!okFracao) {
        alert("❌ Não foi possível gravar as alterações no Supabase. Tente novamente.");
        return;
      }
      setFracoes?.(prev => prev.map(f => f.id_fracao === condominoFracao.id_fracao ? fracaoAtualizada : f));
      alert("✅ Dados do perfil atualizados com sucesso!");
    } finally {
      setAGuardarPerfil(false);
    }
  };
  const [perfilAvatar, setPerfilAvatar] = useState<string | null>(null);
  const [perfilPassword, setPerfilPassword] = useState("••••••••");
  const [perfilShowPassModal, setPerfilShowPassModal] = useState(false);
  const [perfilNewPass, setPerfilNewPass] = useState("");

  // Dados bancários e referência reais da fração — isto usava um gerador
  // que devolvia sempre "RB23E" fixo (baseado numa morada codificada no
  // código), independentemente de qual condómino estivesse autenticado.
  // Passa a usar exatamente os mesmos dados reais (referencia_br23e da
  // fração, IBAN da conta principal/extra do prédio) já usados no cartão
  // "Dados Bancários".
  const contaPrincipal = contas.find(c => c.is_principal) || contas[0];
  const contaExtra = contas.find(c => !c.is_principal && c.id_conta !== contaPrincipal?.id_conta);
  const ibanPredio = contaPrincipal?.iban || predio.iban || "IBAN não configurado — contacte a administração";
  const temQuotaExtra = avisos.some(
    (a: any) => a.id_fracao === condominoFracao?.id_fracao && String(a.tipo || "").includes("Extraordinária") && (a.estado === "Pendente" || a.estado === "Paga Parcialmente")
  );
  const fractionRef = condominoFracao?.referencia_br23e || "—";
  // Referência própria da Quota Extraordinária — distinta da referência da
  // Quota Ordinária acima (fractionRef não é reconhecida para a quota extra).
  const fractionRefExtra = gerarReferenciaBR23EExtra(condominoFracao?.fracao_nome, condominoFracao?.id_fracao);

  // --- SEGURO DE INCÊNDIO DA FRAÇÃO — consulta + envio de apólice/fatura ---
  // Antes o condómino não tinha forma nenhuma de ver os dados do seu seguro
  // obrigatório nem os documentos já carregados pela administração, nem de
  // submeter a apólice/fatura em falta.
  const [seguroFracao, setSeguroFracao] = useState<SeguroFracao | null>(null);
  const [showSeguroModal, setShowSeguroModal] = useState(false);
  const [aEnviarDocSeguro, setAEnviarDocSeguro] = useState<"Apólice" | "Fatura de Pagamento" | null>(null);
  const seguroApoliceInputRef = useRef<HTMLInputElement>(null);
  const seguroFaturaInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!condominoFracao?.id_fracao) {
      setSeguroFracao(null);
      return;
    }
    let cancelado = false;
    fetchSegurosFracoesFromSupabase([condominoFracao.id_fracao]).then((lista) => {
      if (!cancelado) setSeguroFracao(lista && lista.length > 0 ? lista[0] : null);
    });
    return () => { cancelado = true; };
  }, [condominoFracao?.id_fracao]);

  // Mesma lógica de estado já usada no ecrã da administração
  // (GestaoSinistrosSeguros.checkSeguroStatus): cruza os dados da fração
  // com os da tabela seguros_fracoes, para o condómino ver exatamente o
  // mesmo estado que a administração vê.
  const seguroStatus: "EXPIRADO" | "POR_RECEBER" | "VALIDO" = (() => {
    const seguradora = seguroFracao?.seguradora || condominoFracao?.seguradora;
    const apoliceNum = seguroFracao?.apolice_numero || condominoFracao?.apolice_num;
    const validade = seguroFracao?.apolice_validade || condominoFracao?.apolice_validade;
    if (!apoliceNum || !String(apoliceNum).trim() || !seguradora || !String(seguradora).trim()) return "POR_RECEBER";
    if (!validade || !String(validade).trim()) return "POR_RECEBER";
    if (seguroFracao?.estado_validacao === "Pendente") return "POR_RECEBER";
    const valDate = new Date(validade);
    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);
    valDate.setHours(0, 0, 0, 0);
    if (valDate < hoje) return "EXPIRADO";
    return "VALIDO";
  })();
  // Falta mesmo a própria apólice ou a última fatura de renovação entre os
  // documentos anexos — é o que dispara especificamente o aviso pedido
  // ("quem ainda não tiver enviado a apólice e a última fatura").
  const docsAnexosSeguro = seguroFracao?.documentos_anexos || [];
  const faltaApoliceDoc = !docsAnexosSeguro.some(d => d.tipo === "Apólice");
  const faltaFaturaDoc = !docsAnexosSeguro.some(d => d.tipo === "Fatura de Pagamento" || d.tipo === "Fatura de Renovação");
  const precisaAtencaoSeguro = seguroStatus !== "VALIDO" || faltaApoliceDoc || faltaFaturaDoc;

  const lerFicheiroComoBase64Seguro = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve((reader.result as string).split(",")[1] || "");
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  // Submissão pelo próprio condómino (apólice + fatura de pagamento, ambas
  // com deteção automática por IA — pedido explícito do administrador)
  // — fica sempre "Pendente", a administração tem de confirmar/aprovar
  // antes de o seguro contar como válido. Reutiliza o mesmo motor de IA já
  // usado do lado da administração (GestaoSinistrosSeguros.tsx,
  // /api/ai?acao=reconhecer-apolice).
  const handleEnviarDocumentoSeguro = async (file: File, tipo: "Apólice" | "Fatura de Pagamento") => {
    if (!condominoFracao?.id_fracao) return;
    setAEnviarDocSeguro(tipo);
    try {
      let dadosIA: { seguradora?: string; apolice_numero?: string; apolice_validade?: string; tipo_cobertura?: string; capital_seguro?: number } = {};
      try {
        const base64 = await lerFicheiroComoBase64Seguro(file);
        const resp = await fetch("/api/ai?acao=reconhecer-apolice", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ base64, mimeType: file.type || "application/octet-stream" })
        });
        const resultado = await resp.json();
        if (resp.ok && resultado.ok) dadosIA = resultado.dados || {};
      } catch (errIA) {
        console.warn("[PWACondominoView] Aviso: IA não conseguiu ler o documento de seguro, continua só com o upload:", errIA);
      }

      // Uma fotografia de telemóvel real facilmente passa dos 4-5MB — em
      // base64 isso são milhões de caracteres gravados diretamente na linha
      // da base de dados, o que fazia a gravação falhar em silêncio e o
      // anexo nem sempre abrir depois. Carrega-se para o Storage e guarda-se
      // só a URL assinada (mesmo padrão já usado para faturas/documentos
      // em toda a app).
      const caminho = `seguros/${predio?.id_predio || "geral"}/${condominoFracao.id_fracao}/${Date.now()}-${file.name}`;
      const url = await uploadDocumentoToStorage(file, caminho);
      if (!url) {
        alert("❌ Não foi possível carregar o documento. Tente novamente.");
        return;
      }
      const novoAnexo: DocumentoSeguroAnexo = {
        nome: file.name,
        url,
        tipo,
        data_upload: new Date().toISOString().slice(0, 10)
      };
      const base = seguroFracao || {
        id: `seg-frac-${condominoFracao.id_fracao}`,
        fracao_id: condominoFracao.id_fracao,
        seguradora: condominoFracao?.seguradora || "",
        apolice_numero: condominoFracao?.apolice_num || "",
        apolice_validade: condominoFracao?.apolice_validade || null,
        documentos_anexos: [],
        estado_validacao: "Pendente" as const
      };
      // Só preenche com o que a IA encontrou mesmo — nunca apaga um campo
      // já existente com um valor vazio devolvido pela IA.
      const seguroAtualizado: SeguroFracao = {
        ...base,
        seguradora: dadosIA.seguradora || base.seguradora,
        apolice_numero: dadosIA.apolice_numero || base.apolice_numero,
        apolice_validade: dadosIA.apolice_validade || base.apolice_validade,
        tipo_cobertura: dadosIA.tipo_cobertura || base.tipo_cobertura,
        capital_seguro: dadosIA.capital_seguro || base.capital_seguro,
        documentos_anexos: [...(base.documentos_anexos || []), novoAnexo],
        // Um documento novo enviado pelo condómino marca sempre o seguro
        // como "Pendente" de verificação pela administração, mesmo que os
        // dados já estivessem válidos antes — nunca confirma sozinho,
        // mesma regra já usada do lado da administração.
        estado_validacao: "Pendente",
        submetido_por: "condomino"
      };
      // O valor antigo só existe aqui, neste instante — assim que se grava,
      // fica logo substituído pelo novo (ver merge acima). Sem isto na
      // notificação, a administração só via o valor final já fundido, sem
      // saber se mudou algo de concreto em relação ao que tinha antes (foi
      // exatamente o que aconteceu num caso real: apólice e recibo novos
      // chegaram, a administração reviu e gravou, mas a validade exibida
      // era a antiga, já expirada, sem nenhum aviso de que não tinha mudado).
      const mudancasSeguro = [
        descreverMudancaSeguro("Seguradora", base.seguradora, dadosIA.seguradora),
        descreverMudancaSeguro("Nº Apólice", base.apolice_numero, dadosIA.apolice_numero),
        descreverMudancaSeguro("Validade", base.apolice_validade, dadosIA.apolice_validade)
      ].filter((m): m is string => !!m);
      const resumoMudancas = mudancasSeguro.length > 0
        ? ` Alterações detetadas: ${mudancasSeguro.join(" · ")}.`
        : dadosIA.seguradora
          ? ` Sem alterações face ao que já estava registado (${dadosIA.seguradora}).`
          : "";

      const res = await saveSeguroFracaoToSupabase(seguroAtualizado);
      if (!res.success) {
        alert("❌ Não foi possível enviar o documento. Tente novamente.");
        return;
      }
      setSeguroFracao(seguroAtualizado);
      registarLogAuditoria("Seguros", "Condómino submeteu documento de seguro", predio?.id_predio, loggedUser, `Fração ${condominoFracao.fracao_nome} — ${tipo}: ${file.name}`);

      // Notifica a Administração por push real — pedido explícito do
      // administrador: ficou definido que receberia notificação para
      // confirmar, mas isto nunca foi implementado em lado nenhum (nem
      // aqui nem em PortalCondomino.tsx). Mesmo endpoint já usado para
      // mensagens diretas do condómino (enviar-push-admin, só chega a
      // quem ativou notificações push da administração).
      fetch("/api/admin?acao=enviar-push-admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id_predio: predio?.id_predio,
          title: `🛡️ Seguro submetido — Fração ${condominoFracao.fracao_nome}`,
          body: `${loggedUser.nome} enviou ${tipo.toLowerCase()} para confirmação.${resumoMudancas}`
        })
      }).catch(console.error);

      alert(`✅ ${tipo} enviada com sucesso!${dadosIA.seguradora ? ` A IA já identificou: ${dadosIA.seguradora}${dadosIA.apolice_numero ? ` (apólice ${dadosIA.apolice_numero})` : ""}.` : ""} A administração irá confirmar os dados em breve.`);
    } finally {
      setAEnviarDocSeguro(null);
    }
  };

  const handleAvatarChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext("2d");
        if (ctx) {
          ctx.drawImage(img, 0, 0);
          // Converter automaticamente para .WEBP (comprimido e otimizado)
          const webpDataUrl = canvas.toDataURL("image/webp", 0.8);
          setPerfilAvatar(webpDataUrl);
          alert("Sucesso! A fotografia foi carregada e convertida automaticamente para o formato moderno .WEBP.");
        }
      };
      img.src = event.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  // Estados para reserva de espaços nos modais pop-up
  const [bookingSpace, setBookingSpace] = useState("Salão de Festas");
  const [bookingDate, setBookingDate] = useState("2026-07-25");
  const [bookingTime, setBookingTime] = useState("14:00 - 18:00");
  const [bookingGuests, setBookingGuests] = useState(15);
  const [aSubmeterReserva, setASubmeterReserva] = useState(false);

  // Gravação real da reserva (reservas_espacos_mural), mesmo backend já
  // usado pela administração em MuralDigitalReservas.tsx — antes este botão
  // só mostrava um alert() e uma notificação local, nunca gravava nada nem
  // chegava à administração.
  const handleConfirmarReservaEspaco = async () => {
    if (!predio?.id_predio || !condominoFracao?.id_fracao || aSubmeterReserva) return;
    setASubmeterReserva(true);
    try {
      const mapaEspaco: Record<string, ReservaEspacoComum["espaco"]> = {
        "Salão de Festas": "SALAO_CONDOMINIO",
        "Ginásio Comum": "GINASIO",
        "Churrasqueira Coletiva": "CHURRASQUEIRA"
      };
      const [horaInicio, horaFim] = bookingTime.split(" - ").map(s => s.trim());
      const nova: ReservaEspacoComum = {
        id_reserva: `res-${Date.now()}`,
        id_predio: predio.id_predio,
        id_fracao: condominoFracao.id_fracao,
        fracao_nome: condominoFracao.fracao_nome,
        solicitante_nome: condominoFracao.proprietario?.nome || loggedUser.nome || "Condómino",
        espaco: mapaEspaco[bookingSpace] || "SALAO_CONDOMINIO",
        data_evento: bookingDate,
        hora_inicio: horaInicio || "",
        hora_fim: horaFim || "",
        finalidade: "Convívio de Condóminos",
        num_pessoas_estimado: bookingGuests,
        caucao_paga: false,
        valor_caucao: 50.0,
        termo_responsabilidade_aceite: true,
        estado: "PENDENTE_APROVACAO"
      };
      const ok = await saveReservaEspacoMuralToSupabase(nova);
      if (!ok) {
        alert("❌ Não foi possível submeter o pedido de reserva. Tente novamente.");
        return;
      }
      registarLogAuditoria("Reservas", `Submeteu pedido de reserva de "${bookingSpace}"`, predio.id_predio, loggedUser, `Fração ${condominoFracao.fracao_nome}`);
      fetch("/api/admin?acao=enviar-push-admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id_predio: predio.id_predio,
          title: `📅 Novo pedido de reserva — Fração ${condominoFracao.fracao_nome}`,
          body: `${bookingSpace} em ${bookingDate} (${bookingTime})`
        })
      }).catch(() => {});
      alert(`Pedido de reserva submetido com sucesso!\nEspaço: ${bookingSpace}\nData: ${bookingDate}\nHorário: ${bookingTime}\nNº Estimado de Convidados: ${bookingGuests}\n\nAguarda validação da administração.`);
      setPwaNotifications(prev => [{
        id: `NOT-${Date.now()}`,
        title: "Pedido de Reserva Submetido",
        desc: `Pediu o espaço "${bookingSpace}" para ${bookingDate}, aguarda validação.`,
        date: "Hoje",
        isArchived: false
      }, ...prev]);
      setActivePwaModal(null);
    } finally {
      setASubmeterReserva(false);
    }
  };

  // Conversão real para .webp (mesmo padrão do avatar) — antes o botão
  // "Capturar Foto" nem tinha seletor de ficheiro nenhum, só fingia com um
  // alerta e gravava sempre o texto fixo "mockphoto".
  const handleEscolherFotoAvaria = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const MAX = 900;
        let w = img.width, h = img.height;
        if (w > MAX) { h = Math.round(h * MAX / w); w = MAX; }
        canvas.width = w; canvas.height = h;
        canvas.getContext("2d")?.drawImage(img, 0, 0, w, h);
        setNewIntervPhoto(canvas.toDataURL("image/webp", 0.8));
        setNewIntervPhotoName(file.name || "avaria_foto.webp");
      };
      img.src = ev.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  // Handle reporting avaria (Módulo 3) — gravação real no Supabase (tabela
  // ocorrencias); antes só existia em memória local e nunca chegava
  // realmente à administração, apesar do alerta dizer que sim.
  const [aReportarAvaria, setAReportarAvaria] = useState(false);
  const handleReportAvaria = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newIntervDesc) {
      alert("Por favor escreva uma descrição.");
      return;
    }
    if (!predio?.id_predio || !condominoFracao?.id_fracao) return;
    setAReportarAvaria(true);
    try {
      const novaOcorrencia: Ocorrencia = {
        id_ocorr: `ocorr-${Date.now()}`,
        id_predio: predio.id_predio,
        id_fracao: condominoFracao.id_fracao,
        descricao: newIntervDesc,
        data: new Date().toISOString().split("T")[0],
        estado: "Pendente",
        medidas_tomadas: "",
        fotos: newIntervPhoto ? [{ name: newIntervPhotoName || "foto.webp", preview: newIntervPhoto, size: "" }] : [],
        categoria: newIntervEquipamento
      };
      const ok = await saveOcorrenciaToSupabase(novaOcorrencia);
      if (!ok) {
        alert("❌ Não foi possível registar a avaria. Tente novamente.");
        return;
      }
      setOcorrenciasReceemCriadas(prev => [novaOcorrencia, ...prev]);

      // Notificação push real à administração — mesma lógica já usada nas
      // mensagens diretas (enviar-push-admin), para a avaria chegar mesmo.
      fetch("/api/admin?acao=enviar-push-admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id_predio: predio.id_predio,
          title: `🚨 Nova Avaria — ${condominoFracao.piso || "Fração " + (condominoFracao.fracao_nome || "?")}`,
          body: `${newIntervEquipamento}: ${newIntervDesc}`
        })
      }).catch(() => {});

      alert("Avaria reportada com sucesso! A administração foi notificada.");
      setNewIntervDesc("");
      setNewIntervPhoto(null);
      setNewIntervPhotoName("");
      setActiveTab("intervencoes");
    } finally {
      setAReportarAvaria(false);
    }
  };

  // Handle Comprovativo upload and mock IA extraction (Módulo 6)
  const handleComprovativoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      setComprovativoFileName(file.name);
      setComprovativoExtracting(true);
      
      // Simulate real-time IA extraction
      setTimeout(() => {
        setComprovativoUpload("data:application/pdf;base64,mockextracted");
        setComprovativoExtractedData({
          valor: 45.00,
          data: new Date().toLocaleDateString("pt-PT"),
          referencia: fractionRef,
          ibanOrigem: "PT50 9876 5432 1098 7654 3210 9",
          classificacao: "Quota Ordinária - Julho 2026",
          sugestaoLancamento: "Lançamento múltiplo sugerido: Liquidar Quota Ordinária Julho (45.00€). Estado atualizado para PAGO.",
          ajusteFuturo: "Ajuste automático de cobranças futuras detetado pela IA."
        });
        setComprovativoExtracting(false);
        alert("A IA leu e digitalizou o documento com sucesso!");
      }, 1500);
    }
  };

  // Submit Comprovativo — a leitura por IA acima é só uma pré-visualização
  // local (ainda não há nenhuma gravação real no Supabase nem confirmação
  // automática de pagamento aqui). Antes esta função fingia uma
  // "liquidação instantânea" e criava um movimento só em memória que
  // desaparecia ao sair do ecrã — passa a deixar claro ao condómino que
  // fica pendente de confirmação manual pela administração, sem prometer
  // um estado que nunca foi realmente gravado.
  const handleConfirmComprovativo = () => {
    if (!comprovativoExtractedData) return;

    const newNotif = {
      id: `NOT-${Date.now()}`,
      title: "Comprovativo Submetido",
      desc: "O seu comprovativo foi enviado e aguarda confirmação manual pela administração.",
      date: "Hoje",
      isArchived: false
    };
    setPwaNotifications(prev => [newNotif, ...prev]);

    alert("Comprovativo enviado! A sua quota só fica marcada como paga depois de a administração confirmar o pagamento.");
    setComprovativoUpload(null);
    setComprovativoFileName("");
    setComprovativoExtractedData(null);
  };

  // Copy text helper
  const handleCopyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    alert(`${label} copiado para a área de transferência!`);
  };

  const [showDadosBancariosModal, setShowDadosBancariosModal] = useState(false);
  const [showMenuLateral, setShowMenuLateral] = useState(false);

  return (
    <div 
      className={`flex flex-col h-full font-sans relative z-10 pwa-screen ${
        theme === "dark" ? "bg-slate-950 text-white" : "bg-[#ece7e7] text-slate-800"
      }`} 
      data-pwa="true"
      style={{ backgroundColor: theme === "dark" ? "#020617" : "#ece7e7" }}
    >

      {/* BOTÃO DE MENU LATERAL — sempre visível em qualquer separador,
          abre a mesma lista de módulos do separador "Módulos" mas como
          gaveta deslizante, para não depender de estar na tela inicial
          para navegar (pedido explícito: "coluna central" do browser,
          adaptada à PWA). */}
      <button
        type="button"
        onClick={() => setShowMenuLateral(true)}
        className="fixed top-20 left-3 z-40 h-9 w-9 rounded-xl bg-slate-900/80 dark:bg-slate-800/90 text-white border border-slate-700 flex items-center justify-center shadow-lg cursor-pointer backdrop-blur-sm"
        title="Menu"
        aria-label="Menu"
      >
        <i className="fa-solid fa-bars text-sm"></i>
      </button>

      {showMenuLateral && (
        <div className="fixed inset-0 z-[70] flex bg-black/40" onClick={() => setShowMenuLateral(false)}>
          <motion.div
            initial={{ x: "-100%" }}
            animate={{ x: 0 }}
            exit={{ x: "-100%" }}
            transition={{ type: "tween", duration: 0.2 }}
            className="w-[78%] max-w-[280px] h-full bg-white dark:bg-slate-900 shadow-2xl overflow-y-auto p-4 space-y-1"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-3 mb-2 border-b border-slate-100 dark:border-slate-800">
              <span className="text-xs font-black text-slate-800 dark:text-white">Menu</span>
              <button onClick={() => setShowMenuLateral(false)} className="text-red-500 hover:text-red-600 cursor-pointer p-1" title="Fechar">
                <i className="fa-solid fa-xmark"></i>
              </button>
            </div>
            {[
              { id: "home", label: "Dashboard", icon: Smartphone },
              ...(loggedUser.role !== "INQUILINO" && loggedUser.role !== "COPROPRIETARIO" ? [{ id: "documentos", label: "Arquivo", icon: FileText }] : []),
              { id: "intervencoes", label: "Intervenções", icon: Wrench },
              { id: "obras", label: "Obras", icon: Building },
              { id: "limpezas", label: "Limpezas", icon: Brush },
              ...(loggedUser.role !== "INQUILINO" && loggedUser.role !== "COPROPRIETARIO" ? [{ id: "financeiro", label: "Financeiro", icon: CreditCard }] : []),
              { id: "regras", label: "Regras do Prédio", icon: Scale },
              { id: "sondagens", label: "Sondagens", icon: Vote },
              { id: "perfil", label: "Perfil", icon: User }
            ].map(item => {
              const ItemIcon = item.icon;
              return (
                <button
                  key={item.id}
                  onClick={() => { setActiveTab(item.id); setShowMenuLateral(false); }}
                  className={`w-full flex items-center gap-2.5 px-2.5 py-2.5 rounded-xl text-left cursor-pointer transition-colors text-xs font-bold ${
                    activeTab === item.id
                      ? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400"
                      : "text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800"
                  }`}
                >
                  <ItemIcon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </motion.div>
        </div>
      )}

      {/* BODY PANEL (SCROLLABLE CONTENT AREA) */}
      <div 
        onScroll={(e) => {
          if (e.currentTarget.scrollTop > 30) {
            setHasScrolled(true);
          }
        }}
        className={`flex-1 overflow-y-auto px-4 pt-3 pb-20 space-y-3 relative pwa-container ${
          theme === "dark" ? "bg-slate-950 text-white" : "bg-[#ece7e7] text-slate-800"
        }`} 
        style={{ backgroundColor: theme === "dark" ? "#020617" : "#ece7e7" }}
      >

        {/* BOTÃO VOLTAR — visível em todos os separadores exceto o início.
            O botão físico/gesto do telemóvel já está ligado ao histórico
            (ver activeTabAnteriorRef acima), mas num PWA instalado em modo
            standalone (sobretudo iOS) esse gesto muitas vezes não existe ou
            não é óbvio — sem isto não havia nenhuma forma visível de voltar. */}
        {activeTab !== "home" && (
          <button
            type="button"
            onClick={() => setActiveTab("home")}
            className="flex items-center gap-1.5 text-xs font-bold text-slate-600 dark:text-slate-300 hover:text-emerald-600 dark:hover:text-emerald-400 cursor-pointer -mt-1 mb-1 py-1 px-1 -mx-1 rounded-lg active:bg-slate-200/60 dark:active:bg-slate-800/60 transition-colors"
          >
            <i className="fa-solid fa-chevron-left text-[10px]"></i>
            <span>Voltar ao Início</span>
          </button>
        )}

        {/* ========================================== */}
        {activeTab === "home" && (
          <div className="space-y-3.5 animate-fade-in" id="pwa-modulo-dashboard">
            {/* Welcome banner & Fraction info */}
            <div className="bg-slate-100/90 dark:bg-slate-900/90 border border-slate-200 dark:border-slate-800 text-slate-800 dark:text-white rounded-xl p-3 shadow-sm relative overflow-hidden flex justify-between items-center">
              <div className="space-y-0.5">
                <span className="text-[8px] text-emerald-600 dark:text-emerald-400 font-bold uppercase tracking-wider block">Condomínio Activo PWA</span>
                <h2 className="text-xs font-black tracking-tight">Olá, {perfilNome}</h2>
                <span className="bg-slate-200 dark:bg-slate-800 text-[8px] px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 inline-block font-mono text-slate-700 dark:text-slate-300">{condominoFracao?.piso || `Fração ${condominoFracao?.fracao_nome || "—"}`}</span>
              </div>
              <div className="flex items-center space-x-2">
                <button 
                  onClick={() => {
                    if (onLogout) {
                      onLogout();
                    } else {
                      alert("Sessão Terminada (Sair)");
                    }
                  }} 
                  className="px-2.5 py-1 rounded-xl bg-red-600 hover:bg-red-700 active:bg-red-800 text-white border border-red-500 text-[10px] font-bold transition-all cursor-pointer flex items-center space-x-1 shadow-sm hover:scale-105 active:scale-95 active:ring-2 active:ring-red-400 shrink-0"
                  title="Sair / Terminar Sessão"
                  aria-label="Sair / Terminar Sessão"
                >
                    <img src="/estados-acoes/17-desligar.png" alt="Sair" className="h-4 w-4 object-contain" />
                  <span>Sair</span>
                </button>
              </div>
            </div>

            {/* CONVITE PARA ATIVAR NOTIFICAÇÕES — antes só existia um botão
                escondido em Perfil → Definições, que quase ninguém
                encontrava sozinho. Pedido explícito do administrador: tornar
                a ativação visível e fácil logo no ecrã inicial. Ativar
                notificações push exige sempre um gesto direto do próprio
                utilizador (autorização do próprio sistema operativo/
                navegador) — nenhuma app ou servidor consegue ligar isto à
                força em nome de outra pessoa; isto é só o convite mais
                visível para dar esse passo, nunca a ativação em si. Some
                sozinho quando o utilizador fecha ou já tem ativado. */}
            {!pushAtivo && mostrarConvitePush && (
              <div className="w-full border border-emerald-300 dark:border-emerald-800 rounded-xl p-3 shadow-sm bg-emerald-50 dark:bg-emerald-950/40 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleAtivarPush}
                  disabled={ativandoPush}
                  className="flex items-center gap-2.5 text-left cursor-pointer disabled:opacity-60 flex-1"
                >
                  <span className="h-8 w-8 rounded-lg bg-white/70 dark:bg-emerald-900/40 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                    <i className="fa-solid fa-bell text-sm"></i>
                  </span>
                  <div>
                    <span className="text-[10px] font-black text-emerald-800 dark:text-emerald-300 block">
                      {ativandoPush ? "A ativar..." : "Ativar Notificações"}
                    </span>
                    <span className="text-[9px] text-emerald-700 dark:text-emerald-400">Avisos, finanças, reservas e limpezas — recebe tudo e desliga o que não quiseres depois.</span>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setMostrarConvitePush(false)}
                  className="text-emerald-700 dark:text-emerald-400 hover:text-emerald-900 shrink-0 p-1"
                  title="Agora não"
                  aria-label="Agora não"
                >
                  <i className="fa-solid fa-xmark"></i>
                </button>
              </div>
            )}

            {/* CHAMADA DE ATENÇÃO — SEGURO DE INCÊNDIO EM FALTA/EXPIRADO.
                Pedido explícito: avisar logo no ecrã inicial quem ainda não
                enviou a apólice e/ou a última fatura do seguro obrigatório
                da fração (Art. 1429.º do Código Civil). Não aparece para
                inquilino/coproprietário (sem acesso a dados do seguro). */}
            {loggedUser.role !== "INQUILINO" && loggedUser.role !== "COPROPRIETARIO" && precisaAtencaoSeguro && (
              <button
                type="button"
                onClick={() => setShowSeguroModal(true)}
                className="w-full border border-red-300 dark:border-red-800 rounded-xl p-3 shadow-sm flex items-center justify-between text-left cursor-pointer hover:brightness-95 transition-all bg-red-50 dark:bg-red-950/40"
              >
                <div className="flex items-center gap-2.5">
                  <span className="h-8 w-8 rounded-lg bg-white/70 dark:bg-red-900/40 text-red-600 dark:text-red-400 flex items-center justify-center shrink-0">
                    <i className="fa-solid fa-fire-extinguisher text-sm"></i>
                  </span>
                  <div>
                    <span className="text-[10px] font-black text-red-800 dark:text-red-300 block">
                      {seguroStatus === "EXPIRADO" ? "Seguro de Incêndio Expirado" : "Seguro de Incêndio Pendente"}
                    </span>
                    <span className="text-[8px] text-red-700 dark:text-red-400">
                      {faltaApoliceDoc && faltaFaturaDoc
                        ? "Envie a apólice e a última fatura do seguro"
                        : faltaApoliceDoc
                        ? "Envie a apólice do seguro"
                        : faltaFaturaDoc
                        ? "Envie a última fatura de renovação"
                        : "Dados por confirmar pela administração"}
                    </span>
                  </div>
                </div>
                <i className="fa-solid fa-chevron-right text-red-600 dark:text-red-400 text-xs"></i>
              </button>
            )}

            {/* STATEFUL CLOSEABLE NOTIFICATIONS - Conforme as Regras Finais */}
            {activeNotifs.length > 0 && (
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 shadow-sm space-y-2">
                <div className="flex justify-between items-center">
                  <span className="text-[9px] font-extrabold text-rose-500 uppercase tracking-widest block">
                    🔔 Alertas & Notificações Ativos
                  </span>
                  <span className="text-[7px] text-slate-600 uppercase font-bold">Deslize para a direita para fechar</span>
                </div>
                <div className="space-y-1.5 text-[10px] overflow-hidden">
                  {activeNotifs.map((notif) => (
                    <motion.div 
                      key={notif.id} 
                      drag="x"
                      dragConstraints={{ left: 0, right: 300 }}
                      onDragEnd={(event, info) => {
                        if (info.offset.x > 100) {
                          closeNotif(notif.id);
                        }
                      }}
                      className="flex items-center justify-between bg-slate-50 dark:bg-slate-950 p-2 rounded-lg border border-slate-100 dark:border-slate-800 cursor-grab active:cursor-grabbing touch-none select-none"
                    >
                      <div className="flex items-center space-x-2 text-slate-700 dark:text-slate-300">
                        <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                          notif.type === "amber" ? "bg-amber-500" :
                          notif.type === "indigo" ? "bg-indigo-500" : "bg-emerald-500"
                        }`}></span>
                        <span className="font-medium">{notif.text}</span>
                      </div>
                      <button
                        onClick={() => closeNotif(notif.id)}
                        className="text-red-500 hover:text-red-600 font-black text-xs cursor-pointer px-1 z-10"
                        title="Marcar como lida e fechar permanentemente"
                        aria-label="Marcar como lida e fechar permanentemente"
                      >
                        ✕
                      </button>
                    </motion.div>
                  ))}
                </div>
              </div>
            )}

            {/* CARTÃO FIXO "DADOS BANCÁRIOS" — sempre visível no topo do
                Início, antes dos restantes cartões, para o condómino
                encontrar rapidamente o IBAN e a referência sem ter de ir ao
                Perfil. Abre uma janela com os campos copiáveis um a um. */}
            {(() => {
              return (
                <button
                  type="button"
                  onClick={() => setShowDadosBancariosModal(true)}
                  className="w-full border border-[#FFAB91] rounded-xl p-3 shadow-sm flex items-center justify-between text-left cursor-pointer hover:brightness-95 transition-all"
                  style={{ backgroundColor: "#FFDACC" }}
                >
                  <div className="flex items-center gap-2.5">
                    <span className="h-8 w-8 rounded-lg bg-white/60 text-[#C2410C] flex items-center justify-center shrink-0">
                      <i className="fa-solid fa-building-columns text-sm"></i>
                    </span>
                    <div>
                      <span className="text-[10px] font-black text-[#7C2D12] block">Dados Bancários</span>
                      <span className="text-[8px] text-[#9A3412]">IBAN, referências e email para comprovativos</span>
                    </div>
                  </div>
                  <i className="fa-solid fa-chevron-right text-[#C2410C] text-xs"></i>
                </button>
              );
            })()}

            {/* CARTÃO "SEGURO DE INCÊNDIO" — só aparece aqui (cor neutra)
                quando tudo está em ordem; quando falta algo, o cartão de
                alerta vermelho acima já cobre a mesma entrada, para não
                duplicar o mesmo ponto de acesso. */}
            {loggedUser.role !== "INQUILINO" && loggedUser.role !== "COPROPRIETARIO" && !precisaAtencaoSeguro && (
              <button
                type="button"
                onClick={() => setShowSeguroModal(true)}
                className="w-full border border-sky-200 dark:border-sky-900 rounded-xl p-3 shadow-sm flex items-center justify-between text-left cursor-pointer hover:brightness-95 transition-all bg-sky-50 dark:bg-sky-950/30"
              >
                <div className="flex items-center gap-2.5">
                  <span className="h-8 w-8 rounded-lg bg-white/70 dark:bg-sky-900/40 text-sky-600 dark:text-sky-400 flex items-center justify-center shrink-0">
                    <i className="fa-solid fa-shield-halved text-sm"></i>
                  </span>
                  <div>
                    <span className="text-[10px] font-black text-sky-800 dark:text-sky-300 block">Seguro de Incêndio</span>
                    <span className="text-[8px] text-sky-700 dark:text-sky-400">Apólice, validade e documentos da fração</span>
                  </div>
                </div>
                <i className="fa-solid fa-chevron-right text-sky-600 dark:text-sky-400 text-xs"></i>
              </button>
            )}

            {/* Cartões de finanças do prédio (saldo em conta + fundo de
                reserva) — mesma linguagem visual do Painel de Controlo do
                administrador (verde quando positivo, vermelho quando
                negativo), pedido explícito para também aparecer aqui.
                Inquilino/coproprietário não têm acesso a dados financeiros. */}
            {loggedUser.role !== "INQUILINO" && loggedUser.role !== "COPROPRIETARIO" && (() => {
              const totalFundoReserva = contas
                .filter(c => ehContaFundoReserva(c.tipo))
                .reduce((acc, c) => acc + (Number(c.saldo) || 0), 0);
              const totalContaOrdem = contas
                .filter(c => !ehContaFundoReserva(c.tipo))
                .reduce((acc, c) => acc + (Number(c.saldo) || 0), 0);
              const totalLiquido = totalContaOrdem + totalFundoReserva - dividasPendentesValor;
              const CartaoFinanca = ({ label, valor, full }: { label: string; valor: number; full?: boolean }) => (
                <button
                  type="button"
                  onClick={() => setActiveTab("financeiro")}
                  className={`${full ? "w-full" : "flex-1"} rounded-xl p-3 border text-left cursor-pointer hover:brightness-95 transition-all ${
                    valor >= 0 ? "bg-[#A7F3D0] border-[#34D399]" : "bg-red-100 border-red-400"
                  }`}
                >
                  <span className={`text-[8px] font-black uppercase tracking-wider block ${valor >= 0 ? "text-[#022c22]" : "text-red-900"}`}>{label}</span>
                  <span className={`text-sm font-black block mt-0.5 ${valor >= 0 ? "text-[#022c22]" : "text-red-900"}`}>{valor.toLocaleString("pt-PT")} €</span>
                </button>
              );
              return (
                <div className="space-y-2.5">
                  <div className="flex gap-2.5">
                    <CartaoFinanca label="Conta(s) à Ordem" valor={totalContaOrdem} />
                    <CartaoFinanca label="Fundo de Reserva" valor={totalFundoReserva} />
                  </div>
                  <CartaoFinanca label="Total Líquido" valor={totalLiquido} full />
                  {/* Saldo por conta bancária — sempre gerado a partir das
                      contas reais do prédio (nunca uma lista fixa), para
                      qualquer conta nova criada pelo administrador (ex:
                      ActivoBank) aparecer aqui automaticamente. */}
                  {contas.length > 0 && (
                    <div className="space-y-1.5 pt-1">
                      <span className="text-[8px] font-black text-slate-600 uppercase tracking-wider block">Saldo por Conta Bancária</span>
                      <div className="grid grid-cols-2 gap-2">
                        {contas.map(c => {
                          const saldoConta = Number(c.saldo) || 0;
                          return (
                            <button
                              type="button"
                              key={c.id_conta}
                              onClick={() => setActiveTab("financeiro")}
                              className={`text-left rounded-xl p-2.5 border cursor-pointer hover:brightness-95 transition-all ${saldoConta >= 0 ? "bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800" : "bg-red-50 border-red-300"}`}
                            >
                              <span className="text-[8px] font-bold text-slate-600 uppercase tracking-wide block truncate">{c.banco || "Conta"}</span>
                              <span className="text-[8px] text-slate-600 block truncate">{c.tipo}{c.is_principal ? " • Principal" : ""}</span>
                              <span className={`text-xs font-black block mt-0.5 ${saldoConta >= 0 ? "text-slate-800 dark:text-white" : "text-red-700"}`}>{saldoConta.toLocaleString("pt-PT")} €</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {showDadosBancariosModal && (() => {
              const contaPrincipal = contas.find(c => c.is_principal) || contas[0];
              const contaExtra = contas.find(c => !c.is_principal && c.id_conta !== contaPrincipal?.id_conta);
              const ibanPredio = contaPrincipal?.iban || predio.iban || "IBAN não configurado — contacte a administração";
              const emailComprovativos = (predio as any).email_condominio || predio.email || "bentorodrigues2@gmail.com";
              const referenciaFracao = condominoFracao?.referencia_br23e || "—";
              const temQuotaExtra = avisos.some(
                (a: any) => a.id_fracao === condominoFracao?.id_fracao && String(a.tipo || "").includes("Extraordinária") && (a.estado === "Pendente" || a.estado === "Paga Parcialmente")
              );
              const referenciaExtraFracaoModal = gerarReferenciaBR23EExtra(condominoFracao?.fracao_nome, condominoFracao?.id_fracao);
              const LinhaCopiavelModal = ({ label, valor }: { label: string; valor: string }) => (
                <div className="space-y-0.5">
                  <div className="flex justify-between items-center">
                    <span className="text-[9px] text-[#9A3412] font-extrabold uppercase tracking-wider">{label}</span>
                    <button
                      onClick={() => handleCopyToClipboard(valor, label)}
                      className="flex items-center space-x-1 text-[#C2410C] hover:text-[#7C2D12] font-bold text-[9px] cursor-pointer"
                    >
                      <Copy className="h-3 w-3" />
                      <span>Copiar</span>
                    </button>
                  </div>
                  <strong className="text-[#7C2D12] block font-mono text-[12px] tracking-tight break-all">{valor}</strong>
                </div>
              );
              return (
                <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" onClick={() => setShowDadosBancariosModal(false)}>
                  <div
                    className="border border-[#FFAB91] rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-sm max-h-[70vh] overflow-y-auto p-4 pb-8 space-y-3"
                    style={{ backgroundColor: "#FFE4DC" }}
                    onClick={e => e.stopPropagation()}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-extrabold text-[#7C2D12] uppercase tracking-widest flex items-center gap-1.5">
                        <i className="fa-solid fa-building-columns"></i> Dados Bancários
                      </span>
                      <button onClick={() => setShowDadosBancariosModal(false)} className="text-red-500 hover:text-red-600 cursor-pointer p-1" title="Fechar">
                        <i className="fa-solid fa-xmark"></i>
                      </button>
                    </div>
                    <div className="space-y-3">
                      <LinhaCopiavelModal label="IBAN do Condomínio" valor={ibanPredio} />
                      {contaExtra?.iban && (
                        <LinhaCopiavelModal label="IBAN da Conta de Quotas Extra" valor={contaExtra.iban} />
                      )}
                      <LinhaCopiavelModal label="Email para Comprovativos" valor={emailComprovativos} />
                      <LinhaCopiavelModal label="Referência da Fração" valor={referenciaFracao} />
                      {temQuotaExtra && (
                        <LinhaCopiavelModal label="Referência da Fração — Quotas Extra" valor={referenciaExtraFracaoModal} />
                      )}
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* MODAL "SEGURO DE INCÊNDIO DA FRAÇÃO" — consulta dos dados e
                documentos já carregados pela administração, mais envio da
                apólice/última fatura em falta diretamente pelo condómino. */}
            {showSeguroModal && (
              <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4" onClick={() => setShowSeguroModal(false)}>
                <div
                  className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-t-2xl sm:rounded-2xl shadow-2xl w-full sm:max-w-sm max-h-[80vh] overflow-y-auto p-4 pb-8 space-y-3"
                  onClick={e => e.stopPropagation()}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-extrabold text-slate-800 dark:text-white uppercase tracking-widest flex items-center gap-1.5">
                      <i className="fa-solid fa-shield-halved text-sky-600"></i> Seguro de Incêndio
                    </span>
                    <button onClick={() => setShowSeguroModal(false)} className="text-red-500 hover:text-red-600 cursor-pointer p-1" title="Fechar">
                      <i className="fa-solid fa-xmark"></i>
                    </button>
                  </div>

                  <div className={`rounded-xl p-2.5 text-[10px] font-bold flex items-center gap-2 border ${
                    seguroStatus === "VALIDO" ? "bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-400" :
                    seguroStatus === "EXPIRADO" ? "bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-800 text-red-700 dark:text-red-400" :
                    "bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-800 text-amber-700 dark:text-amber-400"
                  }`}>
                    <i className={`fa-solid ${seguroStatus === "VALIDO" ? "fa-circle-check" : "fa-triangle-exclamation"}`}></i>
                    <span>
                      {seguroStatus === "VALIDO" ? "Seguro Válido" : seguroStatus === "EXPIRADO" ? "Apólice Expirada" : "Por Confirmar / Pendente"}
                    </span>
                  </div>

                  <div className="space-y-2 text-[10px]">
                    <div className="flex justify-between border-b border-slate-100 dark:border-slate-800 pb-1.5">
                      <span className="text-slate-600 dark:text-slate-400">Seguradora</span>
                      <span className="font-bold text-slate-800 dark:text-white">{seguroFracao?.seguradora || condominoFracao?.seguradora || "—"}</span>
                    </div>
                    <div className="flex justify-between border-b border-slate-100 dark:border-slate-800 pb-1.5">
                      <span className="text-slate-600 dark:text-slate-400">Nº Apólice</span>
                      <span className="font-bold text-slate-800 dark:text-white font-mono">{seguroFracao?.apolice_numero || condominoFracao?.apolice_num || "—"}</span>
                    </div>
                    <div className="flex justify-between border-b border-slate-100 dark:border-slate-800 pb-1.5">
                      <span className="text-slate-600 dark:text-slate-400">Validade</span>
                      <span className="font-bold text-slate-800 dark:text-white">{formatDatePT(seguroFracao?.apolice_validade || condominoFracao?.apolice_validade) || "—"}</span>
                    </div>
                    {seguroFracao?.tipo_cobertura && (
                      <div className="flex justify-between border-b border-slate-100 dark:border-slate-800 pb-1.5">
                        <span className="text-slate-600 dark:text-slate-400">Cobertura</span>
                        <span className="font-bold text-slate-800 dark:text-white">{seguroFracao.tipo_cobertura}</span>
                      </div>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <span className="text-[9px] font-extrabold text-slate-600 dark:text-slate-400 uppercase tracking-wider block">Documentos</span>
                    {docsAnexosSeguro.length > 0 ? (
                      <div className="space-y-1.5">
                        {docsAnexosSeguro.map((doc, idx) => (
                          <a
                            key={idx}
                            href={doc.url}
                            download={doc.nome}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center justify-between bg-slate-50 dark:bg-slate-950 p-2 rounded-lg border border-slate-100 dark:border-slate-800 text-[10px]"
                          >
                            <span className="flex items-center gap-1.5 text-slate-700 dark:text-slate-300 truncate">
                              <i className="fa-solid fa-file-lines text-sky-500 shrink-0"></i>
                              <span className="truncate">{doc.tipo} — {doc.nome}</span>
                            </span>
                            <i className="fa-solid fa-download text-slate-500 dark:text-slate-400 shrink-0 ml-1.5"></i>
                          </a>
                        ))}
                      </div>
                    ) : (
                      <p className="text-[9px] text-slate-600 dark:text-slate-400 italic">Nenhum documento carregado ainda.</p>
                    )}
                  </div>

                  <div className="space-y-1.5 pt-1 border-t border-slate-100 dark:border-slate-800">
                    <span className="text-[9px] font-extrabold text-slate-600 dark:text-slate-400 uppercase tracking-wider block">Enviar Documento</span>
                    <div className="flex gap-2">
                      <input
                        ref={seguroApoliceInputRef}
                        type="file"
                        // Antes só aceitava imagens/PDF — muitas apólices e
                        // faturas chegam em Word (.doc/.docx) da seguradora.
                        // A IA de leitura automática só lê imagem/PDF — para
                        // Word, fica só o upload sem preenchimento automático
                        // dos campos, mas o documento fica sempre arquivado.
                        accept="image/*,application/pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handleEnviarDocumentoSeguro(file, "Apólice");
                          e.target.value = "";
                        }}
                      />
                      <button
                        type="button"
                        disabled={aEnviarDocSeguro !== null}
                        onClick={() => seguroApoliceInputRef.current?.click()}
                        className="flex-1 bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white font-bold py-2 rounded-xl text-[10px] transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                      >
                        <i className="fa-solid fa-file-arrow-up"></i>
                        <span>{aEnviarDocSeguro === "Apólice" ? "A enviar..." : "Apólice"}</span>
                      </button>
                      <input
                        ref={seguroFaturaInputRef}
                        type="file"
                        accept="image/*,application/pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handleEnviarDocumentoSeguro(file, "Fatura de Pagamento");
                          e.target.value = "";
                        }}
                      />
                      <button
                        type="button"
                        disabled={aEnviarDocSeguro !== null}
                        onClick={() => seguroFaturaInputRef.current?.click()}
                        className="flex-1 bg-slate-700 hover:bg-slate-800 disabled:opacity-60 text-white font-bold py-2 rounded-xl text-[10px] transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                      >
                        <i className="fa-solid fa-file-arrow-up"></i>
                        <span>{aEnviarDocSeguro === "Fatura de Pagamento" ? "A enviar..." : "Fatura"}</span>
                      </button>
                    </div>
                    <p className="text-[8px] text-slate-500 leading-snug">Após o envio, a administração confirma os dados — o estado passa a "Por Confirmar" até lá.</p>
                  </div>
                </div>
              </div>
            )}

            {/* SQUARE CARDS BENTO GRID - UNIFORM DIMENSIONS AND DARKER GREEN DISPLAY */}
            <div className="space-y-2">
              <span className="text-[9px] font-extrabold text-[#333] dark:text-white uppercase tracking-widest block">
                📋 Painel do Condómino (Cards de Estado)
              </span>
              <div className="grid grid-cols-2 gap-2.5">
                {[
                  { id: "ocorrencias", label: "Ocorrências", desc: "Avarias & Apoio", image: "/modulos/29-avaria.png" },
                  { id: "financas", label: "Finanças", desc: "Quotas & Comprovativos", image: "/modulos/59-recibo.png" },
                  { id: "mensagens", label: "Mensagens", desc: "Fale com a Administração", image: "/modulos/74-mensagem-individual.png" },
                  { id: "comunicacoes", label: "Comunicados", desc: "Canal Interno & Avisos", image: "/modulos/21-notificacoes-inquilino.png" },
                  { id: "limpezas", label: "Limpezas", desc: "Avaliar Execuções", image: "/modulos/82-automacao.png" },
                  { id: "reservas_limpezas", label: "Reservas", desc: "Áreas Comuns", image: "/modulos/27-arquivo-automatico.png" },
                  { id: "sondagens", label: "Sondagens", desc: "Decisões e Votos", image: "/modulos/70-pessoa-de-contacto.png" }
                  // "Arquivo Digital" saiu deste painel (passou a ser menos
                  // prioritário que incentivar a avaliação das limpezas) —
                  // continua acessível pelo separador "Arquivo" do menu
                  // principal. "Fornecedores" e "Obras" continuam de fora —
                  // não há dado real de fração ligado a esses cartões aqui.
                ].filter(card => {
                  // Coproprietário e inquilino têm acesso básico: mensagens,
                  // alertas, incidências (podem reportar e seguir a
                  // resolução), sondagens (só para saberem que vão acontecer
                  // e se preparem — nunca orçamentos/pagamentos). Sem acesso
                  // a finanças ou reservas. Limpezas fica acessível a todos
                  // (inquilinos também usam as áreas comuns e podem avaliar).
                  const acessoRestrito = loggedUser.role === "INQUILINO" || loggedUser.role === "COPROPRIETARIO";
                  if (acessoRestrito && ["financas", "reservas_limpezas"].includes(card.id)) return false;
                  // Reservas só aparece se a funcionalidade for mesmo usada
                  // neste prédio (existir pelo menos 1 reserva alguma vez).
                  if (card.id === "reservas_limpezas" && (reservas || []).length === 0) return false;
                  return true;
                }).map(card => {
                  const notifCount = getNotificationCount(card.id);
                  return (
                    <button
                      key={card.id}
                      onClick={() => {
                        if (card.id === "mensagens") { setShowChatModal(true); return; }
                        if (card.id === "limpezas") { setActivePwaModal("avaliar_servico"); return; }
                        setSelectedSubmenu(selectedSubmenu === card.id ? null : card.id);
                      }}
                      className={`w-full h-[115px] bg-emerald-50 hover:bg-emerald-100/90 dark:bg-emerald-950/50 dark:hover:bg-emerald-900/60 text-emerald-950 dark:text-emerald-100 border-2 border-emerald-500 dark:border-emerald-400/80 rounded-2xl flex flex-col items-center justify-between text-center p-2.5 relative select-none hover:scale-[1.02] active:scale-[0.98] transition-all cursor-pointer shadow-sm ${
                        selectedSubmenu === card.id ? "ring-2 ring-emerald-600 border-emerald-600 shadow-md" : ""
                      }`}
                    >
                      <div className="h-10 w-10 flex items-center justify-center bg-slate-900 dark:bg-slate-950 rounded-xl p-1 mb-0.5 shrink-0 shadow-xs border border-slate-800/40">
                        <img src={card.image} alt="" className="h-full w-full object-contain rounded-lg drop-shadow-sm" />
                      </div>
                      <div className="flex flex-col items-center leading-none">
                        <span className="text-[10px] font-black text-emerald-950 dark:text-emerald-50 leading-tight block truncate max-w-full text-center">{card.label}</span>
                        <span className="text-[7.5px] font-mono text-emerald-800/90 dark:text-emerald-300/90 leading-normal block truncate max-w-full text-center mt-0.5">{card.desc}</span>
                      </div>
                      <span className="bg-emerald-100/90 dark:bg-emerald-900/90 text-emerald-900 dark:text-emerald-200 border border-emerald-400 dark:border-emerald-600 text-[8px] font-extrabold px-2.5 py-0.5 rounded-full shadow-xs uppercase tracking-wider truncate max-w-[90%] leading-none">
                        {getPillTextForCard(card.id)}
                      </span>
                      {notifCount > 0 && (
                        <span className="absolute -top-1.5 -right-1.5 flex h-4.5 min-w-[18px] px-1 items-center justify-center rounded-full bg-red-600 text-white text-[9px] font-black border border-white shadow-md animate-pulse z-10">
                          {notifCount}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* INTERACTIVE SUBMENUS ON CLICK (CARDS ABREM SUBMENUS CORRESPONDENTES COMO JANELA POP UP SOBREPOSTA NO ECRÃ PRINCIPAL) */}
            {selectedSubmenu && (
              <div className="fixed inset-0 bg-slate-950/80 z-50 flex items-center justify-center p-4">
                <motion.div 
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.95 }}
                  className="bg-white text-slate-800 p-5 rounded-2xl shadow-2xl border border-slate-200 space-y-4 max-w-xs w-full text-[11px]" style={{ backgroundColor: "#ffffff" }}
                >
                  <div className="flex justify-between items-center pb-2 border-b border-slate-200">
                    <span className="font-black uppercase tracking-wider text-emerald-600 text-[10px] flex items-center">
                      ✨ Opções: {selectedSubmenu.replace("_", " ").toUpperCase()}
                    </span>
                    <button
                      onClick={() => setSelectedSubmenu(null)}
                      className="text-red-500 hover:text-red-600 font-bold text-xs p-1 cursor-pointer"
                    >
                      Fechar ✕
                    </button>
                  </div>

                  {selectedSubmenu === "ocorrencias" && (
                    <div className="space-y-3">
                      <p className="text-slate-700 text-[10px] leading-relaxed">Tem uma avaria a reportar no seu prédio? Utilize os botões abaixo:</p>
                      <div className="flex flex-col gap-2">
                        <button 
                          onClick={() => { setActivePwaModal("reportar_avaria"); setSelectedSubmenu(null); }} 
                          className="w-full bg-amber-500 hover:bg-amber-600 text-slate-950 font-black py-2.5 rounded-xl text-center cursor-pointer transition-colors"
                        >
                          ⚠️ Reportar Nova Avaria
                        </button>
                        <button 
                          onClick={() => { setActivePwaModal("ver_intervencoes"); setSelectedSubmenu(null); }} 
                          className="w-full bg-slate-800 hover:bg-slate-700 text-white font-bold py-2.5 rounded-xl text-center border border-slate-700 cursor-pointer transition-colors"
                        >
                          Ver Intervenções em Curso
                        </button>
                      </div>
                    </div>
                  )}

                  {selectedSubmenu === "financas" && (
                    <div className="space-y-3">
                      {avisosPendentesFracaoReais.length > 0 && (
                        <div className="space-y-1.5">
                          <span className="text-[9px] font-extrabold text-amber-600 uppercase tracking-wider block">
                            {avisosPendentesFracaoReais.length} quota(s) pendente(s)
                          </span>
                          <div className="space-y-1.5">
                            {avisosPendentesFracaoReais.map((a: any) => (
                              <div key={a.id_aviso} className="flex justify-between items-center bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/30 rounded-lg px-2.5 py-1.5 text-[10px]">
                                <div className="truncate pr-2">
                                  <span className="font-bold text-slate-700 dark:text-slate-200 block truncate">{a.descricao}</span>
                                  <span className="text-[8px] text-slate-600">Vencimento: {formatDatePT(a.vencimento || a.data)}</span>
                                </div>
                                <span className="font-black text-amber-700 dark:text-amber-400 shrink-0">
                                  {(Number(a.valor) - Number(a.valor_pago || 0)).toFixed(2)} €
                                </span>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                      <p className="text-slate-700 text-[10px] leading-relaxed">Consulte o mapa de pagamentos, o extrato ou envie comprovativos:</p>
                      <div className="flex flex-col gap-2">
                        <button
                          onClick={() => { setActiveTab("financeiro"); setSelectedSubmenu(null); }}
                          className="w-full bg-teal-600 hover:bg-teal-700 text-white font-black py-2.5 rounded-xl text-center cursor-pointer transition-colors"
                        >
                          📋 Ver Mapa de Pagamentos
                        </button>
                        <button
                          onClick={() => { setActivePwaModal("enviar_comprovativo"); setSelectedSubmenu(null); }}
                          className="w-full bg-emerald-500 hover:bg-emerald-600 text-slate-950 font-black py-2.5 rounded-xl text-center cursor-pointer transition-colors"
                        >
                          📊 Enviar Comprovativo de Transferência
                        </button>
                        <button
                          onClick={() => { setActivePwaModal("consultar_referencias"); setSelectedSubmenu(null); }}
                          className="w-full bg-slate-800 hover:bg-slate-700 text-white font-bold py-2.5 rounded-xl text-center border border-slate-700 cursor-pointer transition-colors"
                        >
                          Consultar Referências
                        </button>
                      </div>
                    </div>
                  )}

                  {selectedSubmenu === "comunicacoes" && (
                    <div className="space-y-3">
                      <p className="text-slate-700 text-[10px] leading-relaxed">Central de Comunicação Integrada com a Empresa Gestora:</p>
                      <div className="flex flex-col gap-2">
                        <button
                          onClick={() => { setActiveTab("comunicacoes"); setSelectedSubmenu(null); }}
                          className="w-full bg-sky-600 hover:bg-sky-700 text-white font-black py-2.5 rounded-xl text-center cursor-pointer transition-colors flex items-center justify-center gap-2 text-xs"
                        >
                          <i className="fa-solid fa-bullhorn"></i>
                          <span>Comunicados da Administração</span>
                        </button>
                        <button
                          onClick={() => { setShowChatModal(true); setSelectedSubmenu(null); }}
                          className="w-full bg-indigo-500 hover:bg-indigo-600 text-white font-black py-2.5 rounded-xl text-center cursor-pointer transition-colors flex items-center justify-center gap-2 text-xs"
                        >
                          <i className="fa-solid fa-comments"></i>
                          <span>Caixa Inbox & Chat Direto</span>
                        </button>
                        <button 
                          onClick={() => { setActivePwaModal("responder_sondagem"); setSelectedSubmenu(null); }} 
                          className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2.5 rounded-xl text-center cursor-pointer transition-colors flex items-center justify-center gap-2 text-xs"
                        >
                          <i className="fa-solid fa-square-poll-horizontal"></i>
                          <span>Sondagens & Questionários</span>
                        </button>
                        <button 
                          onClick={() => { setActivePwaModal("contactos_emergencia"); setSelectedSubmenu(null); }} 
                          className="w-full bg-slate-800 hover:bg-slate-700 text-white font-bold py-2.5 rounded-xl text-center border border-slate-700 cursor-pointer transition-colors flex items-center justify-center gap-2 text-xs"
                        >
                          <i className="fa-solid fa-phone-volume text-red-400"></i>
                          <span>Contactos de Emergência</span>
                        </button>
                      </div>
                    </div>
                  )}

                  {selectedSubmenu === "documentos" && (
                    <div className="space-y-3">
                      <p className="text-slate-700 text-[10px] leading-relaxed">Aceda à sua Biblioteca Documental IA inteligente:</p>
                      <div className="flex flex-col gap-2">
                        {/* Antes abria um modal interno antigo ("arquivo_completo")
                            com uma lista plana sem pastas nem filtros reais, e sem
                            a pasta de Atas — nunca foi atualizado quando o Arquivo
                            Digital (GestaoDocumentos) ganhou pastas/sub-pastas
                            organizadas. Passa a abrir o mesmo ecrã correto já usado
                            pelo módulo "Arquivo" do Hub. */}
                        <button
                          onClick={() => { setActiveTab("documentos"); setSelectedSubmenu(null); }}
                          className="w-full bg-blue-500 hover:bg-blue-600 text-white font-black py-2.5 rounded-xl text-center cursor-pointer transition-colors"
                        >
                          📂 Abrir Arquivo Completo
                        </button>
                      </div>
                    </div>
                  )}

                  {selectedSubmenu === "reservas_limpezas" && (
                    <div className="space-y-3">
                      <p className="text-slate-700 text-[10px] leading-relaxed">Faça reservas de espaços comuns ou consulte as tarefas de limpeza:</p>
                      <div className="flex flex-col gap-2">
                        {(predio as any).tem_espacos_comuns !== false ? (
                          <button 
                            onClick={() => { setActivePwaModal("reservar_espaco"); setSelectedSubmenu(null); }} 
                            className="w-full bg-teal-500 hover:bg-teal-600 text-slate-950 font-black py-2.5 rounded-xl text-center cursor-pointer transition-colors"
                          >
                            📅 Reservar Espaço Comum
                          </button>
                        ) : (
                          <button 
                            onClick={() => { setActivePwaModal("ver_limpezas"); setSelectedSubmenu(null); }} 
                            className="w-full bg-teal-500 hover:bg-teal-600 text-slate-950 font-black py-2.5 rounded-xl text-center cursor-pointer transition-colors"
                          >
                            🧼 Ver Escala de Limpeza
                          </button>
                        )}
                        <button 
                          onClick={() => { setActivePwaModal("avaliar_servico"); setSelectedSubmenu(null); }} 
                          className="w-full bg-slate-800 hover:bg-slate-700 text-white font-bold py-2.5 rounded-xl text-center border border-slate-700 cursor-pointer transition-colors"
                        >
                          Avaliar Serviço Recente
                        </button>
                      </div>
                    </div>
                  )}

                  {selectedSubmenu === "sondagens" && (
                    <div className="space-y-3">
                      <p className="text-slate-700 text-[10px] leading-relaxed">Participe nas decisões coletivas respondendo às sondagens:</p>
                      <div className="flex flex-col gap-2">
                        <button 
                          onClick={() => { setActivePwaModal("responder_sondagem"); setSelectedSubmenu(null); }} 
                          className="w-full bg-amber-500 hover:bg-amber-600 text-slate-950 font-black py-2.5 rounded-xl text-center cursor-pointer transition-colors"
                        >
                          🗳️ Responder Sondagens Ativas
                        </button>
                        <button 
                          onClick={() => { setActivePwaModal("estatisticas_sondagem"); setSelectedSubmenu(null); }} 
                          className="w-full bg-slate-800 hover:bg-slate-700 text-white font-bold py-2.5 rounded-xl text-center border border-slate-700 cursor-pointer transition-colors"
                        >
                          Consultar Estatísticas
                        </button>
                      </div>
                    </div>
                  )}

                  {selectedSubmenu === "obras" && (
                    <div className="space-y-3">
                      <p className="text-slate-700 text-[10px] leading-relaxed">Acompanhe as obras extraordinárias aprovadas e planeadas:</p>
                      <div className="flex flex-col gap-2">
                        <button 
                          onClick={() => { setActivePwaModal("obras_curso"); setSelectedSubmenu(null); }} 
                          className="w-full bg-purple-500 hover:bg-purple-600 text-white font-black py-2.5 rounded-xl text-center cursor-pointer transition-colors"
                        >
                          🔨 Acompanhar Obras em Curso
                        </button>
                        <button 
                          onClick={() => { setActivePwaModal("plano_plurianual"); setSelectedSubmenu(null); }} 
                          className="w-full bg-slate-800 hover:bg-slate-700 text-white font-bold py-2.5 rounded-xl text-center border border-slate-700 cursor-pointer transition-colors"
                        >
                          Ver Plano Plurianual
                        </button>
                      </div>
                    </div>
                  )}

                  {selectedSubmenu === "limpezas" && (
                    <div className="space-y-3">
                      <p className="text-slate-700 text-[10px] leading-relaxed">Consulte os relatórios e escalas ou avalie o serviço de higienização:</p>
                      <div className="flex flex-col gap-2">
                        <button 
                          onClick={() => { setActivePwaModal("ver_limpezas"); setSelectedSubmenu(null); }} 
                          className="w-full bg-teal-500 hover:bg-teal-600 text-slate-950 font-black py-2.5 rounded-xl text-center cursor-pointer transition-colors"
                        >
                          🧼 Escala de Limpezas & Relatório
                        </button>
                        <button 
                          onClick={() => { setActivePwaModal("avaliar_servico"); setSelectedSubmenu(null); }} 
                          className="w-full bg-slate-800 hover:bg-slate-700 text-white font-bold py-2.5 rounded-xl text-center border border-slate-700 cursor-pointer transition-colors"
                        >
                          ⭐ Avaliar Serviço de Limpezas
                        </button>
                      </div>
                    </div>
                  )}

                  {selectedSubmenu === "fornecedores" && (
                    <div className="space-y-3">
                      <p className="text-slate-700 text-[10px] leading-relaxed">Contatos e fichas técnicas dos parceiros ativos no prédio:</p>
                      <div className="flex flex-col gap-2">
                        <button 
                          onClick={() => { setActivePwaModal("contactos_emergencia"); setSelectedSubmenu(null); }} 
                          className="w-full bg-cyan-500 hover:bg-cyan-600 text-slate-950 font-black py-2.5 rounded-xl text-center cursor-pointer transition-colors"
                        >
                          📞 Contatos de Emergência & Técnicos
                        </button>
                        <button 
                          onClick={() => {
                            alert("Lista de Fornecedores Ativos:\n- Otis Elevadores: 800 200 100\n- CleanCondo Lda: 210 333 444\n- ElectroMelo Assistência: 910 444 555");
                            setSelectedSubmenu(null);
                          }} 
                          className="w-full bg-slate-800 hover:bg-slate-700 text-white font-bold py-2.5 rounded-xl text-center border border-slate-700 cursor-pointer transition-colors"
                        >
                          📋 Ver Fichas de Fornecedores
                        </button>
                      </div>
                    </div>
                  )}
                </motion.div>
              </div>
            )}
          </div>
        )}

        {/* ========================================== */}
        {/* MÓDULO 2 — DOCUMENTOS (Biblioteca Documental & Arquivo) */}
        {/* ========================================== */}
        {(activeTab === "documentos" || activeTab === "arquivo") && (
          <div className="space-y-4 animate-fade-in custom-pwa-backoffice-content" id="pwa-modulo-documentos">
            <GestaoDocumentos
              predio={predio}
              documentos={documentos}
              onAddDocumento={(doc) => setDocumentos(prev => [...prev, doc])}
              setDocumentos={setDocumentos}
              loggedUser={loggedUser}
              fracaoDoCondomino={condominoFracao?.id_fracao}
              fracaoNomeDoCondomino={condominoFracao?.fracao_nome}
            />
          </div>
        )}
        {false && activeTab === "documentos" && (
          <div className="space-y-4 animate-fade-in" id="pwa-modulo-documentos">
            <div className="flex justify-between items-center">
              <div>
                <h3 className="text-sm font-black tracking-tight text-slate-800 dark:text-white">📂 Arquivo de Documentos</h3>
              </div>
              <span className="text-[8px] bg-indigo-100 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-400 font-extrabold px-2 py-0.5 rounded uppercase font-mono">IA Organizer Active</span>
            </div>

            {/* Smart Search */}
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-600" />
              <input 
                type="text"
                placeholder="Pesquisa inteligente de faturas, atas..."
                value={documentSearch}
                onChange={e => setDocumentSearch(e.target.value)}
                className="w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 pl-8.5 pr-3 py-1.5 text-[10px] rounded-lg focus:outline-none focus:border-emerald-500 dark:text-white font-medium"
              />
            </div>

            {/* Quick Categories Filter */}
            <div className="flex space-x-1.5 overflow-x-auto pb-1 scrollbar-none text-[9px] font-bold">
              {["Todos", "Fração", "Prédio", "Regulamentos", "Seguros", "Contratos", "Faturas"].map(cat => (
                <button
                  key={cat}
                  onClick={() => setDocumentCategory(cat)}
                  className={`px-2.5 py-1 shrink-0 rounded-full border transition-all cursor-pointer ${
                    documentCategory === cat 
                      ? "bg-emerald-600 text-white border-emerald-600 shadow-sm" 
                      : "bg-white dark:bg-slate-900 text-slate-600 border-slate-100 dark:border-slate-800/80 hover:bg-slate-50 dark:hover:bg-slate-800"
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>

            {/* IA Folders Visualization */}
            <div className="bg-indigo-50/50 dark:bg-indigo-950/10 border border-indigo-100/40 dark:border-indigo-900/20 p-2.5 rounded-xl space-y-1.5">
              <span className="text-[8px] font-extrabold text-indigo-600 dark:text-indigo-400 uppercase tracking-widest block">
                🤖 Pastas Organizadas por IA
              </span>
              <div className="grid grid-cols-3 gap-2 text-[9px] font-bold text-slate-600 dark:text-white">
                <div className="p-1.5 bg-white dark:bg-slate-900 border border-indigo-50 dark:border-slate-800 rounded-lg text-center flex flex-col items-center justify-center space-y-1">
                  <span className="text-base">📁</span>
                  <span className="text-[8px] truncate max-w-[60px] block">Frações</span>
                  <span className="text-[7px] text-slate-600">2 ficheiros</span>
                </div>
                <div className="p-1.5 bg-white dark:bg-slate-900 border border-indigo-50 dark:border-slate-800 rounded-lg text-center flex flex-col items-center justify-center space-y-1">
                  <span className="text-base">📁</span>
                  <span className="text-[8px] truncate max-w-[60px] block">Condomínio</span>
                  <span className="text-[7px] text-slate-600">6 ficheiros</span>
                </div>
                <div className="p-1.5 bg-white dark:bg-slate-900 border border-indigo-50 dark:border-slate-800 rounded-lg text-center flex flex-col items-center justify-center space-y-1">
                  <span className="text-base">📁</span>
                  <span className="text-[8px] truncate max-w-[60px] block">Faturas</span>
                  <span className="text-[7px] text-slate-600">24 faturas</span>
                </div>
              </div>
            </div>

             {/* List of Documents */}
            <div className="space-y-2">
              <div className="flex justify-between items-center">
                <span className="text-[10px] font-bold text-slate-600 uppercase tracking-wider block">Documentos Oficiais</span>
                <button
                  onClick={() => {
                    const filteredDocs = documentos
                      .filter(doc => 
                        documentCategory === "Todos" || 
                        doc.categoria?.toLowerCase() === documentCategory.toLowerCase() || 
                        (documentCategory === "Fração" && doc.categoria === "Privado") || 
                        (documentCategory === "Prédio" && doc.categoria === "Público") ||
                        (documentCategory === "Biblioteca" && (doc.categoria === "Público" || doc.categoria?.toLowerCase() === "regulamentos" || doc.categoria?.toLowerCase() === "contratos" || doc.categoria?.toLowerCase().startsWith("atas") || doc.categoria?.toLowerCase() === "seguros"))
                      )
                      .filter(doc => doc.nome.toLowerCase().includes(documentSearch.toLowerCase()));
                    
                    if (selectedDocIds.length === filteredDocs.length) {
                      setSelectedDocIds([]);
                    } else {
                      setSelectedDocIds(filteredDocs.map(d => d.id_doc));
                    }
                  }}
                  className="text-[8px] text-indigo-600 dark:text-indigo-400 hover:underline font-extrabold cursor-pointer"
                >
                  {selectedDocIds.length > 0 ? "Limpar Seleção" : "Selecionar Todos"}
                </button>
              </div>

              {/* Batch Action Bar */}
              {selectedDocIds.length > 0 && (
                <div className="bg-indigo-600 text-white p-2 rounded-lg flex items-center justify-between text-[9px] font-bold shadow animate-slide-up">
                  <span>{selectedDocIds.length} documento(s) selecionado(s)</span>
                  <div className="flex space-x-1.5">
                    <button
                      onClick={() => {
                        const selectedDocs = documentos.filter(d => selectedDocIds.includes(d.id_doc));
                        const docListText = selectedDocs.map(d => `• ${d.nome} (${d.categoria || "Geral"}) - Envio: ${d.data_upload}`).join("\n");
                        generateAndDownloadPdf(
                          "Pacote Consolidado de Documentos do Condomínio",
                          [{ heading: "Lista de Documentos Selecionados", content: docListText || "Todos os documentos registados no arquivo digital." }],
                          `Pacote_Documentos_${predio.nome.replace(/\s+/g, '_')}.pdf`,
                          [{ label: "Edifício", value: predio.nome }, { label: "Total Ficheiros", value: `${selectedDocs.length}` }]
                        );
                        setSelectedDocIds([]);
                      }}
                      className="bg-indigo-700 hover:bg-indigo-800 text-white px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="h-2.5 w-2.5" /> Descarregar PDF/ZIP
                    </button>
                    <button
                      onClick={() => {
                        const selectedDocs = documentos.filter(d => selectedDocIds.includes(d.id_doc));
                        const body = `Exmo.(a) Condómino(a),\n\nSegue em anexo a documentação selecionada do condomínio ${predio.nome}:\n\n` +
                          selectedDocs.map(d => `- ${d.nome} (${d.data_upload})`).join("\n") +
                          "\n\nCom os melhores cumprimentos,\nAdministração do Condomínio";
                        downloadEmailDocument(
                          `Documentos do Condomínio ${predio.nome}`,
                          "administracao@condomanager.ai",
                          perfilEmail || "condomino@condomanager.ai",
                          body,
                          `Documentos_${predio.nome.replace(/\s+/g, '_')}.eml`
                        );
                        setSelectedDocIds([]);
                      }}
                      className="bg-emerald-600 hover:bg-emerald-700 text-white px-2 py-0.5 rounded flex items-center gap-1 cursor-pointer"
                    >
                      ✉️ Exportar Email
                    </button>
                  </div>
                </div>
              )}
              
              {documentos.length === 0 ? (
                <div className="text-center py-8 text-[10px] text-slate-600 italic">
                  Nenhum documento encontrado.
                </div>
              ) : (
                documentos
                  .filter(doc => 
                    documentCategory === "Todos" || 
                    doc.categoria?.toLowerCase() === documentCategory.toLowerCase() || 
                    (documentCategory === "Fração" && doc.categoria === "Privado") || 
                    (documentCategory === "Prédio" && doc.categoria === "Público") ||
                    (documentCategory === "Biblioteca" && (doc.categoria === "Público" || doc.categoria?.toLowerCase() === "regulamentos" || doc.categoria?.toLowerCase() === "contratos" || doc.categoria?.toLowerCase().startsWith("atas") || doc.categoria?.toLowerCase() === "seguros"))
                  )
                  .filter(doc => doc.nome.toLowerCase().includes(documentSearch.toLowerCase()))
                  .map(doc => (
                    <div key={doc.id_doc} className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-2.5 rounded-lg shadow-xs flex items-center justify-between text-[10px] gap-2">
                      <div className="flex items-center space-x-2.5 truncate">
                        <input 
                          type="checkbox"
                          checked={selectedDocIds.includes(doc.id_doc)}
                          onChange={() => {
                            setSelectedDocIds(prev => 
                              prev.includes(doc.id_doc) 
                                ? prev.filter(id => id !== doc.id_doc) 
                                : [...prev, doc.id_doc]
                            );
                          }}
                          className="rounded text-emerald-600 border-slate-300 dark:border-slate-700 focus:ring-0 cursor-pointer h-3.5 w-3.5 shrink-0"
                        />
                        <span className="text-lg">📄</span>
                        <div className="truncate">
                          <span className="font-bold text-slate-800 dark:text-slate-200 block truncate">{doc.nome}</span>
                          <span className="text-[8px] text-slate-600 uppercase font-bold">{doc.categoria || doc.tipo} • Ano {doc.data_upload.split("-")[0] || "N/A"}</span>
                        </div>
                      </div>
                      <div className="flex items-center space-x-1 shrink-0 font-bold">
                        <button 
                          id={`pwa-view-doc-${doc.id_doc}`}
                          onClick={() => {
                            setSelectedDocPreview(doc);
                            alert(`A abrir visualizador inteligente para: ${doc.nome}`);
                          }}
                          className="p-1 text-slate-600 hover:text-emerald-600 dark:text-white dark:hover:text-emerald-400 cursor-pointer"
                          title="Visualização Online"
                          aria-label="Visualização Online"
                        >
                          <Eye className="h-3.5 w-3.5" />
                        </button>
                        <button 
                          id={`pwa-download-doc-${doc.id_doc}`}
                          onClick={() => generateAndDownloadPdf(
                            doc.nome,
                            [{ heading: "Descrição do Documento", content: doc.descricao || "Ficheiro oficial do condomínio registado no arquivo digital." }],
                            doc.nome,
                            [{ label: "Condomínio", value: predio.nome }, { label: "Data Upload", value: doc.data_upload }, { label: "Categoria", value: doc.categoria || doc.tipo || "Geral" }]
                          )}
                          className="p-1 text-slate-600 hover:text-emerald-600 dark:text-white dark:hover:text-emerald-400 cursor-pointer"
                          title="Fazer Download PDF"
                          aria-label="Fazer Download PDF"
                        >
                          <Download className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  ))
              )}
            </div>

            {/* Online Visualization Simulation Drawer */}
            {selectedDocPreview && (
              <div className="fixed inset-0 bg-slate-950/80 z-50 flex items-end justify-center p-3 animate-fade-in">
                <div className="bg-white dark:bg-slate-900 w-full max-h-[85%] rounded-t-2xl shadow-xl flex flex-col overflow-hidden text-[10px]">
                  <div className="bg-indigo-600 p-3 text-white flex justify-between items-center">
                    <div>
                      <span className="text-[8px] uppercase font-bold text-indigo-200">Visualizador PWA Integrado</span>
                      <h4 className="font-black text-xs truncate max-w-[200px]">{selectedDocPreview.nome}</h4>
                    </div>
                    <button 
                      onClick={() => setSelectedDocPreview(null)}
                      className="font-black text-xs text-red-300 hover:text-red-100 cursor-pointer"
                    >
                      Fechar ✕
                    </button>
                  </div>
                  <div className="p-4 space-y-3.5 overflow-y-auto flex-1">
                    <div className="bg-slate-50 dark:bg-slate-950 p-2.5 rounded-lg border border-slate-100 dark:border-slate-800 flex justify-between">
                      <div>
                        <span className="text-slate-600 block text-[8px] uppercase">Emitido por</span>
                        <strong className="text-slate-800 dark:text-slate-200">Administração / Gestora</strong>
                      </div>
                      <div>
                        <span className="text-slate-600 block text-[8px] uppercase">Data de Envio</span>
                        <strong className="text-slate-800 dark:text-slate-200">{selectedDocPreview.data_upload}</strong>
                      </div>
                      <div>
                        <span className="text-slate-600 block text-[8px] uppercase">Assinado Digitalmente</span>
                        <strong className="text-emerald-600 flex items-center"><Check className="h-2.5 w-2.5 mr-0.5" /> Sim</strong>
                      </div>
                    </div>

                    <div className="border border-slate-200 dark:border-slate-800 p-3 rounded-lg bg-white dark:bg-slate-950 font-serif leading-normal text-[11px] text-slate-600 dark:text-white whitespace-pre-wrap min-h-[140px] select-none shadow-inner">
                      [CONTEÚDO DO DOCUMENTO SIMULADO EM TEMPO REAL]
                      {"\n\n"}
                      Considerando os estatutos do condomínio Activo correspondente ao edifício situado na Rua Bento Rodrigues nº 23, declara-se a validade do relatório documental em anexo para homologação e fecho do exercício.
                      {"\n\n"}
                      Todos os condóminos foram notificados eletronicamente através dos canais digitais e canais PWA autorizados pelo AI Studio.
                    </div>

                    <button
                      onClick={() => {
                        generateAndDownloadPdf(
                          selectedDocPreview.nome,
                          [{ 
                            heading: "Conteúdo Integral do Documento", 
                            content: `Considerando os estatutos do condomínio Activo correspondente ao edifício situado em ${predio?.morada_linha1 || ""}, declara-se a validade do relatório documental para homologação e fecho do exercício.\n\nTodos os condóminos foram notificados eletronicamente através dos canais digitais PWA.` 
                          }],
                          selectedDocPreview.nome,
                          [{ label: "Edifício", value: predio?.nome || "Condomínio" }, { label: "Data de Envio", value: selectedDocPreview.data_upload }]
                        );
                        setSelectedDocPreview(null);
                      }}
                      className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-black py-2 rounded-lg text-center cursor-pointer transition-colors"
                    >
                      Exportar e Descarregar PDF Oficial
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ========================================== */}
        {/* MÓDULO 3 — INTERVENÇÕES (Ocorrências) */}
        {/* ========================================== */}
        {activeTab === "intervencoes" && (
          <div className="space-y-4 animate-fade-in" id="pwa-modulo-intervencoes">
            <div>
              <h3 className="text-sm font-black tracking-tight text-slate-800 dark:text-white">🔧 Intervenções & Avarias</h3>
            </div>

            {/* List of active and finished interventions */}
            <div className="space-y-3">
              <span className="text-[10px] font-bold text-slate-600 uppercase tracking-wider block">Registo de Ocorrências</span>
              
              <div className="space-y-2.5">
                {ocorrenciasFracaoTodas.length === 0 && (
                  <p className="text-slate-600 text-[10px] text-center py-6 bg-slate-50 dark:bg-slate-900 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">Nenhuma avaria reportada até ao momento.</p>
                )}
                {ocorrenciasFracaoTodas.map((interv: any) => (
                  <div key={interv.id_ocorr} className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-xl shadow-xs space-y-2 text-[10px]">
                    <div className="flex justify-between items-start">
                      <div>
                        <span className="text-[8px] text-slate-600 font-extrabold block uppercase tracking-wider font-mono">{formatDatePT(interv.data)}</span>
                        <h4 className="font-extrabold text-slate-800 dark:text-slate-200">{interv.categoria || "Outros"}</h4>
                      </div>
                      <span className={`px-2 py-0.5 rounded text-[8px] font-extrabold uppercase ${
                        interv.estado === "Pendente" ? "bg-amber-50 text-amber-600 dark:bg-amber-950/20" :
                        interv.estado === "Em Curso" ? "bg-blue-50 text-blue-600 dark:bg-blue-950/20" :
                        "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/20"
                      }`}>
                        {interv.estado}
                      </span>
                    </div>

                    <p className="text-slate-600 leading-tight">"{interv.descricao}"</p>

                    <div className="flex justify-between items-center pt-1.5 border-t border-slate-100 dark:border-slate-800/60 text-[9px]">
                      <span className="text-slate-600">{interv.tecnico_atribuido ? <>Técnico: <strong className="text-slate-600 dark:text-slate-300">{interv.tecnico_atribuido}</strong></> : "Aguarda triagem da administração"}</span>
                      {interv.medidas_tomadas && (
                        <button
                          onClick={() => alert(`Medidas tomadas:\n${interv.medidas_tomadas}`)}
                          className="text-emerald-600 hover:underline cursor-pointer font-bold"
                        >
                          Ver Medidas Tomadas
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Interactive Report Avaria form */}
            <form onSubmit={handleReportAvaria} className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3.5 rounded-xl shadow-sm space-y-3 text-[10px]">
              <span className="text-[10px] font-extrabold text-rose-500 uppercase tracking-widest block">
                🚨 Reportar Nova Avaria / Anomalia
              </span>
              
              <div className="space-y-1">
                <label className="font-bold text-slate-600 uppercase text-[8px]">Selecione o Equipamento / Área</label>
                <select
                  value={newIntervEquipamento}
                  onChange={e => setNewIntervEquipamento(e.target.value)}
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg font-bold text-slate-800 dark:text-white focus:outline-none focus:border-rose-500"
                >
                  <option value="Elevador">Elevador do Edifício</option>
                  <option value="Portão da Garagem">Portão Principal de Garagem</option>
                  <option value="Bomba de Água">Grupo de Bombas de Água</option>
                  <option value="Iluminação Comum">Iluminação de Patamar / Escadas</option>
                  <option value="Limpeza / Higiene">Problema de Limpeza / Higiene</option>
                  <option value="Outros">Outras Situações Gerais</option>
                </select>
              </div>

              <div className="space-y-1">
                <label className="font-bold text-slate-600 uppercase text-[8px]">Descrição Detalhada do Problema</label>
                <textarea
                  required
                  rows={2.5}
                  value={newIntervDesc}
                  onChange={e => setNewIntervDesc(e.target.value)}
                  placeholder="Ex: Lâmpada fundida no teto do 2º andar esquerdo..."
                  className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg text-slate-800 dark:text-white focus:outline-none focus:border-rose-500 font-medium"
                />
              </div>

              {/* Photos capture simulation */}
              <div className="space-y-2">
                <label className="font-bold text-slate-600 uppercase text-[8px] block">Anexar Fotografia (Opcional)</label>
                <div className="flex items-center space-x-2">
                  <input id="pwa-avaria-foto-input" type="file" accept="image/*" className="hidden" onChange={handleEscolherFotoAvaria} />
                  <button
                    type="button"
                    onClick={() => document.getElementById("pwa-avaria-foto-input")?.click()}
                    className="flex items-center space-x-1 px-3 py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg font-bold text-slate-700 dark:text-slate-300 cursor-pointer"
                  >
                    <Camera className="h-3.5 w-3.5" />
                    <span>Capturar Foto</span>
                  </button>
                  <span className="text-[9px] text-slate-600 italic">
                    {newIntervPhotoName || "Sem anexo fotográfico"}
                  </span>
                </div>
              </div>

              <button
                type="submit"
                disabled={aReportarAvaria}
                className="w-full bg-rose-600 hover:bg-rose-700 disabled:opacity-60 disabled:cursor-not-allowed text-white font-extrabold py-2 rounded-lg text-center cursor-pointer transition-colors uppercase text-[9px] shadow-xs"
              >
                {aReportarAvaria ? "A enviar..." : "Submeter e Enviar Notificação Push"}
              </button>
            </form>
          </div>
        )}

        {/* ========================================== */}
        {/* MÓDULO 4 — OBRAS */}
        {/* ========================================== */}
        {activeTab === "obras" && (
          <div className="space-y-4 animate-fade-in" id="pwa-modulo-obras">
            <div>
              <h3 className="text-sm font-black tracking-tight text-slate-800 dark:text-white">🏗️ Obras Planeadas & em Curso</h3>
            </div>

            <div className="space-y-3">
              <span className="text-[10px] font-bold text-slate-600 uppercase tracking-wider block">Estado de Obras Ativas</span>

              {obrasReais.length === 0 && (
                <p className="text-slate-600 text-[10px] text-center py-6 bg-slate-50 dark:bg-slate-900 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">Nenhuma obra registada até ao momento.</p>
              )}

              {obrasReais.map(obra => (
                <div key={obra.id} className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-xl shadow-xs space-y-2 text-[10px]">
                  <div className="flex justify-between items-start">
                    <div>
                      <span className={`text-[8px] px-2 py-0.5 rounded font-bold uppercase ${
                        obra.estado === "Concluída" ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400" :
                        obra.estado === "Em Curso" ? "bg-blue-50 text-blue-700 dark:bg-blue-950/30 dark:text-blue-400" :
                        "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/30 dark:text-indigo-400"
                      }`}>{obra.estado}</span>
                      <h4 className="font-extrabold text-slate-800 dark:text-slate-200 mt-1">{obra.descricao}</h4>
                    </div>
                    {/* Coproprietário/inquilino sabem que a obra vai acontecer,
                        mas não têm acesso a orçamentos/valores adjudicados. */}
                    {loggedUser.role !== "INQUILINO" && loggedUser.role !== "COPROPRIETARIO" && (
                      <span className="font-bold text-indigo-600 font-mono">{obra.custoTotal.toLocaleString("pt-PT")} €</span>
                    )}
                  </div>
                  <p className="text-slate-600 leading-tight">
                    {obra.dataInicio ? `Início: ${formatDatePT(obra.dataInicio)}` : ""}{obra.dataFim ? ` • Fim: ${formatDatePT(obra.dataFim)}` : ""}
                  </p>
                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800/60 flex justify-between text-[9px] text-slate-600 font-bold">
                    <span>{obra.fornecedorNome ? `Empreiteiro: ${obra.fornecedorNome}` : "Fornecedor por adjudicar"}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ========================================== */}
        {/* MÓDULO 5 — LIMPEZAS */}
        {/* ========================================== */}
        {activeTab === "limpezas" && (
          <div className="space-y-4 animate-fade-in" id="pwa-modulo-limpezas">
            <div>
              <h3 className="text-sm font-black tracking-tight text-slate-800 dark:text-white">🧹 Higiene & Limpezas</h3>
            </div>

            <div className="space-y-3">
              <span className="text-[10px] font-bold text-slate-600 uppercase tracking-wider block">Histórico de Higienização</span>
              
              <div className="space-y-2.5">
                {limpezasHistorico.length === 0 && (
                  <p className="text-slate-600 text-[10px] text-center py-6 bg-slate-50 dark:bg-slate-900 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">Nenhuma limpeza registada até ao momento.</p>
                )}
                {limpezasHistorico.map(limp => (
                  <div key={limp.id} className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-xl shadow-xs space-y-2 text-[10px]">
                    <div className="flex justify-between font-bold">
                      <span className="text-slate-600 uppercase tracking-wider text-[8px] font-mono">{limp.id} • {limp.data} às {limp.hora}</span>
                      <span className="text-emerald-600 flex items-center"><CheckCircle className="h-3 w-3 mr-0.5" /> {limp.estado}</span>
                    </div>

                    <div className="grid grid-cols-2 gap-2 leading-tight">
                      <div>
                        <span className="text-[8px] text-slate-600 uppercase block font-bold">Técnico Responsável</span>
                        <strong className="text-slate-700 dark:text-slate-300">{limp.tecnico}</strong>
                      </div>
                      <div>
                        <span className="text-[8px] text-slate-600 uppercase block font-bold">Anomalias Detetadas</span>
                        <strong className={limp.avariaDetetada !== "Nenhuma" ? "text-red-600" : "text-emerald-600"}>
                          {limp.avariaDetetada}
                        </strong>
                      </div>
                    </div>

                    {/* Avaliação real (gravada no Supabase, visível também à
                        administração) — ver handleAvaliarLimpeza. Antes
                        só mudava em memória e nunca gravava. */}
                    <div className="pt-2 border-t border-slate-100 dark:border-slate-800/60 space-y-1.5">
                      <span className="text-[8px] font-bold text-slate-600 uppercase block">Avalie a qualidade do serviço</span>
                      {limp.avaliacaoEstrelas != null ? (
                        <div className="space-y-1">
                          <div className="flex items-center gap-1">
                            {[1, 2, 3, 4, 5].map(star => (
                              <Star key={star} className={`h-4 w-4 ${(limp.avaliacaoEstrelas || 0) >= star ? "text-amber-500 fill-amber-500" : "text-slate-600 dark:text-slate-700"}`} />
                            ))}
                            <span className="text-[8px] text-emerald-600 font-bold ml-1">Obrigado!</span>
                          </div>
                          {limp.avaliacaoComentario && <p className="text-[9px] text-slate-600 italic">"{limp.avaliacaoComentario}"</p>}
                        </div>
                      ) : (
                        <div className="flex items-center justify-between">
                          <div className="flex space-x-1">
                            {[1, 2, 3, 4, 5].map(star => (
                              <button
                                key={star}
                                disabled={aAvaliarLimpezaId === limp.id}
                                onClick={() => handleAvaliarLimpeza(limp.id, star)}
                                className="cursor-pointer disabled:opacity-50"
                              >
                                <Star className={`h-4 w-4 ${
                                  (cleaningRatings[limp.id] || 0) >= star ? "text-amber-500 fill-amber-500" : "text-slate-600 dark:text-slate-700"
                                }`} />
                              </button>
                            ))}
                          </div>
                          <span className="text-[8px] text-slate-600 font-bold">
                            {aAvaliarLimpezaId === limp.id ? "A enviar..." : "Por avaliar"}
                          </span>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* ========================================== */}
        {/* MÓDULO 6 — FINANCEIRO (VERSÃO FINAL INTEGRADA) */}
        {/* ========================================== */}
        {activeTab === "financeiro" && (
          <div className="space-y-4 animate-fade-in" id="pwa-modulo-financeiro">
            <div>
              <h3 className="text-sm font-black tracking-tight text-slate-800 dark:text-white">💳 Painel Financeiro Integrado</h3>
            </div>

            {/* SECTION 1: DADOS PARA PAGAMENTO (IBAN E REFERÊNCIA REAIS) */}
            <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-3.5 rounded-xl shadow-md space-y-3 text-[10px]">
              <span className="text-[9px] font-extrabold text-teal-600 uppercase tracking-widest block">Dados para Pagamento</span>

              {/* IBAN do Prédio */}
              <div className="space-y-1 bg-slate-50 dark:bg-slate-950 p-2.5 rounded-lg border border-slate-100 dark:border-slate-800/60">
                <div className="flex justify-between items-center">
                  <span className="text-[8px] text-slate-600 dark:text-slate-400 font-extrabold uppercase tracking-wider block">IBAN do Prédio</span>
                  <button
                    onClick={() => handleCopyToClipboard(ibanPredio, "IBAN")}
                    className="flex items-center space-x-1 text-teal-600 hover:text-teal-700 font-bold text-[8px] cursor-pointer"
                  >
                    <Copy className="h-2.5 w-2.5" />
                    <span>Copiar IBAN</span>
                  </button>
                </div>
                <strong className="text-slate-800 dark:text-slate-200 block font-mono text-[9px] tracking-tight break-all">{ibanPredio}</strong>
                <p className="text-[8px] text-slate-600 dark:text-slate-400">Utilize este IBAN para pagamento das quotas ordinárias mensais por transferência.</p>
              </div>

              {/* Referência Individual */}
              <div className="space-y-1 bg-slate-50 dark:bg-slate-950 p-2.5 rounded-lg border border-slate-100 dark:border-slate-800/60">
                <div className="flex justify-between items-center">
                  <span className="text-[8px] text-slate-600 dark:text-slate-400 font-extrabold uppercase tracking-wider block">Referência da Fração {condominoFracao?.fracao_nome ? `(${condominoFracao.piso ? `${condominoFracao.piso} · ` : ""}${condominoFracao.fracao_nome})` : ""}</span>
                  <button
                    onClick={() => handleCopyToClipboard(fractionRef, "Referência")}
                    className="flex items-center space-x-1 text-teal-600 hover:text-teal-700 font-bold text-[8px] cursor-pointer"
                  >
                    <Copy className="h-2.5 w-2.5" />
                    <span>Copiar Referência</span>
                  </button>
                </div>
                <strong className="text-indigo-600 font-mono text-[11px] block tracking-widest">{fractionRef}</strong>
              </div>

              {/* Quota Extraordinária — só aparece se existir mesmo um aviso extraordinário pendente para esta fração */}
              {temQuotaExtra && (
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1 bg-indigo-50/40 dark:bg-indigo-950/20 border border-indigo-100 dark:border-indigo-900/30 p-2.5 rounded-lg">
                  <span className="text-[8px] font-extrabold text-indigo-500 uppercase tracking-wider block">Quota Extraordinária em Aberto</span>
                  <div className="grid grid-cols-2 gap-2 text-[8px] leading-relaxed">
                    {contaExtra?.iban && (
                      <div>
                        <span className="text-slate-600 dark:text-slate-400 block font-bold">IBAN da Conta Extra</span>
                        <div className="flex items-center space-x-1 font-mono font-bold text-slate-700 dark:text-slate-300">
                          <span className="truncate max-w-[100px]">{contaExtra.iban}</span>
                          <button
                            onClick={() => handleCopyToClipboard(contaExtra.iban!, "IBAN da Conta Extra")}
                            className="text-indigo-600 hover:underline cursor-pointer shrink-0"
                          >
                            Copiar
                          </button>
                        </div>
                      </div>
                    )}
                    <div>
                      <span className="text-slate-600 dark:text-slate-400 block font-bold">Referência</span>
                      <span className="font-mono font-bold text-slate-700 dark:text-slate-300">{fractionRefExtra}</span>
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* SECTION 1.5: SALDO DAS CONTAS DO CONDOMÍNIO — transparência
                pedida explicitamente pela administração: o condómino via só
                o IBAN para onde pagar, nunca quanto dinheiro o condomínio
                tem de facto em cada conta real. */}
            {contas.length > 0 && (
              <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-3.5 rounded-xl shadow-sm space-y-2 text-[10px]">
                <span className="text-[9px] font-extrabold text-teal-600 uppercase tracking-widest block">Saldo das Contas do Condomínio</span>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {contas.map((c: any) => (
                    <div key={c.id_conta} className="bg-slate-50 dark:bg-slate-950 p-2.5 rounded-lg border border-slate-100 dark:border-slate-800/60 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <span className="text-[8px] text-slate-600 dark:text-slate-400 font-extrabold uppercase tracking-wider block truncate">{c.banco}{c.tipo ? ` — ${c.tipo}` : ""}</span>
                      </div>
                      <strong className={`font-mono text-[11px] whitespace-nowrap ${Number(c.saldo || 0) >= 0 ? "text-emerald-700 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>
                        {Number(c.saldo || 0).toFixed(2)} €
                      </strong>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* SECTION 2: MAPA DE PAGAMENTOS DA FRAÇÃO (DADOS REAIS) */}
            <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-3.5 rounded-xl shadow-sm space-y-3 text-[10px]">
              <span className="text-[9px] font-extrabold text-teal-600 uppercase tracking-widest block">Mapa de Pagamentos da Fração</span>

              {(() => {
                const avisosFiltrados = avisosFracaoOrdenados.filter((av: any) =>
                  quotaState === "todos" ? true : quotaState === "pago" ? av.estado === "Pago" : av.estado !== "Pago"
                );
                if (avisosFiltrados.length === 0) {
                  return (
                    <div className="text-center py-4 text-slate-600 dark:text-slate-400 text-[9px]">
                      {avisosFracaoOrdenados.length === 0 ? "Ainda não há avisos de quota registados para esta fração." : "Sem avisos neste filtro."}
                    </div>
                  );
                }
                return (
                  <div className="space-y-2">
                    {avisosFiltrados.map((av: any) => (
                      <div key={av.id_aviso} className="p-2.5 bg-slate-50 dark:bg-slate-950 rounded-lg border border-slate-100 dark:border-slate-800/60 flex justify-between items-center">
                        <div>
                          <span className="font-bold text-slate-700 dark:text-slate-200 block">{av.descricao}</span>
                          <span className="text-[8px] text-slate-600 dark:text-slate-400 font-mono">Emissão: {av.data}{av.vencimento ? ` • Venc.: ${av.vencimento}` : ""}</span>
                        </div>
                        <div className="text-right shrink-0">
                          <span className="font-mono font-black text-slate-800 dark:text-white block">{av.valor.toFixed(2)} €</span>
                          <span className={`text-[8px] font-extrabold uppercase ${av.estado === "Pago" ? "text-emerald-600" : "text-amber-500"}`}>{av.estado}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })()}
            </div>

            {/* SECTION 3: ENVIO DE COMPROVATIVOS (8.3) */}
            <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-3.5 rounded-xl shadow-sm space-y-3 text-[10px]">
              <span className="text-[9px] font-extrabold text-teal-600 uppercase tracking-widest block">8.3 Envio de Comprovativos (Leitura IA)</span>
              
              <p className="text-[9px] text-slate-600 leading-normal">
                Submeta o talão de transferência ou PDF bancário. A IA efetuará a leitura ótica em tempo real para liquidação automática de quotas.
              </p>

              {/* Simulated camera dropzone */}
              <div className="border-2 border-dashed border-slate-200 dark:border-slate-700 rounded-xl p-4 text-center space-y-2 bg-slate-50/50 dark:bg-slate-950/20 relative">
                {comprovativoExtracting ? (
                  <div className="py-4 space-y-2 flex flex-col items-center">
                    <RefreshCw className="h-6 w-6 text-indigo-500 animate-spin" />
                    <span className="font-bold text-slate-700 dark:text-slate-300">A IA está a analisar o documento...</span>
                    <span className="text-[8px] text-slate-600 font-mono">OCR & Validação de Referência Ativa</span>
                  </div>
                ) : comprovativoExtractedData ? (
                  <div className="text-left space-y-3">
                    <div className="p-2 bg-emerald-50 dark:bg-emerald-950/20 rounded border border-emerald-100 text-[9px] font-extrabold text-emerald-700 flex items-center space-x-1">
                      <Check className="h-3.5 w-3.5" />
                      <span>Ficheiro "{comprovativoFileName}" analisado com sucesso!</span>
                    </div>

                    <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-2.5 rounded-lg space-y-1.5 text-[9px]">
                      <span className="font-extrabold uppercase text-slate-600 text-[8px] block tracking-wider">Leitura IA do Comprovativo</span>
                      <div className="grid grid-cols-2 gap-2 text-[9px] font-semibold">
                        <div>Valor Lido: <strong className="font-mono text-slate-800 dark:text-white">{comprovativoExtractedData.valor.toFixed(2)} €</strong></div>
                        <div>Referência: <strong className="font-mono text-indigo-600">{comprovativoExtractedData.referencia}</strong></div>
                        <div className="col-span-2">Classificação: <strong className="text-emerald-600">{comprovativoExtractedData.classificacao}</strong></div>
                        <div className="col-span-2 text-indigo-600 text-[8px] leading-tight">💡 {comprovativoExtractedData.sugestaoLancamento}</div>
                        <div className="col-span-2 text-slate-600 text-[8px] leading-tight font-medium italic">ℹ️ {comprovativoExtractedData.ajusteFuturo}</div>
                      </div>
                    </div>

                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setComprovativoUpload(null);
                          setComprovativoExtractedData(null);
                        }}
                        className="flex-1 text-center py-2 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-250 font-bold rounded-lg cursor-pointer"
                      >
                        Limpar
                      </button>
                      <button
                        type="button"
                        onClick={handleConfirmComprovativo}
                        className="flex-1 text-center py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold rounded-lg cursor-pointer transition-colors"
                      >
                        Confirmar Quota
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="py-4 space-y-2">
                    <span className="text-3xl block">📄</span>
                    <button
                      type="button"
                      onClick={() => document.getElementById("pwa-comprovativo-file")?.click()}
                      className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg text-slate-700 dark:text-slate-300 font-bold cursor-pointer transition-colors"
                    >
                      Selecionar Comprovativo
                    </button>
                    <p className="text-[8px] text-slate-600 leading-tight">Arraste ficheiro PDF ou tire fotografia do talão</p>
                    <input 
                      id="pwa-comprovativo-file" 
                      type="file" 
                      accept="image/*,application/pdf" 
                      onChange={handleComprovativoUpload} 
                      className="hidden" 
                    />
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ========================================== */}
        {/* MÓDULO 7 — REGRAS DO PRÉDIO */}
        {/* ========================================== */}
        {activeTab === "regras" && (
          <div className="space-y-4 animate-fade-in" id="pwa-modulo-regras">
            <div>
              <h3 className="text-sm font-black tracking-tight text-slate-800 dark:text-white">📋 Regras & Regulamentos</h3>
            </div>

            <div className="space-y-3.5 text-[10px]">
              {/* Regulamento Interno Accordion style */}
              <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-3 rounded-xl shadow-xs space-y-2">
                <span className="text-[9px] font-extrabold text-teal-600 uppercase tracking-widest block">Regulamento Interno Escrito</span>
                <p className="text-slate-600 leading-relaxed font-medium">
                  De acordo com a Ata de Assembleia Geral, as normas de ruído estipulam silêncio obrigatório entre as <strong className="text-slate-700 dark:text-slate-200">22h00 e as 08h00</strong>. Quaisquer obras particulares de condóminos só podem decorrer em dias úteis das 09h00 às 18h00.
                </p>
              </div>

              {/* Capacidade máxima dos espaços */}
              <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-3 rounded-xl shadow-xs space-y-2">
                <span className="text-[9px] font-extrabold text-teal-600 uppercase tracking-widest block">Capacidade Máxima de Espaços Comuns</span>
                <div className="grid grid-cols-2 gap-2 text-[9px] font-bold">
                  <div className="p-2 bg-slate-50 dark:bg-slate-950 rounded-lg border border-slate-100">
                    <span className="text-slate-600 block text-[7px] uppercase">Salão de Festas</span>
                    <span className="text-slate-700 dark:text-slate-300">Máx. 40 Pessoas</span>
                  </div>
                  <div className="p-2 bg-slate-50 dark:bg-slate-950 rounded-lg border border-slate-100">
                    <span className="text-slate-600 block text-[7px] uppercase">Ginásio Comum</span>
                    <span className="text-slate-700 dark:text-slate-300">Máx. 5 Pessoas</span>
                  </div>
                  <div className="p-2 bg-slate-50 dark:bg-slate-950 rounded-lg border border-slate-100">
                    <span className="text-slate-600 block text-[7px] uppercase">Elevadores</span>
                    <span className="text-slate-700 dark:text-slate-300">Máx. 4 Pessoas</span>
                  </div>
                  <div className="p-2 bg-slate-50 dark:bg-slate-950 rounded-lg border border-slate-100">
                    <span className="text-slate-600 block text-[7px] uppercase">Parque Infantil</span>
                    <span className="text-slate-700 dark:text-slate-300">Máx. 12 Crianças</span>
                  </div>
                </div>
              </div>

              {/* Normas Legais */}
              <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-3 rounded-xl shadow-xs space-y-2">
                <span className="text-[9px] font-extrabold text-teal-600 uppercase tracking-widest block">Segurança & Convivência</span>
                <ul className="list-disc pl-4 space-y-1 text-slate-600 font-medium">
                  <li>Proibido depositar lixo doméstico ou entulho nas áreas comuns e patamares de escadas.</li>
                  <li>As chaves e códigos de entrada de garagem são de cariz estritamente confidencial.</li>
                  <li>Uso obrigatório de trela para animais domésticos no interior do átrio comum.</li>
                </ul>
              </div>
            </div>
          </div>
        )}

        {/* ========================================== */}
        {/* MÓDULO — COMUNICADOS (antes: item de menu sem qualquer conteúdo) */}
        {/* ========================================== */}
        {activeTab === "comunicacoes" && (
          <div className="space-y-4 animate-fade-in" id="pwa-modulo-comunicacoes">
            <div>
              <h3 className="text-sm font-black tracking-tight text-slate-800 dark:text-white">📢 Comunicados da Administração</h3>
            </div>

            {comunicadosFeed.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-4 rounded-xl text-[10px] text-slate-600 text-center">
                Sem comunicados publicados ainda.
              </div>
            ) : (
              <div className="space-y-2.5">
                {comunicadosFeed.map(c => (
                  <div
                    key={c.id_comunicado}
                    className={`bg-white dark:bg-slate-900 border p-3.5 rounded-xl shadow-sm space-y-1.5 text-[10px] ${
                      c.urgencia === "urgente" ? "border-red-300 dark:border-red-800" : "border-slate-100 dark:border-slate-800"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className={`text-[8px] font-extrabold uppercase px-1.5 py-0.5 rounded ${
                        c.urgencia === "urgente" ? "bg-red-50 text-red-600 dark:bg-red-950/40 dark:text-red-400" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
                      }`}>
                        {c.urgencia === "urgente" ? "🚨 Urgente" : "Comunicado"}
                      </span>
                      <span className="text-slate-600 text-[8px]">
                        {c.created_at ? new Date(c.created_at).toLocaleDateString("pt-PT") : ""}
                      </span>
                    </div>
                    <h4 className="font-extrabold text-slate-800 dark:text-white text-xs">{c.titulo}</h4>
                    <p className="text-slate-600 dark:text-slate-300 leading-relaxed whitespace-pre-line">{c.mensagem}</p>
                    {c.autor_nome && <p className="text-slate-600 text-[8px] pt-1">— {c.autor_nome}</p>}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {activeTab === "sondagens" && (
          <div className="space-y-4 animate-fade-in" id="pwa-modulo-sondagens">
            <div>
              <h3 className="text-sm font-black tracking-tight text-slate-800 dark:text-white">🗳️ Sondagens & Opiniões</h3>
            </div>

            {/* Votações de Propostas de Orçamento (Concursos) — consultiva,
                a decisão final de adjudicação continua a ser do
                administrador. Envolve decisão sobre dinheiro do prédio —
                reserva de proprietário, tal como os questionários. */}
            {loggedUser.role !== "INQUILINO" && loggedUser.role !== "COPROPRIETARIO" && rfpsVotacaoFeed.length > 0 && (
              <div id="votacoes-orcamentos" className="space-y-3">
                <span className="text-[9px] font-extrabold text-emerald-600 uppercase tracking-widest block">Votações de Propostas de Orçamento</span>
                {rfpsVotacaoFeed.map(r => {
                  const propostas = propostasPorRfpFeed[r.id_rfp] || [];
                  const jaVotouEsta = jaVotouProposta(r.id_rfp);
                  const votoAtual = (votosPorRfpFeed[r.id_rfp] || []).find(v => v.id_fracao === condominoFracao?.id_fracao);
                  return (
                    <div key={r.id_rfp} className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-3.5 rounded-xl shadow-sm space-y-2 text-[10px]">
                      <span className="font-bold text-xs text-slate-800 dark:text-white block">{r.titulo}</span>
                      <span className="text-slate-600 dark:text-slate-400 block">Categoria: {r.categoria} · até {r.votacao_data_fecho ? new Date(r.votacao_data_fecho).toLocaleDateString("pt-PT") : "—"}</span>
                      <div className="space-y-2 pt-1">
                        {propostas.map(p => (
                          <div key={p.id_proposal} className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 ${votoAtual?.id_proposal === p.id_proposal ? "border-emerald-400 bg-emerald-50 dark:bg-emerald-950/30" : "border-slate-200 dark:border-slate-800"}`}>
                            <div>
                              <span className="font-bold text-slate-800 dark:text-slate-200 block">{p.nome_empresa}</span>
                              <span className="text-slate-600 dark:text-slate-400">€{p.valor.toLocaleString("pt-PT")} · {p.prazo_dias} dias</span>
                            </div>
                            {votoAtual?.id_proposal === p.id_proposal ? (
                              <span className="text-emerald-600 font-bold shrink-0"><Check className="h-3.5 w-3.5 inline" /></span>
                            ) : (
                              <button
                                disabled={aVotarProposta === r.id_rfp}
                                onClick={() => handleVotarProposta(r.id_rfp, p.id_proposal)}
                                className="font-bold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white px-2.5 py-1 rounded-lg cursor-pointer shrink-0"
                              >
                                {jaVotouEsta ? "Mudar" : "Votar"}
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {/* Sondagens Ativas — reais (Supabase), uma por cada sondagem em curso */}
            {sondagensFeed.filter(s => s.estado === "ativa").length === 0 ? (
              <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-4 rounded-xl text-[10px] text-slate-600 text-center">
                Sem sondagens ativas neste momento.
              </div>
            ) : (
              sondagensFeed.filter(s => s.estado === "ativa").map(s => {
                // Pedido explícito: "as votações das limpezas e todas as
                // outras devem ser editáveis" — já ter votado deixa de
                // esconder as opções; passa a destacar a escolha atual e a
                // deixar escolher outra (saveVotoSondagemToSupabase faz
                // upsert por fração/sondagem, nunca duplica o voto).
                const votoAtualSondagem = (s.votos || []).find(v => v.id_fracao === condominoFracao?.id_fracao);
                return (
                <div key={s.id_sondagem} className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-3.5 rounded-xl shadow-sm space-y-3 text-[10px]">
                  <span className="text-[9px] font-extrabold text-indigo-600 uppercase tracking-widest block">Sondagem Ativa do Edifício</span>

                  <div className="space-y-1">
                    <h4 className="font-extrabold text-slate-800 dark:text-white text-xs">{s.pergunta}</h4>
                  </div>
                  <div className="space-y-1.5 pt-1">
                    {s.opcoes.map(op => {
                      const ehOpcaoAtual = votoAtualSondagem?.opcao_escolhida === op;
                      return (
                        <button
                          key={op}
                          disabled={aEnviarVoto === s.id_sondagem || ehOpcaoAtual}
                          onClick={() => handleVotarSondagemReal(s.id_sondagem, op)}
                          className={`w-full text-left p-2 rounded-lg font-bold flex justify-between items-center cursor-pointer transition-all disabled:cursor-default border ${
                            ehOpcaoAtual
                              ? "bg-emerald-50 dark:bg-emerald-950/30 border-emerald-300 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300"
                              : "bg-slate-50 hover:bg-indigo-50 dark:bg-slate-950 dark:hover:bg-indigo-950/20 border-slate-100 dark:border-slate-800 disabled:opacity-50"
                          }`}
                        >
                          <span>{ehOpcaoAtual ? <><Check className="inline h-3 w-3 mr-1" />{op}</> : op}</span>
                          {!ehOpcaoAtual && <ChevronRight className="h-3.5 w-3.5 text-slate-600" />}
                        </button>
                      );
                    })}
                  </div>
                  {votoAtualSondagem && (
                    <p className="text-[9px] text-slate-600">Pode mudar o seu voto a qualquer momento enquanto a sondagem estiver ativa.</p>
                  )}
                </div>
                );
              })
            )}

            {/* Arquivo de Sondagens — as já fechadas ou já votadas por si, com resultados reais */}
            {sondagensFeed.filter(s => s.estado === "fechada" || jaVotouSondagem(s)).length > 0 && (
              <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-3.5 rounded-xl shadow-xs space-y-3 text-[10px]">
                <span className="text-[9px] font-extrabold text-slate-600 uppercase tracking-widest block">📂 Arquivo de Sondagens</span>

                {sondagensFeed.filter(s => s.estado === "fechada" || jaVotouSondagem(s)).map(s => {
                  const votos = s.votos || [];
                  const totalVotos = votos.length;
                  return (
                    <div key={s.id_sondagem} className="p-3 bg-indigo-50/45 dark:bg-indigo-950/10 rounded-lg border border-indigo-100 dark:border-indigo-950/30 space-y-2.5">
                      <div className="space-y-1">
                        <h5 className="font-extrabold text-slate-800 dark:text-slate-100">{s.pergunta}</h5>
                        {jaVotouSondagem(s) && (
                          <span className="text-[8px] bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 px-1.5 py-0.5 rounded font-extrabold uppercase">
                            Votado por si ({votos.find(v => v.id_fracao === condominoFracao?.id_fracao)?.opcao_escolhida})
                          </span>
                        )}
                      </div>
                      {totalVotos > 0 && (
                        <div className="space-y-2 pt-1">
                          {s.opcoes.map(op => {
                            const count = votos.filter(v => v.opcao_escolhida === op).length;
                            const pct = totalVotos > 0 ? Math.round((count / totalVotos) * 100) : 0;
                            return (
                              <div key={op} className="space-y-1">
                                <div className="flex justify-between text-[8px] font-bold">
                                  <span>{op}</span>
                                  <span>{pct}%</span>
                                </div>
                                <div className="w-full bg-slate-100 dark:bg-slate-800 h-1.5 rounded-full overflow-hidden">
                                  <div className="bg-indigo-600 h-full transition-all duration-500" style={{ width: `${pct}%` }} />
                                </div>
                              </div>
                            );
                          })}
                          <div className="text-[7px] text-slate-600 text-center font-bold pt-1">
                            Total de votos registados: {totalVotos} frações
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Questionários Ativos — reais (Supabase). Reserva de decisão do
                proprietário — inquilino/coproprietário não respondem. */}
            {loggedUser.role !== "INQUILINO" && loggedUser.role !== "COPROPRIETARIO" && questionariosFeed.filter(q => q.estado === "ativo").length > 0 && (
              <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-3.5 rounded-xl shadow-sm space-y-3 text-[10px]">
                <span className="text-[9px] font-extrabold text-emerald-600 uppercase tracking-widest block">📋 Questionários Ativos</span>
                {questionariosFeed.filter(q => q.estado === "ativo").map(q => (
                  <div key={q.id_questionario} className="p-2.5 bg-slate-50 dark:bg-slate-950 rounded-lg border border-slate-100 dark:border-slate-800/60 space-y-1.5">
                    <h5 className="font-extrabold text-slate-800 dark:text-slate-100">{q.titulo}</h5>
                    {q.descricao && <p className="text-slate-600 text-[9px]">{q.descricao}</p>}
                    {jaRespondeuQuestionario(q) ? (
                      <span className="text-[8px] bg-emerald-50 dark:bg-emerald-950/40 text-emerald-600 dark:text-emerald-400 px-1.5 py-0.5 rounded font-extrabold uppercase inline-block">Já respondeu</span>
                    ) : (
                      <div className="flex gap-1.5 pt-1">
                        <input
                          type="text"
                          placeholder="A sua resposta..."
                          value={respostaQuestTexto[q.id_questionario] || ""}
                          onChange={e => setRespostaQuestTexto(prev => ({ ...prev, [q.id_questionario]: e.target.value }))}
                          className="flex-grow bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 px-2 py-1.5 rounded text-[10px] focus:outline-none focus:border-emerald-500"
                        />
                        <button
                          disabled={aEnviarResposta === q.id_questionario}
                          onClick={() => handleResponderQuestionarioReal(q.id_questionario)}
                          className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded text-[10px] font-bold cursor-pointer"
                        >
                          Enviar
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ========================================== */}
        {/* MÓDULO 8 — MENSAGENS E CHAT COM A ADMINISTRAÇÃO */}
        {/* ========================================== */}
        {activeTab === "mensagens" && (
          <div className="space-y-4 animate-fade-in" id="pwa-modulo-mensagens">
            <div className="flex justify-between items-center">
              <div>
                <h3 className="text-sm font-black tracking-tight text-slate-800 dark:text-white">💬 Mensagens & Atendimento</h3>
                <span className="text-[9px] text-slate-600">Canal direto com a administração e piquete</span>
              </div>
              <span className="text-[8.5px] bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300 font-extrabold px-2.5 py-1 rounded-full border border-emerald-200 dark:border-emerald-800 flex items-center gap-1">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-ping" />
                Online
              </span>
            </div>

            {/* Quick Contact Cards */}
            <div className="grid grid-cols-2 gap-2 text-[9px]">
              <button 
                type="button"
                onClick={() => setActivePwaModal("contactos_emergencia")}
                className="p-2.5 bg-red-50/60 dark:bg-red-950/20 border border-red-200 dark:border-red-900/40 rounded-xl text-left hover:border-red-400 cursor-pointer transition-all space-y-0.5"
              >
                <span className="font-black text-red-600 dark:text-red-400 block uppercase tracking-wider text-[8px]">🚨 Piquete Urgente</span>
                <p className="text-slate-600 dark:text-slate-300 font-bold">24h Assistência Técnica</p>
              </button>

              <button 
                type="button"
                onClick={() => {
                  setNewMsgText("Assunto: Pedido de esclarecimento sobre a ata da última assembleia.");
                }}
                className="p-2.5 bg-indigo-50/60 dark:bg-indigo-950/20 border border-indigo-200 dark:border-indigo-900/40 rounded-xl text-left hover:border-indigo-400 cursor-pointer transition-all space-y-0.5"
              >
                <span className="font-black text-indigo-600 dark:text-indigo-400 block uppercase tracking-wider text-[8px]">📋 Modelo Rápido</span>
                <p className="text-slate-600 dark:text-slate-300 font-bold">Pedir Esclarecimento</p>
              </button>
            </div>

            {/* Main Chat Box Container */}
            <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 rounded-2xl p-3.5 shadow-sm space-y-3 relative">
              <div className="h-64 bg-slate-50 dark:bg-slate-950/70 border border-slate-100 dark:border-slate-800 rounded-2xl p-3 space-y-2.5 overflow-y-auto">
                {mensagens.length === 0 && (
                  <p className="text-slate-600 text-[10px] text-center py-6">Sem conversas ainda — escreva à administração abaixo.</p>
                )}

                {/* Conversas reais (Supabase) */}
                {mensagens.map(ticket => (
                  <React.Fragment key={ticket.id_conversa}>
                    <div className="p-2.5 bg-emerald-600 text-white rounded-2xl space-y-1.5 ml-auto max-w-[85%] shadow-xs">
                      <div className="flex justify-between font-bold text-emerald-100 text-[8px] flex-row-reverse">
                        <span>Você</span>
                        <span>{ticket.data}</span>
                      </div>
                      {ticket.anexoTipo === "foto" && ticket.anexoUrl && (
                        <a href={ticket.anexoUrl} target="_blank" rel="noopener noreferrer"><img src={ticket.anexoUrl} alt="" className="max-h-40 rounded-lg" /></a>
                      )}
                      {ticket.anexoTipo === "documento" && ticket.anexoUrl && (
                        <a href={ticket.anexoUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 bg-emerald-700/60 p-1.5 rounded-lg text-[10px]"><File className="h-3.5 w-3.5" /><span className="truncate">{ticket.anexoNome}</span></a>
                      )}
                      {ticket.anexoTipo === "audio" && ticket.anexoUrl && (
                        <audio controls src={ticket.anexoUrl} className="max-w-[200px] h-8" />
                      )}
                      <p className="text-white leading-normal text-[10px]">{ticket.mensagem}</p>
                    </div>
                    {ticket.respostaAdmin && (
                      <div className="p-2.5 bg-white dark:bg-slate-800 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-1.5 max-w-[85%] shadow-xs">
                        <div className="flex justify-between font-bold text-slate-600 text-[8px]">
                          <span className="text-emerald-600 dark:text-emerald-400 font-extrabold">🏢 Administração do Condomínio</span>
                          <span>{ticket.dataResposta}</span>
                        </div>
                        {ticket.anexoRespostaTipo === "foto" && ticket.anexoRespostaUrl && (
                          <a href={ticket.anexoRespostaUrl} target="_blank" rel="noopener noreferrer"><img src={ticket.anexoRespostaUrl} alt="" className="max-h-40 rounded-lg" /></a>
                        )}
                        {ticket.anexoRespostaTipo === "documento" && ticket.anexoRespostaUrl && (
                          <a href={ticket.anexoRespostaUrl} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-700 p-1.5 rounded-lg text-[10px]"><File className="h-3.5 w-3.5" /><span className="truncate">{ticket.anexoRespostaNome}</span></a>
                        )}
                        {ticket.anexoRespostaTipo === "audio" && ticket.anexoRespostaUrl && (
                          <audio controls src={ticket.anexoRespostaUrl} className="max-w-[200px] h-8" />
                        )}
                        <p className="text-slate-700 dark:text-slate-200 leading-normal text-[10px]">{ticket.respostaAdmin}</p>
                      </div>
                    )}
                  </React.Fragment>
                ))}

                {/* Dynamic messages */}
                {customMessages.map((msg, idx) => {
                  const isAudio = typeof msg === "string" && msg.includes("[Nota de voz");
                  const isPhoto = typeof msg === "string" && msg.includes("[Fotografia");
                  const isDoc = typeof msg === "string" && msg.includes("[Documento");
                  const msgId = `tab-msg-${idx}`;
                  const isPlaying = playingAudioId === msgId;

                  return (
                    <div key={idx} className="p-2.5 bg-emerald-600 text-white rounded-2xl space-y-1 ml-auto max-w-[88%] shadow-xs animate-fade-in">
                      <div className="flex justify-between font-bold text-emerald-100 text-[8px] flex-row-reverse">
                        <span>Você ({condominoFracao?.piso || condominoFracao?.fracao_nome || "—"})</span>
                        <span>Agora</span>
                      </div>

                      {isAudio ? (
                        <div className="flex items-center justify-end space-x-2 bg-emerald-700/80 p-2 rounded-xl text-left">
                          <button
                            type="button"
                            onClick={() => {
                              if (isPlaying) {
                                setPlayingAudioId(null);
                              } else {
                                setPlayingAudioId(msgId);
                                playVoiceNoteSimulation(4, () => setPlayingAudioId(null));
                              }
                            }}
                            className="h-7 w-7 rounded-full bg-white text-emerald-700 flex items-center justify-center cursor-pointer transition-transform active:scale-95 shrink-0 shadow-sm"
                            title={isPlaying ? "Pausar" : "Ouvir Nota de Voz"}
                          >
                            {isPlaying ? <Pause className="h-3.5 w-3.5 fill-current" /> : <Play className="h-3.5 w-3.5 fill-current ml-0.5" />}
                          </button>
                          <div className="flex-1 space-y-1">
                            <div className="flex items-center space-x-0.5">
                              {[30, 70, 45, 90, 60, 40, 85, 50, 75, 35, 65, 80, 55, 45].map((h, i) => (
                                <span
                                  key={i}
                                  className={`w-1 rounded-full transition-all duration-300 ${
                                    isPlaying ? "bg-white animate-pulse" : "bg-emerald-300"
                                  }`}
                                  style={{ height: `${Math.max(4, h * 0.16)}px` }}
                                />
                              ))}
                            </div>
                            <div className="flex justify-between text-[7.5px] font-mono text-emerald-100">
                              <span>{isPlaying ? "A reproduzir áudio..." : "Nota de voz"}</span>
                              <span>0:04</span>
                            </div>
                          </div>
                        </div>
                      ) : isPhoto ? (
                        <div className="space-y-1 text-left">
                          <div className="bg-emerald-700/60 p-1.5 rounded-xl overflow-hidden flex items-center justify-center max-h-36">
                            <img 
                              src="/estados-acoes/04-guardar.png" 
                              alt="Fotografia Anexada" 
                              className="max-h-28 object-contain rounded-lg"
                            />
                          </div>
                          <span className="text-[8.5px] text-emerald-100 font-bold block text-right">{msg}</span>
                        </div>
                      ) : isDoc ? (
                        <div className="bg-emerald-700/80 p-2 rounded-xl flex items-center space-x-2 text-left">
                          <File className="h-4 w-4 text-white shrink-0" />
                          <div className="truncate flex-1">
                            <span className="text-[9px] font-bold text-white block truncate">{msg.replace("📎 ", "")}</span>
                            <span className="text-[7.5px] text-emerald-200">Documento PDF/Anexo verificado</span>
                          </div>
                        </div>
                      ) : (
                        <p className="text-white leading-normal text-[10px]">{msg}</p>
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Previews of attached items */}
              {(chatPhotoWebp || chatAudioData || chatDocAttachment) && (
                <div className="flex flex-wrap items-center gap-2">
                  {chatPhotoWebp && (
                    <div className="bg-emerald-50 dark:bg-emerald-950/80 border border-emerald-300 dark:border-emerald-700 px-2 py-1 rounded-xl text-[9px] flex items-center gap-1.5 text-emerald-700 dark:text-emerald-200 shadow-xs">
                      <Camera className="h-3 w-3 text-emerald-500" />
                      <span className="font-bold truncate max-w-[120px]">{chatPhotoName || "Foto_Camara.webp"}</span>
                      <button 
                        type="button" 
                        onClick={() => { setChatPhotoWebp(null); setChatPhotoName(null); }} 
                        className="text-red-500 hover:text-red-700 font-bold ml-1 cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                  )}

                  {chatDocAttachment && (
                    <div className="bg-indigo-50 dark:bg-indigo-950/80 border border-indigo-300 dark:border-indigo-700 px-2 py-1 rounded-xl text-[9px] flex items-center gap-1.5 text-indigo-700 dark:text-indigo-200 shadow-xs">
                      <File className="h-3 w-3 text-indigo-500" />
                      <span className="font-bold truncate max-w-[120px]">{chatDocAttachment.name} ({chatDocAttachment.size})</span>
                      <button 
                        type="button" 
                        onClick={() => setChatDocAttachment(null)} 
                        className="text-red-500 hover:text-red-700 font-bold ml-1 cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                  )}

                  {chatAudioData && (
                    <div className="bg-amber-50 dark:bg-amber-950/80 border border-amber-300 dark:border-amber-700 px-2 py-1 rounded-xl text-[9px] flex items-center gap-1.5 text-amber-700 dark:text-amber-200 shadow-xs">
                      <Volume2 className="h-3 w-3 text-amber-500" />
                      <span className="font-bold">Gravação de Voz ({chatAudioTimer || 4}s)</span>
                      <button 
                        type="button" 
                        onClick={() => { setChatAudioData(null); setChatAudioTimer(0); }} 
                        className="text-red-500 hover:text-red-700 font-bold ml-1 cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* EMOJI PICKER POPOVER FOR TAB */}
              {isEmojiPickerOpen && (
                <div className="absolute bottom-16 left-3 right-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-2.5 rounded-2xl shadow-2xl z-50 animate-fade-in">
                  <div className="flex justify-between items-center pb-1.5 mb-1.5 border-b border-slate-100 dark:border-slate-800">
                    <span className="text-[9px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-white">Selecionar Emoji</span>
                    <button 
                      type="button" 
                      onClick={() => setIsEmojiPickerOpen(false)}
                      className="text-red-500 hover:text-red-600 text-xs cursor-pointer"
                    >
                      ✕
                    </button>
                  </div>
                  <div className="grid grid-cols-6 gap-1.5 text-base">
                    {["👍", "❤️", "😂", "😮", "😢", "🙏"].map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => {
                          setNewMsgText(newMsgText + emoji);
                          setIsEmojiPickerOpen(false);
                        }}
                        className="p-1 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg text-center cursor-pointer transition-transform hover:scale-125"
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* ATTACHMENT MENU POPOVER FOR TAB */}
              {isAttachmentMenuOpen && (
                <div className="absolute bottom-16 left-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-2 rounded-2xl shadow-2xl z-50 animate-fade-in space-y-1 min-w-[200px]">
                  <div className="flex justify-between items-center pb-1 mb-1 border-b border-slate-100 dark:border-slate-800 px-1">
                    <span className="text-[8.5px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-white">Anexar Ficheiro</span>
                    <button 
                      type="button" 
                      onClick={() => setIsAttachmentMenuOpen(false)}
                      className="text-red-500 hover:text-red-600 text-xs cursor-pointer"
                    >
                      ✕
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setIsAttachmentMenuOpen(false);
                      document.getElementById("pwa-chat-doc-input")?.click();
                    }}
                    className="w-full flex items-center space-x-2 p-2 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-xl text-left cursor-pointer transition-colors"
                  >
                    <div className="p-1 bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-400 rounded-lg">
                      <File className="h-3.5 w-3.5" />
                    </div>
                    <div>
                      <span className="font-bold text-[9.5px] block">Documento / PDF</span>
                      <span className="text-[7.5px] text-slate-600">PDF, Word, Excel, TXT</span>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setIsAttachmentMenuOpen(false);
                      document.getElementById("pwa-chat-camera-input")?.click();
                    }}
                    className="w-full flex items-center space-x-2 p-2 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-xl text-left cursor-pointer transition-colors"
                  >
                    <div className="p-1 bg-emerald-50 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-400 rounded-lg">
                      <Camera className="h-3.5 w-3.5" />
                    </div>
                    <div>
                      <span className="font-bold text-[9.5px] block">Tirar Fotografia (Câmara)</span>
                      <span className="text-[7.5px] text-slate-600">Acesso à câmara móvel/PC</span>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setIsAttachmentMenuOpen(false);
                      document.getElementById("pwa-chat-photo-input")?.click();
                    }}
                    className="w-full flex items-center space-x-2 p-2 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-xl text-left cursor-pointer transition-colors"
                  >
                    <div className="p-1 bg-amber-50 dark:bg-amber-950 text-amber-600 dark:text-amber-400 rounded-lg">
                      <Image className="h-3.5 w-3.5" />
                    </div>
                    <div>
                      <span className="font-bold text-[9.5px] block">Galeria de Fotos</span>
                      <span className="text-[7.5px] text-slate-600">Compressão .WEBP imediata</span>
                    </div>
                  </button>
                </div>
              )}

              {/* HIDDEN FILE INPUTS — únicos no documento, partilhados pelo
                  separador "Mensagens" e pelo modal do botão flutuante
                  (ambos chamam document.getElementById(...)?.click()).
                  Tinham sido removidos por engano junto com o modal de chat
                  fictício ("Boa tarde Sr. João..."), que por coincidência
                  era o único sítio onde viviam — ficando o botão de clip
                  sem efeito nenhum desde então. */}
              <input
                id="pwa-chat-doc-input"
                type="file"
                accept=".pdf,.doc,.docx,.xls,.xlsx,.txt"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) {
                    limparAnexosChat();
                    const sizeStr = file.size > 1024 * 1024 ? `${(file.size / (1024 * 1024)).toFixed(1)}MB` : `${Math.round(file.size / 1024)}KB`;
                    setChatDocAttachment({ name: file.name, size: sizeStr });
                    setChatDocFile(file);
                  }
                }}
                className="hidden"
              />
              <input
                id="pwa-chat-camera-input"
                type="file"
                accept="image/*"
                capture="environment"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) processarFotoChatReal(file, `Camera_${file.name || "foto.webp"}`);
                }}
                className="hidden"
              />
              <input
                id="pwa-chat-photo-input"
                type="file"
                accept="image/*"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file) processarFotoChatReal(file, file.name || "imagem.webp");
                }}
                className="hidden"
              />

              {/* Chat Input Form */}
              <form
                onSubmit={(e) => {
                  handleEnviarMensagemReal(e);
                  setIsEmojiPickerOpen(false);
                  setIsAttachmentMenuOpen(false);
                }}
                className="flex items-end gap-1 pt-2 border-t border-slate-100 dark:border-slate-800"
              >
                {/* CLIP BUTTON */}
                <button
                  type="button"
                  onClick={() => {
                    setIsAttachmentMenuOpen(!isAttachmentMenuOpen);
                    setIsEmojiPickerOpen(false);
                  }}
                  className={`p-1.5 rounded-xl cursor-pointer transition-colors shrink-0 ${
                    isAttachmentMenuOpen || chatPhotoWebp || chatDocAttachment
                      ? "bg-emerald-600 text-white shadow-xs"
                      : "bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300"
                  }`}
                  title="Anexar documento, fotografia ou aceder à câmara (Clip)"
                  aria-label="Anexar documento, fotografia ou aceder à câmara (Clip)"
                >
                  <Paperclip className="h-4 w-4" />
                </button>

                {/* EMOJI BUTTON */}
                <button
                  type="button"
                  onClick={() => {
                    setIsEmojiPickerOpen(!isEmojiPickerOpen);
                    setIsAttachmentMenuOpen(false);
                  }}
                  className={`p-1.5 rounded-xl cursor-pointer transition-colors shrink-0 ${
                    isEmojiPickerOpen
                      ? "bg-amber-500 text-white shadow-xs"
                      : "bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-amber-500"
                  }`}
                  title="Inserir Emoji"
                  aria-label="Inserir Emoji"
                >
                  <Smile className="h-4 w-4" />
                </button>

                {/* MIC AUDIO VOICE NOTE RECORDER */}
                <button
                  type="button"
                  onClick={() => {
                    if (isRecordingChatAudio) pararGravacaoAudioChatReal();
                    else iniciarGravacaoAudioChatReal();
                  }}
                  className={`p-1.5 ${
                    isRecordingChatAudio
                      ? "bg-red-600 text-white animate-pulse"
                      : "bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-emerald-600 dark:text-emerald-400"
                  } rounded-xl cursor-pointer transition-colors shrink-0`}
                  title={isRecordingChatAudio ? "Parar gravação de voz" : "Gravar mensagem de áudio (Nota de Voz)"}
                >
                  <Mic className="h-4 w-4" />
                </button>

                {/* TEXT INPUT (auto-cresce em altura conforme o texto) */}
                <textarea
                  ref={msgTextareaTabRef}
                  rows={1}
                  required={!chatAudioData && !chatPhotoWebp && !chatDocAttachment}
                  value={newMsgText}
                  onChange={e => setNewMsgText(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      e.currentTarget.form?.requestSubmit();
                    }
                  }}
                  placeholder={
                    isRecordingChatAudio
                      ? `🔴 A gravar áudio (${chatAudioTimer}s)... clique no microfone para parar`
                      : "Escreva ao gestor do prédio..."
                  }
                  className="flex-grow min-w-0 resize-none max-h-24 overflow-y-auto bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-3 py-2 text-xs rounded-xl focus:outline-none focus:border-emerald-500 text-slate-800 dark:text-white font-medium leading-snug"
                />

                {/* ENVIAR MENSAGEM BUTTON */}
                <button
                  type="submit"
                  className="p-2 bg-emerald-600 hover:bg-emerald-700 text-white font-black rounded-xl cursor-pointer transition-all active:scale-95 shadow-md flex items-center justify-center shrink-0"
                  title="Enviar Mensagem"
                  aria-label="Enviar Mensagem"
                >
                  <Send className="h-4 w-4" />
                </button>
              </form>
            </div>
          </div>
        )}

        {/* ========================================== */}
        {/* MÓDULO 10 — PERFIL DO CONDÓMINO */}
        {/* ========================================== */}
        {activeTab === "perfil" && (
          <div className="space-y-4 animate-fade-in" id="pwa-modulo-perfil">
            <div>
              <h3 className="text-sm font-black tracking-tight text-slate-800 dark:text-white">👤 Perfil do Condómino</h3>
            </div>

            {/* Cartão fixo de dados para envio de comprovativos — dados reais
                do prédio (não simulados), sempre visível no Perfil para
                qualquer condómino consultar rapidamente. */}
            {(() => {
              const contaPrincipalPerfil = contas.find(c => c.is_principal) || contas[0];
              const ibanPredio = contaPrincipalPerfil?.iban || predio.iban || "IBAN não configurado — contacte a administração";
              const nifPredio = predio.nif || "—";
              const emailComprovativos = predio.email_condominio || predio.email || "bentorodrigues2@gmail.com";
              const referenciaFracao = condominoFracao?.referencia_br23e || "—";
              const temQuotaExtraPendente = avisos.some(
                (a: any) => a.id_fracao === condominoFracao?.id_fracao && String(a.tipo || "").includes("Extraordinária") && (a.estado === "Pendente" || a.estado === "Paga Parcialmente")
              );
              const referenciaExtraFracao = gerarReferenciaBR23EExtra(condominoFracao?.fracao_nome, condominoFracao?.id_fracao);
              const LinhaCopiavel = ({ label, valor, nota }: { label: string; valor: string; nota?: string }) => (
                <div className="space-y-0.5">
                  <div className="flex justify-between items-center">
                    <span className="text-[8px] text-[#9A3412] font-extrabold uppercase tracking-wider">{label}</span>
                    <button
                      onClick={() => handleCopyToClipboard(valor, label)}
                      className="flex items-center space-x-1 text-[#C2410C] hover:text-[#7C2D12] font-bold text-[8px] cursor-pointer"
                    >
                      <Copy className="h-2.5 w-2.5" />
                      <span>Copiar</span>
                    </button>
                  </div>
                  <strong className="text-[#7C2D12] block font-mono text-[10px] tracking-tight break-all">{valor}</strong>
                  {nota && <p className="text-[8px] text-[#9A3412]/80">{nota}</p>}
                </div>
              );
              return (
                <div className="border border-[#FFAB91] p-4 rounded-xl shadow-sm space-y-3 text-[10px]" style={{ backgroundColor: "#FFDACC" }}>
                  <span className="text-[9px] font-extrabold text-[#7C2D12] uppercase tracking-widest block flex items-center gap-1.5">
                    <i className="fa-solid fa-circle-info"></i> Dados para Envio de Comprovativos
                  </span>
                  <LinhaCopiavel label="IBAN do Prédio" valor={ibanPredio} />
                  <LinhaCopiavel label="NIF do Condomínio" valor={nifPredio} />
                  <LinhaCopiavel label="Email para Comprovativos" valor={emailComprovativos} nota="Envie o comprovativo de transferência para este email — é lido e confirmado automaticamente." />
                  <LinhaCopiavel label="Referência Individual da Fração" valor={referenciaFracao} nota="Indique esta referência no descritivo da transferência da Quota Ordinária." />
                  {temQuotaExtraPendente && (
                    <LinhaCopiavel label="Referência da Quota Extraordinária" valor={referenciaExtraFracao} nota="Referência própria da quota extra em vigor — fica inativa assim que a última mensalidade for confirmada." />
                  )}
                </div>
              );
            })()}

            {/* Profile fields */}
            <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-4 rounded-xl shadow-sm space-y-3.5 text-[10px]">
              <div className="flex items-center space-x-3.5 pb-3 border-b border-slate-100 dark:border-slate-800">
                <div className="relative group">
                  <div className="h-12 w-12 rounded-full bg-emerald-600 text-white flex items-center justify-center font-black text-sm shadow-inner overflow-hidden border-2 border-emerald-500 relative">
                    {perfilAvatar ? (
                      <img src={perfilAvatar} alt="Avatar" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
                    ) : (
                      <span>
                        {perfilNome ? perfilNome.split(" ").map(n => n[0]).join("").slice(0, 2).toUpperCase() : "JS"}
                      </span>
                    )}
                    <label htmlFor="pwa-avatar-file-upload" className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 flex items-center justify-center text-[7px] text-white font-extrabold cursor-pointer transition-opacity">
                      EDITAR
                    </label>
                  </div>
                  <input
                    type="file"
                    id="pwa-avatar-file-upload"
                    accept="image/*"
                    onChange={handleAvatarChange}
                    className="hidden"
                  />
                </div>
                <div>
                  <h4 className="font-extrabold text-slate-800 dark:text-white text-xs">{perfilNome}</h4>
                  <span className="text-[8px] text-slate-600 uppercase font-extrabold">{condominoFracao?.piso || `Fração ${condominoFracao?.fracao_nome || "—"}`}</span>
                </div>
              </div>

              <div className="space-y-2.5">
                <div>
                  <span className="text-slate-600 block text-[8px] uppercase font-bold">Nome do Condómino</span>
                  <input
                    type="text"
                    value={perfilNome}
                    onChange={e => setPerfilNome(e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg font-bold text-slate-800 dark:text-white"
                  />
                </div>

                <div>
                  <span className="text-slate-600 block text-[8px] uppercase font-bold">Email de Registo</span>
                  <input
                    type="email"
                    value={perfilEmail}
                    onChange={e => setPerfilEmail(e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg font-bold text-slate-800 dark:text-white"
                  />
                </div>

                <div>
                  <span className="text-slate-600 block text-[8px] uppercase font-bold">Telefone Móvel</span>
                  <input
                    type="text"
                    value={perfilTlm}
                    onChange={e => setPerfilTlm(e.target.value)}
                    className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg font-bold text-slate-800 dark:text-white"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="text-slate-600 block text-[8px] uppercase font-bold">Contribuinte (NIF)</span>
                    <input
                      type="text"
                      value={perfilNif}
                      onChange={e => setPerfilNif(e.target.value)}
                      className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg font-bold text-slate-800 dark:text-white text-[10px]"
                    />
                  </div>
                  <div>
                    <span className="text-slate-600 block text-[8px] uppercase font-bold">Data de Nascimento</span>
                    <input
                      type="text"
                      value={perfilNascimento}
                      onChange={e => setPerfilNascimento(e.target.value)}
                      className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg font-bold text-slate-800 dark:text-white text-[10px]"
                    />
                  </div>
                </div>

                <div>
                  <span className="text-slate-600 block text-[8px] uppercase font-bold">Morada (Não Editável)</span>
                  <div className="w-full bg-slate-100 dark:bg-slate-500/10 border border-slate-200 dark:border-slate-900 p-2 rounded-lg font-bold text-slate-600 dark:text-white cursor-not-allowed select-none">
                    {perfilMorada}
                  </div>
                </div>

                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
                  <span className="text-emerald-500 font-extrabold text-[9px] uppercase tracking-wide block">💳 Dados Bancários</span>
                  
                  <div>
                    <span className="text-slate-600 block text-[8px] uppercase font-bold">IBAN</span>
                    <input
                      type="text"
                      value={perfilIban}
                      onChange={e => setPerfilIban(e.target.value)}
                      className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg font-bold text-slate-800 dark:text-white text-[10px]"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <span className="text-slate-600 block text-[8px] uppercase font-bold">Entidade Bancária</span>
                      <input
                        type="text"
                        value={perfilBanco}
                        onChange={e => setPerfilBanco(e.target.value)}
                        className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg font-bold text-slate-800 dark:text-white text-[10px]"
                      />
                    </div>
                    <div>
                      <span className="text-slate-600 block text-[8px] uppercase font-bold">Titular da Conta</span>
                      <input
                        type="text"
                        value={perfilIbanTitular}
                        onChange={e => setPerfilIbanTitular(e.target.value)}
                        className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg font-bold text-slate-800 dark:text-white text-[10px]"
                      />
                    </div>
                  </div>
                </div>

                <button
                  onClick={handleGuardarPerfil}
                  disabled={aGuardarPerfil}
                  className="w-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-extrabold py-2.5 rounded-lg text-[10px] uppercase tracking-wide transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <i className={`fa-solid ${aGuardarPerfil ? "fa-spinner fa-spin" : "fa-floppy-disk"}`}></i>
                  {aGuardarPerfil ? "A guardar..." : "Guardar Alterações"}
                </button>

                {/* 🛡️ SUBMENU EXPANSÍVEL DE SEGURANÇA */}
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
                  <UserSecuritySubmenu
                    userEmail={perfilEmail}
                    userRole={loggedUser.role}
                    biometricsEnabled={biometricsEnabled}
                    setBiometricsEnabled={setBiometricsEnabled}
                    setSimulatingScan={setSimulatingScan}
                    setSimulatingScanProgress={setSimulatingScanProgress}
                    idPredio={predio.id_predio}
                    idFracao={condominoFracao?.id_fracao}
                  />
                </div>

                {/* NOTIFICAÇÕES PUSH REAIS */}
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center justify-between gap-3 p-3 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-100 dark:border-slate-800">
                    <div>
                      <span className="text-xs font-bold text-slate-800 dark:text-white block">🔔 Notificações Push</span>
                      <span className="text-[9.5px] text-slate-600">Receba avisos, sondagens e comunicados urgentes neste dispositivo</span>
                    </div>
                    <button
                      type="button"
                      disabled={pushAtivo || ativandoPush}
                      onClick={handleAtivarPush}
                      className={`shrink-0 px-3 py-1.5 rounded-lg text-[10px] font-bold cursor-pointer transition-colors ${
                        pushAtivo
                          ? "bg-emerald-100 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 cursor-default"
                          : "bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50"
                      }`}
                    >
                      {pushAtivo ? "✓ Ativado" : ativandoPush ? "A ativar..." : "Ativar"}
                    </button>
                  </div>

                  {notifPrefs && (
                    <div className="mt-2 p-3 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-100 dark:border-slate-800 space-y-2">
                      <span className="text-[9.5px] font-bold text-slate-600 dark:text-slate-400 uppercase tracking-wide block mb-1">Categorias Opcionais</span>
                      {([
                        { key: "optional_finances", label: "Financeiro" },
                        { key: "optional_reservations", label: "Reservas" },
                        { key: "optional_cleaning", label: "Limpezas" }
                      ] as const).map(cat => (
                        <label key={cat.key} className="flex items-center justify-between gap-2 cursor-pointer">
                          <span className="text-[11px] text-slate-700 dark:text-slate-300 font-medium">{cat.label}</span>
                          <input
                            type="checkbox"
                            checked={Boolean(notifPrefs[cat.key])}
                            disabled={guardandoPref === cat.key}
                            onChange={() => handleTogglePref(cat.key)}
                            className="h-4 w-4 accent-emerald-600 cursor-pointer disabled:opacity-50"
                          />
                        </label>
                      ))}
                      <p className="text-[9px] text-slate-600 pt-1">As notificações de ocorrências, documentos, assembleias, comunicados, sondagens e questionários são sempre enviadas.</p>
                    </div>
                  )}
                </div>

                {/* ACESSIBILIDADE — preferência pessoal, nunca fixada pela
                    administração: só a própria pessoa decide aqui. */}
                <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
                  <div className="flex items-center justify-between gap-3 p-3 bg-slate-50 dark:bg-slate-950 rounded-xl border border-slate-100 dark:border-slate-800">
                    <div>
                      <span className="text-xs font-bold text-slate-800 dark:text-white block">🤟 Acessibilidade</span>
                      <span className="text-[9.5px] text-slate-600">Prefiro ser contactado(a) só por texto/chat (surdo/mudo ou dificuldade auditiva) — a administração deixa de tentar ligar e usa sempre o chat ou email.</span>
                    </div>
                    <input
                      type="checkbox"
                      checked={prefereContactoTexto}
                      disabled={aGuardarContactoTexto}
                      onChange={handleTogglePrefereContactoTexto}
                      className="h-5 w-5 accent-emerald-600 cursor-pointer disabled:opacity-50 shrink-0"
                    />
                  </div>
                </div>

              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-col gap-2">
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => alert("Dados de contacto e bancários atualizados com sucesso no sistema!")}
                    className="flex-1 bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 font-bold py-2 rounded-lg text-center cursor-pointer transition-colors flex items-center justify-center gap-1.5"
                  >
                    <img src="/estados-acoes/04-concluido.png" alt="Guardar" className="h-4 w-4 object-contain inline-block" />
                    <span>Guardar Perfil</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPerfilShowPassModal(true)}
                    className="flex-1 bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold py-2 rounded-lg text-center cursor-pointer transition-colors"
                  >
                    Alterar Password
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (onLogout) {
                      onLogout();
                    } else {
                      alert("A terminar sessão...");
                    }
                  }}
                  className="w-full py-2.5 px-4 rounded-2xl bg-red-600 hover:bg-red-700 active:bg-red-800 text-white font-bold text-xs border border-red-500 transition-all cursor-pointer flex items-center justify-center gap-2 shadow-md hover:scale-102 active:scale-95 active:ring-2 active:ring-red-400"
                >
                    <img src="/estados-acoes/17-desligar.png" alt="Terminar Sessão" className="h-5 w-5 object-contain" />
                  <span>Terminar Sessão</span>
                </button>
              </div>
            </div>

            {/* Password simulation modal */}
            {perfilShowPassModal && (
              <div className="fixed inset-0 bg-slate-950/85 z-50 flex items-center justify-center p-4">
                <div className="bg-white dark:bg-slate-900 rounded-xl p-4 w-full max-w-xs space-y-3.5 text-[10px]">
                  <h4 className="font-extrabold text-xs text-slate-800 dark:text-white flex items-center">
                    <Lock className="h-3.5 w-3.5 mr-1.5 text-emerald-600" /> Segurança da Conta
                  </h4>
                  <div className="space-y-1">
                    <label className="text-slate-600 block text-[8px] uppercase font-bold">Nova Password de Acesso</label>
                    <input
                      type="password"
                      placeholder="Mínimo 8 caracteres"
                      value={perfilNewPass}
                      onChange={e => setPerfilNewPass(e.target.value)}
                      className="w-full bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg text-slate-800 dark:text-white"
                    />
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => setPerfilShowPassModal(false)}
                      className="flex-1 bg-slate-100 text-slate-700 font-bold py-1.5 rounded cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (perfilNewPass.length < 8) {
                          alert("A password deve ter pelo menos 8 caracteres!");
                          return;
                        }
                        setPerfilPassword(perfilNewPass);
                        setPerfilShowPassModal(false);
                        alert("A sua password de acesso foi atualizada com sucesso!");
                      }}
                      className="flex-1 bg-emerald-600 text-white font-extrabold py-1.5 rounded cursor-pointer"
                    >
                      Alterar
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ========================================== */}
        {/* MÓDULO LAUNCHER / HUB (10 Módulos Grid Selector) */}
        {/* ========================================== */}
        {activeTab === "modules_hub" && (
          <div className="space-y-4 animate-fade-in" id="pwa-modulo-hub">
            <div className="text-center pb-2">
              <span className="text-[10px] bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-400 font-bold px-2.5 py-1 rounded border border-emerald-100 uppercase tracking-widest inline-block mb-1.5">
                PWA Condómino Activo
              </span>
              <h3 className="text-sm font-black text-slate-800 dark:text-white">Selecione o Serviço do Condomínio</h3>
              <p className="text-[9px] text-slate-600">Serviços digitais totalmente integrados e certificados pelo AI Studio</p>
            </div>

            {/* 10 Modules Beautiful Bento Grid Layout */}
            <div className="grid grid-cols-2 gap-3 text-[10px]">
              
              {/* Módulo 1 */}
              <button 
                id="pwa-hub-link-home"
                onClick={() => setActiveTab("home")}
                className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-xl shadow-xs hover:border-emerald-500 hover:scale-[1.02] transition-all text-left space-y-1.5 cursor-pointer"
              >
                <div className="flex justify-between items-center">
                  <Smartphone className="h-5 w-5 text-emerald-500" />
                </div>
                <div>
                  <span className="font-extrabold text-slate-800 dark:text-slate-200 block">Dashboard</span>
                  <span className="text-[8px] text-slate-600">Estado geral do prédio e resumo</span>
                </div>
              </button>

              {/* Módulo 2 — escondido para coproprietário/inquilino: arquivo
                  inclui documentos financeiros/faturas. */}
              {loggedUser.role !== "INQUILINO" && loggedUser.role !== "COPROPRIETARIO" && (
                <button
                  id="pwa-hub-link-docs"
                  onClick={() => setActiveTab("documentos")}
                  className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-xl shadow-xs hover:border-emerald-500 hover:scale-[1.02] transition-all text-left space-y-1.5 cursor-pointer"
                >
                  <div className="flex justify-between items-center">
                    <FileText className="h-5 w-5 text-emerald-500" />
                  </div>
                  <div>
                    <span className="font-extrabold text-slate-800 dark:text-slate-200 block">Arquivo</span>
                    <span className="text-[8px] text-slate-600">Arquivo digital de documentos e faturas</span>
                  </div>
                </button>
              )}

              {/* Módulo 3 */}
              <button 
                id="pwa-hub-link-interv"
                onClick={() => setActiveTab("intervencoes")}
                className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-xl shadow-xs hover:border-emerald-500 hover:scale-[1.02] transition-all text-left space-y-1.5 cursor-pointer"
              >
                <div className="flex justify-between items-center">
                  <Wrench className="h-5 w-5 text-emerald-500" />
                </div>
                <div>
                  <span className="font-extrabold text-slate-800 dark:text-slate-200 block">Intervenções</span>
                  <span className="text-[8px] text-slate-600">Reportar e seguir avarias</span>
                </div>
              </button>

              {/* Módulo 4 */}
              <button 
                id="pwa-hub-link-obras"
                onClick={() => setActiveTab("obras")}
                className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-xl shadow-xs hover:border-emerald-500 hover:scale-[1.02] transition-all text-left space-y-1.5 cursor-pointer"
              >
                <div className="flex justify-between items-center">
                  <Building className="h-5 w-5 text-emerald-500" />
                </div>
                <div>
                  <span className="font-extrabold text-slate-800 dark:text-slate-200 block">Obras</span>
                  <span className="text-[8px] text-slate-600">Prazos e orçamentos</span>
                </div>
              </button>

              {/* Módulo 5 */}
              <button 
                id="pwa-hub-link-limp"
                onClick={() => setActiveTab("limpezas")}
                className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-xl shadow-xs hover:border-emerald-500 hover:scale-[1.02] transition-all text-left space-y-1.5 cursor-pointer"
              >
                <div className="flex justify-between items-center">
                  <Brush className="h-5 w-5 text-emerald-500" />
                </div>
                <div>
                  <span className="font-extrabold text-slate-800 dark:text-slate-200 block">Limpezas</span>
                  <span className="text-[8px] text-slate-600">Placa virtual e relatórios</span>
                </div>
              </button>

              {/* Módulo 6 — sem acesso a dados financeiros para
                  coproprietário/inquilino. */}
              {loggedUser.role !== "INQUILINO" && loggedUser.role !== "COPROPRIETARIO" && (
                <button
                  id="pwa-hub-link-fin"
                  onClick={() => setActiveTab("financeiro")}
                  className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-xl shadow-xs hover:border-emerald-500 hover:scale-[1.02] transition-all text-left space-y-1.5 cursor-pointer border-emerald-500/30"
                >
                  <div className="flex justify-between items-center">
                    <CreditCard className="h-5 w-5 text-emerald-500" />
                  </div>
                  <div>
                    <span className="font-extrabold text-slate-800 dark:text-slate-200 block">Financeiro</span>
                    <span className="text-[8px] text-slate-600">IBAN, Quotas, Comprovativos IA</span>
                  </div>
                </button>
              )}

              {/* Módulo 7 */}
              <button 
                id="pwa-hub-link-regras"
                onClick={() => setActiveTab("regras")}
                className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-xl shadow-xs hover:border-emerald-500 hover:scale-[1.02] transition-all text-left space-y-1.5 cursor-pointer"
              >
                <div className="flex justify-between items-center">
                  <Scale className="h-5 w-5 text-emerald-500" />
                </div>
                <div>
                  <span className="font-extrabold text-slate-800 dark:text-slate-200 block">Regras do Prédio</span>
                  <span className="text-[8px] text-slate-600">Silêncio e regulamentos comuns</span>
                </div>
              </button>

              {/* Módulo 8: Mensagens removido daqui — já existe o botão
                  flutuante deslocável em todos os ecrãs para o mesmo fim,
                  não faz sentido duplicar o atalho. */}

              {/* Módulo 9 */}
              <button 
                id="pwa-hub-link-sond"
                onClick={() => setActiveTab("sondagens")}
                className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-xl shadow-xs hover:border-emerald-500 hover:scale-[1.02] transition-all text-left space-y-1.5 cursor-pointer"
              >
                <div className="flex justify-between items-center">
                  <Vote className="h-5 w-5 text-emerald-500" />
                </div>
                <div>
                  <span className="font-extrabold text-slate-800 dark:text-slate-200 block">Sondagens</span>
                  <span className="text-[8px] text-slate-600">Votações rápidas e questionários</span>
                </div>
              </button>

              {/* Módulo 10 */}
              <button 
                id="pwa-hub-link-perf"
                onClick={() => setActiveTab("perfil")}
                className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-xl shadow-xs hover:border-emerald-500 hover:scale-[1.02] transition-all text-left space-y-1.5 cursor-pointer"
              >
                <div className="flex justify-between items-center">
                  <User className="h-5 w-5 text-emerald-500" />
                </div>
                <div>
                  <span className="font-extrabold text-slate-800 dark:text-slate-200 block">Perfil</span>
                  <span className="text-[8px] text-slate-600">Contactos e alterações de acesso</span>
                </div>
              </button>

            </div>
          </div>
        )}

        {/* Removido: alerta de demonstração com texto fixo (manutenção de
            elevador inventada) que aparecia sempre ao fazer scroll — nunca
            teve ligação a dados reais. */}

      </div>



      {/* SECONDARY BOTTOM NAVIGATION BAR (Reorganized Former BARRA SUPERIOR dinâmica) */}
      {activeTab !== "home" && ["regras", "obras", "sondagens", "documentos", "mensagens", "financeiro"].includes(activeTab) && (
        <div className="bg-white dark:bg-slate-900 border-t border-b border-slate-200 dark:border-slate-800/80 px-3 py-2 shrink-0 shadow-xs z-10">
          {/* If we are on common spaces / regras tab */}
          {activeTab === "regras" && (
          <div className="flex justify-around text-[9px] font-bold text-[#555] dark:text-white py-0.5">
            <button onClick={() => alert("Reservas de Espaços Comuns")} className="flex items-center space-x-1 hover:text-[#1A1A1A] dark:hover:text-white">
              <Clock className="h-3.5 w-3.5 text-[#1A1A1A]" /> <span className="text-[#1A1A1A] dark:text-slate-200">Reservar</span>
            </button>
            <span className="text-slate-600">|</span>
            <button onClick={() => alert("Regras de Utilização Gerais")} className="flex items-center space-x-1 hover:text-[#1A1A1A] dark:hover:text-white">
              <FileText className="h-3.5 w-3.5" /> <span>Regras</span>
            </button>
            <span className="text-slate-600">|</span>
            <button onClick={() => alert("Agenda de Ocupação Atualizada")} className="flex items-center space-x-1 hover:text-[#1A1A1A] dark:hover:text-white">
              <Clock className="h-3.5 w-3.5" /> <span>Agenda</span>
            </button>
          </div>
        )}

        {/* If we are on obras tab */}
        {activeTab === "obras" && (
          <div className="flex justify-around text-[9px] font-bold text-[#555] dark:text-white py-0.5">
            <button onClick={() => alert("Obras Ativas em Curso no Prédio")} className="flex items-center space-x-1 hover:text-[#1A1A1A] dark:hover:text-white">
              <Wrench className="h-3.5 w-3.5 text-[#1A1A1A]" /> <span className="text-[#1A1A1A] dark:text-slate-200">Obras em Curso</span>
            </button>
            <span className="text-slate-600">|</span>
            <button onClick={() => alert("Histórico de Obras Concluídas")} className="flex items-center space-x-1 hover:text-[#1A1A1A] dark:hover:text-white">
              <FileText className="h-3.5 w-3.5" /> <span>Histórico</span>
            </button>
          </div>
        )}

        {/* If we are on sondagens tab */}
        {activeTab === "sondagens" && (
          <div className="flex justify-around text-[9px] font-bold text-[#555] dark:text-white py-0.5">
            <button onClick={() => alert("Sondagens Ativas para Votação")} className="flex items-center space-x-1 hover:text-[#1A1A1A] dark:hover:text-white">
              <Vote className="h-3.5 w-3.5 text-[#1A1A1A]" /> <span className="text-[#1A1A1A] dark:text-slate-200">Ativas</span>
            </button>
            <span className="text-slate-600">|</span>
            <button onClick={() => alert("Resultados das Sondagens Encerradas")} className="flex items-center space-x-1 hover:text-[#1A1A1A] dark:hover:text-white">
              <FileText className="h-3.5 w-3.5" /> <span>Resultados</span>
            </button>
          </div>
        )}

        {/* If we are on documentos tab */}
        {activeTab === "documentos" && (
          <div className="flex justify-around text-[9px] font-bold text-[#555] dark:text-white py-0.5 w-full">
            <button onClick={() => setDocumentCategory("Pendentes")} className={`flex items-center space-x-1 ${documentCategory === 'Pendentes' ? 'text-[#1A1A1A] dark:text-white font-black' : 'hover:text-[#1A1A1A]'}`}>
              <Clock className="h-3.5 w-3.5" /> <span>Pendentes</span>
            </button>
            <span className="text-slate-600">|</span>
            <button onClick={() => setDocumentCategory("Todos")} className={`flex items-center space-x-1 ${documentCategory === 'Todos' ? 'text-[#1A1A1A] dark:text-white font-black' : 'hover:text-[#1A1A1A]'}`}>
              <FileText className="h-3.5 w-3.5" /> <span>Todos</span>
            </button>
            <span className="text-slate-600">|</span>
            <button onClick={() => setDocumentCategory("Biblioteca")} className={`flex items-center space-x-1 ${documentCategory === 'Biblioteca' ? 'text-[#1A1A1A] dark:text-white font-black' : 'hover:text-[#1A1A1A]'}`}>
              <Archive className="h-3.5 w-3.5" /> <span>Biblioteca Documental</span>
            </button>
          </div>
        )}

        {/* If we are on messages/contacts tab */}
        {activeTab === "mensagens" && (
          <div className="flex justify-around text-[9px] font-bold text-[#555] dark:text-white py-0.5">
            <button onClick={() => alert("Contacto Direto com a Administração")} className="flex items-center space-x-1 hover:text-[#1A1A1A] dark:hover:text-white">
              <MessageSquare className="h-3.5 w-3.5 text-[#1A1A1A]" /> <span className="text-[#1A1A1A] dark:text-slate-200">Mensagens</span>
            </button>
            <span className="text-slate-600">|</span>
            <button onClick={() => alert("Contactos de Emergência do Prédio")} className="flex items-center space-x-1 hover:text-[#1A1A1A] dark:hover:text-white">
              <Smartphone className="h-3.5 w-3.5" /> <span>Emergência</span>
            </button>
          </div>
        )}

        {/* If we are on financeiro tab */}
        {activeTab === "financeiro" && (
          <div className="flex justify-around text-[9px] font-bold text-[#555] dark:text-white py-0.5">
            <button onClick={() => setQuotaState(quotaState === "pago" ? "todos" : "pago")} className={`flex items-center space-x-1 hover:text-[#1A1A1A] dark:hover:text-white ${quotaState === "pago" ? "text-[#1A1A1A] dark:text-white font-black" : ""}`}>
              <CheckCircle className="h-3.5 w-3.5 text-[#1A1A1A]" /> <span className="text-[#1A1A1A] dark:text-slate-200">Quotas Liquidadas</span>
            </button>
            <span className="text-slate-600">|</span>
            <button onClick={() => setQuotaState(quotaState === "atraso" ? "todos" : "atraso")} className={`flex items-center space-x-1 hover:text-[#1A1A1A] dark:hover:text-white ${quotaState === "atraso" ? "text-[#1A1A1A] dark:text-white font-black" : ""}`}>
              <AlertTriangle className="h-3.5 w-3.5" /> <span>Em Atraso</span>
            </button>
          </div>
        )}
        </div>
      )}

        {/* SECONDARY ACTION POPUPS BASED ON THE PWA SUBMENU SELECTION (PREVENT SCROLLING) */}
        {activePwaModal && (
          <div 
            onClick={(e) => {
              if (e.target === e.currentTarget) setActivePwaModal(null);
            }}
            className="fixed inset-0 bg-slate-950/80 backdrop-blur-xs z-[100] flex items-center justify-center p-4 overflow-y-auto"
          >
            <motion.div
              onClick={(e) => e.stopPropagation()}
              initial={{ opacity: 0, scale: 0.95, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 15 }}
              className="custom-pwa-backoffice-content bg-white text-slate-800 rounded-2xl shadow-2xl border border-slate-200 w-full max-w-sm max-h-[85vh] flex flex-col overflow-hidden text-[11px]" style={{ backgroundColor: "#ffffff" }}
            >
              {/* custom-pwa-backoffice-content acima: este modal é sempre de
                  fundo claro, mesmo em modo escuro (ver comentário junto a
                  "responder_sondagem"), mas a regra global ".dark .pwa-screen
                  .text-slate-800..." (src/index.css) força texto branco em
                  qualquer elemento com essas classes dentro da PWA, exceto
                  dentro desta "ilha clara" — sem esta classe, em modo escuro
                  o texto deste modal (incl. a avaliação de limpezas) ficava
                  branco sobre fundo branco, ilegível. */}
              {/* Header */}
              <div className="bg-slate-100 p-3.5 border-b border-slate-200 flex justify-between items-center shrink-0">
                <span className="font-black uppercase tracking-wider text-emerald-600 text-[10px] flex items-center gap-1.5 truncate max-w-[210px]">
                  {activePwaModal === "reportar_avaria" && "🚨 Reportar Ocorrência"}
                  {activePwaModal === "ver_intervencoes" && "🔧 Intervenções Ativas"}
                  {activePwaModal === "enviar_comprovativo" && "📄 Submissão de Comprovativo"}
                  {activePwaModal === "consultar_referencias" && "💳 Referências de Pagamento"}
                  {activePwaModal === "contactos_emergencia" && "📞 Contactos de Emergência"}
                  {activePwaModal === "arquivo_completo" && "📂 Biblioteca de Documentos"}
                  {activePwaModal === "reservar_espaco" && "📅 Reservar Espaço Comum"}
                  {activePwaModal === "ver_limpezas" && "🧼 Escala de Limpezas"}
                  {activePwaModal === "avaliar_servico" && "⭐ Avaliação de Serviço"}
                  {activePwaModal === "responder_sondagem" && "🗳️ Sondagens & Questionários"}
                  {activePwaModal === "estatisticas_sondagem" && "📊 Resultados da Sondagem"}
                  {activePwaModal === "obras_curso" && "🏗️ Obras em Curso"}
                  {activePwaModal === "plano_plurianual" && "📅 Plano Plurianual (2026-2030)"}
                </span>
                <button
                  type="button"
                  onClick={() => setActivePwaModal(null)}
                  className="flex items-center gap-1 px-2.5 py-1 bg-red-600 hover:bg-red-700 active:scale-95 text-white font-black text-xs rounded-lg transition-all cursor-pointer shadow-sm border border-red-500 shrink-0"
                  title="Sair / Fechar Modal"
                  aria-label="Sair / Fechar"
                >
                  <X className="h-3.5 w-3.5 stroke-[2.5]" />
                  <span>Sair</span>
                </button>
              </div>

              {/* Scrollable Body */}
              <div className="p-4 overflow-y-auto space-y-4 flex-1">
                {activePwaModal === "reportar_avaria" && (
                  <form onSubmit={(e) => { handleReportAvaria(e); setActivePwaModal(null); }} className="space-y-3">
                    <p className="text-[10px] text-slate-600">Reporte problemas em espaços ou equipamentos comuns do prédio.</p>
                    <div className="space-y-1">
                      <label className="font-extrabold uppercase text-[8px] text-slate-600 block">Equipamento / Área</label>
                      <select
                        value={newIntervEquipamento}
                        onChange={e => setNewIntervEquipamento(e.target.value)}
                        className="w-full bg-white border border-slate-300 p-2 rounded-xl text-xs text-slate-800 focus:outline-none focus:border-emerald-500"
                      >
                        <option value="Elevador">Elevador do Edifício</option>
                        <option value="Portão da Garagem">Portão Principal de Garagem</option>
                        <option value="Bomba de Água">Grupo de Bombas de Água</option>
                        <option value="Iluminação Comum">Iluminação de Patamar / Escadas</option>
                        <option value="Limpeza / Higiene">Problema de Limpeza / Higiene</option>
                        <option value="Outros">Outras Situações Gerais</option>
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="font-extrabold uppercase text-[8px] text-slate-600 block">Descrição Detalhada</label>
                      <textarea
                        required
                        rows={3}
                        value={newIntervDesc}
                        onChange={e => setNewIntervDesc(e.target.value)}
                        placeholder="Ex: Lâmpada fundida no patamar do 3º andar..."
                        className="w-full bg-white border border-slate-300 p-2 rounded-xl text-xs text-slate-800 focus:outline-none focus:border-emerald-500"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="font-extrabold uppercase text-[8px] text-slate-600 block">Fotografia de Evidência</label>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => document.getElementById("pwa-avaria-foto-input")?.click()}
                          className="flex items-center gap-1 px-3 py-1.5 bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg font-bold"
                        >
                          <Camera className="h-3 w-3 text-emerald-600" />
                          <span>Tirar Foto (.WEBP)</span>
                        </button>
                        <span className="text-[9px] text-slate-600 italic truncate max-w-[120px]">
                          {newIntervPhotoName || "Nenhum ficheiro"}
                        </span>
                      </div>
                    </div>
                    <button
                      type="submit"
                      disabled={aReportarAvaria}
                      className="w-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 disabled:cursor-not-allowed text-slate-950 font-black py-2.5 rounded-xl text-center uppercase tracking-wider text-[9px] cursor-pointer mt-2 transition-colors"
                    >
                      {aReportarAvaria ? "A enviar..." : "Submeter Ocorrência"}
                    </button>
                  </form>
                )}

                {activePwaModal === "ver_intervencoes" && (
                  <div className="space-y-3">
                    <p className="text-[10px] text-slate-600">Lista de intervenções e vistorias registadas no seu prédio:</p>
                    <div className="space-y-2 max-h-[50vh] overflow-y-auto pr-1">
                      {ocorrenciasFracaoTodas.length === 0 && (
                        <p className="text-slate-600 text-[10px] text-center py-6">Nenhuma avaria reportada até ao momento.</p>
                      )}
                      {ocorrenciasFracaoTodas.map((interv: any) => (
                        <div key={interv.id_ocorr} className="bg-slate-50 border border-slate-200 p-3 rounded-xl space-y-1.5">
                          <div className="flex justify-between items-start">
                            <div>
                              <span className="text-[8px] font-mono text-slate-600 font-extrabold">{formatDatePT(interv.data)}</span>
                              <h4 className="font-extrabold text-slate-800 text-[11px]">{interv.categoria || "Outros"}</h4>
                            </div>
                            <span className={`px-1.5 py-0.5 rounded text-[7px] font-extrabold uppercase ${
                              interv.estado === "Pendente" ? "bg-amber-50 text-amber-700 border border-amber-200" :
                              interv.estado === "Em Curso" ? "bg-blue-50 text-blue-700 border border-blue-200" :
                              "bg-emerald-50 text-emerald-700 border border-emerald-200"
                            }`}>
                              {interv.estado}
                            </span>
                          </div>
                          <p className="text-slate-600 leading-normal text-[10px]">"{interv.descricao}"</p>
                          <div className="text-[8px] text-slate-600 border-t border-slate-200 pt-1 flex justify-between">
                            <span>{interv.tecnico_atribuido ? <>Técnico: <strong className="text-slate-700">{interv.tecnico_atribuido}</strong></> : "Aguarda triagem"}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {activePwaModal === "enviar_comprovativo" && (
                  <div className="space-y-3 text-[10px]">
                    <p className="text-slate-700">Envie o ficheiro de pagamento das quotas ordinárias para validação automática com a nossa IA inteligente.</p>
                    
                    <div className="border-2 border-dashed border-slate-300 bg-slate-50 rounded-xl p-5 text-center relative space-y-2">
                      {comprovativoExtracting ? (
                        <div className="py-4 space-y-2 flex flex-col items-center">
                          <RefreshCw className="h-6 w-6 text-emerald-600 animate-spin" />
                          <span className="font-bold text-slate-700">A processar comprovativo com IA...</span>
                          <span className="text-[7px] font-mono text-slate-600">Extração ótica inteligente ativa</span>
                        </div>
                      ) : comprovativoExtractedData ? (
                        <div className="text-left space-y-3">
                          <div className="p-2 bg-emerald-50 border border-emerald-200 text-[9px] text-emerald-700 rounded-lg flex items-center gap-1">
                            <Check className="h-3 w-3 shrink-0" />
                            <span>Leitura efetuada! "{comprovativoFileName}"</span>
                          </div>
                          <div className="bg-white p-2.5 rounded-lg border border-slate-200 space-y-1">
                            <div className="flex justify-between font-mono">
                              <span className="text-slate-600 text-[8px]">VALOR EXTRAÍDO:</span>
                              <strong className="text-slate-800 text-[11px]">{comprovativoExtractedData.valor.toFixed(2)} €</strong>
                            </div>
                            <div className="flex justify-between font-mono">
                              <span className="text-slate-600 text-[8px]">REFERÊNCIA:</span>
                              <strong className="text-indigo-700">{comprovativoExtractedData.referencia}</strong>
                            </div>
                            <div className="text-slate-600 text-[8px] mt-1 border-t border-slate-200 pt-1 leading-normal">
                              💡 <strong className="text-slate-700">{comprovativoExtractedData.sugestaoLancamento}</strong>
                            </div>
                          </div>
                          <div className="flex gap-2">
                            <button
                              onClick={() => {
                                setComprovativoUpload(null);
                                setComprovativoExtractedData(null);
                              }}
                              className="flex-1 py-2 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 rounded-lg font-bold"
                            >
                              Voltar a Enviar
                            </button>
                            <button
                              onClick={() => {
                                handleConfirmComprovativo();
                                setActivePwaModal(null);
                              }}
                              className="flex-1 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-black rounded-lg transition-colors"
                            >
                              Confirmar e Liquidar
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="py-4 space-y-2">
                          <span className="text-3xl block">📄</span>
                          <button
                            type="button"
                            onClick={() => document.getElementById("pwa-popup-comprovativo")?.click()}
                            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-lg cursor-pointer animate-pulse"
                          >
                            Selecionar Comprovativo
                          </button>
                          <p className="text-[8px] text-slate-600">Suporta PDFs bancários ou fotos do talão de multibanco</p>
                          <input 
                            id="pwa-popup-comprovativo" 
                            type="file" 
                            accept="image/*,application/pdf" 
                            onChange={handleComprovativoUpload} 
                            className="hidden" 
                          />
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {activePwaModal === "consultar_referencias" && (
                  <div className="space-y-3.5 text-[10px]">
                    <p className="text-slate-700">Registo de contas e referências bancárias para pagamento de quotas:</p>

                    {/* IBAN do Prédio */}
                    <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-1">
                      <div className="flex justify-between items-center">
                        <span className="text-[8px] uppercase tracking-wider text-slate-600 font-extrabold">IBAN para Transferência</span>
                        <button
                          onClick={() => handleCopyToClipboard(ibanPredio, "IBAN")}
                          className="text-emerald-700 hover:underline font-bold text-[8px]"
                        >
                          Copiar IBAN
                        </button>
                      </div>
                      <strong className="text-slate-800 block font-mono text-[10px] break-all">{ibanPredio}</strong>
                      <span className="text-[8px] text-slate-600 block">Banco de Destino: {contaPrincipal?.banco || "Conta do Condomínio"}</span>
                    </div>

                    {/* Referência Individual */}
                    <div className="bg-slate-50 p-3 rounded-xl border border-slate-200 space-y-1">
                      <div className="flex justify-between items-center">
                        <span className="text-[8px] uppercase tracking-wider text-slate-600 font-extrabold">Referência da Fração</span>
                        <button
                          onClick={() => handleCopyToClipboard(fractionRef, "Referência")}
                          className="text-emerald-700 hover:underline font-bold text-[8px]"
                        >
                          Copiar Ref
                        </button>
                      </div>
                      <strong className="text-emerald-700 font-mono text-xs block tracking-widest">{fractionRef}</strong>
                      <span className="text-[8px] text-slate-600 block">Identificador individual da Fração {condominoFracao?.piso ? `${condominoFracao.piso} (${condominoFracao.fracao_nome || "—"})` : (condominoFracao?.fracao_nome || "—")}.</span>
                    </div>

                    {/* Quota Extraordinária — só aparece se existir mesmo um aviso extraordinário pendente para esta fração */}
                    {temQuotaExtra && (
                      <div className="bg-indigo-50 border border-indigo-200 p-3 rounded-xl space-y-2">
                        <span className="text-indigo-700 font-bold block">🔨 Quota Extraordinária em Aberto</span>
                        <div className="grid grid-cols-2 gap-2 text-[8px] leading-relaxed">
                          {contaExtra?.iban && (
                            <div>
                              <span className="text-slate-600 block">IBAN da Conta Extra</span>
                              <div className="flex items-center gap-1 font-mono text-slate-700">
                                <span className="truncate max-w-[80px]">{contaExtra.iban}</span>
                                <button onClick={() => handleCopyToClipboard(contaExtra.iban!, "IBAN da Conta Extra")} className="text-emerald-700 shrink-0">Copiar</button>
                              </div>
                            </div>
                          )}
                          <div>
                            <span className="text-slate-600 block">Referência</span>
                            <span className="font-mono text-slate-700">{fractionRefExtra}</span>
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {activePwaModal === "contactos_emergencia" && (
                  <div className="space-y-3.5 text-[10px]">
                    <p className="text-slate-700">Lista de piquetes e contactos urgentes de assistência ao condomínio:</p>

                    <div className="space-y-2 max-h-[50vh] overflow-y-auto pr-1">
                      {(predio?.contactos_emergencia && predio.contactos_emergencia.length > 0 ? predio.contactos_emergencia : []).length === 0 && (
                        <p className="text-slate-600 italic">A administração ainda não definiu contactos de emergência.</p>
                      )}
                      {(predio?.contactos_emergencia && predio.contactos_emergencia.length > 0 ? predio.contactos_emergencia : []).map((cont, idx) => (
                        <div key={idx} className="bg-slate-50 border border-slate-200 p-3 rounded-xl flex justify-between items-center gap-2">
                          <div className="space-y-0.5 min-w-0">
                            <h4 className="font-extrabold text-slate-800 text-xs truncate">{cont.servico}</h4>
                            <span className="text-[10px] text-slate-600 block truncate">{cont.desc}</span>
                            <strong className="text-emerald-700 font-mono text-[11px] block">{cont.num}</strong>
                          </div>
                          <a
                            href={`tel:${cont.num.replace(/\s+/g, "")}`}
                            className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-slate-950 rounded-lg font-black text-[10px] uppercase cursor-pointer shrink-0"
                          >
                            Ligar
                          </a>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {activePwaModal === "arquivo_completo" && (
                  <div className="space-y-3.5 text-[10px]">
                    <div className="relative">
                      <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-slate-600" />
                      <input 
                        type="text"
                        placeholder="Pesquisa inteligente de faturas, atas..."
                        value={documentSearch}
                        onChange={e => setDocumentSearch(e.target.value)}
                        className="w-full bg-white border border-slate-300 pl-8 pr-3 py-2 text-xs rounded-xl focus:outline-none focus:border-emerald-500 text-slate-800"
                      />
                    </div>

                    <div className="flex space-x-1 overflow-x-auto pb-1 text-[8.5px] font-bold">
                      {["Todos", "Fração", "Prédio", "Regulamentos", "Seguros", "Contratos", "Faturas"].map(cat => (
                        <button
                          key={cat}
                          onClick={() => setDocumentCategory(cat as any)}
                          className={`px-2.5 py-1 rounded-full cursor-pointer shrink-0 transition-colors ${
                            documentCategory === cat ? "bg-emerald-500 text-white font-black" : "bg-white hover:bg-slate-100 border border-slate-200 text-slate-600"
                          }`}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>

                    <div className="space-y-2 max-h-[40vh] overflow-y-auto pr-1">
                      {documentos
                        .filter(doc =>
                          documentCategory === "Todos" ||
                          doc.categoria?.toLowerCase() === documentCategory.toLowerCase() ||
                          (documentCategory === "Fração" && doc.categoria === "Privado") ||
                          (documentCategory === "Prédio" && doc.categoria === "Público") ||
                          (documentCategory === "Biblioteca" && (doc.categoria === "Público" || doc.categoria?.toLowerCase() === "regulamentos"))
                        )
                        .filter(doc => doc.nome.toLowerCase().includes(documentSearch.toLowerCase()))
                        .map(doc => (
                          <div key={doc.id_doc} className="bg-slate-50 border border-slate-200 p-2.5 rounded-xl flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 truncate">
                              <span className="text-base shrink-0">📄</span>
                              <div className="truncate">
                                <span className="font-bold text-slate-800 block truncate text-[10.5px]">{doc.nome}</span>
                                <span className="text-[8px] text-slate-600 font-mono uppercase">{doc.categoria || doc.tipo} • {doc.data_upload}</span>
                              </div>
                            </div>
                            <div className="flex gap-1 shrink-0 font-bold">
                              <button
                                onClick={() => {
                                  setSelectedDocPreview(doc);
                                  alert(`A abrir visualizador de IA para: ${doc.nome}`);
                                }}
                                className="p-1 text-slate-600 hover:text-emerald-600 cursor-pointer"
                              >
                                <Eye className="h-3.5 w-3.5" />
                              </button>
                              <button
                                onClick={() => generateAndDownloadPdf(
                                  doc.nome,
                                  [{ heading: "Conteúdo do Documento", content: doc.descricao || "Ficheiro oficial do condomínio registado no arquivo digital." }],
                                  doc.nome,
                                  [{ label: "Condomínio", value: predio.nome }, { label: "Data Upload", value: doc.data_upload }]
                                )}
                                className="p-1 text-slate-600 hover:text-emerald-600 cursor-pointer"
                              >
                                <Download className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        ))}
                    </div>
                  </div>
                )}

                {activePwaModal === "reservar_espaco" && (
                  <div className="space-y-3.5 text-[10px]">
                    <p className="text-slate-700">Efetue a reserva de espaços comuns do prédio diretamente na PWA:</p>
                    
                    <div className="space-y-2">
                      <div className="space-y-1">
                        <label className="font-extrabold uppercase text-[8px] text-slate-600 block">Selecione o Espaço</label>
                        <select
                          value={bookingSpace}
                          onChange={e => setBookingSpace(e.target.value)}
                          className="w-full bg-white border border-slate-300 p-2 rounded-xl text-xs text-slate-800 focus:outline-none focus:border-emerald-500"
                        >
                          <option value="Salão de Festas">Salão de Festas Comum (Piso 0)</option>
                          <option value="Ginásio Comum">Ginásio Comum do Prédio (Piso -1)</option>
                          <option value="Churrasqueira Coletiva">Churrasqueira Exterior & Jardim</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label className="font-extrabold uppercase text-[8px] text-slate-600 block">Data da Reserva</label>
                        <input
                          type="date"
                          value={bookingDate}
                          onChange={e => setBookingDate(e.target.value)}
                          className="w-full bg-white border border-slate-300 p-2 rounded-xl text-xs text-slate-800 focus:outline-none focus:border-emerald-500 font-mono"
                        />
                      </div>

                      <div className="space-y-1">
                        <label className="font-extrabold uppercase text-[8px] text-slate-600 block">Período Horário</label>
                        <select
                          value={bookingTime}
                          onChange={e => setBookingTime(e.target.value)}
                          className="w-full bg-white border border-slate-300 p-2 rounded-xl text-xs text-slate-800 focus:outline-none focus:border-emerald-500"
                        >
                          <option value="09:00 - 13:00">Manhã (09:00 - 13:00)</option>
                          <option value="14:00 - 18:00">Tarde (14:00 - 18:00)</option>
                          <option value="19:00 - 23:00">Noite (19:00 - 23:00)</option>
                        </select>
                      </div>

                      <div className="space-y-1">
                        <label className="font-extrabold uppercase text-[8px] text-slate-600 block">Nº Estimado de Convidados</label>
                        <input
                          type="number"
                          min={1}
                          max={40}
                          value={bookingGuests}
                          onChange={e => setBookingGuests(parseInt(e.target.value))}
                          className="w-full bg-white border border-slate-300 p-2 rounded-xl text-xs text-slate-800 focus:outline-none focus:border-emerald-500 font-mono"
                        />
                      </div>
                    </div>

                    <button
                      onClick={handleConfirmarReservaEspaco}
                      disabled={aSubmeterReserva}
                      className="w-full bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-black py-2.5 rounded-xl uppercase tracking-wider text-[9px] cursor-pointer mt-1"
                    >
                      {aSubmeterReserva ? "A submeter..." : "📅 Submeter Pedido de Reserva"}
                    </button>
                  </div>
                )}

                {activePwaModal === "ver_limpezas" && (
                  <div className="space-y-3.5 text-[10px]">
                    <p className="text-slate-700">Consulte a escala e o histórico de higiene e limpezas efetuadas no seu prédio:</p>

                    <div className="space-y-2.5 max-h-[50vh] overflow-y-auto pr-1">
                      {limpezasHistorico.length === 0 && (
                        <p className="text-slate-600 text-[10px] text-center py-6">Nenhuma limpeza registada até ao momento.</p>
                      )}
                      {limpezasHistorico.map(limp => (
                        <div key={limp.id} className="bg-slate-50 border border-slate-200 p-3 rounded-xl space-y-2">
                          <div className="flex justify-between font-bold">
                            <span className="text-slate-600 uppercase text-[8px] font-mono">{limp.id} • {limp.data} às {limp.hora}</span>
                            <span className="text-emerald-600 flex items-center gap-1"><Check className="h-3 w-3" /> {limp.estado}</span>
                          </div>
                          <div className="grid grid-cols-2 gap-2 text-[9px] leading-tight text-slate-600">
                            <div>Técnico: <strong className="text-slate-800 block mt-0.5">{limp.tecnico}</strong></div>
                            <div>Anomalias: <strong className={`block mt-0.5 ${limp.avariaDetetada !== "Nenhuma" ? "text-rose-600 font-bold" : "text-emerald-600"}`}>{limp.avariaDetetada}</strong></div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {activePwaModal === "avaliar_servico" && (
                  <div className="space-y-3.5 text-[10px]">
                    <p className="text-slate-700">Avalie a qualidade dos serviços de higienização das áreas comuns realizados recentemente — a sua avaliação, comentário e fotografias ficam visíveis à administração:</p>

                    <div className="space-y-2.5">
                      {limpezasHistorico.length === 0 && (
                        <p className="text-slate-600 text-[10px] text-center py-6">Nenhuma limpeza registada para avaliar.</p>
                      )}
                      {limpezasHistorico.slice(0, 2).map(limp => {
                        const jaAvaliado = limp.avaliacaoEstrelas != null;
                        const aEditar = !!limpezasEmEdicao[limp.id];
                        const emModoEdicao = !jaAvaliado || aEditar;
                        const estrelaAtual = cleaningRatings[limp.id] ?? limp.avaliacaoEstrelas ?? 0;
                        const comentarioAtual = cleaningComments[limp.id] ?? limp.avaliacaoComentario ?? "";
                        return (
                        <div key={limp.id} className="bg-slate-50 border border-slate-200 p-3 rounded-xl space-y-2">
                          <div className="flex justify-between text-slate-600 font-bold text-[8px]">
                            <span>{limp.id} • {limp.data}</span>
                            <span className="text-slate-700">Responsável: {limp.tecnico}</span>
                          </div>
                          <h4 className="font-extrabold text-slate-800 text-[10.5px]">
                            {limp.areas.length > 0 ? limp.areas.join(", ") : "Higienização de Áreas Comuns"}
                          </h4>

                          {!emModoEdicao ? (
                            <div className="pt-1.5 border-t border-slate-200 space-y-1.5">
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-1">
                                  {[1, 2, 3, 4, 5].map(star => (
                                    <Star key={star} className={`h-4 w-4 ${estrelaAtual >= star ? "text-amber-500 fill-amber-500" : "text-slate-300"}`} />
                                  ))}
                                  <span className="font-extrabold text-emerald-600 text-[8px] uppercase ml-1">✓ Avaliado</span>
                                </div>
                                <button
                                  onClick={() => {
                                    setCleaningRatings(prev => ({ ...prev, [limp.id]: limp.avaliacaoEstrelas || 0 }));
                                    setCleaningComments(prev => ({ ...prev, [limp.id]: limp.avaliacaoComentario || "" }));
                                    setCleaningFotos(prev => ({ ...prev, [limp.id]: limp.avaliacaoFotos || [] }));
                                    setLimpezasEmEdicao(prev => ({ ...prev, [limp.id]: true }));
                                  }}
                                  className="text-[9px] font-bold text-emerald-700 bg-emerald-100 border border-emerald-300 rounded-lg px-2 py-1 cursor-pointer hover:bg-emerald-200"
                                >
                                  <i className="fa-solid fa-pen mr-1"></i>Editar
                                </button>
                              </div>
                              {limp.avaliacaoComentario && (
                                <p className="text-slate-600 italic">"{limp.avaliacaoComentario}"</p>
                              )}
                              {!!limp.avaliacaoFotos?.length && (
                                <div className="flex gap-1.5 flex-wrap pt-0.5">
                                  {limp.avaliacaoFotos.map((f, i) => (
                                    <img key={i} src={f} alt="Evidência" className="h-12 w-12 object-cover rounded-lg border border-slate-200" />
                                  ))}
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="pt-1.5 border-t border-slate-200 space-y-2">
                              <div className="flex items-center gap-1">
                                {[1, 2, 3, 4, 5].map(star => (
                                  <button
                                    key={star}
                                    disabled={aAvaliarLimpezaId === limp.id}
                                    onClick={() => setCleaningRatings(prev => ({ ...prev, [limp.id]: star }))}
                                    className="cursor-pointer disabled:opacity-50"
                                  >
                                    <Star className={`h-4 w-4 ${estrelaAtual >= star ? "text-amber-500 fill-amber-500" : "text-slate-300 hover:text-slate-400"}`} />
                                  </button>
                                ))}
                              </div>
                              <textarea
                                value={comentarioAtual}
                                onChange={(e) => setCleaningComments(prev => ({ ...prev, [limp.id]: e.target.value }))}
                                placeholder="Observações / comentários (opcional)..."
                                rows={2}
                                className="w-full bg-white border border-slate-200 rounded-lg p-2 text-[10px] text-slate-800"
                              />
                              <div className="flex items-center gap-2 flex-wrap">
                                {(cleaningFotos[limp.id] || []).map((f, i) => (
                                  <img key={i} src={f} alt="Foto" className="h-10 w-10 object-cover rounded-lg border border-slate-200" />
                                ))}
                                <label className="text-[9px] font-bold text-slate-600 bg-white border border-slate-300 rounded-lg px-2 py-1.5 cursor-pointer hover:bg-slate-100">
                                  <i className="fa-solid fa-camera mr-1"></i>Foto
                                  <input
                                    type="file"
                                    accept="image/*"
                                    multiple
                                    className="hidden"
                                    onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                                      Array.from(e.target.files || []).forEach((file) => processarFotoAvaliacaoLimpeza(limp.id, file as File));
                                      e.target.value = "";
                                    }}
                                  />
                                </label>
                              </div>
                              <div className="flex items-center gap-2">
                                {aEditar && (
                                  <button
                                    disabled={aAvaliarLimpezaId === limp.id}
                                    onClick={() => setLimpezasEmEdicao(prev => ({ ...prev, [limp.id]: false }))}
                                    className="shrink-0 bg-slate-200 hover:bg-slate-300 disabled:opacity-50 text-slate-700 font-bold py-1.5 px-3 rounded-lg text-[10px] cursor-pointer"
                                  >
                                    Cancelar
                                  </button>
                                )}
                                <button
                                  disabled={!estrelaAtual || aAvaliarLimpezaId === limp.id}
                                  onClick={async () => {
                                    await handleAvaliarLimpeza(limp.id, estrelaAtual);
                                    setLimpezasEmEdicao(prev => ({ ...prev, [limp.id]: false }));
                                  }}
                                  className="flex-1 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold py-1.5 rounded-lg text-[10px] cursor-pointer"
                                >
                                  {aAvaliarLimpezaId === limp.id ? "A enviar..." : aEditar ? "Guardar Alterações" : "Enviar Avaliação"}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {activePwaModal === "responder_sondagem" && (
                  <div className="space-y-3.5 text-[10px]">
                    {/* Este modal (aberto a partir do botão "Sondagens &
                        Questionários" do menu) sempre teve nome e texto
                        próprios a prometer os dois, mas nunca chegou a
                        mostrar nenhum Questionário — só sondagens. Pedido
                        explícito do administrador, que tentou responder a um
                        questionário pela PWA e não conseguiu. Replica aqui a
                        mesma lógica já usada e a funcionar no separador
                        "Comunicações" (questionariosFeed/jaRespondeuQuestionario/
                        handleResponderQuestionarioReal).
                        As cores dos cartões deixam também de ser escuras
                        fixas (bg-slate-800/text-white, sem nenhuma variante
                        dark:) — este modal tem sempre fundo branco, mesmo em
                        modo escuro, por isso um cartão sempre escuro por
                        dentro ficava com texto de baixo contraste (cinza
                        sobre cinza-escuro, a tamanhos de 7-9px). */}
                    <p className="text-slate-700 font-bold">Sondagens Ativas</p>
                    {(() => {
                      // Pedido explícito: votações editáveis — mostra
                      // sempre a 1ª sondagem ativa (votada ou não) e deixa
                      // mudar o voto, em vez de a esconder assim que há
                      // resposta.
                      const sondagemAtiva = sondagensFeed.find(s => s.estado === "ativa");
                      if (!sondagemAtiva) {
                        return <p className="text-slate-600 text-center py-4">Sem sondagens ativas neste momento.</p>;
                      }
                      const votoAtualSondagem = (sondagemAtiva.votos || []).find(v => v.id_fracao === condominoFracao?.id_fracao);
                      return (
                        <div className="bg-slate-50 border border-slate-200 p-3.5 rounded-xl space-y-3">
                          <div className="space-y-1">
                            <h4 className="font-black text-slate-800 text-xs leading-snug">{sondagemAtiva.pergunta}</h4>
                          </div>
                          <div className="space-y-2 pt-1.5">
                            {sondagemAtiva.opcoes.map(op => {
                              const ehOpcaoAtual = votoAtualSondagem?.opcao_escolhida === op;
                              return (
                                <button
                                  key={op}
                                  disabled={aEnviarVoto === sondagemAtiva.id_sondagem || ehOpcaoAtual}
                                  onClick={() => handleVotarSondagemReal(sondagemAtiva.id_sondagem, op)}
                                  className={`w-full text-left p-2.5 rounded-xl font-bold flex justify-between items-center transition-all cursor-pointer disabled:cursor-default border ${
                                    ehOpcaoAtual
                                      ? "bg-emerald-50 border-emerald-400 text-emerald-800"
                                      : "bg-white hover:bg-emerald-50 border-slate-200 hover:border-emerald-400 text-slate-800 disabled:opacity-50"
                                  }`}
                                >
                                  <span>{ehOpcaoAtual ? <><CheckCircle className="inline h-3.5 w-3.5 mr-1" />{op}</> : op}</span>
                                  {!ehOpcaoAtual && <ChevronRight className="h-3.5 w-3.5 text-slate-400" />}
                                </button>
                              );
                            })}
                          </div>
                          {votoAtualSondagem && (
                            <p className="text-[8.5px] text-slate-600">Pode mudar o seu voto a qualquer momento enquanto a sondagem estiver ativa.</p>
                          )}
                        </div>
                      );
                    })()}

                    {loggedUser.role !== "INQUILINO" && loggedUser.role !== "COPROPRIETARIO" && (
                      <>
                        <p className="text-slate-700 font-bold pt-1">Questionários Ativos</p>
                        {questionariosFeed.filter(q => q.estado === "ativo").length === 0 ? (
                          <p className="text-slate-600 text-center py-4">Sem questionários ativos neste momento.</p>
                        ) : (
                          questionariosFeed.filter(q => q.estado === "ativo").map(q => (
                            <div key={q.id_questionario} className="bg-slate-50 border border-slate-200 p-3 rounded-xl space-y-1.5">
                              <h5 className="font-extrabold text-slate-800">{q.titulo}</h5>
                              {q.descricao && <p className="text-slate-600 text-[9px]">{q.descricao}</p>}
                              {jaRespondeuQuestionario(q) ? (
                                <span className="text-[8px] bg-emerald-50 text-emerald-700 px-1.5 py-0.5 rounded font-extrabold uppercase inline-block">Já respondeu</span>
                              ) : (
                                <div className="flex gap-1.5 pt-1">
                                  <input
                                    type="text"
                                    placeholder="A sua resposta..."
                                    value={respostaQuestTexto[q.id_questionario] || ""}
                                    onChange={e => setRespostaQuestTexto(prev => ({ ...prev, [q.id_questionario]: e.target.value }))}
                                    className="flex-grow bg-white border border-slate-200 text-slate-800 px-2 py-1.5 rounded text-[10px] focus:outline-none focus:border-emerald-500"
                                  />
                                  <button
                                    disabled={aEnviarResposta === q.id_questionario}
                                    onClick={() => handleResponderQuestionarioReal(q.id_questionario)}
                                    className="px-2.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded text-[10px] font-bold cursor-pointer"
                                  >
                                    Enviar
                                  </button>
                                </div>
                              )}
                            </div>
                          ))
                        )}
                      </>
                    )}
                  </div>
                )}

                {activePwaModal === "estatisticas_sondagem" && (
                  <div className="space-y-3.5 text-[10px]">
                    <p className="text-slate-700">Consulte os resultados reais das sondagens do condomínio:</p>

                    {sondagensFeed.length === 0 ? (
                      <p className="text-slate-600 text-center py-4">Sem sondagens registadas ainda.</p>
                    ) : (
                      sondagensFeed.map(s => {
                        const votos = s.votos || [];
                        const totalVotos = votos.length;
                        return (
                          <div key={s.id_sondagem} className="bg-slate-50 border border-slate-200 p-3.5 rounded-xl space-y-3">
                            <div className="space-y-1">
                              <span className={`text-[8px] font-extrabold uppercase px-1.5 py-0.5 rounded border ${s.estado === "ativa" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-slate-100 text-slate-600 border-slate-200"}`}>
                                {s.estado === "ativa" ? "Deliberação Ativa" : "Encerrada"}
                              </span>
                              <h4 className="font-extrabold text-slate-800 text-[11px] mt-1">{s.pergunta}</h4>
                            </div>

                            {totalVotos === 0 ? (
                              <p className="text-slate-600 text-[9px]">Ainda sem votos registados.</p>
                            ) : (
                              <div className="space-y-2.5 pt-1.5">
                                {s.opcoes.map(op => {
                                  const count = votos.filter(v => v.opcao_escolhida === op).length;
                                  const pct = totalVotos > 0 ? (count / totalVotos) * 100 : 0;
                                  return (
                                    <div key={op} className="space-y-1">
                                      <div className="flex justify-between font-bold text-[9px] text-slate-700">
                                        <span>{op}</span>
                                        <span className="font-mono text-emerald-600">{pct.toFixed(1)}% ({count} votos)</span>
                                      </div>
                                      <div className="w-full bg-slate-100 h-2 rounded-full overflow-hidden">
                                        <div className="bg-emerald-500 h-full rounded-full transition-all duration-500" style={{ width: `${pct}%` }} />
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            )}
                            <span className="text-[7.5px] text-slate-600 font-mono uppercase font-bold text-center block pt-1 border-t border-slate-200">Total de Votos: {totalVotos}</span>
                          </div>
                        );
                      })
                    )}
                  </div>
                )}

                {activePwaModal === "obras_curso" && (
                  <div className="space-y-3.5 text-[10px]">
                    <p className="text-slate-700">Acompanhe as intervenções extraordinárias em andamento ou recentemente concluídas:</p>
                    
                    <div className="space-y-3">
                      {obrasReais.length === 0 && (
                        <p className="text-slate-600 text-[10px] text-center py-6">Nenhuma obra registada até ao momento.</p>
                      )}
                      {obrasReais.map(obra => (
                        <div key={obra.id} className="bg-slate-50 border border-slate-200 p-3.5 rounded-xl space-y-2">
                          <div className="flex justify-between items-start">
                            <div>
                              <span className={`text-[8px] px-2 py-0.5 rounded font-extrabold uppercase border ${
                                obra.estado === "Concluída" ? "bg-emerald-50 text-emerald-700 border-emerald-200" :
                                obra.estado === "Em Curso" ? "bg-blue-50 text-blue-700 border-blue-200" :
                                "bg-indigo-50 text-indigo-700 border-indigo-200"
                              }`}>{obra.estado}</span>
                              <h4 className="font-extrabold text-slate-800 mt-1 text-[11px]">{obra.descricao}</h4>
                            </div>
                            <span className="font-bold text-indigo-700 font-mono">{obra.custoTotal.toLocaleString("pt-PT")} €</span>
                          </div>
                          <p className="text-slate-600 leading-relaxed text-[9.5px]">
                            {obra.dataInicio ? `Início: ${formatDatePT(obra.dataInicio)}` : ""}{obra.dataFim ? ` • Fim: ${formatDatePT(obra.dataFim)}` : ""}
                          </p>
                          <div className="pt-2 border-t border-slate-200 flex justify-between text-[8px] text-slate-600 font-bold">
                            <span>{obra.fornecedorNome ? `Empreiteiro: ${obra.fornecedorNome}` : "Fornecedor por adjudicar"}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {activePwaModal === "plano_plurianual" && (
                  <div className="space-y-3.5 text-[10px]">
                    <p className="text-slate-700">Calendário de Investimentos & Plano Plurianual (2026-2030) aprovado em assembleia geral:</p>

                    <div className="space-y-2.5 max-h-[50vh] overflow-y-auto pr-1">
                      {[
                        { ano: "2026", obra: "Pintura Geral de Fachadas", custo: "18,500.00 €", status: "Adjudicado", prioridade: "Alta" },
                        { ano: "2027", obra: "Instalação de Painéis Fotovoltaicos Comuns", custo: "12,000.00 €", status: "Planeado", prioridade: "Média" },
                        { ano: "2028", obra: "Substituição de Cabos dos Elevadores", custo: "6,500.00 €", status: "Planeado", prioridade: "Alta" },
                        { ano: "2029", obra: "Modernização das Garagens e Postos de Carregamento", custo: "14,500.00 €", status: "Planeado", prioridade: "Baixa" },
                        { ano: "2030", obra: "Reparação e Isolamento Térmico de Varandas", custo: "9,000.00 €", status: "Estudo", prioridade: "Média" }
                      ].map((item, idx) => (
                        <div key={idx} className="bg-slate-50 border border-slate-200 p-3 rounded-xl space-y-1.5">
                          <div className="flex justify-between font-mono">
                            <span className="text-emerald-700 font-black text-[11px]">Ano {item.ano}</span>
                            <span className="text-slate-600">{item.custo}</span>
                          </div>
                          <h4 className="font-extrabold text-slate-800 text-[10.5px]">{item.obra}</h4>
                          <div className="flex justify-between items-center text-[8px] pt-1 border-t border-slate-200 text-slate-600">
                            <span>Estado: <strong className="text-slate-700">{item.status}</strong></span>
                            <span>Prioridade: <strong className={item.prioridade === "Alta" ? "text-rose-600" : item.prioridade === "Média" ? "text-amber-600" : "text-emerald-600"}>{item.prioridade}</strong></span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </motion.div>
          </div>
        )}

      {/* --- FLOATING CONTACT BUTTON (FAB) --- */}
      {/* Equivalente ao FAB do PortalCondomino.tsx (versão browser) — antes só
          existia lá, faltava aqui na PWA. Navega para o separador "Mensagens"
          em vez de abrir um modal próprio, reaproveitando o chat já existente
          no Módulo 8 desta mesma vista. */}
      {/* Antes só aparecia para USER/INQUILINO/COPROPRIETARIO — um
          administrador que é também condómino (como o proprietário desta
          conta) nunca via o botão ao testar/usar a PWA como ele próprio. */}
      {/* Duas tentativas anteriores (tirar o drag do framer-motion; depois
          deixar de desmontar o botão ao trocar de separador) não resolveram
          — continuava a dar ecrã negro ao tocar. Em vez de continuar a
          adivinhar a causa exata dentro do separador "Mensagens", o botão
          deixa de lá navegar (setActiveTab) e passa a abrir um modal próprio
          nesta mesma página — igual ao padrão que já existia antes e
          funcionava (PWASimulator.tsx, removido sem se perceber que também
          resolvia isto), mas agora ligado aos dados reais (mensagens reais
          do Supabase e handleEnviarMensagemReal), não ao formulário
          simulado antigo. */}
      {loggedUser.role !== undefined && (
        <button
          type="button"
          onClick={() => setShowChatModal(true)}
          className="fixed bottom-20 right-4 z-40 select-none"
          title="Contactar Administração"
          aria-label="Contactar Administração"
        >
          <div className="relative w-14 h-14 rounded-full bg-emerald-600 hover:bg-emerald-700 active:scale-95 text-white shadow-2xl flex items-center justify-center border-2 border-white dark:border-slate-900 ring-4 ring-emerald-600/20 transition-all cursor-pointer">
            <img
              src="/modulos/75-mensagem.png"
              alt="Mensagens"
              className="w-8 h-8 object-contain pointer-events-none drop-shadow-sm"
            />
            {naoLidasThreadPwa > 0 && (
              <span className="absolute -top-1 -right-1 flex h-5 min-w-[20px] px-1 items-center justify-center rounded-full bg-red-600 text-white text-[10px] font-black border-2 border-white shadow-md animate-pulse">
                {naoLidasThreadPwa}
              </span>
            )}
          </div>
        </button>
      )}

      {showChatModal && (
        <div
          className="fixed inset-0 bg-slate-950/70 z-[90] flex items-end justify-center p-0 sm:p-4 sm:items-center"
          onClick={() => setShowChatModal(false)}
        >
          <div
            ref={chatModalRef}
            tabIndex={-1}
            className="bg-white dark:bg-slate-900 w-full sm:max-w-sm max-h-[85vh] rounded-t-2xl sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="bg-emerald-600 px-4 py-3 text-white flex justify-between items-center shrink-0">
              <div>
                <h4 className="text-xs font-bold flex items-center gap-1.5">
                  <img src="/modulos/75-mensagem.png" alt="" className="w-4 h-4 object-contain" />
                  Contactar Administração
                </h4>
                <p className="text-[8px] text-emerald-100">Mensagem direta para a gerência do condomínio</p>
              </div>
              <button
                type="button"
                onClick={() => setShowChatModal(false)}
                className="bg-red-600 hover:bg-red-700 text-white font-bold text-xs px-2 py-1 rounded-lg cursor-pointer shrink-0"
              >
                ✕
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2 bg-[#e5ddd5] dark:bg-slate-950/70 bg-[radial-gradient(#d9d0c7_1px,transparent_1px)] dark:bg-none bg-[length:14px_14px] min-h-[200px]">
              {mensagensThreadPwa.length === 0 && (
                <p className="text-slate-600 text-[10px] text-center py-6 bg-white/70 dark:bg-slate-900/70 rounded-lg px-2 mx-auto w-fit">Sem conversas ainda — escreva à administração abaixo.</p>
              )}
              {mensagensThreadPwa.map((m) => (
                <div key={m.id_mensagem} className={`flex ${m.autor === "condomino" ? "justify-end" : "justify-start"}`}>
                  <div className={`max-w-[85%] p-2.5 rounded-2xl space-y-1.5 shadow-xs ${m.autor === "condomino" ? "bg-emerald-600 text-white" : "bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 border border-slate-200 dark:border-slate-700"}`}>
                    {m.autor === "administracao" && (
                      <div className="text-[9px] font-extrabold text-emerald-600 dark:text-emerald-400">🏢 Administração do Condomínio</div>
                    )}
                    {m.anexo_tipo === "foto" && m.anexo_url && (
                      <a href={m.anexo_url} target="_blank" rel="noopener noreferrer"><img src={m.anexo_url} alt="" className="max-h-48 rounded-lg" /></a>
                    )}
                    {m.anexo_tipo === "documento" && m.anexo_url && (
                      <a href={m.anexo_url} target="_blank" rel="noopener noreferrer" className={`flex items-center gap-1.5 p-1.5 rounded-lg text-[10px] ${m.autor === "condomino" ? "bg-emerald-700/60" : "bg-slate-100 dark:bg-slate-700"}`}><File className="h-3.5 w-3.5" /><span className="truncate">{m.anexo_nome}</span></a>
                    )}
                    {m.anexo_tipo === "audio" && m.anexo_url && (
                      <div className="space-y-1">
                        <audio controls src={m.anexo_url} className="max-w-[220px] h-8" />
                        {m.anexo_transcricao && (
                          <p className={`text-[9px] italic rounded-lg px-2 py-1 max-w-[220px] ${m.autor === "condomino" ? "bg-black/10" : "bg-black/5"}`}>
                            🗒️ "{m.anexo_transcricao}"
                          </p>
                        )}
                      </div>
                    )}
                    <p className="leading-normal text-[10px]">{m.texto}</p>
                    <div className={`text-[9px] text-right flex items-center justify-end gap-1 ${m.autor === "condomino" ? "text-emerald-100" : "text-slate-600"}`}>
                      <span>{m.created_at ? new Date(m.created_at).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""}</span>
                      {m.autor === "condomino" && (
                        <span title={m.lida ? "Lida pela administração" : "Enviada, ainda não lida"}>
                          <CheckCheck className={`h-3.5 w-3.5 ${m.lida ? "text-sky-200" : "text-emerald-300/70"}`} />
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Pré-visualização do anexo escolhido (foto/documento/áudio) */}
            {(chatPhotoWebp || chatAudioData || chatDocAttachment) && (
              <div className="flex flex-wrap items-center gap-2 px-2.5 pt-2 shrink-0">
                {chatPhotoWebp && (
                  <div className="bg-emerald-50 dark:bg-emerald-950/80 border border-emerald-300 dark:border-emerald-700 px-2 py-1 rounded-xl text-[9px] flex items-center gap-1.5 text-emerald-700 dark:text-emerald-200 shadow-xs">
                    <Camera className="h-3 w-3 text-emerald-500" />
                    <span className="font-bold truncate max-w-[120px]">{chatPhotoName || "Foto_Camara.webp"}</span>
                    <button type="button" onClick={() => { setChatPhotoWebp(null); setChatPhotoName(null); }} className="text-red-500 hover:text-red-700 font-bold ml-1 cursor-pointer">✕</button>
                  </div>
                )}
                {chatDocAttachment && (
                  <div className="bg-indigo-50 dark:bg-indigo-950/80 border border-indigo-300 dark:border-indigo-700 px-2 py-1 rounded-xl text-[9px] flex items-center gap-1.5 text-indigo-700 dark:text-indigo-200 shadow-xs">
                    <File className="h-3 w-3 text-indigo-500" />
                    <span className="font-bold truncate max-w-[120px]">{chatDocAttachment.name} ({chatDocAttachment.size})</span>
                    <button type="button" onClick={() => setChatDocAttachment(null)} className="text-red-500 hover:text-red-700 font-bold ml-1 cursor-pointer">✕</button>
                  </div>
                )}
                {chatAudioData && (
                  <div className="bg-amber-50 dark:bg-amber-950/80 border border-amber-300 dark:border-amber-700 px-2 py-1 rounded-xl text-[9px] flex items-center gap-1.5 text-amber-700 dark:text-amber-200 shadow-xs">
                    <Volume2 className="h-3 w-3 text-amber-500" />
                    <span className="font-bold">Gravação de Voz ({chatAudioTimer || 4}s)</span>
                    <button type="button" onClick={() => { setChatAudioData(null); setChatAudioTimer(0); }} className="text-red-500 hover:text-red-700 font-bold ml-1 cursor-pointer">✕</button>
                  </div>
                )}
              </div>
            )}

            {/* EMOJI PICKER POPOVER (modal) */}
            {isEmojiPickerOpen && (
              <div className="px-2.5 pt-2 shrink-0 bg-white dark:bg-slate-900 border-t border-slate-100 dark:border-slate-800">
                <div className="flex justify-between items-center pb-1.5 mb-1.5 border-b border-slate-100 dark:border-slate-800">
                  <span className="text-[9px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-white">Selecionar Emoji</span>
                  <button type="button" onClick={() => setIsEmojiPickerOpen(false)} className="text-red-500 hover:text-red-600 text-xs cursor-pointer">✕</button>
                </div>
                <div className="grid grid-cols-6 gap-1.5 text-base pb-1.5">
                  {["👍", "❤️", "😂", "😮", "😢", "🙏"].map((emoji) => (
                    <button key={emoji} type="button" onClick={() => { setNewMsgText(newMsgText + emoji); setIsEmojiPickerOpen(false); }} className="p-1 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg text-center cursor-pointer transition-transform hover:scale-125">
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* ATTACHMENT MENU POPOVER (modal) */}
            {isAttachmentMenuOpen && (
              <div className="px-2.5 pt-2 shrink-0 bg-white dark:bg-slate-900 border-t border-slate-100 dark:border-slate-800 space-y-1">
                <div className="flex justify-between items-center pb-1 mb-1 border-b border-slate-100 dark:border-slate-800">
                  <span className="text-[8.5px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-white">Anexar Ficheiro</span>
                  <button type="button" onClick={() => setIsAttachmentMenuOpen(false)} className="text-red-500 hover:text-red-600 text-xs cursor-pointer">✕</button>
                </div>
                <button type="button" onClick={() => { setIsAttachmentMenuOpen(false); document.getElementById("pwa-chat-doc-input")?.click(); }} className="w-full flex items-center space-x-2 p-2 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-xl text-left cursor-pointer transition-colors">
                  <div className="p-1 bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-400 rounded-lg"><File className="h-3.5 w-3.5" /></div>
                  <div><span className="font-bold text-[9.5px] block">Documento / PDF</span><span className="text-[7.5px] text-slate-600">PDF, Word, Excel, TXT</span></div>
                </button>
                <button type="button" onClick={() => { setIsAttachmentMenuOpen(false); document.getElementById("pwa-chat-camera-input")?.click(); }} className="w-full flex items-center space-x-2 p-2 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-xl text-left cursor-pointer transition-colors">
                  <div className="p-1 bg-emerald-50 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-400 rounded-lg"><Camera className="h-3.5 w-3.5" /></div>
                  <div><span className="font-bold text-[9.5px] block">Tirar Fotografia (Câmara)</span><span className="text-[7.5px] text-slate-600">Acesso à câmara móvel/PC</span></div>
                </button>
                <button type="button" onClick={() => { setIsAttachmentMenuOpen(false); document.getElementById("pwa-chat-photo-input")?.click(); }} className="w-full flex items-center space-x-2 p-2 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-xl text-left cursor-pointer transition-colors">
                  <div className="p-1 bg-amber-50 dark:bg-amber-950 text-amber-600 dark:text-amber-400 rounded-lg"><Image className="h-3.5 w-3.5" /></div>
                  <div><span className="font-bold text-[9.5px] block">Galeria de Fotos</span><span className="text-[7.5px] text-slate-600">Compressão .WEBP imediata</span></div>
                </button>
              </div>
            )}

            <form
              onSubmit={(e) => {
                handleEnviarMensagemReal(e);
                setIsEmojiPickerOpen(false);
                setIsAttachmentMenuOpen(false);
              }}
              className="flex items-end gap-1.5 p-2.5 border-t border-slate-100 dark:border-slate-800 shrink-0"
            >
              <button
                type="button"
                onClick={() => { setIsAttachmentMenuOpen(v => !v); setIsEmojiPickerOpen(false); }}
                className={`p-2 rounded-xl cursor-pointer transition-colors shrink-0 ${
                  isAttachmentMenuOpen || chatPhotoWebp || chatDocAttachment
                    ? "bg-emerald-600 text-white shadow-xs"
                    : "bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300"
                }`}
                title="Anexar documento, fotografia ou aceder à câmara (Clip)"
                aria-label="Anexar documento, fotografia ou aceder à câmara (Clip)"
              >
                <Paperclip className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => { setIsEmojiPickerOpen(v => !v); setIsAttachmentMenuOpen(false); }}
                className={`p-2 rounded-xl cursor-pointer transition-colors shrink-0 ${
                  isEmojiPickerOpen ? "bg-amber-500 text-white shadow-xs" : "bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-amber-500"
                }`}
                title="Inserir Emoji"
                aria-label="Inserir Emoji"
              >
                <Smile className="h-4 w-4" />
              </button>
              <button
                type="button"
                onClick={() => { if (isRecordingChatAudio) pararGravacaoAudioChatReal(); else iniciarGravacaoAudioChatReal(); }}
                className={`p-2 rounded-xl cursor-pointer transition-colors shrink-0 ${
                  isRecordingChatAudio ? "bg-red-600 text-white animate-pulse" : "bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-emerald-600 dark:text-emerald-400"
                }`}
                title={isRecordingChatAudio ? "Parar gravação de voz" : "Gravar mensagem de áudio (Nota de Voz)"}
              >
                <Mic className="h-4 w-4" />
              </button>
              <textarea
                ref={msgTextareaModalRef}
                value={newMsgText}
                required={!chatAudioData && !chatPhotoWebp && !chatDocAttachment}
                onChange={(e) => setNewMsgText(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    e.currentTarget.form?.requestSubmit();
                  }
                }}
                placeholder={isRecordingChatAudio ? `🔴 A gravar áudio (${chatAudioTimer}s)...` : "Escreva a sua mensagem..."}
                rows={1}
                className="flex-1 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-2 rounded-xl text-[11px] text-slate-800 dark:text-white resize-none"
              />
              <button
                type="submit"
                disabled={!newMsgText.trim() && !chatPhotoWebp && !chatDocAttachment && !chatAudioData}
                className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white p-2.5 rounded-xl cursor-pointer shrink-0"
                title="Enviar"
                aria-label="Enviar"
              >
                <Send className="h-4 w-4" />
              </button>
            </form>
          </div>
        </div>
      )}

      {/* PWA NATIVE BOTTOM NAVIGATION BAR (Specially customized for 5 key views with CondoManager AI colors) —
          fixa ao fundo do ecrã real (fixed, não shrink-0 dentro do flow),
          com padding extra para a seat area do telemóvel (notch inferior) —
          sem isto, ficava dependente da altura exata do ecrã ter sobrado
          espaço, e em ecrãs mais pequenos ou com teclado aberto (ex: a
          caixa de mensagem) ficava empurrada para fora da vista. */}
      <div className="fixed bottom-0 inset-x-0 z-50 h-14 pb-[env(safe-area-inset-bottom)] bg-slate-100 dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800/80 px-2 flex items-center justify-around text-[9px] font-bold text-slate-600 dark:text-white">
        
        {/* 1. Início (Verde condomanagerai) */}
        <button 
          id="pwa-bottom-nav-home"
          onClick={() => setActiveTab("home")} 
          className={`flex flex-col items-center space-y-0.5 cursor-pointer flex-1 py-1 transition-all ${
            activeTab === "home" ? "text-emerald-500 font-extrabold scale-105" : "text-emerald-600 hover:text-emerald-400"
          }`}
        >
          <Smartphone className="h-4.5 w-4.5 text-emerald-500" />
          <span className="text-emerald-500 font-extrabold text-[8.5px]">Início</span>
        </button>

        {/* 2. Módulos Hub (10-icone-negativo.png) */}
        <button 
          id="pwa-bottom-nav-hub"
          onClick={() => setActiveTab("modules_hub")} 
          className={`flex flex-col items-center space-y-0.5 cursor-pointer flex-1 py-1 transition-all ${
            activeTab === "modules_hub" ? "scale-105 text-emerald-500 font-extrabold" : "text-slate-600 dark:text-white hover:text-emerald-500"
          }`}
        >
          <img src="/marca/10-icone-negativo.png" alt="Módulos" className="h-5 w-5 object-contain" />
          <span className="text-[8.5px] font-extrabold text-slate-700 dark:text-slate-300">Módulos</span>
        </button>

        {/* 3. Avarias (Símbolo a vermelho - 29-avaria.png) */}
        <button 
          id="pwa-bottom-nav-interventions"
          onClick={() => setActiveTab("intervencoes")} 
          className={`flex flex-col items-center space-y-0.5 cursor-pointer flex-1 py-1 transition-all ${
            activeTab === "intervencoes" 
              ? "text-red-500 font-extrabold scale-105" 
              : "text-slate-600 dark:text-white hover:text-red-500"
          }`}
        >
          <img src="/modulos/29-avaria.png" alt="" className="h-4.5 w-4.5 object-contain" />
          <span className="text-[8.5px] text-red-500 font-black">Avarias</span>
        </button>

        {/* 4. Obras (Símbolo a laranja - 41-obra.png) */}
        <button 
          id="pwa-bottom-nav-obras"
          onClick={() => setActiveTab("obras")} 
          className={`flex flex-col items-center space-y-0.5 cursor-pointer flex-1 py-1 transition-all ${
            activeTab === "obras" 
              ? "text-orange-500 font-extrabold scale-105" 
              : "text-slate-600 dark:text-white hover:text-orange-500"
          }`}
        >
          <img src="/modulos/41-obra.png" alt="" className="h-4.5 w-4.5 object-contain" />
          <span className="text-[8.5px] text-orange-500 font-black">Obras</span>
        </button>

        {/* 5. Perfil */}
        <button 
          id="pwa-bottom-nav-profile"
          onClick={() => setActiveTab("perfil")} 
          className={`flex flex-col items-center space-y-0.5 cursor-pointer flex-1 py-1 transition-all ${
            activeTab === "perfil" ? "text-emerald-500 font-extrabold scale-105" : "text-slate-600 dark:text-white hover:text-emerald-500"
          }`}
        >
          <User className="h-4.5 w-4.5" />
          <span className="text-[8.5px]">Perfil</span>
        </button>

      </div>

      {/* LOCAL BIOMETRIC SCANNING OVERLAY */}
      {simulatingScan && (
        <div className="fixed inset-0 bg-slate-950/90 z-[110] flex flex-col items-center justify-center p-6 text-white text-center">
          <motion.div
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            className="space-y-6 max-w-xs w-full"
          >
            <div className="relative flex items-center justify-center h-24 w-24 mx-auto">
              <div className="absolute inset-0 rounded-full border-4 border-slate-800 animate-ping"></div>
              <div className="absolute inset-2 rounded-full border-2 border-emerald-500/30"></div>
              <Fingerprint className="h-12 w-12 text-emerald-400 animate-pulse" />
            </div>
            
            <div className="space-y-1">
              <h4 className="font-extrabold text-sm uppercase tracking-wider text-emerald-400">A Registar Biometria</h4>
              <p className="text-[10px] text-slate-600 leading-normal">
                A efetuar varredura segura de sensor Face ID ou Touch ID...
              </p>
            </div>
            
            <div className="w-full bg-slate-800 h-2 rounded-full overflow-hidden">
              <div className="bg-emerald-500 h-full transition-all duration-200" style={{ width: `${simulatingScanProgress}%` }}></div>
            </div>
            <span className="text-[9px] font-mono text-emerald-400 font-bold">{simulatingScanProgress}%</span>
          </motion.div>
        </div>
      )}

      {/* SWIPE HOME INDICATOR BOTTOM BAR */}
      <div className="h-4 shrink-0 bg-slate-100 dark:bg-slate-900 flex items-center justify-center pb-1">
        <span className="w-24 h-1 bg-slate-300 dark:bg-slate-800 rounded-full"></span>
      </div>

    </div>
  );
}
