import React, { useState, useEffect, useRef } from "react";
import { motion } from "motion/react";
import { 
  X, 
  Send, 
  Paperclip, 
  Smile, 
  Mic, 
  Volume2, 
  Play, 
  Pause, 
  FileText, 
  Camera, 
  Image as ImageIcon, 
  Check, 
  CheckCheck, 
  Shield, 
  FileCheck,
  FileSpreadsheet,
  AlertTriangle,
  Upload,
  CheckCircle,
  Star
} from "lucide-react";
import { Predio, Fracao, LoggedUser, Aviso, Conta, Movimento, Comunicado, Sondagem, Questionario, MensagemConversa, SeguroFracao, DocumentoSeguroAnexo, RequestForProposal, Proposal, VotoProposta, Documento, Ocorrencia, ReservaEspacoComum } from "../types";
import type { ObraExtraordinaria } from "./GestaoManutencaoIntervencoes";
import { GestaoDocumentos } from "./GestaoDocumentos";
import { UserSecuritySubmenu } from "./UserSecuritySubmenu";
import { generateCondominoPwaManualPDF, gerarReferenciaBR23EExtra, formatDatePT, loadPrefereContactoTexto, savePrefereContactoTexto, descreverMudancaSeguro } from "../utils";
import { useModalAcessivel } from "../utils/useModalAcessivel";
import { transcreverAudio } from "../utils/transcreverAudio";
import { useDetetarInstalacaoPwa } from "../utils/detetarInstalacaoPwa";
import { loadUserPreferences, NotificationPreferences } from "../utils/loadUserPreferences";
import { saveUserPreferences } from "../utils/saveUserPreferences";
import { triggerSendReaction } from "./SendingReactionModal";
import { playVoiceNoteSimulation, playNotificationTone } from "../lib/soundService";
import { encontrarFracaoDoCondomino } from "../lib/condominoUtils";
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
  saveAvisosToSupabase,
  saveMovimentoToSupabase,
  saveContaToSupabase,
  registarLogAuditoria,
  fetchSegurosFracoesFromSupabase,
  saveSeguroFracaoToSupabase,
  uploadDocumentoToStorage,
  fetchRfpsFromSupabase,
  fetchPropostasFromSupabase,
  fetchVotosPropostaFromSupabase,
  saveVotoPropostaToSupabase,
  saveOcorrenciaToSupabase,
  fetchObrasExtraFromSupabase,
  fetchLimpezasFromSupabase,
  avaliarLimpezaToSupabase,
  LimpezaRow,
  fetchReservasEspacosMuralFromSupabase,
  saveReservaEspacoMuralToSupabase,
  registarLeituraConteudo
} from "../lib/supabaseService";

// Inner Interfaces
export interface MensagemAdministracao {
  id: string;
  id_fracao: string;
  nome_remetente: string;
  assunto: string;
  mensagem: string;
  data: string;
  anexoWebP: string | null;
  audioUrl?: string | null;
  audioDuration?: number;
  estado: "Pendente" | "Respondida";
  respostaAdmin?: string;
  dataResposta?: string;
  anexoTipo?: "foto" | "documento" | "audio";
  anexoNome?: string;
  anexoRespostaUrl?: string;
  anexoRespostaTipo?: "foto" | "documento" | "audio";
  anexoRespostaNome?: string;
}

export interface ComprovativoSubmetido {
  id: string;
  id_fracao: string;
  id_aviso: string;
  nome_fracao: string;
  valorOriginal: number;
  dataOriginal: string;
  ibanOriginal: string;
  referenciaOriginal: string;
  descricaoOriginal: string;
  anexoWebP: string;
  // Extracted values
  valorExtraido: number;
  dataExtraida: string;
  ibanExtraido: string;
  referenciaExtraida: string;
  identificadoPor: "Referência" | "IBAN (Regra Automática)" | "Manual";
  // User corrections
  descricaoCorrigida: string;
  estado: "Pendente" | "Confirmado" | "Rejeitado";
  dataSubmissao: string;
  reciboGerado?: string;
}

interface PortalCondominoProps {
  predio: Predio;
  fracoes: Fracao[];
  onUpdateFracoes: (updated: Fracao[]) => void;
  avisos: Aviso[];
  setAvisos: React.Dispatch<React.SetStateAction<Aviso[]>>;
  movements: Movimento[];
  setMovements: React.Dispatch<React.SetStateAction<Movimento[]>>;
  contas: Conta[];
  setContas: React.Dispatch<React.SetStateAction<Conta[]>>;
  loggedUser: LoggedUser;
  setLoggedUser: (user: LoggedUser) => void;
  documentos: Documento[];
  setDocumentos: React.Dispatch<React.SetStateAction<Documento[]>>;
  ocorrencias: Ocorrencia[];
}

export function PortalCondomino({
  predio,
  fracoes,
  onUpdateFracoes,
  avisos,
  setAvisos,
  movements,
  setMovements,
  contas,
  setContas,
  loggedUser,
  setLoggedUser,
  documentos,
  setDocumentos,
  ocorrencias,
}: PortalCondominoProps) {
  // Navigation inside Portal
  const [activeTab, setActiveTab] = useState<"portal" | "backoffice">("portal");
  const [biometricsEnabled, setBiometricsEnabled] = useState<boolean>(true);

  // Notificações Push — Categorias Opcionais (paridade com a PWA), gravadas
  // em profiles.notificacoes_preferencias.
  const [notifPrefsPortal, setNotifPrefsPortal] = useState<NotificationPreferences | null>(null);
  const [guardandoPrefPortal, setGuardandoPrefPortal] = useState<string | null>(null);
  useEffect(() => {
    if (!loggedUser?.email) return;
    loadUserPreferences(loggedUser.email).then(setNotifPrefsPortal);
  }, [loggedUser?.email]);
  const handleTogglePrefPortal = async (categoria: "optional_finances" | "optional_reservations" | "optional_cleaning") => {
    if (!notifPrefsPortal || guardandoPrefPortal) return;
    setGuardandoPrefPortal(categoria);
    const atualizado = { ...notifPrefsPortal, [categoria]: !notifPrefsPortal[categoria] };
    setNotifPrefsPortal(atualizado);
    try {
      const salvo = await saveUserPreferences(atualizado);
      setNotifPrefsPortal(salvo);
    } finally {
      setGuardandoPrefPortal(null);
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

  const handleTogglePrefereContactoTexto = async () => {
    if (aGuardarContactoTexto || !loggedUser?.email) return;
    const novoValor = !prefereContactoTexto;
    setAGuardarContactoTexto(true);
    setPrefereContactoTexto(novoValor);
    const ok = await savePrefereContactoTexto(loggedUser.email, novoValor);
    if (!ok) setPrefereContactoTexto(!novoValor);
    setAGuardarContactoTexto(false);
  };

  // Local State representing PWA messages, payment proofs, and credentials
  const [mensagens, setMensagens] = useState<MensagemAdministracao[]>([]);

  const [comprovativos, setComprovativos] = useState<ComprovativoSubmetido[]>([
    {
      id: "comp-1",
      id_fracao: "frac-1",
      nome_fracao: "A",
      id_aviso: "aviso-1",
      valorOriginal: 120,
      dataOriginal: "12-07-2026",
      ibanOriginal: "PT50 0035 0999 8888 7777 6666 5",
      referenciaOriginal: "",
      descricaoOriginal: "Fatura Quota Julho",
      anexoWebP: "data:image/webp;base64,UklGRiQAAABXRUJQVlA4TBAAAAAvAAAAAFAIAnQ=",
      valorExtraido: 120,
      dataExtraida: "12-07-2026",
      ibanExtraido: "PT50 0035 0999 8888 7777 6666 5",
      referenciaExtraida: "",
      identificadoPor: "IBAN (Regra Automática)",
      descricaoCorrigida: "Quota de Julho Fração A - Confirmada",
      estado: "Pendente",
      dataSubmissao: "12-07-2026 10:25",
    },
  ]);

  // Credentials and Security State
  const [tempPassMap, setTempPassMap] = useState<{ [fracaoId: string]: string }>({
    "frac-1": "Cnd-X3y9B",
    "frac-2": "Cnd-W1z7A",
  });
  const [recoveryEmail, setRecoveryEmail] = useState("");
  const [recoveryStatus, setRecoveryStatus] = useState("");
  const [biometricsActive, setBiometricsActive] = useState(false);
  const [biometricModalOpen, setBiometricModalOpen] = useState(false);
  const [biometricProgress, setBiometricProgress] = useState(0);
  const [biometricSuccess, setBiometricSuccess] = useState(false);

  // Profile Edit State
  const [editedNome, setEditedNome] = useState("");
  const [editedEmail, setEditedEmail] = useState("");
  const [editedTlm, setEditedTlm] = useState("");
  const [editedNif, setEditedNif] = useState("");
  const [editedIban, setEditedIban] = useState("");
  const [editedTitular, setEditedTitular] = useState("");
  const [editedBanco, setEditedBanco] = useState("");
  const [editedBirthday, setEditedBirthday] = useState("1989-10-15");
  const [profileSuccessMsg, setProfileSuccessMsg] = useState("");

  // Add Message Modal/State & WhatsApp Chat Engine
  const [msgDrawerOpen, setMsgDrawerOpen] = useState(false);
  const msgDrawerRef = useModalAcessivel<HTMLDivElement>(msgDrawerOpen, () => setMsgDrawerOpen(false));

  // Arquivo Digital — mesmo componente GestaoDocumentos já usado na PWA, com
  // o mesmo filtro de privacidade por fração (ver GestaoDocumentos.tsx),
  // para o condómino ter acesso idêntico quer entre pelo Browser quer pela
  // PWA (pedido explícito do administrador).
  const [showArquivoDigital, setShowArquivoDigital] = useState(false);
  const arquivoDigitalRef = useModalAcessivel<HTMLDivElement>(showArquivoDigital, () => setShowArquivoDigital(false));

  // Contagem real de respostas por ler no botão flutuante — antes contava
  // sempre "Pendente OU tem resposta" (praticamente tudo) e nunca baixava
  // depois de abrir as mensagens. Guarda localmente que respostas já foram
  // vistas (chave = conversa + hora da resposta) e só conta as que faltam.
  const chaveRespostaVista = (idConversa: string, dataResposta?: string) => `${idConversa}|${dataResposta || ""}`;
  const [respostasVistas, setRespostasVistas] = useState<Set<string>>(() => {
    try {
      const raw = localStorage.getItem(`respostas_vistas_${loggedUser.email}`);
      return new Set(raw ? JSON.parse(raw) : []);
    } catch {
      return new Set();
    }
  });
  const marcarRespostasComoVistas = (tickets: MensagemAdministracao[]) => {
    setRespostasVistas((prev) => {
      const novo = new Set(prev);
      tickets.forEach((m) => {
        if (m.respostaAdmin) novo.add(chaveRespostaVista(m.id, m.dataResposta));
      });
      try {
        localStorage.setItem(`respostas_vistas_${loggedUser.email}`, JSON.stringify(Array.from(novo)));
      } catch { /* localStorage pode não estar disponível (privado/bloqueado) — ignora */ }
      return novo;
    });
  };
  const respostasPorLer = mensagens.filter((m) => m.respostaAdmin && !respostasVistas.has(chaveRespostaVista(m.id, m.dataResposta))).length;
  const [newMsgAssunto, setNewMsgAssunto] = useState("");
  const [newMsgTexto, setNewMsgTexto] = useState("");
  const [newMsgAnexo, setNewMsgAnexo] = useState<string | null>(null);
  const [anexoSizeOriginal, setAnexoSizeOriginal] = useState<string>("");
  const [anexoSizeWebP, setAnexoSizeWebP] = useState<string>("");
  const [msgSending, setMsgSending] = useState(false);
  const [isRecordingAudio, setIsRecordingAudio] = useState(false);
  const [recordingTimer, setRecordingTimer] = useState(0);
  const [recordedAudioUrl, setRecordedAudioUrl] = useState<string | null>(null);
  const [msgAudioBlob, setMsgAudioBlob] = useState<Blob | null>(null);
  const [msgDocFile, setMsgDocFile] = useState<File | null>(null);
  const portalMediaRecorderRef = useRef<MediaRecorder | null>(null);
  const portalAudioChunksRef = useRef<Blob[]>([]);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const [isEmojiPickerOpen, setIsEmojiPickerOpen] = useState(false);
  const [isAttachmentMenuOpen, setIsAttachmentMenuOpen] = useState(false);
  const [msgDocAttachment, setMsgDocAttachment] = useState<{ name: string; size: string } | null>(null);

  // Add Payment Modal/State
  const [payAvisoId, setPayAvisoId] = useState<string>("");
  const [payModalOpen, setPayModalOpen] = useState(false);
  const [paymentFile, setPaymentFile] = useState<string | null>(null);
  const [paymentOriginalSize, setPaymentOriginalSize] = useState<string>("");
  const [paymentWebPSize, setPaymentWebPSize] = useState<string>("");
  const [extractionLoading, setExtractionLoading] = useState(false);
  const [extractedValue, setExtractedValue] = useState<number>(0);
  const [extractedDate, setExtractedDate] = useState<string>("");
  const [extractedIban, setExtractedIban] = useState<string>("");
  const [extractedRef, setExtractedRef] = useState<string>("");
  const [extractedIdType, setExtractedIdType] = useState<"Referência" | "IBAN (Regra Automática)" | "Manual">("Manual");
  const [payerFractionName, setPayerFractionName] = useState<string>("");
  const [payerFractionId, setPayerFractionId] = useState<string>("");
  const [userDescCorrection, setUserDescCorrection] = useState("");

  // Backoffice Responses
  const [adminReplyTexts, setAdminReplyTexts] = useState<{ [msgId: string]: string }>({});

  // Birthday modal
  const [welcomeMailModal, setWelcomeMailModal] = useState<{ fracao: Fracao; pass: string } | null>(null);

  // Refs
  const profileFileRef = useRef<HTMLInputElement>(null);
  const msgFileRef = useRef<HTMLInputElement>(null);
  const msgDocInputRef = useRef<HTMLInputElement>(null);
  const msgCameraInputRef = useRef<HTMLInputElement>(null);
  const payFileRef = useRef<HTMLInputElement>(null);

  // Sync edited fields with loggedUser
  useEffect(() => {
    // Find active fraction matching the user
    const userFracao = encontrarFracaoDoCondomino(fracoes, loggedUser);
    if (userFracao) {
      setEditedNome(userFracao.proprietario.nome);
      setEditedEmail(userFracao.proprietario.email);
      setEditedTlm(userFracao.proprietario.tlm);
      setEditedNif(userFracao.proprietario.nif);
      setEditedIban(userFracao.proprietario.iban || "");
      setEditedTitular(userFracao.proprietario.titular_conta || "");
      setEditedBanco(userFracao.proprietario.entidade_bancaria || "");
    } else {
      setEditedNome(loggedUser.nome);
      setEditedEmail(loggedUser.email);
    }
  }, [loggedUser, fracoes]);

  // Set default active tab to portal view
  useEffect(() => {
    setActiveTab("portal");
  }, []);

  // Convert base64 and compress to WebP helper
  const convertToWebP = (
    file: File,
    callback: (base64Webp: string, originalSizeKb: string, webpSizeKb: string) => void
  ) => {
    const originalSize = (file.size / 1024).toFixed(1) + " KB";
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        const maxDim = 800; // Resize for speed/efficiency
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }
        canvas.width = w;
        canvas.height = h;
        ctx?.drawImage(img, 0, 0, w, h);
        const webpData = canvas.toDataURL("image/webp", 0.7);
        // Estimate WebP size from base64 string
        const webpSize = Math.round((webpData.length * 3) / 4 / 1024).toFixed(1) + " KB";
        callback(webpData, originalSize, webpSize);
      };
      img.src = e.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  // Profile WebP Update
  const handleProfilePhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    // Esta edição mexe em f.proprietario (o titular principal) — para um
    // coproprietário ou inquilino autenticado isso corromperia os dados do
    // titular. A auto-edição de perfil para esses papéis ainda não está
    // construída (têm de pedir a alteração ao administrador por agora).
    if (loggedUser.role !== "USER") {
      alert("A edição de perfil ainda não está disponível para este tipo de acesso — peça à administração para atualizar os seus dados.");
      return;
    }
    const file = e.target.files?.[0];
    if (!file) return;
    convertToWebP(file, (webpUrl) => {
      // Update local state and current fraction photo
      const updatedFracoes = fracoes.map((f) => {
        if (f.proprietario.email === loggedUser.email) {
          return {
            ...f,
            proprietario: { ...f.proprietario, foto: webpUrl },
          };
        }
        return f;
      });
      onUpdateFracoes(updatedFracoes);
      setProfileSuccessMsg("Foto de perfil atualizada e otimizada em WebP!");
      setTimeout(() => setProfileSuccessMsg(""), 4000);
    });
  };

  // Submit Profile Changes (except address)
  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    if (loggedUser.role !== "USER") {
      alert("A edição de perfil ainda não está disponível para este tipo de acesso — peça à administração para atualizar os seus dados.");
      return;
    }
    if (!editedNome || !editedEmail || !editedNif) {
      alert("Por favor, preencha os campos obrigatórios (Nome, E-mail, NIF).");
      return;
    }

    const updated = fracoes.map((f) => {
      if (f.proprietario.email === loggedUser.email) {
        return {
          ...f,
          proprietario: {
            ...f.proprietario,
            nome: editedNome,
            email: editedEmail,
            tlm: editedTlm,
            nif: editedNif,
            iban: editedIban,
            titular_conta: editedTitular,
            entidade_bancaria: editedBanco,
          },
        };
      }
      return f;
    });

    onUpdateFracoes(updated);
    setLoggedUser({
      ...loggedUser,
      nome: editedNome,
      email: editedEmail,
    });

    setProfileSuccessMsg("Dados pessoais guardados com sucesso! A morada mantém-se inalterada.");
    setTimeout(() => setProfileSuccessMsg(""), 4000);
  };

  // Password temporary trigger
  const triggerTempPassword = (fracaoId: string) => {
    const randomPass = "Cnd-" + Math.random().toString(36).substring(2, 8).toUpperCase();
    setTempPassMap((prev) => ({ ...prev, [fracaoId]: randomPass }));
    alert(`Uma nova password provisória foi gerada automaticamente: ${randomPass}`);
  };

  // Welcome Email Dialog
  const triggerWelcomeEmail = (fracao: Fracao) => {
    const pass = tempPassMap[fracao.id_fracao] || "Cnd-" + Math.random().toString(36).substring(2, 8).toUpperCase();
    if (!tempPassMap[fracao.id_fracao]) {
      setTempPassMap((prev) => ({ ...prev, [fracao.id_fracao]: pass }));
    }
    setWelcomeMailModal({ fracao, pass });
  };

  // Password Recovery Simulator
  const handlePasswordRecovery = (e: React.FormEvent) => {
    e.preventDefault();
    if (!recoveryEmail) return;
    const cleanEmail = recoveryEmail.trim().toLowerCase();
    const targetFracao = fracoes.find((f) => f.proprietario.email.toLowerCase() === cleanEmail);

    if (!targetFracao) {
      setRecoveryStatus("E-mail não encontrado no sistema deste condomínio.");
      return;
    }

    const newTemp = "Cnd-R" + Math.random().toString(36).substring(2, 7).toUpperCase();
    setTempPassMap((prev) => ({ ...prev, [targetFracao.id_fracao]: newTemp }));
    setRecoveryStatus(
      `Sucesso! E-mail de Recuperação de Acesso – Condomínio enviado para ${cleanEmail} contendo o link seguro para definir a sua nova password.`
    );
    setRecoveryEmail("");
    setTimeout(() => setRecoveryStatus(""), 8000);
  };

  // Biometric authentication flow
  const handleToggleBiometrics = () => {
    if (!biometricsActive) {
      // Activating
      setBiometricProgress(0);
      setBiometricSuccess(false);
      setBiometricModalOpen(true);
      const interval = setInterval(() => {
        setBiometricProgress((p) => {
          if (p >= 100) {
            clearInterval(interval);
            setBiometricSuccess(true);
            setTimeout(() => {
              setBiometricModalOpen(false);
              setBiometricsActive(true);
            }, 1500);
            return 100;
          }
          return p + 10;
        });
      }, 150);
    } else {
      setBiometricsActive(false);
      alert("Acesso biométrico desativado.");
    }
  };

  // Simulate Biometric login
  const simulateBiometricLogin = () => {
    setBiometricProgress(0);
    setBiometricSuccess(false);
    setBiometricModalOpen(true);
    const interval = setInterval(() => {
      setBiometricProgress((p) => {
        if (p >= 100) {
          clearInterval(interval);
          setBiometricSuccess(true);
          setTimeout(() => {
            setBiometricModalOpen(false);
            alert(`Sessão iniciada com sucesso via biometria! Bem-vindo, ${loggedUser.nome}.`);
          }, 1500);
          return 100;
        }
        return p + 20;
      });
    }, 100);
  };

  // Send PWA Link Simulator
  const handleSendPwaLink = () => {
    if (!loggedUser.email) {
      alert("Sem email registado para enviar o link.");
      return;
    }
    triggerSendReaction("email", "A enviar o link da PWA...", async () => {
      const resp = await fetch("/api/email?acao=notificar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          to: loggedUser.email,
          nomeDestinatario: loggedUser.nome,
          assunto: `Aceda à sua Área Reservada — ${predio.nome || "CondoManager AI"}`,
          mensagem: `Aqui tem o link direto para aceder à sua área reservada do condómino:<br><br><a href="https://bentorodrigues2.condomanagerai.com" style="display:inline-block;background-color:#0f766e;color:#ffffff;padding:12px 24px;border-radius:8px;text-decoration:none;font-weight:bold;">Aceder à Área do Condómino</a><br><br>Para instalar a aplicação (PWA) no telemóvel: abra este link no browser, toque no menu de partilha/opções e selecione "Adicionar ao ecrã principal".`
        })
      });
      const data = await resp.json();
      if (!resp.ok || !data.email_enviado) throw new Error(data?.error || "Falha ao enviar o email");
    });
  };

  // Timer effect for voice recording
  useEffect(() => {
    let interval: any;
    if (isRecordingAudio) {
      interval = setInterval(() => {
        setRecordingTimer((prev) => prev + 1);
      }, 1000);
    } else {
      setRecordingTimer(0);
    }
    return () => clearInterval(interval);
  }, [isRecordingAudio]);

  const handleToggleVoiceRecording = async () => {
    if (isRecordingAudio) {
      portalMediaRecorderRef.current?.stop();
      setIsRecordingAudio(false);
    } else {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        setRecordedAudioUrl(null);
        setMsgAudioBlob(null);
        portalAudioChunksRef.current = [];
        const recorder = new MediaRecorder(stream);
        recorder.ondataavailable = (e) => { if (e.data.size > 0) portalAudioChunksRef.current.push(e.data); };
        recorder.onstop = () => {
          const blob = new Blob(portalAudioChunksRef.current, { type: "audio/webm" });
          setMsgAudioBlob(blob);
          setRecordedAudioUrl(URL.createObjectURL(blob));
          stream.getTracks().forEach((t) => t.stop());
        };
        portalMediaRecorderRef.current = recorder;
        recorder.start();
        setIsRecordingAudio(true);
        setRecordingTimer(0);
      } catch {
        alert("Não foi possível aceder ao microfone. Verifique as permissões do navegador.");
      }
    }
  };

  const handleCancelVoiceRecording = () => {
    setIsRecordingAudio(false);
    setRecordingTimer(0);
    setRecordedAudioUrl(null);
  };

  const handlePlayVoiceAudio = (msgId: string) => {
    if (playingAudioId === msgId) {
      setPlayingAudioId(null);
    } else {
      setPlayingAudioId(msgId);
      playVoiceNoteSimulation(4, () => setPlayingAudioId(null));
    }
  };

  const handleDocumentAttachmentChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const sizeStr = (file.size / 1024).toFixed(1) + " KB";
    setMsgDocAttachment({ name: file.name, size: sizeStr });
    setMsgDocFile(file);
  };

  const handleCameraCapture = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    convertToWebP(file, (webpUrl, origSize, webpSize) => {
      setNewMsgAnexo(webpUrl);
      setAnexoSizeOriginal(origSize);
      setAnexoSizeWebP(webpSize);
    });
  };

  // Converte uma data URL (base64) numa File real, para reutilizar o mesmo
  // caminho de upload real (uploadAnexoConversaToStorage) já usado para o
  // documento anexado diretamente como File.
  const dataUrlParaFile = async (dataUrl: string, nomeFicheiro: string): Promise<File | null> => {
    try {
      const resp = await fetch(dataUrl);
      const blob = await resp.blob();
      return new File([blob], nomeFicheiro, { type: blob.type });
    } catch {
      return null;
    }
  };

  const handleSendMsgToAdmin = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!newMsgTexto && !newMsgAnexo && !recordedAudioUrl && !msgDocAttachment) {
      alert("Por favor, escreva uma mensagem, anexe uma fotografia/documento ou grave uma mensagem de voz.");
      return;
    }

    triggerSendReaction("mensagem", "A Enviar Mensagem à Administração...", async () => {
      const userFracao = encontrarFracaoDoCondomino(fracoes, loggedUser);
      const isVoice = !!recordedAudioUrl;
      const docLabel = msgDocAttachment ? ` 📄 (${msgDocAttachment.name})` : "";
      const idConversa = "conv-" + (userFracao?.id_fracao || "sem-fracao");
      const idMensagem = "msg_" + Date.now();

      let textoFinal = newMsgTexto || (isVoice ? `🎙️ Nota de voz (${recordingTimer || 4}s)` : msgDocAttachment ? `📎 ${msgDocAttachment.name}` : "📷 Fotografia");

      // Anexos (foto/áudio/documento) são carregados a sério para o Storage
      // do Supabase, com o URL guardado em campos próprios da mensagem —
      // antes ficava só um caminho colado ao texto, sem imagem/áudio real a
      // aparecer no histórico nem do lado do condómino nem do admin.
      let anexoUrlFinal: string | null = null;
      let anexoTipoFinal: "foto" | "documento" | "audio" | undefined;
      let anexoNomeFinal: string | undefined;
      let anexoTranscricaoFinal: string | undefined;
      if (newMsgAnexo) {
        const file = await dataUrlParaFile(newMsgAnexo, `foto_${Date.now()}.webp`);
        if (file) anexoUrlFinal = await uploadAnexoConversaToStorage(file, idConversa, idMensagem);
        anexoTipoFinal = "foto";
      } else if (msgDocFile) {
        anexoUrlFinal = await uploadAnexoConversaToStorage(msgDocFile, idConversa, idMensagem);
        anexoTipoFinal = "documento";
        anexoNomeFinal = msgDocFile.name;
      } else if (msgAudioBlob) {
        const file = new File([msgAudioBlob], "nota-de-voz.webm", { type: "audio/webm" });
        anexoUrlFinal = await uploadAnexoConversaToStorage(file, idConversa, idMensagem);
        anexoTipoFinal = "audio";
        anexoTranscricaoFinal = await transcreverAudio(msgAudioBlob);
      }

      // Um único fio de conversa por fração (mesmo ID sempre) — antes cada
      // mensagem criava uma conversa nova, fragmentando a caixa de entrada
      // do admin em dezenas de conversas separadas em vez de um só fio, e
      // fazia com que "pendente" nunca refletisse bem o estado real.
      const conversa = {
        id_conversa: idConversa,
        id_predio: predio.id_predio,
        id_fracao: userFracao?.id_fracao || "",
        proprietario_nome: loggedUser.nome,
        assunto: newMsgAssunto || (isVoice ? "Mensagem de Voz" : "Mensagem Direta" + docLabel),
        estado: "pendente" as const
      };
      await saveConversaToSupabase(conversa);
      await saveMensagemConversaToSupabase({
        id_mensagem: idMensagem,
        id_conversa: idConversa,
        autor: "condomino",
        texto: textoFinal,
        anexo_url: anexoUrlFinal || undefined,
        anexo_tipo: anexoTipoFinal,
        anexo_nome: anexoNomeFinal,
        anexo_transcricao: anexoTranscricaoFinal
      });

      // Notifica a Administração por notificação push real (não email) —
      // antes a mensagem só ficava visível se o admin entrasse manualmente
      // em Gestão de Comunicações. Usa /api/admin?acao=enviar-push-admin
      // (distinto de "enviar-push", que notificaria por engano todos os
      // condóminos do prédio) — só chega a quem ativou "Notificações Push
      // da Administração" no menu de Segurança.
      const nomeRemetenteMsg = `${loggedUser.nome} (${userFracao?.piso || "Fração " + (userFracao?.fracao_nome || "A")})`;
      fetch("/api/admin?acao=enviar-push-admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id_predio: predio.id_predio,
          title: `💬 Nova mensagem — ${nomeRemetenteMsg}`,
          body: textoFinal.length > 120 ? textoFinal.slice(0, 117) + "..." : textoFinal
        })
      }).catch(console.error);

      const novaMsg: MensagemAdministracao = {
        id: idConversa,
        id_fracao: userFracao?.id_fracao || "frac-1",
        nome_remetente: nomeRemetenteMsg,
        assunto: conversa.assunto,
        mensagem: textoFinal,
        data: new Date().toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" }),
        anexoWebP: anexoTipoFinal !== "audio" ? anexoUrlFinal : null,
        audioUrl: anexoTipoFinal === "audio" ? anexoUrlFinal : null,
        audioDuration: recordingTimer || 4,
        anexoTipo: anexoTipoFinal,
        anexoNome: anexoNomeFinal,
        estado: "Pendente",
      };

      // Atualiza em vez de duplicar, agora que o mesmo id_conversa é
      // reaproveitado em envios sucessivos para a mesma fração.
      setMensagens((prev) => prev.some((m) => m.id === novaMsg.id)
        ? prev.map((m) => (m.id === novaMsg.id ? novaMsg : m))
        : [...prev, novaMsg]);
      setNewMsgAssunto("");
      setNewMsgTexto("");
      setNewMsgAnexo(null);
      setMsgDocAttachment(null);
      setMsgDocFile(null);
      setMsgAudioBlob(null);
      setRecordedAudioUrl(null);
      setIsRecordingAudio(false);
      setRecordingTimer(0);
      setIsEmojiPickerOpen(false);
      setIsAttachmentMenuOpen(false);
      setAnexoSizeOriginal("");
      setAnexoSizeWebP("");
    });
  };

  // Attachment upload for message (WebP converted)
  const handleMessageAttachmentChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    convertToWebP(file, (webpUrl, origSize, webpSize) => {
      setNewMsgAnexo(webpUrl);
      setAnexoSizeOriginal(origSize);
      setAnexoSizeWebP(webpSize);
    });
  };

  // Quota payment proof upload & AI extraction
  const initiatePaymentProof = (aviso: Aviso) => {
    setPayAvisoId(aviso.id_aviso);
    setPaymentFile(null);
    setPaymentOriginalSize("");
    setPaymentWebPSize("");
    setExtractedValue(0);
    setExtractedDate("");
    setExtractedIban("");
    setExtractedRef("");
    setUserDescCorrection("");
    setPayModalOpen(true);
  };

  const handlePaymentFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    convertToWebP(file, (webpUrl, origSize, webpSize) => {
      setPaymentFile(webpUrl);
      setPaymentOriginalSize(origSize);
      setPaymentWebPSize(webpSize);
      runAIExtraction(webpUrl);
    });
  };

  // Leitura real do comprovativo por IA (Gemini multimodal, mesmo motor já
  // usado para anexos recebidos por email em server/lib/inboundProcessor.js)
  // — antes "simulava" a extração com um setTimeout de 2s que só copiava de
  // volta o valor do próprio aviso que supostamente estava a confirmar
  // (nunca lia o ficheiro real), o que fazia parecer sempre "correto" mesmo
  // quando o comprovativo enviado não tinha nada a ver com a quota.
  const runAIExtraction = async (webpBase64: string) => {
    setExtractionLoading(true);
    try {
      const match = webpBase64.match(/^data:([^;]+);base64,(.*)$/);
      if (!match) throw new Error("Ficheiro inválido.");
      const [, mimeType, base64] = match;

      const userFracao = encontrarFracaoDoCondomino(fracoes, loggedUser) || fracoes[0];
      const targetAviso = avisos.find((a) => a.id_aviso === payAvisoId);

      const resp = await fetch("/api/ai?acao=reconhecer-anexo", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ base64, mimeType })
      });
      const resultado = await resp.json();
      if (!resp.ok || !resultado?.ok || !Array.isArray(resultado.dados) || resultado.dados.length === 0) {
        throw new Error(resultado?.error || "A IA não conseguiu ler este comprovativo.");
      }
      const dados = resultado.dados[0];

      const valorExtraido = Number(dados.valor_total) || targetAviso?.valor || 0;
      const dataExtraida = dados.data_documento
        ? formatDatePT(dados.data_documento)
        : new Date().toLocaleDateString("pt-PT").replace(/\//g, "-");
      const ibanExtraido = (dados.ordenante_iban || "").trim();
      const refExtraida = (dados.descritivo_transferencia || dados.referencia || "").trim();

      setExtractedValue(valorExtraido);
      setExtractedDate(dataExtraida);
      setExtractedIban(ibanExtraido);
      setExtractedRef(refExtraida);

      // Regra: sem referência textual -> identificar pelo IBAN do ordenante
      if (!refExtraida && ibanExtraido) {
        const matchingFracao = fracoes.find(
          (f) =>
            f.proprietario.iban?.replace(/\s/g, "") === ibanExtraido.replace(/\s/g, "") ||
            f.inquilino?.nif === userFracao.inquilino?.nif
        );
        if (matchingFracao) {
          setExtractedIdType("IBAN (Regra Automática)");
          setPayerFractionName(matchingFracao.fracao_nome);
          setPayerFractionId(matchingFracao.id_fracao);
        } else {
          setExtractedIdType("Manual");
        }
      } else {
        setExtractedIdType(refExtraida ? "Referência" : "Manual");
      }

      setUserDescCorrection(dados.entidade ? `Pagamento — ${dados.entidade}` : `Pagamento da Quota Ref ${targetAviso?.descricao || ""}`);
    } catch (err: any) {
      alert(`❌ Não foi possível ler o comprovativo automaticamente: ${err?.message || "erro desconhecido"}. Preencha os dados manualmente.`);
      setExtractedIdType("Manual");
    } finally {
      setExtractionLoading(false);
    }
  };

  // Submit payment proof
  const handleSendPaymentProof = (e: React.FormEvent) => {
    e.preventDefault();
    if (!paymentFile || !extractedValue) {
      alert("Por favor, envie o ficheiro de comprovativo e aguarde a extração por IA.");
      return;
    }

    const userFracao = encontrarFracaoDoCondomino(fracoes, loggedUser) || fracoes[0];
    const novoComp: ComprovativoSubmetido = {
      id: "comp-" + Date.now(),
      id_fracao: payerFractionId || userFracao.id_fracao,
      nome_fracao: payerFractionName || userFracao.fracao_nome,
      id_aviso: payAvisoId,
      valorOriginal: extractedValue,
      dataOriginal: extractedDate,
      ibanOriginal: extractedIban,
      referenciaOriginal: extractedRef,
      descricaoOriginal: `Envio do comprovativo da fração ${userFracao.fracao_nome}`,
      anexoWebP: paymentFile,
      valorExtraido: extractedValue,
      dataExtraida: extractedDate,
      ibanExtraido: extractedIban,
      referenciaExtraida: extractedRef,
      identificadoPor: extractedIdType,
      descricaoCorrigida: userDescCorrection,
      estado: "Pendente",
      dataSubmissao: new Date().toLocaleString("pt-PT"),
    };

    setComprovativos((prev) => [novoComp, ...prev]);
    setPayModalOpen(false);
    alert(
      "Comprovativo submetido com sucesso! O Administrador irá agora validar e conciliar."
    );
  };

  // Backoffice admin actions
  const handleConfirmPayment = (comp: ComprovativoSubmetido) => {
    // 1. Mark Aviso as Pago
    const avisoAlvo = avisos.find((a) => a.id_aviso === comp.id_aviso);
    const updatedAvisos = avisos.map((a) => {
      if (a.id_aviso === comp.id_aviso) {
        return { ...a, estado: "Pago" };
      }
      return a;
    });
    setAvisos(updatedAvisos);
    if (avisoAlvo) {
      saveAvisosToSupabase([{ ...avisoAlvo, estado: "Pago" }]).catch(console.error);
    }

    // 2. Add New Movimento (Receita)
    const principalConta = contas.find((c) => c.is_principal && c.id_predio === predio.id_predio) || contas[0];
    const numRecibo = `REC-2026-${Math.floor(Math.random() * 900) + 100}`;
    const novoMov: Movimento = {
      id_mov: "mov-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
      id_predio: predio.id_predio,
      id_conta: principalConta?.id_conta || "cta-1",
      data: new Date().toLocaleDateString("pt-PT").replace(/\//g, "-"),
      tipo: "Receita",
      valor: comp.valorExtraido,
      descricao: `Liquidação Quota - Fração ${comp.nome_fracao} (${numRecibo})`,
      categoria: "Quotas de Condomínio",
      estado: "Conciliado",
    };
    setMovements((prev) => [...prev, novoMov]);
    saveMovimentoToSupabase(novoMov).catch(console.error);

    if (principalConta) {
      const contaAtualizada = { ...principalConta, saldo: (principalConta.saldo || 0) + comp.valorExtraido };
      setContas((prev) => prev.map((c) => (c.id_conta === principalConta.id_conta ? contaAtualizada : c)));
      saveContaToSupabase(contaAtualizada).catch(console.error);
    }

    registarLogAuditoria("Financeira", `Confirmou o pagamento da quota da Fração ${comp.nome_fracao}`, predio.id_predio, loggedUser, `${numRecibo} — ${comp.valorExtraido}€`);

    // 3. Update Comprovativo state
    setComprovativos((prev) =>
      prev.map((c) => (c.id === comp.id ? { ...c, estado: "Confirmado", reciboGerado: numRecibo } : c))
    );

    alert(
      `Pagamento Confirmado! O recibo oficial ${numRecibo} foi gerado automaticamente para a Fração ${comp.nome_fracao}.`
    );
  };

  const handleRejectPayment = (compId: string) => {
    setComprovativos((prev) =>
      prev.map((c) => (c.id === compId ? { ...c, estado: "Rejeitado" } : c))
    );
    alert("O comprovativo foi rejeitado. O condómino será alertado na PWA.");
  };

  // Admin reply to messages
  const handleSendAdminReply = (msgId: string) => {
    const replyText = adminReplyTexts[msgId];
    if (!replyText) return;

    setMensagens((prev) =>
      prev.map((m) =>
        m.id === msgId
          ? {
              ...m,
              estado: "Respondida",
              respostaAdmin: replyText,
              dataResposta: new Date().toLocaleString("pt-PT"),
            }
          : m
      )
    );

    setAdminReplyTexts((prev) => ({ ...prev, [msgId]: "" }));
    alert("Resposta enviada com sucesso para o condómino!");
  };

  // Billing schedule simulation: Day 25
  const simulateDay25Billing = () => {
    const dataEmissao = "25-07-2026";
    const dataVencimento = "05-08-2026";
    const novasQuotas: Aviso[] = fracoes
      .filter((f) => f.id_predio === predio.id_predio)
      .map((f, index) => {
        const valorQuota = Math.round(f.permilagem * 0.4); // Proportional quota based on permilage
        return {
          id_aviso: `aviso-auto-${Date.now()}-${index}`,
          id_predio: predio.id_predio,
          id_fracao: f.id_fracao,
          tipo: "Quota de Condomínio",
          data: dataEmissao,
          vencimento: dataVencimento,
          descricao: `Quota Ordinária de Agosto de 2026 (Fração ${f.fracao_nome})`,
          valor: valorQuota,
          estado: "Pendente",
        };
      });

    setAvisos((prev) => [...prev, ...novasQuotas]);
    alert(
      `Faturação Automática do Dia 25 Concluída!\nForam geradas ${novasQuotas.length} novas notas de cobrança para todas as frações relativas ao mês seguinte (Agosto).`
    );
  };

  // Unpaid Quota reminders simulator: Day 5, 10, 15
  const simulateRemindersTrigger = () => {
    const quotasAtraso = avisos.filter(
      (a) => a.id_predio === predio.id_predio && a.estado === "Pendente"
    );
    quotasAtraso.forEach((a) => {
      const fracao = fracoes.find((f) => f.id_fracao === a.id_fracao);
      if (fracao) {
        console.log(
          `[Notificação Remetente Automático] Alerta de atraso enviado para ${fracao.proprietario.nome} (${fracao.proprietario.email}) - Aviso: ${a.descricao}, Valor: ${a.valor}€.`
        );
      }
    });

    alert(
      `Roteamento de Lembretes dos Dias 5, 10, 15 Ativado!\nForam disparados ${quotasAtraso.length} alertas automáticos por E-mail e Push PWA para todos os condóminos com quotas em atraso.`
    );
  };

  // Active User Fraction
  const activeUserFracao = encontrarFracaoDoCondomino(fracoes, loggedUser);
  const activeUserAvisos = avisos.filter(
    (a) => a.id_fracao === activeUserFracao?.id_fracao && a.id_predio === predio.id_predio
  );

  // Deteta e regista a instalação da PWA (ver src/utils/detetarInstalacaoPwa.ts).
  useDetetarInstalacaoPwa({
    idPredio: predio?.id_predio,
    idFracao: activeUserFracao?.id_fracao,
    email: loggedUser.email,
    nome: loggedUser.nome
  });

  // --- SERVIÇOS DO CONDOMÍNIO (paridade Browser/PWA): Avarias/Ocorrências,
  // Obras, Limpezas, Regras & Contactos de Emergência — mesmos dados reais e
  // mesmos handlers já usados em PWACondominoView.tsx, agrupados aqui num
  // único modal com separadores internos em vez de vários botões no topo.
  const [showServicos, setShowServicos] = useState(false);
  const [servicosTab, setServicosTab] = useState<"avarias" | "obras" | "limpezas" | "regras" | "emergencia" | "reservas">("avarias");
  const servicosModalRef = useModalAcessivel<HTMLDivElement>(showServicos, () => setShowServicos(false));

  // --- RESERVA DE ESPAÇOS COMUNS — real (reservas_espacos_mural), mesmo
  // backend já usado pela administração em MuralDigitalReservas.tsx. A PWA
  // só tinha um formulário simulado (alert + notificação local, nunca
  // gravava nem chegava à administração); aqui já fica real nos dois lados.
  const [reservasFracaoPortal, setReservasFracaoPortal] = useState<ReservaEspacoComum[]>([]);
  useEffect(() => {
    if (!predio?.id_predio || !activeUserFracao?.id_fracao) return;
    fetchReservasEspacosMuralFromSupabase(predio.id_predio).then((lista) => {
      setReservasFracaoPortal((lista || []).filter((r) => r.id_fracao === activeUserFracao.id_fracao));
    });
  }, [predio?.id_predio, activeUserFracao?.id_fracao]);
  const [resEspacoPortal, setResEspacoPortal] = useState<ReservaEspacoComum["espaco"]>("SALAO_CONDOMINIO");
  const [resDataPortal, setResDataPortal] = useState(() => new Date().toISOString().split("T")[0]);
  const [resHoraInicioPortal, setResHoraInicioPortal] = useState("10:00");
  const [resHoraFimPortal, setResHoraFimPortal] = useState("18:00");
  const [resFinalidadePortal, setResFinalidadePortal] = useState("");
  const [resPessoasPortal, setResPessoasPortal] = useState(1);
  const [aSubmeterReservaPortal, setASubmeterReservaPortal] = useState(false);

  const handleCriarReservaPortal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!predio?.id_predio || !activeUserFracao?.id_fracao || aSubmeterReservaPortal) return;
    setASubmeterReservaPortal(true);
    try {
      const nova: ReservaEspacoComum = {
        id_reserva: `res-${Date.now()}`,
        id_predio: predio.id_predio,
        id_fracao: activeUserFracao.id_fracao,
        fracao_nome: activeUserFracao.fracao_nome,
        solicitante_nome: activeUserFracao.proprietario?.nome || loggedUser.nome || "Condómino",
        espaco: resEspacoPortal,
        data_evento: resDataPortal,
        hora_inicio: resHoraInicioPortal,
        hora_fim: resHoraFimPortal,
        finalidade: resFinalidadePortal || "Convívio de Condóminos",
        num_pessoas_estimado: resPessoasPortal,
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
      setReservasFracaoPortal((prev) => [nova, ...prev]);
      registarLogAuditoria("Reservas", `Submeteu pedido de reserva de "${resEspacoPortal}"`, predio.id_predio, loggedUser, `Fração ${activeUserFracao.fracao_nome}`);
      fetch("/api/admin?acao=enviar-push-admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id_predio: predio.id_predio,
          title: `📅 Novo pedido de reserva — Fração ${activeUserFracao.fracao_nome}`,
          body: `${resEspacoPortal.replace(/_/g, " ")} em ${resDataPortal} (${resHoraInicioPortal}-${resHoraFimPortal})`
        })
      }).catch(() => {});
      alert("📅 Pedido de reserva submetido com sucesso! Aguarda validação da administração.");
      setResFinalidadePortal("");
    } finally {
      setASubmeterReservaPortal(false);
    }
  };

  const [ocorrenciasReceemCriadasPortal, setOcorrenciasReceemCriadasPortal] = useState<Ocorrencia[]>([]);
  const ocorrenciasFracaoPortal = React.useMemo(() => {
    const daProp = (ocorrencias || []).filter((o) => o.id_fracao === activeUserFracao?.id_fracao);
    const idsProp = new Set(daProp.map((o) => o.id_ocorr));
    const extras = ocorrenciasReceemCriadasPortal.filter((o) => !idsProp.has(o.id_ocorr));
    return [...extras, ...daProp].sort((a, b) => (b.data || "").localeCompare(a.data || ""));
  }, [ocorrencias, activeUserFracao?.id_fracao, ocorrenciasReceemCriadasPortal]);

  const [newIntervEquipamentoPortal, setNewIntervEquipamentoPortal] = useState("Elevador");
  const [newIntervDescPortal, setNewIntervDescPortal] = useState("");
  const [newIntervPhotoPortal, setNewIntervPhotoPortal] = useState<string | null>(null);
  const [newIntervPhotoNamePortal, setNewIntervPhotoNamePortal] = useState("");
  const [aReportarAvariaPortal, setAReportarAvariaPortal] = useState(false);

  const handleEscolherFotoAvariaPortal = (e: React.ChangeEvent<HTMLInputElement>) => {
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
        if (w > MAX) { h = Math.round((h * MAX) / w); w = MAX; }
        canvas.width = w; canvas.height = h;
        canvas.getContext("2d")?.drawImage(img, 0, 0, w, h);
        setNewIntervPhotoPortal(canvas.toDataURL("image/webp", 0.8));
        setNewIntervPhotoNamePortal(file.name || "avaria_foto.webp");
      };
      img.src = ev.target?.result as string;
    };
    reader.readAsDataURL(file);
  };

  const handleReportAvariaPortal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newIntervDescPortal) {
      alert("Por favor escreva uma descrição.");
      return;
    }
    if (!predio?.id_predio || !activeUserFracao?.id_fracao) return;
    setAReportarAvariaPortal(true);
    try {
      const novaOcorrencia: Ocorrencia = {
        id_ocorr: `ocorr-${Date.now()}`,
        id_predio: predio.id_predio,
        id_fracao: activeUserFracao.id_fracao,
        descricao: newIntervDescPortal,
        data: new Date().toISOString().split("T")[0],
        estado: "Pendente",
        medidas_tomadas: "",
        fotos: newIntervPhotoPortal ? [{ name: newIntervPhotoNamePortal || "foto.webp", preview: newIntervPhotoPortal, size: "" }] : [],
        categoria: newIntervEquipamentoPortal
      };
      const ok = await saveOcorrenciaToSupabase(novaOcorrencia);
      if (!ok) {
        alert("❌ Não foi possível registar a avaria. Tente novamente.");
        return;
      }
      setOcorrenciasReceemCriadasPortal((prev) => [novaOcorrencia, ...prev]);
      fetch("/api/admin?acao=enviar-push-admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id_predio: predio.id_predio,
          title: `🚨 Nova Avaria — ${activeUserFracao.piso || "Fração " + (activeUserFracao.fracao_nome || "?")}`,
          body: `${newIntervEquipamentoPortal}: ${newIntervDescPortal}`
        })
      }).catch(() => {});
      alert("Avaria reportada com sucesso! A administração foi notificada.");
      setNewIntervDescPortal("");
      setNewIntervPhotoPortal(null);
      setNewIntervPhotoNamePortal("");
    } finally {
      setAReportarAvariaPortal(false);
    }
  };

  const [obrasReaisPortal, setObrasReaisPortal] = useState<ObraExtraordinaria[]>([]);
  useEffect(() => {
    if (!predio?.id_predio) return;
    fetchObrasExtraFromSupabase(predio.id_predio).then((dados) => { if (dados) setObrasReaisPortal(dados); });
  }, [predio?.id_predio]);

  // Avaliação real (gravada no Supabase, visível também à administração em
  // GestaoVistoriasLimpezas.tsx) — antes só mudava em memória e nunca
  // gravava. Mesmo padrão aplicado em PWACondominoView.tsx.
  const [cleaningRatingsPortal, setCleaningRatingsPortal] = useState<Record<string, number>>({});
  const [cleaningCommentsPortal, setCleaningCommentsPortal] = useState<Record<string, string>>({});
  const [aAvaliarLimpezaIdPortal, setAAvaliarLimpezaIdPortal] = useState<string | null>(null);
  const [limpezasReaisPortal, setLimpezasReaisPortal] = useState<LimpezaRow[]>([]);
  const recarregarLimpezasPortal = () => {
    if (!predio?.id_predio) return;
    fetchLimpezasFromSupabase(predio.id_predio).then((dados) => setLimpezasReaisPortal(dados || []));
  };
  useEffect(() => { recarregarLimpezasPortal(); }, [predio?.id_predio]);
  const limpezasHistoricoPortal = limpezasReaisPortal.map((l) => ({
    id: l.id_limpeza,
    data: formatDatePT(l.data),
    hora: l.hora,
    tecnico: l.executor,
    areas: l.areas || [],
    avariaDetetada: l.observacoes || "Nenhuma",
    estado: "Concluído" as const,
    avaliacaoEstrelas: l.avaliacao_estrelas,
    avaliacaoComentario: l.avaliacao_comentario
  }));
  // Nº de execuções de limpeza ainda por avaliar — pedido explícito do
  // administrador: mostrar isto como notificação no botão "Limpezas" dos
  // cartões iniciais, para incentivar os condóminos a participar.
  const limpezasPorAvaliarCount = limpezasHistoricoPortal.filter(l => l.avaliacaoEstrelas == null).length;

  const handleAvaliarLimpezaPortal = async (idLimpeza: string, estrelas: number) => {
    setAAvaliarLimpezaIdPortal(idLimpeza);
    try {
      const ok = await avaliarLimpezaToSupabase(idLimpeza, {
        avaliacao_estrelas: estrelas,
        avaliacao_comentario: cleaningCommentsPortal[idLimpeza]?.trim() || undefined,
        avaliado_por: activeUserFracao?.fracao_nome
      });
      if (!ok) {
        alert("❌ Não foi possível registar a sua avaliação. A sua sessão pode ter expirado — recarregue a página e tente novamente.");
        return;
      }
      setCleaningRatingsPortal(prev => ({ ...prev, [idLimpeza]: estrelas }));
      recarregarLimpezasPortal();
    } finally {
      setAAvaliarLimpezaIdPortal(null);
    }
  };

  const contactosEmergenciaPortal = predio?.contactos_emergencia && predio.contactos_emergencia.length > 0
    ? predio.contactos_emergencia
    : [];

  // --- SEGURO DE INCÊNDIO DA FRAÇÃO — mesma lógica de consulta/envio já
  // usada na PWA (PWACondominoView), para o condómino ver exatamente o
  // mesmo estado e documentos quer entre pelo telemóvel quer pelo browser.
  const [seguroFracaoPortal, setSeguroFracaoPortal] = useState<SeguroFracao | null>(null);
  const [aEnviarDocSeguroPortal, setAEnviarDocSeguroPortal] = useState<"Apólice" | "Fatura de Pagamento" | null>(null);
  const seguroApoliceInputPortalRef = useRef<HTMLInputElement>(null);
  const seguroFaturaInputPortalRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!activeUserFracao?.id_fracao) {
      setSeguroFracaoPortal(null);
      return;
    }
    let cancelado = false;
    fetchSegurosFracoesFromSupabase([activeUserFracao.id_fracao]).then((lista) => {
      if (!cancelado) setSeguroFracaoPortal(lista && lista.length > 0 ? lista[0] : null);
    });
    return () => { cancelado = true; };
  }, [activeUserFracao?.id_fracao]);

  const seguroStatusPortal: "EXPIRADO" | "POR_RECEBER" | "VALIDO" = (() => {
    const seguradora = seguroFracaoPortal?.seguradora || activeUserFracao?.seguradora;
    const apoliceNum = seguroFracaoPortal?.apolice_numero || activeUserFracao?.apolice_num;
    const validade = seguroFracaoPortal?.apolice_validade || activeUserFracao?.apolice_validade;
    if (!apoliceNum || !String(apoliceNum).trim() || !seguradora || !String(seguradora).trim()) return "POR_RECEBER";
    if (!validade || !String(validade).trim()) return "POR_RECEBER";
    if (seguroFracaoPortal?.estado_validacao === "Pendente") return "POR_RECEBER";
    const valDate = new Date(validade);
    const hoje = new Date();
    hoje.setHours(0, 0, 0, 0);
    valDate.setHours(0, 0, 0, 0);
    if (valDate < hoje) return "EXPIRADO";
    return "VALIDO";
  })();
  const docsAnexosSeguroPortal = seguroFracaoPortal?.documentos_anexos || [];
  const faltaApoliceDocPortal = !docsAnexosSeguroPortal.some(d => d.tipo === "Apólice");
  const faltaFaturaDocPortal = !docsAnexosSeguroPortal.some(d => d.tipo === "Fatura de Pagamento" || d.tipo === "Fatura de Renovação");
  const precisaAtencaoSeguroPortal = seguroStatusPortal !== "VALIDO" || faltaApoliceDocPortal || faltaFaturaDocPortal;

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
  // antes de o seguro contar como válido (mesmo padrão já usado para
  // documentos chegados por email, nunca se confirma sozinho). Reutiliza
  // o mesmo motor de IA já usado do lado da administração
  // (GestaoSinistrosSeguros.tsx, /api/ai?acao=reconhecer-apolice).
  const handleEnviarDocumentoSeguroPortal = async (file: File, tipo: "Apólice" | "Fatura de Pagamento") => {
    if (!activeUserFracao?.id_fracao) return;
    setAEnviarDocSeguroPortal(tipo);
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
        console.warn("[PortalCondomino] Aviso: IA não conseguiu ler o documento de seguro, continua só com o upload:", errIA);
      }

      // Uma fotografia de telemóvel real facilmente passa dos 4-5MB — em
      // base64 isso são milhões de caracteres gravados diretamente na linha
      // da base de dados, o que fazia a gravação falhar em silêncio e o
      // anexo nem sempre abrir depois. Carrega-se para o Storage e guarda-se
      // só a URL assinada (mesmo padrão já usado para faturas/documentos
      // em toda a app).
      const caminho = `seguros/${predio?.id_predio || "geral"}/${activeUserFracao.id_fracao}/${Date.now()}-${file.name}`;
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
      const base = seguroFracaoPortal || {
        id: `seg-frac-${activeUserFracao.id_fracao}`,
        fracao_id: activeUserFracao.id_fracao,
        seguradora: activeUserFracao?.seguradora || "",
        apolice_numero: activeUserFracao?.apolice_num || "",
        apolice_validade: activeUserFracao?.apolice_validade || null,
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
        estado_validacao: "Pendente",
        submetido_por: "condomino"
      };
      // O valor antigo só existe aqui, neste instante — assim que se grava,
      // fica logo substituído pelo novo (ver merge acima). Sem isto na
      // notificação, a administração só via o valor final já fundido, sem
      // saber se mudou algo de concreto em relação ao que tinha antes.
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
      setSeguroFracaoPortal(seguroAtualizado);
      registarLogAuditoria("Seguros", "Condómino submeteu documento de seguro", predio?.id_predio, loggedUser, `Fração ${activeUserFracao.fracao_nome} — ${tipo}: ${file.name}`);

      // Notifica a Administração por push real — pedido explícito do
      // administrador: ficou definido que receberia notificação para
      // confirmar, mas isto nunca foi implementado (o upload ficava
      // "Pendente" em silêncio, só visível a quem fosse manualmente abrir
      // Seguro de Incêndio & Sinistros e reparasse no emblema "Submetido
      // pelo Condómino"). Mesmo endpoint/mecanismo já usado para mensagens
      // diretas do condómino (enviar-push-admin, só chega a quem ativou
      // notificações push da administração).
      fetch("/api/admin?acao=enviar-push-admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id_predio: predio?.id_predio,
          title: `🛡️ Seguro submetido — Fração ${activeUserFracao.fracao_nome}`,
          body: `${loggedUser.nome} enviou ${tipo.toLowerCase()} para confirmação.${resumoMudancas}`
        })
      }).catch(console.error);

      alert(`✅ ${tipo} enviada com sucesso!${dadosIA.seguradora ? ` A IA já identificou: ${dadosIA.seguradora}${dadosIA.apolice_numero ? ` (apólice ${dadosIA.apolice_numero})` : ""}.` : ""} A administração irá confirmar os dados em breve.`);
    } finally {
      setAEnviarDocSeguroPortal(null);
    }
  };

  // Carregar mensagens reais (Supabase) da fração do condómino autenticado.
  // Cada "ticket" (MensagemAdministracao) corresponde a uma conversa; a 1ª
  // mensagem é sempre do condómino e a 2ª (se existir) vira a resposta do admin.
  const carregarMensagensReais = React.useCallback(async () => {
    if (!activeUserFracao?.id_fracao || !predio?.id_predio) return;
    const convs = await fetchConversasFromSupabase(predio.id_predio);
    const minhas = (convs || []).filter(c => c.id_fracao === activeUserFracao.id_fracao);
    const tickets: MensagemAdministracao[] = [];
    for (const c of minhas) {
      const msgs = await fetchMensagensConversaFromSupabase(c.id_conversa);
      const primeira = (msgs || [])[0];
      if (!primeira) continue;
      const resposta = (msgs || []).find(m => m.autor === "administracao");
      tickets.push({
        id: c.id_conversa,
        id_fracao: c.id_fracao,
        nome_remetente: `${loggedUser.nome} (${activeUserFracao.piso || "Fração " + activeUserFracao.fracao_nome})`,
        assunto: c.assunto || "Mensagem Direta",
        mensagem: primeira.texto,
        data: primeira.created_at ? new Date(primeira.created_at).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" }) : "",
        anexoWebP: primeira.anexo_tipo !== "audio" ? primeira.anexo_url || null : null,
        audioUrl: primeira.anexo_tipo === "audio" ? primeira.anexo_url : null,
        anexoTipo: primeira.anexo_tipo,
        anexoNome: primeira.anexo_nome,
        estado: resposta ? "Respondida" : "Pendente",
        respostaAdmin: resposta?.texto,
        dataResposta: resposta?.created_at ? new Date(resposta.created_at).toLocaleTimeString("pt-PT", { hour: "2-digit", minute: "2-digit" }) : undefined,
        anexoRespostaUrl: resposta?.anexo_url,
        anexoRespostaTipo: resposta?.anexo_tipo,
        anexoRespostaNome: resposta?.anexo_nome
      });
    }
    setMensagens(tickets.reverse());
  }, [activeUserFracao?.id_fracao, predio?.id_predio, loggedUser.nome]);

  useEffect(() => { carregarMensagensReais(); }, [carregarMensagensReais]);

  // Conversa completa (estilo WhatsApp) com a administração — substitui o
  // "bilhete" (1ª mensagem + 1ª resposta) por todas as mensagens reais da
  // conversa, em ordem, incluindo anexos e contagem real de por-ler.
  const idConversaPortal = activeUserFracao?.id_fracao ? "conv-" + activeUserFracao.id_fracao : "";
  const [mensagensThreadPortal, setMensagensThreadPortal] = useState<MensagemConversa[]>([]);

  // Atualização por consulta periódica (substitui o Realtime do Supabase) —
  // a subscrição "postgres_changes" exigia que "mensagens_conversa" e
  // "conversas" ficassem acessíveis pela chave pública (anon), o que o
  // Supabase sinalizou como vulnerabilidade crítica "Table publicly
  // accessible" (RLS desativado): qualquer pessoa com essa chave — pública
  // por natureza, vem embutida no código do site — conseguia ler, editar ou
  // apagar as conversas de todos os condóminos. Com RLS ativo e sem
  // política de leitura pública, o Realtime deixa de poder entregar
  // eventos; passa a verificar sozinho a cada 5s pela mesma rota /api/data
  // já usada em todo o resto da app (exige sessão válida, nunca a chave
  // pública).
  const idsMensagensVistasPortalRef = useRef<Set<string>>(new Set());
  const primeiraVerificacaoThreadPortalRef = useRef(true);
  const carregarThreadPortal = React.useCallback(async () => {
    if (!idConversaPortal) return;
    const dados = await fetchMensagensConversaFromSupabase(idConversaPortal);
    if (!dados) return;
    const novasDoAdmin = primeiraVerificacaoThreadPortalRef.current
      ? []
      : dados.filter(m => m.autor === "administracao" && !idsMensagensVistasPortalRef.current.has(m.id_mensagem));
    dados.forEach(m => idsMensagensVistasPortalRef.current.add(m.id_mensagem));
    primeiraVerificacaoThreadPortalRef.current = false;
    setMensagensThreadPortal(dados);
    if (novasDoAdmin.length > 0) {
      playNotificationTone();
      const ultima = novasDoAdmin[novasDoAdmin.length - 1];
      if (typeof Notification !== "undefined" && Notification.permission === "granted") {
        try { new Notification("Nova mensagem da Administração", { body: ultima.texto, icon: "/marca/10-icone-negativo.png" }); } catch {}
      }
      carregarMensagensReais();
    }
  }, [idConversaPortal, carregarMensagensReais]);

  useEffect(() => {
    if (!idConversaPortal) return;
    carregarThreadPortal();
    const interval = setInterval(carregarThreadPortal, 5000);
    return () => clearInterval(interval);
  }, [idConversaPortal, carregarThreadPortal]);

  const naoLidasThreadPortal = mensagensThreadPortal.filter(m => m.autor === "administracao" && !m.lida).length;

  // Mantém a lista de "bilhetes" (conversas) em sincronia — o som/notificação
  // de nova resposta já fica a cargo do polling do thread acima.
  useEffect(() => {
    if (!activeUserFracao?.id_fracao) return;
    const interval = setInterval(carregarMensagensReais, 5000);
    return () => clearInterval(interval);
  }, [activeUserFracao?.id_fracao, carregarMensagensReais]);

  useEffect(() => {
    if (!msgDrawerOpen || !idConversaPortal || naoLidasThreadPortal === 0) return;
    marcarMensagensConversaComoLidas(idConversaPortal, "administracao").then(() => {
      setMensagensThreadPortal(prev => prev.map(m => m.autor === "administracao" ? { ...m, lida: true } : m));
    });
  }, [msgDrawerOpen, idConversaPortal]);

  // Comunicados, Sondagens & Questionários (feed real do condómino)
  const [comunicadosFeed, setComunicadosFeed] = useState<Comunicado[]>([]);
  const [sondagensFeed, setSondagensFeed] = useState<Sondagem[]>([]);
  const [questionariosFeed, setQuestionariosFeed] = useState<Questionario[]>([]);
  const [respostaQuestTexto, setRespostaQuestTexto] = useState<{ [id: string]: string }>({});
  const [aEnviarVoto, setAEnviarVoto] = useState<string>("");
  const [aEnviarResposta, setAEnviarResposta] = useState<string>("");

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

  // Relatório de Leitura ("quem leu", como o visto do WhatsApp) — regista
  // que esta fração abriu/viu cada comunicado, sondagem e questionário.
  // idsLeiturasRegistadasRef evita repetir a chamada a cada re-render.
  const idsLeiturasRegistadasRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!predio?.id_predio || !activeUserFracao?.id_fracao) return;
    const marcar = (tipo: "comunicado" | "sondagem" | "questionario", id: string) => {
      const chave = `${tipo}:${id}`;
      if (idsLeiturasRegistadasRef.current.has(chave)) return;
      idsLeiturasRegistadasRef.current.add(chave);
      registarLeituraConteudo(tipo, id, predio.id_predio, activeUserFracao.id_fracao, activeUserFracao.fracao_nome, loggedUser.email, loggedUser.nome).catch(() => {});
    };
    comunicadosFeed.forEach(c => marcar("comunicado", c.id_comunicado));
    sondagensFeed.forEach(s => marcar("sondagem", s.id_sondagem));
    questionariosFeed.forEach(q => marcar("questionario", q.id_questionario));
  }, [comunicadosFeed, sondagensFeed, questionariosFeed, predio?.id_predio, activeUserFracao?.id_fracao, activeUserFracao?.fracao_nome, loggedUser.email, loggedUser.nome]);

  // Votações de Propostas de Orçamento — o administrador publica um
  // concurso (RFP) para os condóminos votarem na proposta que preferem;
  // votação CONSULTIVA (informa a adjudicação, não decide sozinha).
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
  // existe); assim que a votação carrega, desloca a página até à secção.
  useEffect(() => {
    if (rfpsVotacaoFeed.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("abrir") !== "votacao-concurso") return;
    setTimeout(() => document.getElementById("votacoes-orcamentos")?.scrollIntoView({ behavior: "smooth", block: "start" }), 300);
  }, [rfpsVotacaoFeed]);

  const jaVotouProposta = (idRfp: string) => (votosPorRfpFeed[idRfp] || []).some(v => v.id_fracao === activeUserFracao?.id_fracao);

  const handleVotarProposta = async (idRfp: string, idProposal: string) => {
    if (!activeUserFracao?.id_fracao || aVotarProposta) return;
    setAVotarProposta(idRfp);
    try {
      const ok = await saveVotoPropostaToSupabase({
        id_voto: "votoprop_" + Date.now(),
        id_rfp: idRfp,
        id_fracao: activeUserFracao.id_fracao,
        id_proposal: idProposal
      });
      if (!ok) {
        alert("❌ Não foi possível registar o voto. Tente novamente.");
        return;
      }
      registarLogAuditoria("Concursos", "Fração votou numa proposta de orçamento", predio?.id_predio, loggedUser, `Fração ${activeUserFracao.fracao_nome} — concurso ${idRfp}`);
      await carregarVotacoesOrcamentos();
    } finally {
      setAVotarProposta("");
    }
  };

  const jaVotou = (s: Sondagem) => (s.votos || []).some(v => v.id_fracao === activeUserFracao?.id_fracao);
  const jaRespondeu = (q: Questionario) => (q.respostas || []).some(r => r.id_fracao === activeUserFracao?.id_fracao);

  // Só os papéis de condómino votam/respondem — a administração e os
  // perfis de serviço (técnico, limpezas, etc.) que acedam a este portal
  // (ex: para pré-visualizar) só veem os resultados, nunca um pedido de
  // voto/resposta.
  const ehCondominoComVoto = ["USER", "INQUILINO", "COPROPRIETARIO"].includes(loggedUser.role);

  const handleVotarSondagem = async (idSondagem: string, opcao: string) => {
    if (!ehCondominoComVoto || !activeUserFracao?.id_fracao || aEnviarVoto) return;
    setAEnviarVoto(idSondagem);
    try {
      const ok = await saveVotoSondagemToSupabase({
        id_voto: "voto_" + Date.now(),
        id_sondagem: idSondagem,
        id_fracao: activeUserFracao.id_fracao,
        opcao_escolhida: opcao,
        permilagem: activeUserFracao.permilagem || 0
      });
      if (!ok) {
        alert("❌ Não foi possível registar o seu voto. A sua sessão pode ter expirado — recarregue a página e tente novamente.");
        return;
      }
      await carregarFeedComunicacao();
    } finally {
      setAEnviarVoto("");
    }
  };

  const handleResponderQuestionario = async (idQuestionario: string) => {
    if (loggedUser.role !== "USER" || !activeUserFracao?.id_fracao || aEnviarResposta) return;
    const texto = respostaQuestTexto[idQuestionario];
    if (!texto?.trim()) return;
    setAEnviarResposta(idQuestionario);
    try {
      const ok = await saveRespostaQuestionarioToSupabase({
        id_resposta: "resp_" + Date.now(),
        id_questionario: idQuestionario,
        id_fracao: activeUserFracao.id_fracao,
        resposta_texto: texto
      });
      if (!ok) {
        alert("❌ Não foi possível enviar a sua resposta. A sua sessão pode ter expirado — recarregue a página e tente novamente.");
        return;
      }
      setRespostaQuestTexto(prev => ({ ...prev, [idQuestionario]: "" }));
      await carregarFeedComunicacao();
    } finally {
      setAEnviarResposta("");
    }
  };

  return (
    <div className="space-y-6">
      {/* Tab Switcher */}
      <div className="flex justify-between items-center border-b border-slate-200 pb-4">
        <div className="flex space-x-2">
          {loggedUser.role === "ADMIN" ? (
            <button
              onClick={() => setActiveTab("backoffice")}
              className={`px-4 py-2 text-xs font-bold uppercase rounded-lg transition-all cursor-pointer ${
                activeTab === "backoffice"
                  ? "bg-slate-900 text-white shadow-sm"
                  : "bg-white text-slate-600 hover:bg-slate-50 border border-slate-200"
              }`}
            >
              <i className="fa-solid fa-laptop-code mr-1.5"></i> Backoffice de Controlo
            </button>
          ) : (
            <button
              onClick={() => setActiveTab("portal")}
              className={`px-4 py-2 text-xs font-bold uppercase rounded-lg transition-all cursor-pointer ${
                activeTab === "portal"
                  ? "bg-emerald-600 text-white shadow-sm"
                  : "bg-white text-slate-600 hover:bg-slate-50 border border-slate-200"
              }`}
            >
              <i className="fa-solid fa-home mr-1.5"></i> Portal do Condómino (PWA)
            </button>
          )}

          {/* Tester toggle — só para o ADMIN inspecionar as duas vistas.
              Nunca visível para condóminos/inquilinos: dava acesso ao
              backoffice com dados de todos os residentes. */}
          {loggedUser.role === "ADMIN" && (
            <button
              onClick={() => setActiveTab(activeTab === "portal" ? "backoffice" : "portal")}
              className="px-3 py-2 text-[10px] font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
              title="Alternar vista apenas para simulação do motor"
              aria-label="Alternar vista apenas para simulação do motor"
            >
              <i className="fa-solid fa-arrows-rotate mr-1"></i> Simular Outra Vista ({activeTab === "portal" ? "Backoffice" : "Portal"})
            </button>
          )}
        </div>

        <div className="flex space-x-2">
          {activeTab === "portal" && (
            <>
              {/* "Arquivo Digital" saiu daqui — substituído por "Limpezas",
                  com o nº de execuções por avaliar bem visível, para
                  incentivar os condóminos a participar (pedido explícito
                  do administrador). O modal do Arquivo Digital continua no
                  código (ver showArquivoDigital mais abaixo), só deixou de
                  ter um botão a abri-lo aqui. */}
              <button
                onClick={() => { setServicosTab("limpezas"); setShowServicos(true); }}
                className="relative bg-emerald-50 border border-emerald-200 text-emerald-700 font-semibold px-3 py-1.5 rounded-lg text-xs hover:bg-emerald-100 transition-all cursor-pointer"
              >
                <i className="fa-solid fa-broom mr-1.5"></i> Limpezas
                {limpezasPorAvaliarCount > 0 && (
                  <span className="absolute -top-2 -right-2 bg-amber-500 text-white text-[10px] font-extrabold h-5 min-w-5 px-1 rounded-full flex items-center justify-center shadow-sm animate-pulse">
                    {limpezasPorAvaliarCount}
                  </span>
                )}
              </button>
              <button
                onClick={() => { setServicosTab("avarias"); setShowServicos(true); }}
                className="bg-rose-50 border border-rose-200 text-rose-700 font-semibold px-3 py-1.5 rounded-lg text-xs hover:bg-rose-100 transition-all cursor-pointer"
              >
                <i className="fa-solid fa-screwdriver-wrench mr-1.5"></i> Serviços do Condomínio
              </button>
            </>
          )}
          <button
            onClick={handleSendPwaLink}
            className="bg-emerald-50 border border-emerald-200 text-emerald-700 font-semibold px-3 py-1.5 rounded-lg text-xs hover:bg-emerald-100 transition-all cursor-pointer"
          >
            <i className="fa-solid fa-share-nodes mr-1.5"></i> Enviar link da PWA
          </button>
        </div>
      </div>


      {/* --- PORTAL DO CONDÓMINO (PWA SCREEN) --- */}
      {activeTab === "portal" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

          {/* CHAMADA DE ATENÇÃO — SEGURO DE INCÊNDIO EM FALTA/EXPIRADO.
              Mesma lógica da PWA: avisa logo no ecrã inicial quem ainda não
              enviou a apólice e/ou a última fatura do seguro obrigatório. */}
          {loggedUser.role !== "INQUILINO" && loggedUser.role !== "COPROPRIETARIO" && precisaAtencaoSeguroPortal && (
            <div className="lg:col-span-3 bg-red-50 border border-red-200 rounded-xl p-4 shadow-sm flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="h-9 w-9 rounded-lg bg-white text-red-600 flex items-center justify-center shrink-0">
                  <i className="fa-solid fa-fire-extinguisher"></i>
                </span>
                <div>
                  <span className="text-xs font-black text-red-800 block">
                    {seguroStatusPortal === "EXPIRADO" ? "Seguro de Incêndio Expirado" : "Seguro de Incêndio Pendente"}
                  </span>
                  <span className="text-[11px] text-red-700">
                    {faltaApoliceDocPortal && faltaFaturaDocPortal
                      ? "Envie a apólice e a última fatura do seguro desta fração."
                      : faltaApoliceDocPortal
                      ? "Envie a apólice do seguro desta fração."
                      : faltaFaturaDocPortal
                      ? "Envie a última fatura de renovação do seguro."
                      : "Dados por confirmar pela administração."}
                  </span>
                </div>
              </div>
              <a href="#seguro-incendio-fracao" className="text-[11px] font-bold text-red-700 hover:text-red-900 shrink-0 flex items-center gap-1">
                Ver <i className="fa-solid fa-arrow-down"></i>
              </a>
            </div>
          )}

          {/* Col 1: Condómino Card & Profile */}
          <div className="lg:col-span-1 space-y-6">
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="bg-gradient-to-r from-emerald-600 to-teal-700 px-6 py-8 text-white relative">
                <div className="flex items-center space-x-4">
                  <div className="h-16 w-16 rounded-full bg-slate-100/10 border-2 border-white/40 flex items-center justify-center text-white overflow-hidden relative group shrink-0">
                    {activeUserFracao?.proprietario.foto ? (
                      <img src={activeUserFracao.proprietario.foto} alt="Perfil" className="h-full w-full object-cover" />
                    ) : (
                      <i className="fa-solid fa-user text-3xl"></i>
                    )}
                    <button
                      onClick={() => profileFileRef.current?.click()}
                      className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity text-[10px] font-bold"
                    >
                      Alterar
                    </button>
                  </div>
                  <input
                    type="file"
                    ref={profileFileRef}
                    onChange={handleProfilePhotoChange}
                    accept="image/*"
                    className="hidden"
                  />
                  <div>
                    <h3 className="font-bold text-lg leading-tight">{loggedUser.nome}</h3>
                    <p className="text-emerald-200 text-xs font-semibold uppercase tracking-wider">
                      {activeUserFracao?.piso || `Fração ${activeUserFracao?.fracao_nome || "A"}`}
                    </p>
                    <p className="text-emerald-100 text-[10px] mt-1 font-mono-custom">
                      Permilagem: {activeUserFracao?.permilagem || 150}‰
                    </p>
                  </div>
                </div>

                {/* Biometrics button */}
                <div className="mt-6 pt-4 border-t border-white/20 flex justify-between items-center">
                  <span className="text-xs text-emerald-100 flex items-center">
                    <i className="fa-solid fa-fingerprint mr-1.5 text-sm"></i> Acesso Biométrico
                  </span>
                  <div className="flex items-center space-x-2">
                    {biometricsActive && (
                      <button
                        onClick={simulateBiometricLogin}
                        className="bg-white/10 hover:bg-white/20 border border-white/20 text-white text-[10px] font-bold px-2 py-1 rounded"
                      >
                        Autenticar
                      </button>
                    )}
                    <button
                      onClick={handleToggleBiometrics}
                      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 focus:outline-none ${
                        biometricsActive ? "bg-emerald-400" : "bg-white/20"
                      }`}
                    >
                      <span
                        className={`pointer-events-none inline-block h-4 w-4 transform rounded-full bg-white shadow ring-0 transition duration-200 ${
                          biometricsActive ? "translate-x-4" : "translate-x-0"
                        }`}
                      />
                    </button>
                  </div>
                </div>
              </div>

              {/* Cartão fixo de Dados Bancários — mesmo conteúdo e cor
                  salmão da PWA, para não haver diferenças entre o que o
                  condómino vê no browser e no telemóvel. Tinha sido
                  acrescentado antes mas perdeu-se num revert desta noite. */}
              <div className="px-6 pt-6">
                {(() => {
                  const contaPrincipalPortal = contas.find(c => c.is_principal) || contas[0];
                  const contaExtraPortal = contas.find(c => !c.is_principal && c.id_conta !== contaPrincipalPortal?.id_conta);
                  const ibanPredioPortal = contaPrincipalPortal?.iban || (predio as any).iban || "IBAN não configurado — contacte a administração";
                  const emailComprovativosPortal = (predio as any).email_condominio || (predio as any).email || "bentorodrigues2@gmail.com";
                  const referenciaFracaoPortal = activeUserFracao?.referencia_br23e || "—";
                  const temQuotaExtraPortal = avisos.some(
                    (a: any) => a.id_fracao === activeUserFracao?.id_fracao && String(a.tipo || "").includes("Extraordinária") && (a.estado === "Pendente" || a.estado === "Paga Parcialmente")
                  );
                  const referenciaExtraFracaoPortal = gerarReferenciaBR23EExtra(activeUserFracao?.fracao_nome, activeUserFracao?.id_fracao);
                  const copiar = (valor: string) => { try { navigator.clipboard.writeText(valor); } catch {} };
                  const LinhaCopiavelPortal = ({ label, valor }: { label: string; valor: string }) => (
                    <div className="space-y-0.5">
                      <div className="flex justify-between items-center">
                        <span className="text-[9px] text-amber-700/80 font-extrabold uppercase tracking-wider">{label}</span>
                        <button type="button" onClick={() => copiar(valor)} className="text-amber-700 hover:text-amber-900 font-bold text-[9px] cursor-pointer">Copiar</button>
                      </div>
                      <strong className="text-amber-950 block font-mono text-[11px] tracking-tight break-all">{valor}</strong>
                    </div>
                  );
                  return (
                    <div className="bg-orange-50 border border-orange-200 p-4 rounded-xl shadow-sm space-y-3 text-[10px]">
                      <span className="text-[10px] font-extrabold text-orange-700 uppercase tracking-widest block flex items-center gap-1.5">
                        <i className="fa-solid fa-circle-info"></i> Dados Bancários
                      </span>
                      <LinhaCopiavelPortal label="IBAN do Condomínio" valor={ibanPredioPortal} />
                      {contaExtraPortal?.iban && (
                        <LinhaCopiavelPortal label="IBAN da Conta de Quotas Extra" valor={contaExtraPortal.iban} />
                      )}
                      <LinhaCopiavelPortal label="Email para Comprovativos" valor={emailComprovativosPortal} />
                      <LinhaCopiavelPortal label="Referência da Fração" valor={referenciaFracaoPortal} />
                      {temQuotaExtraPortal && (
                        <LinhaCopiavelPortal label="Referência da Fração — Quotas Extra" valor={referenciaExtraFracaoPortal} />
                      )}
                    </div>
                  );
                })()}
              </div>

              {/* SALDO DAS CONTAS DO CONDOMÍNIO — transparência pedida
                  explicitamente pela administração, paridade com a PWA: o
                  condómino via só o IBAN para onde pagar, nunca quanto
                  dinheiro o condomínio tem de facto em cada conta real. */}
              {contas.length > 0 && (
                <div className="px-6 pt-6">
                  <div className="bg-white border border-slate-100 p-4 rounded-xl shadow-sm space-y-2 text-[10px]">
                    <span className="text-[9px] font-extrabold text-teal-600 uppercase tracking-widest block">Saldo das Contas do Condomínio</span>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {contas.map((c) => (
                        <div key={c.id_conta} className="bg-slate-50 p-2.5 rounded-lg border border-slate-100 flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="text-[8px] text-slate-600 font-extrabold uppercase tracking-wider block truncate">{c.banco}{c.tipo ? ` — ${c.tipo}` : ""}</span>
                          </div>
                          <strong className={`font-mono text-[11px] whitespace-nowrap ${Number(c.saldo || 0) >= 0 ? "text-emerald-700" : "text-red-600"}`}>
                            {Number(c.saldo || 0).toFixed(2)} €
                          </strong>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* SEGURO DE INCÊNDIO DA FRAÇÃO — consulta dos dados e
                  documentos já carregados pela administração, mais envio da
                  apólice/última fatura em falta diretamente pelo condómino.
                  Não aparece para inquilino/coproprietário. */}
              {loggedUser.role !== "INQUILINO" && loggedUser.role !== "COPROPRIETARIO" && (
                <div id="seguro-incendio-fracao" className="px-6 pt-6">
                  <div className="bg-sky-50 border border-sky-200 p-4 rounded-xl shadow-sm space-y-3 text-[10px]">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] font-extrabold text-sky-700 uppercase tracking-widest flex items-center gap-1.5">
                        <i className="fa-solid fa-shield-halved"></i> Seguro de Incêndio
                      </span>
                      <span className={`text-[9px] font-bold px-2 py-0.5 rounded-full border flex items-center gap-1 ${
                        seguroStatusPortal === "VALIDO" ? "bg-emerald-50 border-emerald-200 text-emerald-700" :
                        seguroStatusPortal === "EXPIRADO" ? "bg-red-50 border-red-200 text-red-700" :
                        "bg-amber-50 border-amber-200 text-amber-700"
                      }`}>
                        <i className={`fa-solid ${seguroStatusPortal === "VALIDO" ? "fa-circle-check" : "fa-triangle-exclamation"}`}></i>
                        {seguroStatusPortal === "VALIDO" ? "Válido" : seguroStatusPortal === "EXPIRADO" ? "Expirado" : "Pendente"}
                      </span>
                    </div>

                    <div className="space-y-1.5">
                      <div className="flex justify-between">
                        <span className="text-slate-600">Seguradora</span>
                        <span className="font-bold text-slate-800">{seguroFracaoPortal?.seguradora || activeUserFracao?.seguradora || "—"}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-600">Nº Apólice</span>
                        <span className="font-bold text-slate-800 font-mono">{seguroFracaoPortal?.apolice_numero || activeUserFracao?.apolice_num || "—"}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-600">Validade</span>
                        <span className="font-bold text-slate-800">{formatDatePT(seguroFracaoPortal?.apolice_validade || activeUserFracao?.apolice_validade) || "—"}</span>
                      </div>
                    </div>

                    {docsAnexosSeguroPortal.length > 0 && (
                      <div className="space-y-1.5 pt-1 border-t border-sky-100">
                        {docsAnexosSeguroPortal.map((doc, idx) => (
                          <a
                            key={idx}
                            href={doc.url}
                            download={doc.nome}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="flex items-center justify-between bg-white p-2 rounded-lg border border-sky-100"
                          >
                            <span className="flex items-center gap-1.5 text-slate-700 truncate">
                              <i className="fa-solid fa-file-lines text-sky-500 shrink-0"></i>
                              <span className="truncate">{doc.tipo} — {doc.nome}</span>
                            </span>
                            <i className="fa-solid fa-download text-slate-500 shrink-0 ml-1.5"></i>
                          </a>
                        ))}
                      </div>
                    )}

                    <div className="flex gap-2 pt-1 border-t border-sky-100">
                      <input
                        ref={seguroApoliceInputPortalRef}
                        type="file"
                        // Antes só aceitava imagens/PDF — muitas apólices e
                        // faturas chegam em Word (.doc/.docx) da seguradora,
                        // e o seletor de ficheiros nem deixava escolher esse
                        // tipo de ficheiro. A IA de leitura automática só lê
                        // imagem/PDF — para Word, fica só o upload sem
                        // preenchimento automático dos campos, mas o
                        // documento fica sempre arquivado.
                        accept="image/*,application/pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handleEnviarDocumentoSeguroPortal(file, "Apólice");
                          e.target.value = "";
                        }}
                      />
                      <button
                        type="button"
                        disabled={aEnviarDocSeguroPortal !== null}
                        onClick={() => seguroApoliceInputPortalRef.current?.click()}
                        className="flex-1 bg-sky-600 hover:bg-sky-700 disabled:opacity-60 text-white font-bold py-2 rounded-lg text-[10px] transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                      >
                        <i className="fa-solid fa-file-arrow-up"></i>
                        <span>{aEnviarDocSeguroPortal === "Apólice" ? "A enviar..." : "Enviar Apólice"}</span>
                      </button>
                      <input
                        ref={seguroFaturaInputPortalRef}
                        type="file"
                        accept="image/*,application/pdf,.doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) handleEnviarDocumentoSeguroPortal(file, "Fatura de Pagamento");
                          e.target.value = "";
                        }}
                      />
                      <button
                        type="button"
                        disabled={aEnviarDocSeguroPortal !== null}
                        onClick={() => seguroFaturaInputPortalRef.current?.click()}
                        className="flex-1 bg-slate-700 hover:bg-slate-800 disabled:opacity-60 text-white font-bold py-2 rounded-lg text-[10px] transition-colors cursor-pointer flex items-center justify-center gap-1.5"
                      >
                        <i className="fa-solid fa-file-arrow-up"></i>
                        <span>{aEnviarDocSeguroPortal === "Fatura de Pagamento" ? "A enviar..." : "Enviar Fatura de Pagamento"}</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Personal Data Form (Address is Read-only) */}
              <div className="p-6">
                <form onSubmit={handleSaveProfile} className="space-y-4">
                  <h4 className="text-xs font-bold uppercase text-slate-600 tracking-wider">Dados do Perfil</h4>
                  
                  {profileSuccessMsg && (
                    <div className="bg-emerald-50 text-emerald-800 p-2.5 rounded text-xs font-medium">
                      {profileSuccessMsg}
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-3">
                    <div className="flex flex-col col-span-2">
                      <label className="text-[10px] font-bold text-slate-600 uppercase mb-1">Nome Completo *</label>
                      <input
                        type="text"
                        value={editedNome}
                        onChange={(e) => setEditedNome(e.target.value)}
                        className="border border-slate-200 px-3 py-1.5 text-xs rounded-lg focus:outline-emerald-500"
                      />
                    </div>
                    <div className="flex flex-col">
                      <label className="text-[10px] font-bold text-slate-600 uppercase mb-1">E-mail de Login *</label>
                      <input
                        type="email"
                        value={editedEmail}
                        onChange={(e) => setEditedEmail(e.target.value)}
                        className="border border-slate-200 px-3 py-1.5 text-xs rounded-lg focus:outline-emerald-500"
                      />
                    </div>
                    <div className="flex flex-col">
                      <label className="text-[10px] font-bold text-slate-600 uppercase mb-1">Telemóvel</label>
                      <input
                        type="text"
                        value={editedTlm}
                        onChange={(e) => setEditedTlm(e.target.value)}
                        className="border border-slate-200 px-3 py-1.5 text-xs rounded-lg focus:outline-emerald-500"
                      />
                    </div>
                    <div className="flex flex-col">
                      <label className="text-[10px] font-bold text-slate-600 uppercase mb-1">NIF *</label>
                      <input
                        type="text"
                        value={editedNif}
                        onChange={(e) => setEditedNif(e.target.value)}
                        className="border border-slate-200 px-3 py-1.5 text-xs rounded-lg focus:outline-emerald-500"
                      />
                    </div>
                    <div className="flex flex-col">
                      <label className="text-[10px] font-bold text-slate-600 uppercase mb-1">Aniversário</label>
                      <input
                        type="date"
                        value={editedBirthday}
                        onChange={(e) => setEditedBirthday(e.target.value)}
                        className="border border-slate-200 px-3 py-1.5 text-xs rounded-lg focus:outline-emerald-500"
                      />
                    </div>

                    <div className="flex flex-col col-span-2">
                      <label className="text-[10px] font-bold text-slate-600 uppercase mb-1">IBAN de Cobrança</label>
                      <input
                        type="text"
                        value={editedIban}
                        onChange={(e) => setEditedIban(e.target.value)}
                        className="border border-slate-200 px-3 py-1.5 text-xs rounded-lg focus:outline-emerald-500 font-mono-custom"
                        placeholder="PT50..."
                      />
                    </div>

                    <div className="flex flex-col">
                      <label className="text-[10px] font-bold text-slate-600 uppercase mb-1">Titular da Conta</label>
                      <input
                        type="text"
                        value={editedTitular}
                        onChange={(e) => setEditedTitular(e.target.value)}
                        className="border border-slate-200 px-3 py-1.5 text-xs rounded-lg focus:outline-emerald-500"
                      />
                    </div>
                    <div className="flex flex-col">
                      <label className="text-[10px] font-bold text-slate-600 uppercase mb-1">Entidade Bancária</label>
                      <input
                        type="text"
                        value={editedBanco}
                        onChange={(e) => setEditedBanco(e.target.value)}
                        className="border border-slate-200 px-3 py-1.5 text-xs rounded-lg focus:outline-emerald-500"
                      />
                    </div>

                    {/* Address - Strictly read-only ("exceto morada") */}
                    <div className="flex flex-col col-span-2">
                      <label className="text-[10px] font-bold text-slate-600 uppercase mb-1 flex items-center">
                        Morada do Prédio (Bloqueado) <i className="fa-solid fa-lock ml-1 text-slate-600"></i>
                      </label>
                      <input
                        type="text"
                        value={`${predio?.morada_linha1 || ""}, ${predio?.num_porta || ""}`}
                        disabled
                        className="bg-slate-50 border border-slate-100 text-slate-600 px-3 py-1.5 text-xs rounded-lg cursor-not-allowed font-medium"
                      />
                      <span className="text-[9px] text-slate-600 mt-0.5">
                        A alteração da morada requer submissão de escritura à administração.
                      </span>
                    </div>
                  </div>

                  <button
                    type="submit"
                    className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2 px-4 rounded-lg text-xs transition-colors cursor-pointer"
                  >
                    Guardar Alterações do Perfil
                  </button>
                </form>

                {/* Submenu Expansível de Segurança */}
                <div className="mt-4 pt-4 border-t border-slate-100">
                  <UserSecuritySubmenu
                    userEmail={editedEmail || loggedUser.email}
                    userRole={loggedUser.role}
                    biometricsEnabled={biometricsEnabled}
                    setBiometricsEnabled={setBiometricsEnabled}
                    idPredio={predio.id_predio}
                    idFracao={activeUserFracao?.id_fracao}
                  />
                </div>

                {/* CATEGORIAS OPCIONAIS DE NOTIFICAÇÕES PUSH — paridade com
                    a PWA (notifPrefs/handleTogglePref), gravadas em
                    profiles.notificacoes_preferencias, sincronizam entre
                    dispositivos independentemente de por onde entrar. */}
                {notifPrefsPortal && (
                  <div className="mt-4 pt-4 border-t border-slate-100">
                    <div className="p-3 bg-slate-50 rounded-xl border border-slate-100 space-y-2">
                      <span className="text-[9.5px] font-bold text-slate-600 uppercase tracking-wide block mb-1">Notificações Push — Categorias Opcionais</span>
                      {([
                        { key: "optional_finances", label: "Financeiro" },
                        { key: "optional_reservations", label: "Reservas" },
                        { key: "optional_cleaning", label: "Limpezas" }
                      ] as const).map(cat => (
                        <label key={cat.key} className="flex items-center justify-between gap-2 cursor-pointer">
                          <span className="text-[11px] text-slate-700 font-medium">{cat.label}</span>
                          <input
                            type="checkbox"
                            checked={Boolean(notifPrefsPortal[cat.key])}
                            disabled={guardandoPrefPortal === cat.key}
                            onChange={() => handleTogglePrefPortal(cat.key)}
                            className="h-4 w-4 accent-emerald-600 cursor-pointer disabled:opacity-50"
                          />
                        </label>
                      ))}
                      <p className="text-[9px] text-slate-600 pt-1">As notificações de ocorrências, documentos, assembleias, comunicados, sondagens e questionários são sempre enviadas.</p>
                    </div>
                  </div>
                )}

                {/* ACESSIBILIDADE — preferência pessoal, nunca fixada pela
                    administração: só a própria pessoa decide aqui. */}
                <div className="mt-4 pt-4 border-t border-slate-100">
                  <div className="flex items-center justify-between gap-3 p-3 bg-slate-50 rounded-xl border border-slate-100">
                    <div>
                      <span className="text-xs font-bold text-slate-800 block">🤟 Acessibilidade</span>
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
            </div>
          </div>

          {/* Col 2: Active Quotas & Payments with IA */}
          <div className="lg:col-span-2 space-y-6">

            {/* Limpezas — pedido explícito do administrador: acesso direto
                e visível na coluna central (não só escondido dentro do
                botão "Serviços do Condomínio"), já que a barra lateral
                deixou de ter "Limpezas" para condóminos (levava ao ecrã
                errado — o do administrador). Mostra a última execução e
                abre já no separador certo do modal de Serviços, onde a
                avaliação (estrelas + comentário + foto) está implementada. */}
              <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-bold uppercase text-slate-800 flex items-center">
                    <i className="fa-solid fa-broom mr-2 text-emerald-600"></i> Limpezas das Áreas Comuns
                  </h3>
                  <button
                    onClick={() => { setServicosTab("limpezas"); setShowServicos(true); }}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-3 py-1.5 rounded-lg text-xs transition-colors cursor-pointer shrink-0"
                  >
                    Ver & Avaliar
                  </button>
                </div>
                {limpezasHistoricoPortal.length === 0 ? (
                  <p className="text-xs text-slate-600">Ainda não há execuções de limpeza registadas.</p>
                ) : (() => {
                  const ultima = limpezasHistoricoPortal[0];
                  return (
                    <div className="flex items-center justify-between text-xs">
                      <div>
                        <span className="font-bold text-slate-800">{ultima.areas.length > 0 ? ultima.areas.join(", ") : "Higienização de áreas comuns"}</span>
                        <p className="text-slate-600 mt-0.5">{ultima.data} às {ultima.hora}</p>
                      </div>
                      {ultima.avaliacaoEstrelas != null ? (
                        <span className="text-emerald-700 font-bold text-[11px] bg-emerald-50 border border-emerald-200 px-2 py-1 rounded-lg">✓ Já avaliou</span>
                      ) : (
                        <span className="text-amber-700 font-bold text-[11px] bg-amber-50 border border-amber-200 px-2 py-1 rounded-lg animate-pulse">Por avaliar</span>
                      )}
                    </div>
                  );
                })()}
              </div>

            {/* Password recovery block inside portal */}
            <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm">
              <h3 className="text-sm font-bold uppercase text-slate-800 mb-3 flex items-center">
                <i className="fa-solid fa-key mr-2 text-emerald-600"></i> Recuperação de Password de Acesso
              </h3>
              <p className="text-xs text-slate-600 mb-4">
                Caso se tenha esquecido da sua senha da PWA, insira o seu e-mail cadastrado para gerar uma senha provisória automática imediata.
              </p>
              <form onSubmit={handlePasswordRecovery} className="flex gap-2">
                <input
                  type="email"
                  value={recoveryEmail}
                  onChange={(e) => setRecoveryEmail(e.target.value)}
                  placeholder="Seu e-mail cadastrado (Ex: ana.silva@gmail.com)"
                  className="flex-grow border border-slate-200 px-3 py-1.5 text-xs rounded-lg focus:outline-emerald-500"
                />
                <button
                  type="submit"
                  className="bg-slate-900 hover:bg-slate-800 text-white font-bold px-4 py-1.5 rounded-lg text-xs transition-colors cursor-pointer"
                >
                  Recuperar
                </button>
              </form>
              {recoveryStatus && (
                <p role="status" className={`text-xs font-semibold mt-3 ${recoveryStatus.includes("Sucesso") ? "text-emerald-700" : "text-red-600"}`}>
                  {recoveryStatus}
                </p>
              )}
            </div>

            {/* Quotas / Avisos */}
            {(loggedUser.role === "INQUILINO" || loggedUser.role === "COPROPRIETARIO") ? (
              <div className="bg-amber-50/80 border border-amber-200 rounded-xl p-5 text-amber-900 shadow-sm flex items-start gap-3">
                <div className="p-2 bg-amber-100 rounded-lg shrink-0">
                  <Shield className="h-5 w-5 text-amber-700" />
                </div>
                <div>
                  <h4 className="font-bold text-xs uppercase tracking-wider text-amber-900 mb-1">
                    {loggedUser.role === "COPROPRIETARIO" ? "Perfil de Coproprietário - Restrição de Dados Financeiros" : "Perfil de Inquilino - Restrição de Dados Financeiros"}
                  </h4>
                  <p className="text-xs text-amber-800 leading-relaxed">
                    Como Inquilino, não tem acesso aos extratos de conta-corrente, avisos de cobrança de quotas ou comprovativos financeiros da fração. A gestão financeira e a liquidação de quotas cabem exclusivamente ao proprietário da fração e à administração do condomínio.
                  </p>
                </div>
              </div>
            ) : (
              <>
                <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm">
                  <div className="flex justify-between items-center mb-4">
                    <h3 className="text-sm font-bold uppercase text-slate-800 flex items-center">
                      <i className="fa-solid fa-file-invoice-dollar mr-2 text-emerald-600"></i> Avisos & Quotas Pendentes
                    </h3>
                    <span className="text-[10px] bg-amber-50 text-amber-700 font-bold border border-amber-200 px-2 py-0.5 rounded-full">
                      {activeUserFracao?.piso || `Fração ${activeUserFracao?.fracao_nome || "A"}`}
                    </span>
                  </div>

                  {activeUserAvisos.length === 0 ? (
                    <div className="text-center py-6 text-slate-600 text-xs">
                      Não possui quotas pendentes neste prédio. Bom trabalho!
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {activeUserAvisos.map((aviso) => (
                        <div
                          key={aviso.id_aviso}
                          className="border border-slate-100 rounded-xl p-4 flex flex-col md:flex-row justify-between items-start md:items-center bg-slate-50/40 hover:bg-slate-50 transition-colors"
                        >
                          <div className="space-y-1">
                            <div className="flex items-center space-x-2">
                              <span className="font-bold text-slate-800 text-xs">{aviso.descricao}</span>
                              <span
                                className={`text-[9px] font-bold px-1.5 py-0.2 rounded ${
                                  aviso.estado === "Pago"
                                    ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                                    : "bg-amber-50 text-amber-700 border border-amber-200"
                                }`}
                              >
                                {aviso.estado}
                              </span>
                            </div>
                            <div className="flex items-center space-x-4 text-[10px] text-slate-600">
                              <span>Emissão: {aviso.data}</span>
                              <span className="text-red-500 font-medium">Vencimento: {aviso.vencimento}</span>
                            </div>
                          </div>
                          <div className="mt-3 md:mt-0 flex items-center space-x-4">
                            <span className="text-base font-bold text-slate-900 font-mono-custom">
                              {aviso.valor.toFixed(2)} €
                            </span>
                            {aviso.estado !== "Pago" && (
                              <button
                                onClick={() => initiatePaymentProof(aviso)}
                                className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-3 py-1.5 rounded-lg text-xs transition-colors cursor-pointer shadow-sm"
                              >
                                <i className="fa-solid fa-upload mr-1.5"></i> Liquidar por IA
                              </button>
                            )}
                            {aviso.estado === "Pago" && (
                              <span className="text-emerald-600 text-xs font-bold flex items-center">
                                <i className="fa-solid fa-circle-check mr-1 text-sm"></i> Recibo Gerado
                              </span>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Submissions & Receipt History */}
                <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm">
                  <h3 className="text-sm font-bold uppercase text-slate-800 mb-4 flex items-center">
                    <i className="fa-solid fa-clock-rotate-left mr-2 text-emerald-600"></i> Histórico de Comprovativos & Recibos Emitidos
                  </h3>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="border-b border-slate-200 text-slate-600 font-semibold uppercase text-[9px] tracking-wider">
                          <th className="py-2.5">Submissão</th>
                          <th className="py-2.5">Fração</th>
                          <th className="py-2.5">Valor Extraído</th>
                          <th className="py-2.5">IBAN de Envio</th>
                          <th className="py-2.5">Estado</th>
                          <th className="py-2.5 text-right">Recibo Oficial</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {comprovativos
                          .filter((c) => c.id_fracao === activeUserFracao?.id_fracao)
                          .map((comp) => (
                            <tr key={comp.id} className="hover:bg-slate-50/50">
                              <td className="py-3 font-medium text-slate-800">{comp.dataSubmissao}</td>
                              <td className="py-3 font-bold text-slate-600">Fração {comp.nome_fracao}</td>
                              <td className="py-3 font-bold text-slate-900 font-mono-custom">{comp.valorExtraido.toFixed(2)} €</td>
                              <td className="py-3 font-mono-custom text-slate-600 text-[10px]">{comp.ibanExtraido}</td>
                              <td className="py-3">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[9px] font-bold ${
                                    comp.estado === "Confirmado"
                                      ? "bg-emerald-50 text-emerald-700 border border-emerald-100"
                                      : comp.estado === "Rejeitado"
                                      ? "bg-red-50 text-red-700 border border-red-100"
                                      : "bg-amber-50 text-amber-700 border border-amber-100"
                                  }`}
                                >
                                  {comp.estado}
                                </span>
                              </td>
                              <td className="py-3 text-right">
                                {comp.reciboGerado ? (
                                  <button
                                    onClick={() =>
                                      alert(`--- RECIBO OFICIAL ---\nNúmero: ${comp.reciboGerado}\nFração: ${comp.nome_fracao}\nValor: ${comp.valorExtraido}€\nEstado: Liquidado e Conciliado por IA`)
                                    }
                                    className="bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold px-2.5 py-1 rounded text-[10px] transition-colors"
                                  >
                                    <i className="fa-solid fa-file-pdf mr-1 text-red-500"></i> {comp.reciboGerado}
                                  </button>
                                ) : (
                                  <span className="text-slate-600 text-[10px]">A aguardar validação</span>
                                )}
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </>
            )}

            {/* Comunicados da Administração */}
            {comunicadosFeed.length > 0 && (
              <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm">
                <h3 className="text-sm font-bold uppercase text-slate-800 mb-4 flex items-center">
                  <i className="fa-solid fa-bullhorn mr-2 text-emerald-600"></i> Comunicados da Administração
                </h3>
                <div className="space-y-3">
                  {comunicadosFeed.slice(0, 5).map(c => (
                    <div key={c.id_comunicado} className={`p-3 rounded-xl border ${c.urgencia === "urgente" ? "bg-red-50 border-red-200" : "bg-slate-50 border-slate-200"}`}>
                      <div className="flex justify-between items-start gap-2">
                        <span className="font-bold text-xs text-slate-900">{c.urgencia === "urgente" ? "🚨 " : ""}{c.titulo}</span>
                        <span className="text-[10px] text-slate-600">{c.created_at ? new Date(c.created_at).toLocaleDateString("pt-PT") : ""}</span>
                      </div>
                      <p className="text-xs text-slate-600 mt-1">{c.mensagem}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Votações de Propostas de Orçamento (Concursos) — consultiva,
                a decisão final de adjudicação continua a ser do
                administrador. Envolve decisão sobre dinheiro do prédio —
                reserva de proprietário, tal como os questionários. */}
            {loggedUser.role !== "INQUILINO" && loggedUser.role !== "COPROPRIETARIO" && rfpsVotacaoFeed.length > 0 && (
              <div id="votacoes-orcamentos" className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm">
                <h3 className="text-sm font-bold uppercase text-slate-800 mb-4 flex items-center">
                  <i className="fa-solid fa-file-invoice-dollar mr-2 text-emerald-600"></i> Votações de Propostas de Orçamento
                </h3>
                <div className="space-y-4">
                  {rfpsVotacaoFeed.map(r => {
                    const propostas = propostasPorRfpFeed[r.id_rfp] || [];
                    const jaVotouEsta = jaVotouProposta(r.id_rfp);
                    const votoAtual = (votosPorRfpFeed[r.id_rfp] || []).find(v => v.id_fracao === activeUserFracao?.id_fracao);
                    return (
                      <div key={r.id_rfp} className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-3">
                        <div>
                          <span className="font-bold text-xs text-slate-900 block">{r.titulo}</span>
                          <span className="text-[11px] text-slate-600">Categoria: {r.categoria} · Votação aberta até {r.votacao_data_fecho ? new Date(r.votacao_data_fecho).toLocaleDateString("pt-PT") : "—"}</span>
                        </div>
                        <div className="space-y-2">
                          {propostas.map(p => (
                            <div key={p.id_proposal} className={`p-3 rounded-lg border bg-white flex flex-wrap items-center justify-between gap-2 ${votoAtual?.id_proposal === p.id_proposal ? "border-emerald-400 ring-1 ring-emerald-300" : "border-slate-200"}`}>
                              <div>
                                <span className="font-bold text-xs text-slate-800 block">{p.nome_empresa}</span>
                                <span className="text-[11px] text-slate-600">€{p.valor.toLocaleString("pt-PT")} · {p.prazo_dias} dias de prazo{p.garantia_anos ? ` · ${p.garantia_anos} anos de garantia` : ""}</span>
                                {(p.anexos || []).length > 0 && (
                                  <div className="mt-1 flex flex-wrap gap-2">
                                    {(p.anexos || []).map((a, idx) => (
                                      <a key={idx} href={a.caminho} target="_blank" rel="noreferrer" className="text-[10px] font-bold text-emerald-700 hover:text-emerald-900 flex items-center gap-1">
                                        <FileText size={11} /> {a.nome}
                                      </a>
                                    ))}
                                  </div>
                                )}
                              </div>
                              {votoAtual?.id_proposal === p.id_proposal ? (
                                <span className="text-[11px] text-emerald-700 font-semibold shrink-0"><i className="fa-solid fa-circle-check mr-1"></i>O seu voto</span>
                              ) : (
                                <button
                                  disabled={aVotarProposta === r.id_rfp}
                                  onClick={() => handleVotarProposta(r.id_rfp, p.id_proposal)}
                                  className="text-xs font-bold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white px-3 py-1.5 rounded-lg cursor-pointer shrink-0"
                                >
                                  {jaVotouEsta ? "Mudar voto para esta" : "Votar nesta"}
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                        {jaVotouEsta && (
                          <p className="text-[10px] text-slate-600">Pode mudar o seu voto a qualquer momento enquanto a votação estiver aberta.</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Sondagens Ativas */}
            {sondagensFeed.filter(s => s.estado === "ativa").length > 0 && (
              <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm">
                <h3 className="text-sm font-bold uppercase text-slate-800 mb-4 flex items-center">
                  <i className="fa-solid fa-square-poll-horizontal mr-2 text-emerald-600"></i> Sondagens Ativas
                </h3>
                <div className="space-y-4">
                  {sondagensFeed.filter(s => s.estado === "ativa").map(s => {
                    // Pedido explícito do administrador: "as votações das
                    // limpezas e todas as outras devem ser editáveis" — o
                    // voto já gravado (saveVotoSondagemToSupabase faz
                    // upsert por fração/sondagem, nunca duplica) deixa de
                    // esconder as opções; passa a destacar a escolha atual
                    // e a deixar escolher outra, tal como já acontecia nas
                    // Votações de Propostas de Orçamento acima.
                    const votoAtualSondagem = (s.votos || []).find(v => v.id_fracao === activeUserFracao?.id_fracao);
                    return (
                    <div key={s.id_sondagem} className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2">
                      <span className="font-bold text-xs text-slate-900 block">{s.pergunta}</span>
                      {!ehCondominoComVoto ? (
                        // A administração (ADMIN/GESTOR/EMPRESA_GESTORA) e
                        // perfis de serviço (técnico, limpezas, etc.) não
                        // votam nas próprias sondagens — só veem o
                        // resultado, mais abaixo. Antes isto mostrava sempre
                        // os botões de voto a quem não tinha fração
                        // correspondente (handleVotarSondagem já não
                        // registava nada, mas o ecrã continuava a pedir o
                        // voto — bug real reportado pelo administrador).
                        <p className="text-[11px] text-slate-600 font-semibold"><i className="fa-solid fa-circle-info mr-1"></i>A administração não vota — veja o resultado em "Resultados das Sondagens".</p>
                      ) : (
                        <>
                          <div className="flex gap-2 flex-wrap">
                            {s.opcoes.map(op => {
                              const ehOpcaoAtual = votoAtualSondagem?.opcao_escolhida === op;
                              return (
                                <button
                                  key={op}
                                  disabled={aEnviarVoto === s.id_sondagem || ehOpcaoAtual}
                                  onClick={() => handleVotarSondagem(s.id_sondagem, op)}
                                  className={`text-xs font-bold px-3 py-1.5 rounded-lg cursor-pointer disabled:cursor-default transition-all ${
                                    ehOpcaoAtual
                                      ? "bg-emerald-100 text-emerald-800 border border-emerald-400 ring-1 ring-emerald-300"
                                      : "bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white"
                                  }`}
                                >
                                  {ehOpcaoAtual ? <><i className="fa-solid fa-circle-check mr-1"></i>{op}</> : op}
                                </button>
                              );
                            })}
                          </div>
                          {votoAtualSondagem && (
                            <p className="text-[10px] text-slate-600">Pode mudar o seu voto a qualquer momento enquanto a sondagem estiver ativa.</p>
                          )}
                        </>
                      )}
                    </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Resultados/Estatísticas de Sondagens — paridade com a PWA
                (modal "estatisticas_sondagem"): mostra a contagem real de
                votos por opção de TODAS as sondagens, ativas ou encerradas,
                não só a possibilidade de votar nas ainda ativas. */}
            {sondagensFeed.length > 0 && (
              <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm">
                <h3 className="text-sm font-bold uppercase text-slate-800 mb-4 flex items-center">
                  <i className="fa-solid fa-chart-simple mr-2 text-emerald-600"></i> Resultados das Sondagens
                </h3>
                <div className="space-y-4">
                  {sondagensFeed.map(s => {
                    const votos = s.votos || [];
                    const totalVotos = votos.length;
                    return (
                      <div key={s.id_sondagem} className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2.5">
                        <div className="space-y-1">
                          <span className={`text-[8px] font-extrabold uppercase px-1.5 py-0.5 rounded border ${s.estado === "ativa" ? "bg-emerald-50 text-emerald-700 border-emerald-200" : "bg-slate-200 text-slate-600 border-slate-300"}`}>
                            {s.estado === "ativa" ? "Deliberação Ativa" : "Encerrada"}
                          </span>
                          <h4 className="font-bold text-xs text-slate-900 block mt-1">{s.pergunta}</h4>
                        </div>
                        {totalVotos === 0 ? (
                          <p className="text-slate-600 text-[10px]">Ainda sem votos registados.</p>
                        ) : (
                          <div className="space-y-2">
                            {s.opcoes.map(op => {
                              const count = votos.filter(v => v.opcao_escolhida === op).length;
                              const pct = totalVotos > 0 ? (count / totalVotos) * 100 : 0;
                              return (
                                <div key={op} className="space-y-1">
                                  <div className="flex justify-between font-bold text-[10px] text-slate-700">
                                    <span>{op}</span>
                                    <span className="font-mono text-emerald-700">{pct.toFixed(1)}% ({count} votos)</span>
                                  </div>
                                  <div className="w-full bg-slate-200 h-2 rounded-full overflow-hidden">
                                    <div className="bg-emerald-500 h-full rounded-full transition-all duration-500" style={{ width: `${pct}%` }} />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                        <span className="text-[9px] text-slate-500 font-mono uppercase font-bold text-center block pt-1.5 border-t border-slate-200">Total de Votos: {totalVotos}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Questionários Ativos — reserva de decisão do proprietário
                (inquilino/coproprietário não respondem — só "USER"), e a
                administração/perfis de serviço também não respondem aos
                seus próprios questionários (mesmo bug relatado para as
                sondagens, abaixo). */}
            {loggedUser.role === "USER" && questionariosFeed.filter(q => q.estado === "ativo").length > 0 && (
              <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm">
                <h3 className="text-sm font-bold uppercase text-slate-800 mb-4 flex items-center">
                  <i className="fa-solid fa-clipboard-question mr-2 text-emerald-600"></i> Questionários Ativos
                </h3>
                <div className="space-y-4">
                  {questionariosFeed.filter(q => q.estado === "ativo").map(q => (
                    <div key={q.id_questionario} className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2">
                      <span className="font-bold text-xs text-slate-900 block">{q.titulo}</span>
                      {q.descricao && <p className="text-xs text-slate-600">{q.descricao}</p>}
                      {jaRespondeu(q) ? (
                        <p className="text-[11px] text-emerald-700 font-semibold"><i className="fa-solid fa-circle-check mr-1"></i>Já respondeu a este questionário.</p>
                      ) : (
                        <div className="flex gap-2">
                          <input
                            type="text"
                            placeholder="A sua resposta..."
                            value={respostaQuestTexto[q.id_questionario] || ""}
                            onChange={e => setRespostaQuestTexto(prev => ({ ...prev, [q.id_questionario]: e.target.value }))}
                            className="flex-1 text-xs p-2 rounded-lg border border-slate-300 bg-white"
                          />
                          <button
                            disabled={aEnviarResposta === q.id_questionario}
                            onClick={() => handleResponderQuestionario(q.id_questionario)}
                            className="text-xs font-bold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white px-3 py-1.5 rounded-lg cursor-pointer"
                          >
                            Enviar
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Messaging Inbox / Feed inside Portal */}
            <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm">
              <h3 className="text-sm font-bold uppercase text-slate-800 mb-4 flex items-center">
                <i className="fa-solid fa-message mr-2 text-emerald-600"></i> Suas Mensagens à Administração
              </h3>
              
              <div className="space-y-4">
                {mensagens
                  .filter((m) => m.id_fracao === activeUserFracao?.id_fracao)
                  .map((m) => (
                    <div key={m.id} className="border border-slate-100 rounded-xl p-4 bg-slate-50/20">
                      <div className="flex justify-between items-start">
                        <div>
                          <span className="font-bold text-slate-800 text-xs">{m.assunto}</span>
                          <p className="text-[10px] text-slate-600">{m.data}</p>
                        </div>
                        <span
                          className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${
                            m.estado === "Respondida"
                              ? "bg-emerald-50 text-emerald-700 border border-emerald-100"
                              : "bg-amber-50 text-amber-700 border border-amber-100"
                          }`}
                        >
                          {m.estado}
                        </span>
                      </div>
                      <p className="text-xs text-slate-600 mt-2 bg-white p-2.5 rounded border border-slate-100">
                        {m.mensagem}
                      </p>
                      {m.anexoWebP && (
                        <div className="mt-2 text-[10px] text-slate-600 font-semibold flex items-center">
                          <i className="fa-solid fa-paperclip mr-1 text-emerald-500"></i> Ficheiro ou fotografia em anexo
                        </div>
                      )}

                      {m.respostaAdmin && (
                        <div className="mt-3 pl-4 border-l-2 border-emerald-500 bg-emerald-50/30 p-3 rounded">
                          <div className="flex justify-between text-[10px] font-bold text-emerald-800">
                            <span>Administração</span>
                            <span>{m.dataResposta}</span>
                          </div>
                          <p className="text-xs text-emerald-900 mt-1">{m.respostaAdmin}</p>
                        </div>
                      )}
                    </div>
                  ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* --- BACKOFFICE ADMIN PANEL ---
          Acesso exclusivo ADMIN: mostra emails, passwords provisórias e
          ações de segurança de TODOS os residentes — nunca deve ser
          alcançável por um condómino/inquilino autenticado. */}
      {activeTab === "backoffice" && loggedUser.role === "ADMIN" && (
        <div className="space-y-6">
          {/* Quick Simulation Job Tools */}
          <div className="bg-slate-900 rounded-xl p-6 text-white shadow-md relative overflow-hidden">
            <div className="absolute right-0 top-0 opacity-10 pointer-events-none transform translate-x-12 -translate-y-6">
              <i className="fa-solid fa-clock text-[200px]"></i>
            </div>
            <h3 className="text-base font-bold uppercase mb-2 flex items-center text-emerald-400">
              <i className="fa-solid fa-gears mr-2"></i> Simulador de Rotinas de Faturação & Cobrança por IA
            </h3>
            <p className="text-xs text-slate-600 mb-4 max-w-2xl">
              Execute tarefas agendadas automáticas que simulam o comportamento real de envio de notas de cobrança no dia 25 e o disparo inteligente de lembretes estruturados em datas cruciais.
            </p>
            <div className="flex flex-wrap gap-3">
              <button
                onClick={simulateDay25Billing}
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-4 py-2 rounded-lg text-xs transition-all cursor-pointer flex items-center shadow-sm"
              >
                <i className="fa-solid fa-calendar-check mr-2"></i> Executar Faturação Dia 25 (Automatizada)
              </button>
              <button
                onClick={simulateRemindersTrigger}
                className="bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 font-bold px-4 py-2 rounded-lg text-xs transition-all cursor-pointer flex items-center"
              >
                <i className="fa-solid fa-bell mr-2 text-yellow-400"></i> Disparar Lembretes de Atraso (Dias 5, 10, 15)
              </button>
            </div>
          </div>

          {/* Pending Proofs Verification */}
          <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm">
            <h3 className="text-sm font-bold uppercase text-slate-800 mb-4 flex items-center">
              <i className="fa-solid fa-list-check mr-2 text-slate-700"></i> Comprovativos de Quotas Pendentes de Conciliação
            </h3>

            {comprovativos.filter((c) => c.estado === "Pendente").length === 0 ? (
              <div className="text-center py-6 text-slate-600 text-xs">
                Excelente! Não existem comprovativos de pagamentos pendentes de aprovação neste prédio.
              </div>
            ) : (
              <div className="space-y-4">
                {comprovativos
                  .filter((c) => c.estado === "Pendente")
                  .map((comp) => (
                    <div
                      key={comp.id}
                      className="border border-slate-100 rounded-xl p-5 bg-slate-50/50 flex flex-col xl:flex-row justify-between items-start gap-4"
                    >
                      <div className="flex flex-col md:flex-row gap-4 items-start">
                        {/* WebP Attachment simulation preview */}
                        <div className="h-28 w-28 bg-slate-200 rounded-lg flex flex-col items-center justify-center border border-slate-300 p-2 shrink-0 overflow-hidden text-center relative">
                          <i className="fa-solid fa-file-image text-slate-600 text-3xl mb-1"></i>
                          <span className="text-[8px] font-bold text-slate-600 uppercase tracking-wider block">COMPROVATIVO</span>
                          <span className="text-[7px] text-emerald-600 font-semibold block bg-emerald-50 border border-emerald-100 rounded px-1 mt-1">Documento Anexado</span>
                        </div>

                        <div className="space-y-2">
                          <div className="flex items-center space-x-2">
                            <span className="font-bold text-slate-900 text-sm">Fração {comp.nome_fracao}</span>
                            <span className="text-[10px] bg-emerald-50 text-emerald-800 font-bold px-2 py-0.5 rounded border border-emerald-200">
                              Identificado por: {comp.identificadoPor}
                            </span>
                          </div>
                          
                          <div className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-1 text-xs">
                            <div className="text-slate-600">
                              Valor Extraído por IA:{" "}
                              <strong className="text-slate-800 font-mono-custom">{comp.valorExtraido.toFixed(2)} €</strong>
                            </div>
                            <div className="text-slate-600">
                              Data Extraída: <strong className="text-slate-800">{comp.dataExtraida}</strong>
                            </div>
                            <div className="text-slate-600">
                              IBAN Extraído: <strong className="text-slate-800 font-mono-custom text-[10px]">{comp.ibanExtraido}</strong>
                            </div>
                            <div className="text-slate-600">
                              Referência Detetada: <strong className="text-slate-800">{comp.referenciaExtraida || "N/A (Identificado por IBAN)"}</strong>
                            </div>
                          </div>

                          <div className="text-xs bg-white p-2.5 rounded border border-slate-100 text-slate-600">
                            <strong>Descrição do Condómino:</strong> {comp.descricaoCorrigida}
                          </div>
                        </div>
                      </div>

                      <div className="flex xl:flex-col gap-2 shrink-0 w-full xl:w-auto">
                        <button
                          onClick={() => handleConfirmPayment(comp)}
                          className="flex-grow bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2 px-4 rounded-lg text-xs transition-colors cursor-pointer shadow-sm flex items-center justify-center"
                        >
                          <i className="fa-solid fa-check mr-1.5"></i> Confirmar & Emitir Recibo
                        </button>
                        <button
                          onClick={() => handleRejectPayment(comp.id)}
                          className="flex-grow bg-white hover:bg-red-50 border border-red-200 text-red-600 font-bold py-2 px-4 rounded-lg text-xs transition-colors cursor-pointer flex items-center justify-center"
                        >
                          <i className="fa-solid fa-trash-can mr-1.5"></i> Rejeitar Comprovativo
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            )}
          </div>

          {/* Perfis de Acesso & Welcome E-mail */}
          <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm">
            <h3 className="text-sm font-bold uppercase text-slate-800 mb-4 flex items-center">
              <i className="fa-solid fa-users-gear mr-2 text-slate-700"></i> Perfis de Acesso dos Condóminos & Portabilidade
            </h3>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-600 font-semibold uppercase text-[9px] tracking-wider">
                    <th className="py-2.5">Fração</th>
                    <th className="py-2.5">Piso</th>
                    <th className="py-2.5">Proprietário</th>
                    <th className="py-2.5">E-mail Cadastrado</th>
                    <th className="py-2.5">Password Provisória</th>
                    <th className="py-2.5 text-right">Ações de Segurança</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {fracoes
                    .filter((f) => f.id_predio === predio.id_predio)
                    .map((frac) => (
                      <tr key={frac.id_fracao} className="hover:bg-slate-50/50">
                        <td className="py-3 font-bold text-slate-900">Fração {frac.fracao_nome}</td>
                        <td className="py-3 text-slate-600">{frac.piso}</td>
                        <td className="py-3 font-medium text-slate-800">{frac.proprietario.nome}</td>
                        <td className="py-3 font-mono-custom text-slate-600">{frac.proprietario.email}</td>
                        <td className="py-3 font-mono-custom font-bold text-indigo-600">
                          {tempPassMap[frac.id_fracao] || "Não Atribuída"}
                        </td>
                        <td className="py-3 text-right space-x-1.5">
                          <button
                            onClick={() => triggerTempPassword(frac.id_fracao)}
                            className="bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold px-2 py-1 rounded text-[10px] transition-colors"
                          >
                            <i className="fa-solid fa-arrows-rotate mr-1"></i> Nova Pass
                          </button>
                          <button
                            onClick={() => triggerWelcomeEmail(frac)}
                            className="bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-bold px-2 py-1 rounded text-[10px] transition-colors"
                          >
                            <i className="fa-solid fa-paper-plane mr-1"></i> Boas-Vindas
                          </button>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Admin Backoffice messaging inbox */}
          <div className="bg-white rounded-xl p-6 border border-slate-200 shadow-sm">
            <h3 className="text-sm font-bold uppercase text-slate-800 mb-4 flex items-center">
              <i className="fa-solid fa-envelope-open-text mr-2 text-slate-700"></i> Caixa de Mensagens dos Condóminos
            </h3>

            <div className="space-y-4">
              {mensagens.length === 0 ? (
                <div className="text-center text-slate-600 py-8 px-4 bg-slate-50 border border-dashed border-slate-200 rounded-xl text-xs">
                  <i className="fa-solid fa-inbox text-2xl mb-2 text-slate-600 block"></i>
                  Nenhuma mensagem submetida pelos condóminos até ao momento.
                </div>
              ) : (
                mensagens.map((msg) => (
                  <div key={msg.id} className="border border-slate-100 rounded-xl p-4 bg-slate-50/40 space-y-3">
                  <div className="flex justify-between items-start">
                    <div>
                      <span className="font-bold text-slate-800 text-xs">Assunto: {msg.assunto}</span>
                      <p className="text-[10px] text-slate-600">
                        De: {msg.nome_remetente} • Recebido em: {msg.data}
                      </p>
                    </div>
                    <span
                      className={`text-[9px] font-bold px-1.5 py-0.5 rounded ${
                        msg.estado === "Respondida"
                          ? "bg-emerald-50 text-emerald-700 border border-emerald-100"
                          : "bg-amber-50 text-amber-700 border border-amber-100"
                      }`}
                    >
                      {msg.estado}
                    </span>
                  </div>

                  <p className="text-xs text-slate-700 bg-white p-3 rounded border border-slate-100">
                    {msg.mensagem}
                  </p>

                  {msg.anexoWebP && (
                    <div className="text-[10px] text-slate-600 font-bold flex items-center">
                      <i className="fa-solid fa-image mr-1 text-emerald-500"></i> Anexo WebP Detetado
                    </div>
                  )}

                  {msg.respostaAdmin ? (
                    <div className="pl-4 border-l-2 border-emerald-500 bg-emerald-50/40 p-3 rounded">
                      <span className="text-[10px] font-bold text-emerald-800 block">Sua resposta:</span>
                      <p className="text-xs text-emerald-950 mt-1">{msg.respostaAdmin}</p>
                      <span className="text-[9px] text-slate-600 mt-0.5 block">{msg.dataResposta}</span>
                    </div>
                  ) : (
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={adminReplyTexts[msg.id] || ""}
                        onChange={(e) =>
                          setAdminReplyTexts((prev) => ({ ...prev, [msg.id]: e.target.value }))
                        }
                        placeholder="Escreva a resposta para o condómino..."
                        className="flex-grow border border-slate-200 px-3 py-1.5 text-xs rounded-lg focus:outline-emerald-500"
                      />
                      <button
                        onClick={() => handleSendAdminReply(msg.id)}
                        className="bg-slate-950 hover:bg-slate-800 text-white font-bold px-4 py-1.5 rounded-lg text-xs transition-colors cursor-pointer"
                      >
                        Responder
                      </button>
                    </div>
                  )}
                </div>
              )))}
            </div>
          </div>
        </div>
      )}

      {/* --- DRAGGABLE FLOATING CONTACT BUTTON (FAB) --- */}
      {/* Antes só aparecia com loggedUser.role === "USER" — mas quando o
          ADMIN usa "Simular Outra Vista" para pré-visualizar o Portal do
          Condómino (activeTab === "portal"), o conteúdo mostrado é
          exatamente o mesmo que um condómino real veria, e o FAB devia
          aparecer também aí. Mostra-se sempre que esta vista está ativa,
          independentemente de quem está autenticado. */}
      {activeTab === "portal" && (
        <>
          <motion.div
            drag
            dragMomentum={false}
            whileHover={{ scale: 1.08 }}
            whileTap={{ scale: 0.95 }}
            onClick={() => { setMsgDrawerOpen(true); marcarRespostasComoVistas(mensagens); }}
            className="fixed bottom-6 right-6 z-40 cursor-grab active:cursor-grabbing select-none"
            title="Contactar Administração (Deslocável)"
            aria-label="Contactar Administração (Deslocável)"
          >
            <div className="relative w-14 h-14 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white shadow-2xl flex items-center justify-center border-2 border-white ring-4 ring-emerald-600/20 transition-colors">
              <img
                src="/modulos/75-mensagem.png"
                alt="Mensagens"
                className="w-8 h-8 object-contain pointer-events-none drop-shadow-sm"
              />
              {naoLidasThreadPortal > 0 && (
                <span className="absolute -top-1 -right-1 flex h-5 min-w-[20px] px-1 items-center justify-center rounded-full bg-red-600 text-white text-[10px] font-black border-2 border-white shadow-md animate-pulse">
                  {naoLidasThreadPortal}
                </span>
              )}
            </div>
          </motion.div>

          {/* WHATSAPP-STYLE DIRECT CHAT MODAL */}
          {msgDrawerOpen && (
            <div 
              onClick={(e) => {
                if (e.target === e.currentTarget) setMsgDrawerOpen(false);
              }}
              className="fixed inset-0 bg-black/60 backdrop-blur-xs z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
            >
              <motion.div
                ref={msgDrawerRef}
                tabIndex={-1}
                onClick={(e) => e.stopPropagation()}
                initial={{ opacity: 0, y: 40, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 40, scale: 0.96 }}
                className="w-full max-w-lg bg-[#EFEAE2] dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col h-[85vh] sm:h-[650px] border border-slate-300 dark:border-slate-800 relative outline-none"
              >
                {/* WhatsApp Header */}
                <div className="bg-[#075E54] text-white px-4 py-3 flex items-center justify-between shadow-md shrink-0">
                  <div className="flex items-center space-x-3">
                    <div className="relative">
                      <div className="w-10 h-10 rounded-full bg-emerald-800 flex items-center justify-center border border-white/30 overflow-hidden shadow-inner">
                        <img src="/modulos/01-predio.png" alt="Condomínio" className="w-7 h-7 object-contain" />
                      </div>
                      <span className="absolute bottom-0 right-0 w-3 h-3 bg-emerald-400 border-2 border-[#075E54] rounded-full"></span>
                    </div>
                    <div>
                      <h3 className="text-sm font-bold leading-tight">Administração do Condomínio</h3>
                      <p className="text-[10.5px] text-emerald-100 flex items-center gap-1 font-medium">
                        <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse"></span> Online • Resposta habitual em minutos
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center space-x-2">
                    <button
                      type="button"
                      onClick={() => setMsgDrawerOpen(false)}
                      className="flex items-center gap-1.5 px-3.5 py-1.5 bg-red-600 hover:bg-red-700 active:scale-95 text-white rounded-full font-black text-xs border border-white/30 transition-all cursor-pointer shadow-md"
                      title="Sair e Fechar Canal de Mensagens"
                      aria-label="Sair / Fechar"
                    >
                      <X className="h-4 w-4 stroke-[2.5]" />
                      <span>Sair</span>
                    </button>
                  </div>
                </div>

                {/* WhatsApp Chat Body */}
                <div className="flex-grow p-4 overflow-y-auto space-y-3 bg-[#EFEAE2] dark:bg-[#0b141a]">
                  <div className="text-center my-1">
                    <span className="bg-white/80 dark:bg-slate-800 text-slate-600 dark:text-slate-400 text-[10px] font-bold px-3 py-1 rounded-full shadow-xs uppercase tracking-wider">
                      Canal Oficial de Mensagens & Suporte
                    </span>
                  </div>

                  {/* Atalhos rápidos — paridade com a PWA */}
                  <div className="grid grid-cols-2 gap-2 text-[9px] mb-2">
                    <button
                      type="button"
                      onClick={() => { setMsgDrawerOpen(false); setServicosTab("emergencia"); setShowServicos(true); }}
                      className="p-2.5 bg-red-50/80 dark:bg-red-950/30 border border-red-200 dark:border-red-900/40 rounded-xl text-left hover:border-red-400 cursor-pointer transition-all space-y-0.5"
                    >
                      <span className="font-black text-red-600 dark:text-red-400 block uppercase tracking-wider text-[8px]">🚨 Piquete Urgente</span>
                      <p className="text-slate-600 dark:text-slate-300 font-bold">24h Assistência Técnica</p>
                    </button>
                    <button
                      type="button"
                      onClick={() => setNewMsgTexto("Assunto: Pedido de esclarecimento sobre a ata da última assembleia.")}
                      className="p-2.5 bg-indigo-50/80 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900/40 rounded-xl text-left hover:border-indigo-400 cursor-pointer transition-all space-y-0.5"
                    >
                      <span className="font-black text-indigo-600 dark:text-indigo-400 block uppercase tracking-wider text-[8px]">📋 Modelo Rápido</span>
                      <p className="text-slate-600 dark:text-slate-300 font-bold">Pedir Esclarecimento</p>
                    </button>
                  </div>

                  {mensagensThreadPortal.length === 0 ? (
                    <div className="text-center py-12 px-4 space-y-2">
                      <div className="w-12 h-12 mx-auto rounded-full bg-emerald-100/80 dark:bg-emerald-950/60 flex items-center justify-center text-emerald-600 dark:text-emerald-400">
                        <i className="fa-regular fa-comment-dots text-xl"></i>
                      </div>
                      <p className="text-xs font-bold text-slate-700 dark:text-slate-200">Nenhuma mensagem trocada até ao momento</p>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400 max-w-xs mx-auto">
                        Escreva abaixo uma mensagem ou grave uma nota de voz para contactar diretamente a administração do condomínio.
                      </p>
                    </div>
                  ) : (
                    mensagensThreadPortal.map((m) => (
                      <div key={m.id_mensagem} className={`flex ${m.autor === "condomino" ? "justify-end" : "justify-start"}`}>
                        <div className={`max-w-[85%] rounded-2xl p-3 shadow-xs space-y-1.5 ${m.autor === "condomino" ? "bg-[#D9FDD3] dark:bg-[#005c4b] text-slate-900 dark:text-slate-100 rounded-tr-xs border border-emerald-200/50" : "bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 rounded-tl-xs border border-slate-200 dark:border-slate-700"}`}>
                          {m.autor === "administracao" && (
                            <div className="text-[10px] font-bold text-[#075E54] dark:text-emerald-400 flex items-center gap-1">
                              <Shield className="h-3 w-3 text-emerald-600 inline mr-1" /> Administração do Condomínio
                            </div>
                          )}
                          {m.anexo_tipo === "audio" && m.anexo_url && (
                            <div className="space-y-1">
                              <audio controls src={m.anexo_url} className="w-full h-9" />
                              {m.anexo_transcricao && (
                                <p className="text-[10px] italic text-slate-600 dark:text-slate-400 bg-black/5 dark:bg-white/5 rounded-lg px-2 py-1">
                                  🗒️ "{m.anexo_transcricao}"
                                </p>
                              )}
                            </div>
                          )}
                          {m.anexo_tipo === "foto" && m.anexo_url && (
                            <a href={m.anexo_url} target="_blank" rel="noopener noreferrer" className="rounded-xl overflow-hidden border border-black/10 bg-white block">
                              <img src={m.anexo_url} alt="Anexo" className="max-h-48 w-full object-cover" />
                            </a>
                          )}
                          {m.anexo_tipo === "documento" && m.anexo_url && (
                            <a href={m.anexo_url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 bg-black/5 p-2 rounded-lg">
                              <i className="fa-solid fa-file text-emerald-700"></i>
                              <span className="text-xs font-bold truncate">{m.anexo_nome || "Documento"}</span>
                            </a>
                          )}
                          <p className="text-xs leading-relaxed whitespace-pre-wrap">{m.texto}</p>
                          <div className={`flex items-center ${m.autor === "condomino" ? "justify-end" : "justify-between"} space-x-1 text-[9.5px] text-slate-600 dark:text-slate-400 font-mono-custom`}>
                            <span>{m.created_at ? new Date(m.created_at).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : ""}</span>
                            {m.autor === "condomino" && (
                              <span title={m.lida ? "Lida pela administração" : "Enviada, ainda não lida"}>
                                <CheckCheck className={`h-3.5 w-3.5 inline ml-1 ${m.lida ? "text-blue-500" : "text-slate-400"}`} />
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                {/* Previews of attached Photo, Document or Audio Note */}
                {(newMsgAnexo || msgDocAttachment || recordedAudioUrl) && (
                  <div className="bg-white dark:bg-slate-800 px-4 py-2 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between flex-wrap gap-2">
                    {newMsgAnexo && (
                      <div className="flex items-center gap-2">
                        <img src={newMsgAnexo} alt="Preview" className="w-10 h-10 object-cover rounded-lg border border-slate-200" />
                        <span className="text-[11px] font-semibold text-slate-700 dark:text-slate-300">Fotografia anexada (.webp)</span>
                      </div>
                    )}
                    {msgDocAttachment && (
                      <div className="flex items-center gap-2 bg-indigo-50 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 px-2.5 py-1 rounded-lg">
                        <FileText className="h-4 w-4 text-indigo-600" />
                        <span className="text-[11px] font-bold text-indigo-900 dark:text-indigo-200">{msgDocAttachment.name} ({msgDocAttachment.size})</span>
                      </div>
                    )}
                    {recordedAudioUrl && (
                      <div className="flex items-center gap-2 text-emerald-700 dark:text-emerald-400 font-semibold text-xs">
                        <Volume2 className="h-4 w-4 text-emerald-600" />
                        <span>Mensagem de voz pronta ({recordingTimer || 4}s)</span>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setNewMsgAnexo(null);
                        setMsgDocAttachment(null);
                        setMsgDocFile(null);
                        setMsgAudioBlob(null);
                        setRecordedAudioUrl(null);
                      }}
                      className="text-red-500 hover:text-red-700 text-xs font-bold px-2 py-1 cursor-pointer"
                    >
                      Remover ✕
                    </button>
                  </div>
                )}

                {/* EMOJI PICKER POPOVER */}
                {isEmojiPickerOpen && (
                  <div className="bg-white dark:bg-slate-900 border-t border-slate-200 dark:border-slate-800 p-2.5 shadow-2xl z-20 animate-fade-in">
                    <div className="flex justify-between items-center pb-1.5 mb-1.5 border-b border-slate-100 dark:border-slate-800">
                      <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-400">Selecionar Emoji</span>
                      <button 
                        type="button" 
                        onClick={() => setIsEmojiPickerOpen(false)}
                        className="text-red-500 hover:text-red-600 text-xs cursor-pointer"
                      >
                        ✕
                      </button>
                    </div>
                    <div className="grid grid-cols-8 gap-2 text-lg">
                      {["😊", "👍", "🏢", "🔑", "🚪", "💡", "🔧", "⚠️", "📄", "💶", "⏱️", "📋", "🤝", "📢", "🚨", "💧", "🛠️", "🚗", "📦", "🧹", "✨", "🔒", "✅", "❌"].map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => {
                            setNewMsgTexto((prev) => prev + emoji);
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

                {/* ATTACHMENT MENU POPOVER */}
                {isAttachmentMenuOpen && (
                  <div className="absolute bottom-16 left-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-2.5 rounded-2xl shadow-2xl z-30 animate-fade-in space-y-1.5 min-w-[220px]">
                    <div className="flex justify-between items-center pb-1 mb-1 border-b border-slate-100 dark:border-slate-800 px-1">
                      <span className="text-[9px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-400">Anexar Ficheiro</span>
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
                        msgDocInputRef.current?.click();
                      }}
                      className="w-full flex items-center space-x-2.5 p-2 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-xl text-left cursor-pointer transition-colors"
                    >
                      <div className="p-1.5 bg-indigo-50 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-400 rounded-lg">
                        <FileText className="h-4 w-4" />
                      </div>
                      <div>
                        <span className="font-bold text-xs block">Documento / PDF</span>
                        <span className="text-[8px] text-slate-600">PDF, Word, Excel, TXT</span>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setIsAttachmentMenuOpen(false);
                        msgCameraInputRef.current?.click();
                      }}
                      className="w-full flex items-center space-x-2.5 p-2 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-xl text-left cursor-pointer transition-colors"
                    >
                      <div className="p-1.5 bg-emerald-50 dark:bg-emerald-950 text-emerald-600 dark:text-emerald-400 rounded-lg">
                        <Camera className="h-4 w-4" />
                      </div>
                      <div>
                        <span className="font-bold text-xs block">Tirar Fotografia (Câmara)</span>
                        <span className="text-[8px] text-slate-600">Acesso à câmara do PC/Telemóvel</span>
                      </div>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setIsAttachmentMenuOpen(false);
                        msgFileRef.current?.click();
                      }}
                      className="w-full flex items-center space-x-2.5 p-2 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 rounded-xl text-left cursor-pointer transition-colors"
                    >
                      <div className="p-1.5 bg-amber-50 dark:bg-amber-950 text-amber-600 dark:text-amber-400 rounded-lg">
                        <ImageIcon className="h-4 w-4" />
                      </div>
                      <div>
                        <span className="font-bold text-xs block">Galeria de Fotos</span>
                        <span className="text-[8px] text-slate-600">Compressão .WEBP imediata</span>
                      </div>
                    </button>
                  </div>
                )}

                {/* Hidden File Inputs */}
                <input
                  type="file"
                  ref={msgFileRef}
                  onChange={handleMessageAttachmentChange}
                  accept="image/*"
                  className="hidden"
                />
                <input
                  type="file"
                  ref={msgDocInputRef}
                  onChange={handleDocumentAttachmentChange}
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.txt,.csv"
                  className="hidden"
                />
                <input
                  type="file"
                  ref={msgCameraInputRef}
                  onChange={handleCameraCapture}
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                />

                {/* WhatsApp Chat Footer / Input Bar */}
                <div className="bg-[#F0F2F5] dark:bg-slate-800 p-2.5 sm:p-3 border-t border-slate-300 dark:border-slate-800 shrink-0">
                  {isRecordingAudio ? (
                    <div className="flex items-center justify-between bg-white dark:bg-slate-800 px-4 py-2.5 rounded-full border border-red-200 shadow-xs">
                      <div className="flex items-center gap-2 text-red-600 font-bold text-xs">
                        <span className="w-3 h-3 rounded-full bg-red-600 animate-ping"></span>
                        <span>A gravar áudio: 00:0{recordingTimer}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={handleCancelVoiceRecording}
                          className="px-3 py-1 text-slate-600 hover:text-slate-700 text-xs font-semibold cursor-pointer"
                        >
                          Cancelar
                        </button>
                        <button
                          type="button"
                          onClick={handleToggleVoiceRecording}
                          className="bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1 rounded-full text-xs font-bold cursor-pointer"
                        >
                          Guardar Nota
                        </button>
                      </div>
                    </div>
                  ) : (
                    <form onSubmit={handleSendMsgToAdmin} className="flex items-center gap-2">
                      {/* Attach Clip Button */}
                      <button
                        type="button"
                        onClick={() => {
                          setIsAttachmentMenuOpen(!isAttachmentMenuOpen);
                          setIsEmojiPickerOpen(false);
                        }}
                        className={`p-2.5 rounded-full transition-colors cursor-pointer shrink-0 ${
                          isAttachmentMenuOpen || newMsgAnexo || msgDocAttachment
                            ? "bg-emerald-600 text-white"
                            : "text-slate-600 hover:text-emerald-700 hover:bg-slate-200 dark:hover:bg-slate-700"
                        }`}
                        title="Anexar documento, fotografia ou aceder à câmara (Clip)"
                        aria-label="Anexar documento, fotografia ou aceder à câmara (Clip)"
                      >
                        <Paperclip className="h-4 w-4" />
                      </button>

                      {/* Emoji Button */}
                      <button
                        type="button"
                        onClick={() => {
                          setIsEmojiPickerOpen(!isEmojiPickerOpen);
                          setIsAttachmentMenuOpen(false);
                        }}
                        className={`p-2.5 rounded-full transition-colors cursor-pointer shrink-0 ${
                          isEmojiPickerOpen
                            ? "bg-amber-500 text-white"
                            : "text-amber-500 hover:text-amber-600 hover:bg-slate-200 dark:hover:bg-slate-700"
                        }`}
                        title="Inserir Emoji"
                        aria-label="Inserir Emoji"
                      >
                        <Smile className="h-4 w-4" />
                      </button>

                      {/* Text Input */}
                      <input
                        type="text"
                        value={newMsgTexto}
                        onChange={(e) => setNewMsgTexto(e.target.value)}
                        placeholder="Escreva uma mensagem à administração..."
                        className="flex-grow bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-700 px-4 py-2.5 text-xs rounded-full focus:outline-none focus:ring-2 focus:ring-emerald-500 text-slate-800 dark:text-slate-100 placeholder-slate-400"
                      />

                      {/* Voice Audio Record Button */}
                      <button
                        type="button"
                        onClick={handleToggleVoiceRecording}
                        className="p-2.5 text-slate-600 hover:text-emerald-700 hover:bg-slate-200 dark:hover:bg-slate-700 rounded-full transition-colors cursor-pointer shrink-0"
                        title="Gravar Mensagem de Áudio (Nota de Voz)"
                        aria-label="Gravar Mensagem de Áudio (Nota de Voz)"
                      >
                        <Mic className="h-4 w-4" />
                      </button>

                      {/* Send Button */}
                      <button
                        type="submit"
                        disabled={msgSending || (!newMsgTexto && !newMsgAnexo && !recordedAudioUrl && !msgDocAttachment)}
                        className="w-10 h-10 bg-[#075E54] hover:bg-emerald-700 disabled:bg-slate-300 text-white rounded-full flex items-center justify-center shrink-0 shadow-md transition-all cursor-pointer disabled:cursor-not-allowed"
                        title="Enviar Mensagem"
                        aria-label="Enviar Mensagem"
                      >
                        <Send className="h-4 w-4 text-white" />
                      </button>
                    </form>
                  )}
                </div>
              </motion.div>
            </div>
          )}
        </>
      )}

      {/* --- PAYMENT PROOF UPLOAD MODAL --- */}
      {payModalOpen && (
        <div 
          onClick={(e) => {
            if (e.target === e.currentTarget) setPayModalOpen(false);
          }}
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-xl bg-white rounded-2xl shadow-2xl overflow-hidden animate-zoom-in">
            <div className="bg-slate-900 px-6 py-4 text-white flex justify-between items-center">
              <div>
                <h3 className="font-bold text-sm uppercase tracking-wider text-emerald-400">Liquidação por Inteligência Artificial</h3>
                <p className="text-[10px] text-slate-600">Carregue o comprovativo e deixe o nosso motor extrair os dados</p>
              </div>
              <button 
                type="button"
                onClick={() => setPayModalOpen(false)} 
                className="flex items-center gap-1 px-2.5 py-1 bg-red-600 hover:bg-red-700 active:scale-95 text-white rounded-lg text-xs font-bold transition-colors cursor-pointer border border-red-500"
                title="Fechar e Sair"
                aria-label="Fechar"
              >
                <X className="h-4 w-4" />
                <span>Sair</span>
              </button>
            </div>

            <form onSubmit={handleSendPaymentProof} className="p-6 space-y-4">
              <div className="flex flex-col">
                <label className="text-[10px] font-bold text-slate-600 uppercase mb-1">Selecionar Imagem do Comprovativo</label>
                <div
                  className="border-2 border-dashed border-slate-200 rounded-xl p-5 text-center cursor-pointer hover:bg-slate-50 transition-colors"
                  onClick={() => payFileRef.current?.click()}
                >
                  <i className="fa-solid fa-file-invoice text-emerald-500 text-3xl mb-2"></i>
                  <p className="text-xs text-slate-700 font-semibold">Selecione o ficheiro PDF, JPG ou PNG do banco</p>
                  <p className="text-[9px] text-slate-600 mt-1">O ficheiro será otimizado e lido automaticamente pelo motor IA</p>
                  <input
                    type="file"
                    ref={payFileRef}
                    onChange={handlePaymentFileChange}
                    accept="image/*"
                    className="hidden"
                  />
                </div>
              </div>

              {paymentFile && (
                <div className="bg-slate-50 border border-slate-100 rounded-xl p-3 text-[10px] text-slate-600 flex items-center justify-between">
                  <span className="font-semibold text-emerald-700">
                    Ficheiro Otimizado ({paymentOriginalSize})
                  </span>
                  <span className="bg-emerald-100 text-emerald-800 font-bold px-2 py-0.5 rounded">DOCUMENTO CARREGADO</span>
                </div>
              )}

              {extractionLoading && (
                <div className="flex flex-col items-center justify-center py-6 space-y-2">
                  <div className="h-8 w-8 rounded-full border-4 border-emerald-500/10 border-t-emerald-500 animate-spin"></div>
                  <p className="text-xs font-semibold text-slate-700">A processar comprovativo com motor IA...</p>
                  <p className="text-[10px] text-slate-600">Extraindo valor, data, IBAN e regras regulamentares</p>
                </div>
              )}

              {paymentFile && !extractionLoading && extractedValue > 0 && (
                <div className="bg-emerald-50/50 border border-emerald-100 rounded-xl p-4 space-y-3">
                  <h4 className="text-[10px] font-bold text-emerald-800 uppercase tracking-wider flex items-center">
                    <i className="fa-solid fa-microchip mr-1.5"></i> Dados Extraídos com Sucesso pela IA
                  </h4>

                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div className="bg-white p-2 rounded border border-slate-100">
                      <span className="text-[9px] text-slate-600 block uppercase">VALOR EXTRAÍDO</span>
                      <strong className="text-slate-900 font-mono-custom">{extractedValue.toFixed(2)} €</strong>
                    </div>
                    <div className="bg-white p-2 rounded border border-slate-100">
                      <span className="text-[9px] text-slate-600 block uppercase">DATA EXTRAÍDA</span>
                      <strong className="text-slate-900">{extractedDate}</strong>
                    </div>
                    <div className="bg-white p-2 rounded border border-slate-100 col-span-2">
                      <span className="text-[9px] text-slate-600 block uppercase">IBAN DETECTADO</span>
                      <strong className="text-slate-900 font-mono-custom text-[10px]">{extractedIban}</strong>
                    </div>
                    <div className="bg-white p-2 rounded border border-slate-100 col-span-2">
                      <span className="text-[9px] text-slate-600 block uppercase">MÉTODO DE IDENTIFICAÇÃO DO PAGADOR</span>
                      <span className="bg-indigo-100 text-indigo-800 font-bold px-1.5 py-0.5 rounded text-[10px]">
                        {extractedIdType} (Identificado para a Fração {payerFractionName || "A"})
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-col">
                    <label className="text-[10px] font-bold text-slate-600 uppercase mb-1">
                      Corrigir ou Adicionar Descrição (Condómino)
                    </label>
                    <input
                      type="text"
                      value={userDescCorrection}
                      onChange={(e) => setUserDescCorrection(e.target.value)}
                      className="border border-slate-200 px-3 py-2 text-xs rounded-lg focus:outline-emerald-500"
                    />
                  </div>
                </div>
              )}

              <div className="flex gap-2 pt-4">
                <button
                  type="button"
                  onClick={() => setPayModalOpen(false)}
                  className="flex-grow bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold py-2 px-4 rounded-lg text-xs transition-colors cursor-pointer text-center"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={!paymentFile || extractionLoading}
                  className="flex-grow bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2 px-4 rounded-lg text-xs transition-colors cursor-pointer shadow-md disabled:bg-slate-300"
                >
                  Submeter à Administração
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* --- WELCOME EMAIL SIMULATION DIALOG --- */}
      {welcomeMailModal && (
        <div 
          onClick={(e) => {
            if (e.target === e.currentTarget) setWelcomeMailModal(null);
          }}
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-lg bg-white rounded-2xl shadow-2xl overflow-hidden animate-zoom-in border border-emerald-200">
            <div className="bg-slate-900 px-6 py-4 text-white flex justify-between items-center">
              <div className="flex items-center space-x-2">
                <i className="fa-solid fa-paper-plane text-emerald-400 text-lg"></i>
                <div>
                  <h3 className="font-bold text-sm uppercase">Simulador de E-mail de Boas-Vindas</h3>
                  <p className="text-[10px] text-slate-600">Instruções de portabilidade para novos condóminos</p>
                </div>
              </div>
              <button 
                type="button"
                onClick={() => setWelcomeMailModal(null)} 
                className="flex items-center gap-1 px-2.5 py-1 bg-red-600 hover:bg-red-700 active:scale-95 text-white rounded-lg text-xs font-bold transition-colors cursor-pointer border border-red-500"
                title="Fechar e Sair"
                aria-label="Fechar"
              >
                <X className="h-4 w-4" />
                <span>Sair</span>
              </button>
            </div>
            <div className="p-6 space-y-4 max-h-[85vh] overflow-y-auto relative">
              <div className="border border-emerald-100 bg-emerald-50/30 rounded-xl p-5 text-xs text-slate-800 space-y-4 relative overflow-hidden">
                {/* Background Watermark */}
                <img 
                  src="/marca/19-marca-dagua-logo-cinza-claro.png" 
                  alt="Watermark" 
                  className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-64 h-64 object-contain opacity-10 pointer-events-none" 
                />

                {/* Central Top Logo Header */}
                <div className="text-center pb-2 border-b border-emerald-200/80">
                  <img 
                    src="/marca/20-Logotipo Horizontal com fundo.png" 
                    alt="CondoManager AI" 
                    className="h-10 mx-auto object-contain drop-shadow-xs" 
                  />
                  <p className="text-[9px] font-bold text-slate-600 uppercase tracking-widest mt-1">Comunicação Oficial de Boas-Vindas</p>
                </div>

                <div className="space-y-1 text-slate-700 font-sans">
                  <p><strong>De:</strong> {(predio as any).email_administracao || (predio as any).email || "administracao@condomanagerai.com"}</p>
                  <p><strong>Para:</strong> {welcomeMailModal.fracao.proprietario.email}</p>
                  <p><strong>Assunto:</strong> Boas Vindas e Acessos</p>
                </div>
                <hr className="border-emerald-200/80" />

                <div className="space-y-3 text-slate-700 font-sans leading-relaxed relative z-10 text-xs">
                  <p>Olá <strong>{welcomeMailModal.fracao.proprietario.nome}</strong>,</p>
                  <p>Espero que se encontre bem.</p>
                  <p>O meu nome é José Carlos Guerra, administrador do nosso prédio e também seu vizinho no 3ºE. Disponibilizo o meu contacto direto (<strong>919943465</strong>) para qualquer assunto urgente ou questão que possa surgir.</p>
                  <p>Informo que a sua conta no CondoManager AI foi criada com sucesso. Pode aceder à sua área reservada através do link: <a href="https://bentorodrigues2.condomanagerai.com" target="_blank" rel="noreferrer" className="text-emerald-600 font-bold underline">https://bentorodrigues2.condomanagerai.com</a> e pode baixar a aplicação <a href="https://bentorodrigues2.condomanagerai.com" target="_blank" rel="noreferrer" className="text-emerald-600 font-bold underline">AQUI</a> (Link para baixar/instalar PWA).</p>
                  <p>Através desta plataforma — acessível via computador ou telemóvel — poderá acompanhar toda a atividade do condomínio, consultar documentos, reportar avarias, enviar comprovativos de pagamento e comunicar diretamente comigo. A sua participação ativa é fundamental para a gestão transparente do nosso prédio.</p>
                  
                  <div className="bg-white/80 backdrop-blur-xs border border-slate-200 p-3 rounded-lg space-y-1.5 text-[11px]">
                    <p className="font-bold text-slate-900 uppercase text-[10px]">Importante:</p>
                    <p className="pl-2">• <strong>Pagamentos:</strong> No seu perfil, encontrará a sua referência de pagamento personalizada. Por favor, utilize sempre esta referência ao efetuar transferências bancárias para garantir o processamento automático do seu saldo.</p>
                    <p className="pl-2">• <strong>Instruções:</strong> Em anexo, encontrará um breve guia de utilização da plataforma.</p>
                  </div>

                  {/* Attachment indicator box */}
                  <div className="bg-emerald-50 border border-emerald-300 p-2.5 rounded-lg flex items-center justify-between">
                    <div className="flex items-center space-x-2 text-[11px] text-emerald-950">
                      <i className="fa-solid fa-file-pdf text-red-500 text-lg shrink-0"></i>
                      <span>Anexo (PDF): <strong>Instrucoes_Site_e_PWA_Condomino.pdf</strong></span>
                    </div>
                    <button
                      type="button"
                      onClick={() => generateCondominoPwaManualPDF(welcomeMailModal.fracao.proprietario.nome, predio.nome, welcomeMailModal.pass)}
                      className="bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-[10px] px-2.5 py-1 rounded transition-colors cursor-pointer shrink-0"
                    >
                      Descarregar PDF Anexo
                    </button>
                  </div>

                  <div className="bg-white/80 backdrop-blur-xs border border-slate-200 p-3 rounded-lg font-mono-custom text-[11px] text-slate-800 space-y-1">
                    <p className="text-[10px] font-bold text-slate-600 uppercase tracking-wider">Dados de Acesso:</p>
                    <p><strong>Link:</strong> <a href="https://bentorodrigues2.condomanagerai.com" target="_blank" rel="noreferrer" className="text-emerald-600 underline font-semibold">https://bentorodrigues2.condomanagerai.com</a></p>
                    <p><strong>Utilizador:</strong> {welcomeMailModal.fracao.proprietario.email}</p>
                    <p className="text-indigo-600 font-bold"><strong>Password Provisória:</strong> {welcomeMailModal.pass}</p>
                    <p className="text-[10px] text-slate-600 font-sans italic pt-1">(Por razões de segurança, ser-lhe-á solicitado que altere esta palavra-passe no seu primeiro acesso.)</p>
                  </div>

                  <p>Qualquer dúvida adicional, estou ao dispor.</p>

                  {/* Signature Section */}
                  <div className="pt-3 border-t border-slate-200 space-y-1">
                    <p className="text-slate-700 text-xs">Com os meus cumprimentos,</p>
                    <div className="flex items-center gap-2 pt-1">
                      <span className="bg-emerald-100 text-emerald-800 text-[9px] font-mono font-bold px-2 py-0.5 rounded border border-emerald-300 inline-flex items-center gap-1">
                        <i className="fa-solid fa-shield-halved text-emerald-600"></i> [Assinatura Digital Validada]
                      </span>
                    </div>
                    <p className="text-slate-900 text-xs font-bold mt-1">José Carlos Guerra</p>
                    <p className="text-slate-600 text-[11px]">O Administrador do Condomínio ({predio.nome})</p>
                  </div>
                </div>
              </div>
              <button
                onClick={() => {
                  generateCondominoPwaManualPDF(welcomeMailModal.fracao.proprietario.nome, predio.nome, welcomeMailModal.pass);
                  const recipientEmail = welcomeMailModal.fracao.proprietario.email;
                  const recipientNome = welcomeMailModal.fracao.proprietario.nome;
                  const pass = welcomeMailModal.pass;
                  setWelcomeMailModal(null);
                  triggerSendReaction("email", `A enviar Email de Boas-Vindas para ${recipientEmail}...`, async () => {
                    try {
                      const resp = await fetch("/api/pdf?tipo=boas-vindas", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          nome: recipientNome,
                          buildingName: predio.nome,
                          password: pass,
                          email: recipientEmail,
                          predio: predio.id_predio,
                          ano: new Date().getFullYear()
                        })
                      });
                      const resultado = await resp.json();
                      if (!resp.ok || !resultado.ok) throw new Error(resultado?.error || "Falha ao enviar email de boas-vindas");
                    } catch (err: any) {
                      alert(`❌ Erro ao enviar o email de boas-vindas: ${err?.message || "erro desconhecido"}`);
                      throw err;
                    }
                  });
                }}
                className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-bold py-2.5 px-4 rounded-lg text-xs transition-colors cursor-pointer shadow-md text-center"
              >
                enviar Email Boas Vindas
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TouchID/FaceID Simulation Modal */}
      {biometricModalOpen && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="w-full max-w-xs bg-[#0b1329] border border-slate-800 rounded-2xl shadow-2xl p-6 text-center space-y-6 animate-zoom-in">
            <div className="flex flex-col items-center">
              <div className="h-20 w-20 rounded-full border border-slate-800 bg-[#070b19] flex items-center justify-center text-emerald-400 text-4xl relative overflow-hidden">
                <i className="fa-solid fa-fingerprint animate-pulse"></i>
                <div className="absolute inset-x-0 bottom-0 bg-emerald-500/20" style={{ height: `${biometricProgress}%` }}></div>
              </div>
              <h3 className="text-white font-bold text-sm mt-4 uppercase tracking-wider">Acesso Biométrico Seguro</h3>
              <p className="text-[10px] text-slate-600 mt-1">A digitalizar FaceID / TouchID...</p>
            </div>

            <div className="w-full bg-slate-800 h-1.5 rounded-full overflow-hidden">
              <div className="bg-emerald-500 h-full transition-all duration-150" style={{ width: `${biometricProgress}%` }}></div>
            </div>

            {biometricSuccess ? (
              <div className="text-emerald-400 text-xs font-bold flex items-center justify-center">
                <i className="fa-solid fa-circle-check mr-1.5 text-base"></i> Biometria Reconhecida!
              </div>
            ) : (
              <span className="text-slate-600 text-[10px]">Mantenha o dedo no leitor ou olhe para a câmara</span>
            )}
          </div>
        </div>
      )}

      {/* Arquivo Digital — mesma vista/filtro de privacidade por fração do
          GestaoDocumentos já usado na PWA (PWACondominoView.tsx). */}
      {showArquivoDigital && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-3 sm:p-6">
          <div
            ref={arquivoDigitalRef}
            tabIndex={-1}
            className="w-full max-w-6xl max-h-[92vh] bg-white dark:bg-slate-950 rounded-2xl shadow-2xl overflow-y-auto outline-none"
          >
            <div className="sticky top-0 z-10 flex items-center justify-between px-5 py-3.5 bg-white/95 dark:bg-slate-950/95 backdrop-blur border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-bold text-slate-800 dark:text-white flex items-center gap-2">
                <i className="fa-solid fa-box-archive text-indigo-500"></i> Arquivo Digital
              </h3>
              <button
                onClick={() => setShowArquivoDigital(false)}
                className="h-9 w-9 flex items-center justify-center rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
                title="Fechar Arquivo Digital"
                aria-label="Fechar Arquivo Digital"
              >
                <i className="fa-solid fa-xmark"></i>
              </button>
            </div>
            <div className="p-4 custom-pwa-backoffice-content">
              <GestaoDocumentos
                predio={predio}
                documentos={documentos}
                onAddDocumento={(doc) => setDocumentos(prev => [...prev, doc])}
                setDocumentos={setDocumentos}
                loggedUser={loggedUser}
                fracaoDoCondomino={activeUserFracao?.id_fracao}
                fracaoNomeDoCondomino={activeUserFracao?.fracao_nome}
              />
            </div>
          </div>
        </div>
      )}

      {/* Serviços do Condomínio — Avarias/Ocorrências, Obras, Limpezas,
          Regras & Contactos de Emergência: paridade Browser/PWA, mesmos
          dados reais e handlers que já existem em PWACondominoView.tsx. */}
      {showServicos && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-3 sm:p-6">
          <div
            ref={servicosModalRef}
            tabIndex={-1}
            className="w-full max-w-3xl max-h-[92vh] bg-white dark:bg-slate-950 rounded-2xl shadow-2xl overflow-y-auto outline-none"
          >
            <div className="sticky top-0 z-10 bg-white/95 dark:bg-slate-950/95 backdrop-blur border-b border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between px-5 py-3.5">
                <h3 className="text-sm font-bold text-slate-800 dark:text-white flex items-center gap-2">
                  <i className="fa-solid fa-screwdriver-wrench text-rose-500"></i> Serviços do Condomínio
                </h3>
                <button
                  onClick={() => setShowServicos(false)}
                  className="h-9 w-9 flex items-center justify-center rounded-lg bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition-colors cursor-pointer"
                  title="Fechar Serviços do Condomínio"
                  aria-label="Fechar Serviços do Condomínio"
                >
                  <i className="fa-solid fa-xmark"></i>
                </button>
              </div>
              <div className="flex gap-1 overflow-x-auto px-3 pb-2 text-[10.5px] font-bold">
                {([
                  ["avarias", "🔧 Avarias"],
                  ["obras", "🏗️ Obras"],
                  ["limpezas", "🧹 Limpezas"],
                  ["reservas", "📅 Reservas"],
                  ["regras", "📋 Regras"],
                  ["emergencia", "📞 Emergência"]
                ] as const).map(([tab, label]) => (
                  <button
                    key={tab}
                    onClick={() => setServicosTab(tab)}
                    className={`px-3 py-1.5 rounded-lg cursor-pointer shrink-0 transition-colors ${
                      servicosTab === tab
                        ? "bg-rose-600 text-white"
                        : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="p-4 space-y-4 text-[11px]">
              {/* --- AVARIAS --- */}
              {servicosTab === "avarias" && (
                <>
                  <div className="space-y-2.5">
                    {ocorrenciasFracaoPortal.length === 0 && (
                      <p className="text-slate-600 dark:text-slate-400 text-[10px] text-center py-6 bg-slate-50 dark:bg-slate-900 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">Nenhuma avaria reportada até ao momento.</p>
                    )}
                    {ocorrenciasFracaoPortal.map((interv) => (
                      <div key={interv.id_ocorr} className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-xl shadow-xs space-y-2 text-[10px]">
                        <div className="flex justify-between items-start">
                          <div>
                            <span className="text-[8px] text-slate-600 dark:text-slate-400 font-extrabold block uppercase tracking-wider font-mono">{formatDatePT(interv.data)}</span>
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
                        <p className="text-slate-600 dark:text-slate-400 leading-tight">"{interv.descricao}"</p>
                        <div className="flex justify-between items-center pt-1.5 border-t border-slate-100 dark:border-slate-800/60 text-[9px]">
                          <span className="text-slate-600 dark:text-slate-400">{interv.tecnico_atribuido ? <>Técnico: <strong className="text-slate-600 dark:text-slate-300">{interv.tecnico_atribuido}</strong></> : "Aguarda triagem da administração"}</span>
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

                  <form onSubmit={handleReportAvariaPortal} className="bg-slate-50 dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3.5 rounded-xl shadow-sm space-y-3 text-[10px]">
                    <span className="text-[10px] font-extrabold text-rose-500 uppercase tracking-widest block">
                      🚨 Reportar Nova Avaria / Anomalia
                    </span>
                    <div className="space-y-1">
                      <label className="font-bold text-slate-600 dark:text-slate-400 uppercase text-[8px]">Selecione o Equipamento / Área</label>
                      <select
                        value={newIntervEquipamentoPortal}
                        onChange={e => setNewIntervEquipamentoPortal(e.target.value)}
                        className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg font-bold text-slate-800 dark:text-white focus:outline-none focus:border-rose-500"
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
                      <label className="font-bold text-slate-600 dark:text-slate-400 uppercase text-[8px]">Descrição Detalhada do Problema</label>
                      <textarea
                        required
                        rows={2}
                        value={newIntervDescPortal}
                        onChange={e => setNewIntervDescPortal(e.target.value)}
                        placeholder="Ex: Lâmpada fundida no teto do 2º andar esquerdo..."
                        className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg text-slate-800 dark:text-white focus:outline-none focus:border-rose-500 font-medium"
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="font-bold text-slate-600 dark:text-slate-400 uppercase text-[8px] block">Anexar Fotografia (Opcional)</label>
                      <div className="flex items-center space-x-2">
                        <input id="portal-avaria-foto-input" type="file" accept="image/*" className="hidden" onChange={handleEscolherFotoAvariaPortal} />
                        <button
                          type="button"
                          onClick={() => document.getElementById("portal-avaria-foto-input")?.click()}
                          className="flex items-center space-x-1 px-3 py-2 bg-white hover:bg-slate-100 dark:bg-slate-800 dark:hover:bg-slate-700 border border-slate-200 dark:border-slate-700 rounded-lg font-bold text-slate-700 dark:text-slate-300 cursor-pointer"
                        >
                          <Camera className="h-3.5 w-3.5" />
                          <span>Capturar Foto</span>
                        </button>
                        <span className="text-[9px] text-slate-600 dark:text-slate-400 italic">
                          {newIntervPhotoNamePortal || "Sem anexo fotográfico"}
                        </span>
                      </div>
                    </div>
                    <button
                      type="submit"
                      disabled={aReportarAvariaPortal}
                      className="w-full bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white font-extrabold py-2 rounded-lg text-center cursor-pointer transition-colors uppercase text-[9px] shadow-xs"
                    >
                      {aReportarAvariaPortal ? "A enviar..." : "Submeter e Enviar Notificação Push"}
                    </button>
                  </form>
                </>
              )}

              {/* --- OBRAS --- */}
              {servicosTab === "obras" && (
                <div className="space-y-2.5">
                  {obrasReaisPortal.length === 0 && (
                    <p className="text-slate-600 dark:text-slate-400 text-[10px] text-center py-6 bg-slate-50 dark:bg-slate-900 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">Nenhuma obra registada até ao momento.</p>
                  )}
                  {obrasReaisPortal.map(obra => (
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
                        {loggedUser.role !== "INQUILINO" && loggedUser.role !== "COPROPRIETARIO" && (
                          <span className="font-bold text-indigo-600 font-mono">{obra.custoTotal.toLocaleString("pt-PT")} €</span>
                        )}
                      </div>
                      <p className="text-slate-600 dark:text-slate-400 leading-tight">
                        {obra.dataInicio ? `Início: ${formatDatePT(obra.dataInicio)}` : ""}{obra.dataFim ? ` • Fim: ${formatDatePT(obra.dataFim)}` : ""}
                      </p>
                      <div className="pt-2 border-t border-slate-100 dark:border-slate-800/60 flex justify-between text-[9px] text-slate-600 dark:text-slate-400 font-bold">
                        <span>{obra.fornecedorNome ? `Empreiteiro: ${obra.fornecedorNome}` : "Fornecedor por adjudicar"}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* --- LIMPEZAS --- */}
              {servicosTab === "limpezas" && (
                <div className="space-y-2.5">
                  {limpezasHistoricoPortal.length === 0 && (
                    <p className="text-slate-600 dark:text-slate-400 text-[10px] text-center py-6 bg-slate-50 dark:bg-slate-900 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">Nenhuma limpeza registada até ao momento.</p>
                  )}
                  {limpezasHistoricoPortal.map(limp => (
                    <div key={limp.id} className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-xl shadow-xs space-y-2 text-[10px]">
                      <div className="flex justify-between font-bold">
                        <span className="text-slate-600 dark:text-slate-400 uppercase tracking-wider text-[8px] font-mono">{limp.id} • {limp.data} às {limp.hora}</span>
                        <span className="text-emerald-600 flex items-center"><CheckCircle className="h-3 w-3 mr-0.5" /> {limp.estado}</span>
                      </div>
                      <div className="grid grid-cols-2 gap-2 leading-tight">
                        <div>
                          <span className="text-[8px] text-slate-600 dark:text-slate-400 uppercase block font-bold">Técnico Responsável</span>
                          <strong className="text-slate-700 dark:text-slate-300">{limp.tecnico}</strong>
                        </div>
                        <div>
                          <span className="text-[8px] text-slate-600 dark:text-slate-400 uppercase block font-bold">Anomalias Detetadas</span>
                          <strong className={limp.avariaDetetada !== "Nenhuma" ? "text-red-600" : "text-emerald-600"}>
                            {limp.avariaDetetada}
                          </strong>
                        </div>
                      </div>
                      <div className="pt-2 border-t border-slate-100 dark:border-slate-800/60 space-y-1.5">
                        <span className="text-[8px] font-bold text-slate-600 dark:text-slate-400 uppercase block">Avalie a qualidade do serviço</span>
                        {limp.avaliacaoEstrelas != null ? (
                          <div className="space-y-1">
                            <div className="flex items-center gap-1">
                              {[1, 2, 3, 4, 5].map(star => (
                                <Star key={star} className={`h-4 w-4 ${(limp.avaliacaoEstrelas || 0) >= star ? "text-amber-500 fill-amber-500" : "text-slate-300 dark:text-slate-700"}`} />
                              ))}
                              <span className="text-[8px] text-emerald-600 font-bold ml-1">Obrigado!</span>
                            </div>
                            {limp.avaliacaoComentario && <p className="text-[9px] text-slate-600 dark:text-slate-400 italic">"{limp.avaliacaoComentario}"</p>}
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between">
                              <div className="flex space-x-1">
                                {[1, 2, 3, 4, 5].map(star => (
                                  <button
                                    key={star}
                                    disabled={aAvaliarLimpezaIdPortal === limp.id}
                                    onClick={() => setCleaningRatingsPortal(prev => ({ ...prev, [limp.id]: star }))}
                                    className="cursor-pointer disabled:opacity-50"
                                  >
                                    <Star className={`h-4 w-4 ${
                                      (cleaningRatingsPortal[limp.id] || 0) >= star ? "text-amber-500 fill-amber-500" : "text-slate-300 dark:text-slate-700"
                                    }`} />
                                  </button>
                                ))}
                              </div>
                            </div>
                            {!!cleaningRatingsPortal[limp.id] && (
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={cleaningCommentsPortal[limp.id] || ""}
                                  onChange={(e) => setCleaningCommentsPortal(prev => ({ ...prev, [limp.id]: e.target.value }))}
                                  placeholder="Observações (opcional)..."
                                  className="flex-1 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1 text-[10px] text-slate-800 dark:text-white"
                                />
                                <button
                                  disabled={aAvaliarLimpezaIdPortal === limp.id}
                                  onClick={() => handleAvaliarLimpezaPortal(limp.id, cleaningRatingsPortal[limp.id])}
                                  className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold px-2.5 py-1 rounded-lg text-[9px] cursor-pointer shrink-0"
                                >
                                  {aAvaliarLimpezaIdPortal === limp.id ? "..." : "Enviar"}
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* --- RESERVAS --- */}
              {servicosTab === "reservas" && (
                <>
                  <div className="space-y-2.5">
                    {reservasFracaoPortal.length === 0 && (
                      <p className="text-slate-600 dark:text-slate-400 text-[10px] text-center py-6 bg-slate-50 dark:bg-slate-900 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">Ainda não submeteu nenhum pedido de reserva.</p>
                    )}
                    {reservasFracaoPortal.map((r) => (
                      <div key={r.id_reserva} className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3 rounded-xl shadow-xs space-y-1.5 text-[10px]">
                        <div className="flex justify-between items-start">
                          <h4 className="font-extrabold text-slate-800 dark:text-slate-200">{r.espaco.replace(/_/g, " ")}</h4>
                          <span className={`px-2 py-0.5 rounded text-[8px] font-extrabold uppercase ${
                            r.estado === "CONFIRMADA" ? "bg-emerald-50 text-emerald-600 dark:bg-emerald-950/20" :
                            r.estado === "RECUSADA" ? "bg-rose-50 text-rose-600 dark:bg-rose-950/20" :
                            r.estado === "CONCLUIDA" ? "bg-slate-100 text-slate-600 dark:bg-slate-800" :
                            "bg-amber-50 text-amber-600 dark:bg-amber-950/20"
                          }`}>
                            {r.estado === "PENDENTE_APROVACAO" ? "Pendente" : r.estado === "CONFIRMADA" ? "Confirmada" : r.estado === "RECUSADA" ? "Recusada" : "Concluída"}
                          </span>
                        </div>
                        <p className="text-slate-600 dark:text-slate-400">{formatDatePT(r.data_evento)} • {r.hora_inicio}-{r.hora_fim} • {r.num_pessoas_estimado} pessoas</p>
                        {r.finalidade && <p className="text-slate-500 dark:text-slate-500 italic">"{r.finalidade}"</p>}
                      </div>
                    ))}
                  </div>

                  <form onSubmit={handleCriarReservaPortal} className="bg-slate-50 dark:bg-slate-900 border border-slate-100 dark:border-slate-800/80 p-3.5 rounded-xl shadow-sm space-y-3 text-[10px]">
                    <span className="text-[10px] font-extrabold text-indigo-600 uppercase tracking-widest block">
                      📅 Pedir Reserva de Espaço Comum
                    </span>
                    <div className="space-y-1">
                      <label className="font-bold text-slate-600 dark:text-slate-400 uppercase text-[8px]">Espaço</label>
                      <select
                        value={resEspacoPortal}
                        onChange={e => setResEspacoPortal(e.target.value as ReservaEspacoComum["espaco"])}
                        className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg font-bold text-slate-800 dark:text-white focus:outline-none focus:border-indigo-500"
                      >
                        <option value="SALAO_CONDOMINIO">Salão do Condomínio</option>
                        <option value="CHURRASQUEIRA">Churrasqueira</option>
                        <option value="TERRACO_COMUM">Terraço Comum</option>
                        <option value="GINASIO">Ginásio</option>
                        <option value="PISCINA">Piscina</option>
                        <option value="ZONA_JARDIM">Zona de Jardim</option>
                      </select>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div className="space-y-1">
                        <label className="font-bold text-slate-600 dark:text-slate-400 uppercase text-[8px]">Data</label>
                        <input type="date" value={resDataPortal} onChange={e => setResDataPortal(e.target.value)} className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg text-slate-800 dark:text-white focus:outline-none focus:border-indigo-500 font-mono text-[9px]" />
                      </div>
                      <div className="space-y-1">
                        <label className="font-bold text-slate-600 dark:text-slate-400 uppercase text-[8px]">Início</label>
                        <input type="time" value={resHoraInicioPortal} onChange={e => setResHoraInicioPortal(e.target.value)} className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg text-slate-800 dark:text-white focus:outline-none focus:border-indigo-500 font-mono text-[9px]" />
                      </div>
                      <div className="space-y-1">
                        <label className="font-bold text-slate-600 dark:text-slate-400 uppercase text-[8px]">Fim</label>
                        <input type="time" value={resHoraFimPortal} onChange={e => setResHoraFimPortal(e.target.value)} className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg text-slate-800 dark:text-white focus:outline-none focus:border-indigo-500 font-mono text-[9px]" />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <label className="font-bold text-slate-600 dark:text-slate-400 uppercase text-[8px]">Nº Estimado de Convidados</label>
                      <input type="number" min={1} max={100} value={resPessoasPortal} onChange={e => setResPessoasPortal(parseInt(e.target.value) || 1)} className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg text-slate-800 dark:text-white focus:outline-none focus:border-indigo-500 font-mono" />
                    </div>
                    <div className="space-y-1">
                      <label className="font-bold text-slate-600 dark:text-slate-400 uppercase text-[8px]">Finalidade</label>
                      <input type="text" value={resFinalidadePortal} onChange={e => setResFinalidadePortal(e.target.value)} placeholder="Ex: Aniversário, convívio familiar..." className="w-full bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 p-2 rounded-lg text-slate-800 dark:text-white focus:outline-none focus:border-indigo-500" />
                    </div>
                    <button
                      type="submit"
                      disabled={aSubmeterReservaPortal}
                      className="w-full bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 text-white font-extrabold py-2 rounded-lg text-center cursor-pointer transition-colors uppercase text-[9px] shadow-xs"
                    >
                      {aSubmeterReservaPortal ? "A submeter..." : "Submeter Pedido de Reserva"}
                    </button>
                  </form>
                </>
              )}

              {/* --- REGRAS --- */}
              {servicosTab === "regras" && (
                <div className="space-y-3.5 text-[10px]">
                  <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-3 rounded-xl shadow-xs space-y-2">
                    <span className="text-[9px] font-extrabold text-teal-600 uppercase tracking-widest block">Regulamento Interno Escrito</span>
                    <p className="text-slate-600 dark:text-slate-400 leading-relaxed font-medium">
                      De acordo com a Ata de Assembleia Geral, as normas de ruído estipulam silêncio obrigatório entre as <strong className="text-slate-700 dark:text-slate-200">22h00 e as 08h00</strong>. Quaisquer obras particulares de condóminos só podem decorrer em dias úteis das 09h00 às 18h00.
                    </p>
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-3 rounded-xl shadow-xs space-y-2">
                    <span className="text-[9px] font-extrabold text-teal-600 uppercase tracking-widest block">Capacidade Máxima de Espaços Comuns</span>
                    <div className="grid grid-cols-2 gap-2 text-[9px] font-bold">
                      <div className="p-2 bg-slate-50 dark:bg-slate-950 rounded-lg border border-slate-100 dark:border-slate-800">
                        <span className="text-slate-600 dark:text-slate-400 block text-[7px] uppercase">Salão de Festas</span>
                        <span className="text-slate-700 dark:text-slate-300">Máx. 40 Pessoas</span>
                      </div>
                      <div className="p-2 bg-slate-50 dark:bg-slate-950 rounded-lg border border-slate-100 dark:border-slate-800">
                        <span className="text-slate-600 dark:text-slate-400 block text-[7px] uppercase">Ginásio Comum</span>
                        <span className="text-slate-700 dark:text-slate-300">Máx. 5 Pessoas</span>
                      </div>
                      <div className="p-2 bg-slate-50 dark:bg-slate-950 rounded-lg border border-slate-100 dark:border-slate-800">
                        <span className="text-slate-600 dark:text-slate-400 block text-[7px] uppercase">Elevadores</span>
                        <span className="text-slate-700 dark:text-slate-300">Máx. 4 Pessoas</span>
                      </div>
                      <div className="p-2 bg-slate-50 dark:bg-slate-950 rounded-lg border border-slate-100 dark:border-slate-800">
                        <span className="text-slate-600 dark:text-slate-400 block text-[7px] uppercase">Parque Infantil</span>
                        <span className="text-slate-700 dark:text-slate-300">Máx. 12 Crianças</span>
                      </div>
                    </div>
                  </div>
                  <div className="bg-white dark:bg-slate-900 border border-slate-100 dark:border-slate-800 p-3 rounded-xl shadow-xs space-y-2">
                    <span className="text-[9px] font-extrabold text-teal-600 uppercase tracking-widest block">Segurança & Convivência</span>
                    <ul className="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-400 font-medium">
                      <li>Proibido depositar lixo doméstico ou entulho nas áreas comuns e patamares de escadas.</li>
                      <li>As chaves e códigos de entrada de garagem são de cariz estritamente confidencial.</li>
                      <li>Uso obrigatório de trela para animais domésticos no interior do átrio comum.</li>
                    </ul>
                  </div>
                </div>
              )}

              {/* --- CONTACTOS DE EMERGÊNCIA --- */}
              {servicosTab === "emergencia" && (
                <div className="space-y-2">
                  {/* Cor em style inline (não só classes Tailwind) — havia
                      texto a ficar invisível aqui mesmo com text-white/
                      text-slate-400 nas classes; style inline tem sempre
                      prioridade sobre qualquer regra global em conflito.
                      Letra também aumentada (estava a 8-10.5px, ilegível) e
                      "Ligar" passa a hiperligação tel: real, em vez de um
                      alert() a simular — são contactos de emergência a
                      sério. */}
                  {contactosEmergenciaPortal.length === 0 && (
                    <p style={{ color: "#cbd5e1" }} className="text-[11px] italic">A administração ainda não definiu contactos de emergência.</p>
                  )}
                  {contactosEmergenciaPortal.map((cont, idx) => (
                    <div key={idx} className="bg-slate-900 border border-slate-800 p-3 rounded-xl flex justify-between items-center gap-2">
                      <div className="space-y-0.5 min-w-0">
                        <h4 style={{ color: "#ffffff" }} className="font-extrabold text-xs truncate">{cont.servico}</h4>
                        <span style={{ color: "#cbd5e1" }} className="text-[10px] block truncate">{cont.desc}</span>
                        <strong style={{ color: "#34d399" }} className="font-mono text-[11px] block">{cont.num}</strong>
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
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
